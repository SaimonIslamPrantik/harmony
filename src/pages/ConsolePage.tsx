import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import {
  ADMIN_UID,
  GOOGLE_CLIENT_ID,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  importLocalFilesToLibrary,
  listDriveTopFolders,
  syncAllDrives,
  uploadLocalFolderToDrives,
} from '../lib/driveSync';
import { clearLocalTracks, getLocalTracks } from '../lib/localStore';
import type { DriveAccount } from '../types';

interface ConsolePageProps {
  userId: string | null;
  onNavigate: (path: string) => void;
  onLocalLibraryChanged: () => void;
}

export default function ConsolePage({
  userId,
  onNavigate,
  onLocalLibraryChanged,
}: ConsolePageProps) {
  const [accounts, setAccounts] = useState<DriveAccount[]>([]);
  const [status, setStatus] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [folderPickerFor, setFolderPickerFor] = useState<DriveAccount | null>(null);
  const [driveFolders, setDriveFolders] = useState<Array<{ id: string; name: string }>>([]);

  // Modals replacing browser prompt/confirm
  const [showAddDriveModal, setShowAddDriveModal] = useState(false);
  const [newDriveLabel, setNewDriveLabel] = useState('');
  const [copiedUri, setCopiedUri] = useState(false);
  const [confirmRemoveAcc, setConfirmRemoveAcc] = useState<DriveAccount | null>(null);
  const [localTrackCount, setLocalTrackCount] = useState(0);

  const localFolderInputRef = useRef<HTMLInputElement | null>(null);
  const isAdmin = !ADMIN_UID || !userId || userId === ADMIN_UID;
  const cloudReady = Boolean(isSupabaseConfigured && supabase && userId);
  const expectedRedirectUri = `${window.location.origin}${import.meta.env.BASE_URL || '/'}`;

  async function loadAccounts() {
    if (!supabase || !userId) return;
    const { data, error } = await supabase
      .from('drive_accounts')
      .select('*')
      .order('created_at', { ascending: true });
    if (error) {
      setErrorMsg(error.message);
      return;
    }
    setAccounts((data as DriveAccount[]) || []);
  }

  async function refreshLocalCount() {
    const local = await getLocalTracks();
    setLocalTrackCount(local.length);
  }

  useEffect(() => {
    refreshLocalCount();
    if (!isAdmin || !cloudReady) return;
    loadAccounts();

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code) {
      const basePath = import.meta.env.BASE_URL || '/';
      window.history.replaceState({}, '', `${basePath}console`);
      handleOAuthCallback(code);
    }
  }, [isAdmin, cloudReady]);

  async function handleOAuthCallback(code: string) {
    if (!supabase) return;
    setBusy(true);
    setErrorMsg('');
    setStatus('Linking Google Drive account...');
    try {
      const label = sessionStorage.getItem('harmony_pending_drive_label') || '';
      const basePath = import.meta.env.BASE_URL || '/';
      const redirectUri =
        sessionStorage.getItem('harmony_oauth_redirect_uri') ||
        `${window.location.origin}${basePath}`;
      const { data, error } = await supabase.functions.invoke('drive-oauth', {
        body: {
          code,
          redirectUri,
          label,
        },
      });
      if (error || data?.error) throw new Error(data?.error || error?.message || 'OAuth failed');
      setStatus(`Connected ${data.account.google_email}`);
      await loadAccounts();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  function startDriveOAuth() {
    if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.includes('your-google-oauth-client-id')) {
      setErrorMsg('Set VITE_GOOGLE_CLIENT_ID in GitHub Secrets before linking Google Drive.');
      setShowAddDriveModal(false);
      return;
    }
    const label = newDriveLabel.trim() || `Drive ${accounts.length + 1}`;
    const basePath = import.meta.env.BASE_URL || '/';
    const redirectUri = `${window.location.origin}${basePath}`;
    sessionStorage.setItem('harmony_pending_drive_label', label);
    sessionStorage.setItem('harmony_oauth_redirect_uri', redirectUri);
    setShowAddDriveModal(false);

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'https://www.googleapis.com/auth/drive');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', 'harmony-drive-oauth');
    window.location.href = authUrl.toString();
  }

  async function openFolderSelector(acc: DriveAccount) {
    setBusy(true);
    setErrorMsg('');
    try {
      const folders = await listDriveTopFolders(acc.id, 'root');
      setDriveFolders(folders);
      setFolderPickerFor(acc);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Error loading folders');
    } finally {
      setBusy(false);
    }
  }

  async function setRootFolder(accId: string, folderId: string, folderName: string) {
    if (!supabase) return;
    await supabase.from('drive_accounts').update({ root_folder_id: folderId }).eq('id', accId);
    setFolderPickerFor(null);
    setStatus(`Set MUSIC root folder to "${folderName}"`);
    await loadAccounts();
  }

  async function confirmDisconnectDrive() {
    if (!supabase || !confirmRemoveAcc) return;
    setBusy(true);
    try {
      await supabase.from('drive_accounts').delete().eq('id', confirmRemoveAcc.id);
      setStatus(`Disconnected ${confirmRemoveAcc.label}`);
      setConfirmRemoveAcc(null);
      await loadAccounts();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Failed to disconnect drive');
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncAll() {
    if (!userId) return;
    setBusy(true);
    setErrorMsg('');
    try {
      await syncAllDrives(userId, accounts, setStatus);
      await loadAccounts();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Sync failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadFromSD() {
    if (!userId) return;
    setBusy(true);
    setErrorMsg('');
    try {
      await uploadLocalFolderToDrives(userId, accounts, setStatus);
      await loadAccounts();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleLocalFolderSelected(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    setErrorMsg('');
    try {
      await importLocalFilesToLibrary(files, setStatus);
      await refreshLocalCount();
      onLocalLibraryChanged();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Local import failed');
    } finally {
      setBusy(false);
      if (localFolderInputRef.current) localFolderInputRef.current.value = '';
    }
  }

  async function handleClearLocal() {
    setBusy(true);
    try {
      await clearLocalTracks();
      await refreshLocalCount();
      onLocalLibraryChanged();
      setStatus('Cleared local indexed tracks.');
    } finally {
      setBusy(false);
    }
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-zinc-400">
        404 — Console restricted to administrator UID.
      </div>
    );
  }

  const fmtGB = (b: number) => `${(Number(b || 0) / 1024 ** 3).toFixed(2)} GB`;
  const totalUsed = accounts.reduce((sum, a) => sum + Number(a.storage_used_bytes || 0), 0);
  const totalLimit = accounts.reduce((sum, a) => sum + Number(a.storage_limit_bytes || 0), 0);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-900 px-6 py-4 flex items-center justify-between gap-8 max-w-5xl mx-auto">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            aria-label="Back to Player"
            className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="text-lg font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0">
            Harmony Console
          </span>
        </div>

        <nav className="hidden sm:flex items-center gap-6 text-sm font-medium text-zinc-400">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Player
          </button>
          <span className="text-zinc-100 whitespace-nowrap shrink-0">Storage Pool</span>
        </nav>

        <button
          type="button"
          onClick={() => {
            setNewDriveLabel(`Drive ${accounts.length + 1}`);
            setShowAddDriveModal(true);
          }}
          disabled={busy || !cloudReady}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 text-zinc-950 text-xs font-semibold hover:bg-emerald-400 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Add Google Drive
        </button>
      </header>

      <main className="p-6 max-w-5xl mx-auto space-y-8">
        {status && (
          <div className="px-4 py-3 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-emerald-400">
            {status}
          </div>
        )}
        {errorMsg && (
          <div className="px-4 py-3 rounded-lg bg-red-950/40 border border-red-900/70 text-sm text-red-300">
            {errorMsg}
          </div>
        )}

        {!cloudReady && (
          <section className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-lg font-semibold text-zinc-100">
                  Cloud Multi-Drive Setup Required
                </h1>
                <p className="text-sm text-zinc-400 mt-1">
                  Configure your Supabase and Google OAuth environment variables to link multiple Google Drive accounts. Local folder playback works immediately below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => localFolderInputRef.current?.click()}
                disabled={busy}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 text-zinc-950 text-xs font-semibold hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
                Index Local MUSIC Folder
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  1. Apply SQL Schema
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Run <code className="font-mono text-zinc-300">supabase/schema.sql</code> in your Supabase SQL Editor to create tables and RLS policies.
                </p>
              </div>
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  2. Deploy Edge Functions
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Deploy <code className="font-mono text-zinc-300">drive-oauth</code> and{' '}
                  <code className="font-mono text-zinc-300">get-drive-token</code> with Google OAuth secrets.
                </p>
              </div>
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  3. Add GitHub Secrets
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Add <code className="font-mono text-zinc-300">VITE_SUPABASE_URL</code>,{' '}
                  <code className="font-mono text-zinc-300">VITE_SUPABASE_ANON_KEY</code>,{' '}
                  <code className="font-mono text-zinc-300">VITE_GOOGLE_CLIENT_ID</code>, and{' '}
                  <code className="font-mono text-zinc-300">VITE_ADMIN_UID</code> in GitHub Settings → Secrets → Actions.
                </p>
              </div>
            </div>
          </section>
        )}

        {/* Local Folder Indexer section (always usable) */}
        <section className="rounded-xl bg-zinc-900/50 border border-zinc-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Local Folder Library</h2>
            <p className="text-xs text-zinc-400 mt-1 tabular-nums">
              {localTrackCount} local track{localTrackCount === 1 ? '' : 's'} indexed in browser storage. Subfolders (e.g. ENGLISH, BANGLA, HINDI) merge automatically into collections.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={localFolderInputRef}
              type="file"
              webkitdirectory=""
              multiple
              accept="audio/*"
              onChange={(e) => handleLocalFolderSelected(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => localFolderInputRef.current?.click()}
              disabled={busy}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Import Local Folder
            </button>
            {localTrackCount > 0 && (
              <button
                type="button"
                onClick={handleClearLocal}
                disabled={busy}
                className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-red-950/50 text-xs text-zinc-400 hover:text-red-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear Local
              </button>
            )}
          </div>
        </section>

        {/* Cloud Drive Pool Management */}
        {cloudReady && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-semibold text-zinc-100">Connected Google Drives</h1>
                <p className="text-xs text-zinc-400 mt-0.5 font-mono tabular-nums">
                  {accounts.length} account{accounts.length === 1 ? '' : 's'} · {fmtGB(totalUsed)} / {fmtGB(totalLimit)} pooled
                </p>
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={handleSyncAll}
                  disabled={busy || accounts.length === 0}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                  Sync All Drives Now
                </button>

                <button
                  type="button"
                  onClick={handleUploadFromSD}
                  disabled={busy || accounts.length === 0}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  Upload SD Card Folder (Auto-Overflow)
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {accounts.map((acc) => {
                const pct = Math.min(
                  100,
                  Math.round(
                    (Number(acc.storage_used_bytes) /
                      Math.max(1, Number(acc.storage_limit_bytes))) *
                      100
                  )
                );
                return (
                  <div
                    key={acc.id}
                    className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-center shrink-0">
                          <HardDrive className="w-5 h-5 text-emerald-400" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-sm font-semibold text-zinc-100 truncate">
                            {acc.label}
                          </h2>
                          <p className="text-xs text-zinc-400 truncate">
                            {acc.google_email} · Root{' '}
                            <span className="font-mono text-zinc-300">{acc.root_folder_id}</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openFolderSelector(acc)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Pick MUSIC Folder
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveAcc(acc)}
                          aria-label={`Disconnect ${acc.label}`}
                          className="p-2 rounded-lg bg-zinc-800 hover:bg-red-950/70 text-zinc-400 hover:text-red-300 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-4">
                      <div className="flex justify-between text-xs text-zinc-400 mb-1.5 font-mono tabular-nums">
                        <span>{fmtGB(acc.storage_used_bytes)} used</span>
                        <span>
                          {fmtGB(acc.storage_limit_bytes)} total ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}

              {accounts.length === 0 && (
                <div className="text-center py-12 px-4 text-sm text-zinc-400 border border-dashed border-zinc-800 rounded-xl">
                  No Google Drive accounts linked yet. Select{' '}
                  <span className="text-zinc-200 font-medium">Add Google Drive</span> above to pool storage across accounts.
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {/* Add Google Drive Label Modal */}
      {showAddDriveModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 w-full max-w-sm space-y-4">
            <div>
              <h3 className="text-base font-semibold text-zinc-100">Link Google Drive</h3>
              <p className="text-xs text-zinc-400 mt-1">
                Give this Drive a recognizable label before authorizing access.
              </p>
            </div>
            <input
              type="text"
              value={newDriveLabel}
              onChange={(e) => setNewDriveLabel(e.target.value)}
              placeholder="e.g. Drive 1, Archive FLAC"
              autoFocus
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
            />
            <div className="rounded-lg bg-zinc-950 border border-zinc-800/80 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-400">
                  Authorized Redirect URI (Google Cloud Console)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(expectedRedirectUri);
                    setCopiedUri(true);
                    setTimeout(() => setCopiedUri(false), 2000);
                  }}
                  className="flex items-center gap-1 text-[11px] text-emerald-400 hover:underline cursor-pointer"
                >
                  {copiedUri ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedUri ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-[11px] font-mono text-zinc-200 break-all select-all">
                {expectedRedirectUri}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAddDriveModal(false)}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={startDriveOAuth}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950 cursor-pointer"
              >
                Continue to Google
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Disconnect Confirmation Modal */}
      {confirmRemoveAcc && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 w-full max-w-sm space-y-4">
            <div>
              <h3 className="text-base font-semibold text-zinc-100">Disconnect Drive</h3>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                Remove <strong className="text-zinc-200">{confirmRemoveAcc.label}</strong> ({confirmRemoveAcc.google_email}) and clear its indexed tracks from Harmony? Files in Google Drive will not be deleted.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRemoveAcc(null)}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDisconnectDrive}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white cursor-pointer"
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Root MUSIC Folder Picker Modal */}
      {folderPickerFor && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 w-full max-w-md">
            <h3 className="text-base font-semibold text-zinc-100 mb-1">
              Select Root MUSIC Folder
            </h3>
            <p className="text-xs text-zinc-400 mb-4">
              Choose the folder containing ENGLISH, BANGLA, HINDI, etc. on{' '}
              <span className="text-zinc-200">{folderPickerFor.label}</span>.
            </p>
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              <button
                type="button"
                onClick={() => setRootFolder(folderPickerFor.id, 'root', 'My Drive (Root)')}
                className="w-full text-left px-3 py-2 rounded-lg bg-zinc-800/80 hover:bg-zinc-800 text-sm text-zinc-200 cursor-pointer"
              >
                My Drive (Root)
              </button>
              {driveFolders.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRootFolder(folderPickerFor.id, f.id, f.name)}
                  className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg bg-zinc-800/80 hover:bg-zinc-800 text-sm text-zinc-200 cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">{f.name}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setFolderPickerFor(null)}
              className="mt-4 w-full py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
