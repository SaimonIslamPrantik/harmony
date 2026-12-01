import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function cleanEnv(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim().replace(/^['"]+|['"]+$/g, '');
  return trimmed || undefined;
}

export const SUPABASE_URL = cleanEnv(import.meta.env.VITE_SUPABASE_URL);
export const SUPABASE_ANON_KEY = cleanEnv(import.meta.env.VITE_SUPABASE_ANON_KEY);
export const GOOGLE_CLIENT_ID = cleanEnv(import.meta.env.VITE_GOOGLE_CLIENT_ID);
export const ADMIN_UID = cleanEnv(import.meta.env.VITE_ADMIN_UID);

const hasPlaceholders =
  !SUPABASE_URL ||
  !SUPABASE_ANON_KEY ||
  SUPABASE_URL.includes('your-project') ||
  SUPABASE_ANON_KEY.includes('your-supabase');

let client: SupabaseClient | null = null;
let initError: string | null = null;

if (!hasPlaceholders && SUPABASE_URL && SUPABASE_ANON_KEY) {
  try {
    const parsed = new URL(SUPABASE_URL);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('VITE_SUPABASE_URL must start with https://');
    }
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  } catch (err) {
    initError =
      err instanceof Error
        ? `Invalid Supabase configuration: ${err.message}`
        : 'Invalid Supabase configuration.';
  }
}

export const supabase = client;
export const supabaseInitError = initError;
export const isSupabaseConfigured = Boolean(client);

export async function fetchDriveTokens(
  driveAccountId: string | null = null
): Promise<Record<string, string>> {
  if (!supabase) return {};

  try {
    const { data, error } = await supabase.functions.invoke('get-drive-token', {
      body: driveAccountId ? { driveAccountId } : {},
    });
    if (error) {
      throw new Error(
        `Failed to contact Supabase Edge Function 'get-drive-token'. Please ensure Edge Functions are deployed (run: supabase functions deploy get-drive-token).`
      );
    }
    const tokens: Record<string, string> = data?.tokens || {};

    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'SET_DRIVE_TOKENS',
        tokens,
      });
    }
    return tokens;
  } catch (err) {
    if (err instanceof Error && err.message.includes('Edge Function')) {
      throw err;
    }
    throw new Error(
      `Could not reach 'get-drive-token' Edge Function. Verify your Supabase URL, anon key, and function deployments.`
    );
  }
}
