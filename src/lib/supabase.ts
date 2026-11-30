import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
export const ADMIN_UID = import.meta.env.VITE_ADMIN_UID as string | undefined;

export const isSupabaseConfigured = Boolean(
  SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    !SUPABASE_URL.includes('your-project') &&
    !SUPABASE_ANON_KEY.includes('your-supabase')
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!)
  : null;

export async function fetchDriveTokens(
  driveAccountId: string | null = null
): Promise<Record<string, string>> {
  if (!supabase) return {};

  const { data, error } = await supabase.functions.invoke('get-drive-token', {
    body: driveAccountId ? { driveAccountId } : {},
  });
  if (error) throw error;
  const tokens: Record<string, string> = data?.tokens || {};

  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: 'SET_DRIVE_TOKENS',
      tokens,
    });
  }
  return tokens;
}
