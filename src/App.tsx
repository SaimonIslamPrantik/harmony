import { Component, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Music } from 'lucide-react';
import { isSupabaseConfigured, supabase, supabaseInitError } from './lib/supabase';
import PlayerPage from './pages/PlayerPage';
import ConsolePage from './pages/ConsolePage';
import { OfflineIndicator } from './components/OfflineIndicator';

const BASE_PATH = import.meta.env.BASE_URL || '/';

function toAppPath(route: '/' | '/console'): string {
  return route === '/console' ? `${BASE_PATH}console` : BASE_PATH;
}

function isConsolePathname(pathname: string): boolean {
  const normalized = pathname.startsWith(BASE_PATH)
    ? pathname.slice(BASE_PATH.length)
    : pathname.replace(/^\/+/, '');
  return normalized.startsWith('console');
}

function hasPendingDriveOAuth(): boolean {
  const params = new URLSearchParams(window.location.search);
  return Boolean(params.get('code')) && params.get('state') === 'harmony-drive-oauth';
}

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-zinc-100 p-6">
          <div className="max-w-md w-full rounded-xl bg-zinc-900 border border-zinc-800 p-6 space-y-4">
            <h1 className="text-lg font-semibold text-red-400">Harmony encountered an error</h1>
            <p className="text-xs font-mono text-zinc-300 bg-zinc-950 border border-zinc-800 rounded-lg p-3 break-words">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-emerald-500 text-zinc-950 text-xs font-semibold hover:bg-emerald-400 cursor-pointer"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function HarmonyApp() {
  const [session, setSession] = useState<Session | null | undefined>(
    isSupabaseConfigured ? undefined : null
  );
  const [localOnlyMode, setLocalOnlyMode] = useState(!isSupabaseConfigured && !supabaseInitError);
  const [pathname, setPathname] = useState(() =>
    hasPendingDriveOAuth() ? toAppPath('/console') : window.location.pathname
  );
  const [localRevision, setLocalRevision] = useState(0);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState(supabaseInitError || '');
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (error) setAuthError(error.message);
        setSession(data.session ?? null);
      })
      .catch((err) => {
        setAuthError(err instanceof Error ? err.message : 'Failed to connect to Supabase');
        setSession(null);
      });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  function navigate(route: string) {
    const target = route === '/console' ? toAppPath('/console') : toAppPath('/');
    if (window.location.pathname !== target) {
      window.history.pushState({}, '', target);
    }
    setPathname(target);
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setAuthError('');
    setSigningIn(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setAuthError(error.message);
    } finally {
      setSigningIn(false);
    }
  }

  if (session === undefined && !localOnlyMode && !supabaseInitError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-zinc-400 text-sm">
        Loading Harmony...
      </div>
    );
  }

  if ((isSupabaseConfigured || supabaseInitError) && !session && !localOnlyMode) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 p-4">
        <OfflineIndicator />
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm bg-zinc-900 border border-zinc-800 p-6 rounded-2xl space-y-4"
        >
          <div className="flex flex-col items-center gap-2 mb-2">
            <div className="w-10 h-10 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
              <Music className="w-5 h-5 text-emerald-400" />
            </div>
            <h1 className="text-xl font-bold text-zinc-100 tracking-tight">Harmony</h1>
            <p className="text-xs text-zinc-400">Sign in to access your Drive music pool</p>
          </div>

          {authError && (
            <p className="text-xs text-red-400 bg-red-950/40 border border-red-900/70 rounded-lg px-3 py-2 text-center break-words">
              {authError}
            </p>
          )}

          {isSupabaseConfigured && (
            <>
              <input
                type="email"
                required
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
              />
              <input
                type="password"
                required
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={signingIn}
                className="w-full py-2.5 rounded-lg bg-emerald-500 text-zinc-950 font-semibold text-sm hover:bg-emerald-400 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {signingIn ? 'Signing in...' : 'Sign In'}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setLocalOnlyMode(true)}
            className="w-full py-2 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
          >
            Continue with local folders only
          </button>
        </form>
      </div>
    );
  }

  const isConsole = isConsolePathname(pathname) || hasPendingDriveOAuth();
  const activeUserId = session?.user?.id || null;

  return (
    <>
      <OfflineIndicator />
      {isConsole ? (
        <ConsolePage
          userId={activeUserId}
          onNavigate={navigate}
          onLocalLibraryChanged={() => setLocalRevision((r) => r + 1)}
        />
      ) : (
        <PlayerPage
          userId={activeUserId}
          localRevision={localRevision}
          onNavigate={navigate}
          onLocalLibraryChanged={() => setLocalRevision((r) => r + 1)}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <HarmonyApp />
    </AppErrorBoundary>
  );
}
