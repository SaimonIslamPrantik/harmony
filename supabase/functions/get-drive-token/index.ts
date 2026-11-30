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

    const body = await req.json().catch(() => ({}));
    const targetDriveId: string | undefined = body.driveAccountId;

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    let query = admin
      .from('drive_accounts')
      .select('id, drive_accounts_secrets(refresh_token, cached_access_token, token_expires_at)')
      .eq('user_id', user.id);

    if (targetDriveId) query = query.eq('id', targetDriveId);

    const { data: rows, error: rowErr } = await query;
    if (rowErr) return json({ error: rowErr.message }, 500);

    const tokens: Record<string, string> = {};
    const now = Date.now();

    for (const row of rows || []) {
      const secret = Array.isArray(row.drive_accounts_secrets)
        ? row.drive_accounts_secrets[0]
        : row.drive_accounts_secrets;
      if (!secret?.refresh_token) continue;

      const expMs = secret.token_expires_at ? new Date(secret.token_expires_at).getTime() : 0;

      if (secret.cached_access_token && expMs - now > 120_000) {
        tokens[row.id] = secret.cached_access_token;
        continue;
      }

      const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: Deno.env.get('GOOGLE_CLIENT_ID')!,
          client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!,
          refresh_token: secret.refresh_token,
          grant_type: 'refresh_token',
        }),
      });

      const refreshData = await refreshRes.json();
      if (refreshRes.ok && refreshData.access_token) {
        const newExp = new Date(now + (refreshData.expires_in || 3600) * 1000).toISOString();
        await admin
          .from('drive_accounts_secrets')
          .update({
            cached_access_token: refreshData.access_token,
            token_expires_at: newExp,
          })
          .eq('drive_account_id', row.id);

        tokens[row.id] = refreshData.access_token;
      }
    }

    return json({ tokens }, 200);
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
