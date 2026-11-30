import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-supabase-api-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Missing Authorization header' }, 401);

    const supabaseUser = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userErr } = await supabaseUser.auth.getUser();
    if (userErr || !user) return json({ error: 'Unauthorized' }, 401);

    const { code, redirectUri, label } = await req.json();
    if (!code || !redirectUri) return json({ error: 'Missing code or redirectUri' }, 400);

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: Deno.env.get('GOOGLE_CLIENT_ID')!,
        client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return json({ error: tokenData.error_description || 'Google OAuth exchange failed' }, 400);
    }

    const aboutRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)',
      { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
    );
    const aboutData = await aboutRes.json();
    const googleEmail = aboutData?.user?.emailAddress;
    if (!googleEmail) return json({ error: 'Could not read Google Drive account email' }, 400);

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: accountRow, error: accErr } = await admin
      .from('drive_accounts')
      .upsert(
        {
          user_id: user.id,
          label: label || googleEmail.split('@')[0],
          google_email: googleEmail,
          storage_used_bytes: Number(aboutData?.storageQuota?.usage || 0),
          storage_limit_bytes: Number(aboutData?.storageQuota?.limit || 16106127360),
        },
        { onConflict: 'user_id,google_email' }
      )
      .select()
      .single();

    if (accErr) return json({ error: accErr.message }, 500);

    const expiresAt = new Date(Date.now() + (tokenData.expires_in || 3600) * 1000).toISOString();

    const secretPayload: Record<string, unknown> = {
      drive_account_id: accountRow.id,
      cached_access_token: tokenData.access_token,
      token_expires_at: expiresAt,
    };
    if (tokenData.refresh_token) {
      secretPayload.refresh_token = tokenData.refresh_token;
    }

    const { error: secErr } = await admin
      .from('drive_accounts_secrets')
      .upsert(secretPayload, { onConflict: 'drive_account_id' });

    if (secErr) return json({ error: secErr.message }, 500);

    return json({ account: accountRow }, 200);
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
