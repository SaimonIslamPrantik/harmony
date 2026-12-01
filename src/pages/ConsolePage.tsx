import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Cloud,
  FolderOpen,
  HardDrive,
  Link as LinkIcon,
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
import {
  clearLocalTracks,
  getLocalTracks,
  getLocalAccounts,
  saveLocalAccount,
  deleteLocalAccount,
} from '../lib/localStore';
import {
  loginMegaAccount,
  addMegaFolderLink,
  syncMegaAccount,
  listMegaFolders,
} from '../lib/megaSync';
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
  const [folderBreadcrumbs, setFolderBreadcrumbs] = useState<Array<{ id: string; name: string }>>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);

  // Google Drive Modal
  const [showAddGoogleModal, setShowAddGoogleModal] = useState(false);
  const [newGoogleLabel, setNewGoogleLabel] = useState('');

  // MEGA.nz Modal
  const [showAddMegaModal, setShowAddMegaModal] = useState(false);
  const [megaTab, setMegaTab] = useState<'account' | 'folder'>('account');
  const [megaEmail, setMegaEmail] = useState('');
  const [megaPassword, setMegaPassword] = useState('');
  const [megaFolderUrl, setMegaFolderUrl] = useState('');
  const [megaLabel, setMegaLabel] = useState('');

  const [confirmRemoveAcc, setConfirmRemoveAcc] = useState<DriveAccount | null>(null);
  const [localTrackCount, setLocalTrackCount] = useState(0);

  const localFolderInputRef = useRef<HTMLInputElement | null>(null);
  const isAdmin = !ADMIN_UID || !userId || userId === ADMIN_UID;
  const cloudReady = Boolean(isSupabaseConfigured && supabase && userId);

  async function loadAccounts() {
    const localAccs = await getLocalAccounts();
    let cloudAccs: DriveAccount[] = [];
    if (supabase && userId) {
      const { data, error } = await supabase
        .from('drive_accounts')
        .select('*')
        .order('created_at', { ascending: true });
      if (!error && data) {
        cloudAccs = data as DriveAccount[];
      }
    }
    const accMap = new Map<string, DriveAccount>();
    for (const a of localAccs) accMap.set(a.id, a);
    for (const a of cloudAccs) accMap.set(a.id, a);
    setAccounts(Array.from(accMap.values()));
  }

  async function refreshLocalCount() {
    const local = await getLocalTracks();
    setLocalTrackCount(local.length);
  }

  useEffect(() => {
    refreshLocalCount();
    if (!isAdmin) return;
    loadAccounts();

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code && cloudReady) {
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
      setStatus(`Connected Google Drive: ${data.account.google_email}`);
    } catch (e) {
      let rawMsg = e instanceof Error ? e.message : String(e);
      if (
        rawMsg.includes('Failed to send a request to the Edge Function') ||
        rawMsg.includes('FunctionsFetchError') ||
        rawMsg.includes('FunctionsRelayError')
      ) {
        rawMsg =
          "Could not reach Supabase Edge Function 'drive-oauth'. Ensure the function is deployed (`supabase functions deploy drive-oauth`) and secrets are set (`supabase secrets set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...`). Or use MEGA.nz storage which works directly without Edge Functions or Google Console!";
      }
      setErrorMsg(rawMsg);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  function startGoogleDriveOAuth() {
    if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.includes('your-google-oauth-client-id')) {
      setErrorMsg('Set VITE_GOOGLE_CLIENT_ID in GitHub Secrets before linking Google Drive.');
      setShowAddGoogleModal(false);
      return;
    }
    const googleCount = accounts.filter((a) => a.provider !== 'mega').length;
    const label = newGoogleLabel.trim() || `Drive ${googleCount + 1}`;
    const basePath = import.meta.env.BASE_URL || '/';
    const redirectUri = `${window.location.origin}${basePath}`;
    sessionStorage.setItem('harmony_pending_drive_label', label);
    sessionStorage.setItem('harmony_oauth_redirect_uri', redirectUri);
    setShowAddGoogleModal(false);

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

  async function handleConnectMega(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    try {
      if (megaTab === 'account') {
        if (!megaEmail || !megaPassword) {
          throw new Error('Please enter your MEGA email and password.');
        }
        setStatus('Logging into MEGA & fetching quota...');
        const acc = await loginMegaAccount(megaEmail, megaPassword, megaLabel, userId || 'local');
        setShowAddMegaModal(false);
        setMegaPassword('');
        setStatus(`Connected ${acc.label}! Indexing music...`);
        await loadAccounts();
        await syncMegaAccount(acc, setStatus);
        await loadAccounts();
        onLocalLibraryChanged();
      } else {
        if (!megaFolderUrl) {
          throw new Error('Please enter a MEGA shared folder link.');
        }
        setStatus('Connecting to MEGA shared folder link...');
        const acc = await addMegaFolderLink(megaFolderUrl, megaLabel, userId || 'local');
        setShowAddMegaModal(false);
        setMegaFolderUrl('');
        setStatus(`Added ${acc.label}! Indexing songs...`);
        await loadAccounts();
        await syncMegaAccount(acc, setStatus);
        await loadAccounts();
        onLocalLibraryChanged();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function loadFolderChildren(acc: DriveAccount, parentId: string) {
    if (acc.provider === 'mega') {
      return await listMegaFolders(acc, parentId);
    }
    return await listDriveTopFolders(acc.id, parentId);
  }

  async function openFolderSelector(acc: DriveAccount) {
    setBusy(true);
    setLoadingFolders(true);
    setErrorMsg('');
    const rootLabel = acc.provider === 'mega' ? 'MEGA Root' : 'My Drive (Root)';
    try {
      const folders = await loadFolderChildren(acc, 'root');
      setDriveFolders(folders);
      setFolderBreadcrumbs([{ id: 'root', name: rootLabel }]);
      setFolderPickerFor(acc);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Error loading folders');
    } finally {
      setBusy(false);
      setLoadingFolders(false);
    }
  }

  async function browseIntoFolder(folder: { id: string; name: string }) {
    if (!folderPickerFor) return;
    setLoadingFolders(true);
    setErrorMsg('');
    try {
      const folders = await loadFolderChildren(folderPickerFor, folder.id);
      setDriveFolders(folders);
      setFolderBreadcrumbs((prev) => [...prev, folder]);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Error loading subfolders');
    } finally {
      setLoadingFolders(false);
    }
  }

  async function navigateBreadcrumb(index: number) {
    if (!folderPickerFor) return;
    const target = folderBreadcrumbs[index];
    if (!target) return;
    setLoadingFolders(true);
    setErrorMsg('');
    try {
      const folders = await loadFolderChildren(folderPickerFor, target.id);
      setDriveFolders(folders);
      setFolderBreadcrumbs((prev) => prev.slice(0, index + 1));
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Error loading folders');
    } finally {
      setLoadingFolders(false);
    }
  }

  async function setRootFolder(accId: string, folderId: string, folderName: string) {
    const existingAcc = accounts.find((a) => a.id === accId);
    const updatedExtra = {
      ...(existingAcc?.extra_config || {}),
      rootFolderName: folderName,
    };

    if (supabase && userId && userId !== 'local') {
      const updatePayload: Record<string, unknown> = { root_folder_id: folderId };
      if (existingAcc?.provider === 'mega') {
        updatePayload.extra_config = updatedExtra;
      }
      await supabase.from('drive_accounts').update(updatePayload).eq('id', accId);
    }

    if (existingAcc) {
      await saveLocalAccount({
        ...existingAcc,
        root_folder_id: folderId,
        extra_config: existingAcc.provider === 'mega' ? (updatedExtra as any) : existingAcc.extra_config,
      });
    }

    setFolderPickerFor(null);
    setFolderBreadcrumbs([]);
    setStatus(`Set MUSIC root folder to "${folderName}". Click Sync to refresh tracks.`);
    await loadAccounts();
  }

  async function confirmDisconnectDrive() {
    if (!confirmRemoveAcc) return;
    setBusy(true);
    try {
      if (supabase && userId && userId !== 'local') {
        await supabase.from('drive_accounts').delete().eq('id', confirmRemoveAcc.id);
        await supabase.from('tracks').delete().eq('drive_account_id', confirmRemoveAcc.id);
      }
      await deleteLocalAccount(confirmRemoveAcc.id);
      setStatus(`Disconnected ${confirmRemoveAcc.label}`);
      setConfirmRemoveAcc(null);
      await loadAccounts();
      onLocalLibraryChanged();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Failed to disconnect drive');
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncSingleDrive(acc: DriveAccount) {
    setBusy(true);
    setErrorMsg('');
    try {
      if (acc.provider === 'mega') {
        await syncMegaAccount(acc, setStatus);
      } else {
        await syncAllDrives(userId || 'local', [acc], setStatus);
      }
      await loadAccounts();
      onLocalLibraryChanged();
      setStatus(`Synced ${acc.label} successfully.`);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : `Failed to sync ${acc.label}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncAll() {
    setBusy(true);
    setErrorMsg('');
    try {
      for (const acc of accounts) {
        if (acc.provider === 'mega') {
          await syncMegaAccount(acc, setStatus);
        } else {
          await syncAllDrives(userId || 'local', [acc], setStatus);
        }
      }
      await loadAccounts();
      onLocalLibraryChanged();
      setStatus('All cloud drives synced successfully.');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Sync failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadFromSD() {
    setBusy(true);
    setErrorMsg('');
    try {
      const writableAccounts = accounts.filter(
        (a) => a.provider !== 'mega' || a.extra_config?.megaType === 'account'
      );
      if (writableAccounts.length === 0) {
        throw new Error('Link at least one Google Drive or writable MEGA account with available quota.');
      }
      await uploadLocalFolderToDrives(userId || 'local', writableAccounts, setStatus);
      await loadAccounts();
      onLocalLibraryChanged();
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

        {/* Cloud Provider Add Buttons */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const googleCount = accounts.filter((a) => a.provider !== 'mega').length;
              setNewGoogleLabel(`Drive ${googleCount + 1}`);
              setShowAddGoogleModal(true);
            }}
            disabled={busy}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-200 text-xs font-semibold disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
            Add Google Drive
          </button>

          <button
            type="button"
            onClick={() => {
              const megaCount = accounts.filter((a) => a.provider === 'mega').length;
              setMegaLabel(`MEGA ${megaCount + 1}`);
              setShowAddMegaModal(true);
            }}
            disabled={busy}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Cloud className="w-3.5 h-3.5" />
            Add MEGA.nz
          </button>
        </div>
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
                  Cloud Storage Pool (Google Drive + MEGA)
                </h1>
                <p className="text-sm text-zinc-400 mt-1">
                  Connect multiple Google Drives or MEGA accounts / shared folder links. MEGA accounts and folders work right now directly in your browser without requiring Google Cloud OAuth credentials.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowAddMegaModal(true)}
                  disabled={busy}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Cloud className="w-4 h-4" />
                  Connect MEGA.nz
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-rose-500 shrink-0" />
                  MEGA Support
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Add 20GB free MEGA accounts or paste public folder links. Files stream and decrypt client-side automatically.
                </p>
              </div>
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  Google Drive Pool
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Link multiple Google Drives through OAuth. Storage quotas merge into one pool with auto-overflow.
                </p>
              </div>
              <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  Unified Library
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Folder collections (ENGLISH, BANGLA, etc.) merge across all connected drives automatically.
                </p>
              </div>
            </div>
          </section>
        )}

        {/* Local Folder Indexer section */}
        <section className="rounded-xl bg-zinc-900/50 border border-zinc-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Local Folder Library</h2>
            <p className="text-xs text-zinc-400 mt-1 tabular-nums">
              {localTrackCount} local track{localTrackCount === 1 ? '' : 's'} indexed in browser storage. Subfolders merge automatically into collections.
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

        {/* Cloud Storage Pool Management */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-zinc-100">Connected Cloud Drives</h1>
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
                disabled={
                  busy ||
                  accounts.filter(
                    (a) => a.provider !== 'mega' || a.extra_config?.megaType === 'account'
                  ).length === 0
                }
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload SD Card Folder (Auto-Overflow)
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {accounts.map((acc) => {
              const isMega = acc.provider === 'mega';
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
                      <div
                        className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                          isMega
                            ? 'bg-rose-950/40 border-rose-900/60'
                            : 'bg-zinc-950 border-zinc-800'
                        }`}
                      >
                        {isMega ? (
                          <Cloud className="w-5 h-5 text-rose-400" />
                        ) : (
                          <HardDrive className="w-5 h-5 text-emerald-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="text-sm font-semibold text-zinc-100 truncate">
                            {acc.label}
                          </h2>
                          <span
                            className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded uppercase tracking-wide ${
                              isMega
                                ? 'bg-rose-950/60 border border-rose-900/50 text-rose-400'
                                : 'bg-emerald-950/60 border border-emerald-900/50 text-emerald-400'
                            }`}
                          >
                            {isMega ? 'MEGA.nz' : 'Google Drive'}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400 truncate mt-0.5">
                          {isMega
                            ? `${
                                acc.extra_config?.megaType === 'folder'
                                  ? 'Shared Folder Link'
                                  : acc.google_email.replace(/^mega:/, '')
                              } · Root ${
                                acc.extra_config?.rootFolderName ||
                                (acc.root_folder_id && !acc.root_folder_id.startsWith('http')
                                  ? acc.root_folder_id
                                  : 'Root')
                              }`
                            : `${acc.google_email} · Root ${acc.root_folder_id}`}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSyncSingleDrive(acc)}
                        disabled={busy}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                        Sync
                      </button>

                      <button
                        type="button"
                        onClick={() => openFolderSelector(acc)}
                        disabled={busy}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Pick Folder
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
                        className={`h-full transition-all ${
                          isMega ? 'bg-rose-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}

            {accounts.length === 0 && (
              <div className="text-center py-12 px-4 text-sm text-zinc-400 border border-dashed border-zinc-800 rounded-xl space-y-3">
                <p>No cloud drives connected yet.</p>
                <div className="flex items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddMegaModal(true)}
                    className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    Add MEGA.nz Drive / Link
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddGoogleModal(true)}
                    className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer"
                  >
                    Add Google Drive
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Add Google Drive Label Modal */}
      {showAddGoogleModal && (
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
              value={newGoogleLabel}
              onChange={(e) => setNewGoogleLabel(e.target.value)}
              placeholder="e.g. Drive 1, Archive FLAC"
              autoFocus
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
            />
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAddGoogleModal(false)}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={startGoogleDriveOAuth}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950 cursor-pointer"
              >
                Continue to Google
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add MEGA.nz Modal */}
      {showAddMegaModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleConnectMega}
            className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 w-full max-w-md space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-rose-950/60 border border-rose-900/60 flex items-center justify-center shrink-0">
                  <Cloud className="w-4 h-4 text-rose-400" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-zinc-100">Add MEGA.nz Storage</h3>
                  <p className="text-xs text-zinc-400">Connect account or paste shared folder link</p>
                </div>
              </div>
            </div>

            {/* Segmented control */}
            <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
              <button
                type="button"
                onClick={() => setMegaTab('account')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  megaTab === 'account'
                    ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                MEGA Account (20GB-50GB)
              </button>
              <button
                type="button"
                onClick={() => setMegaTab('folder')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  megaTab === 'folder'
                    ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Shared Folder Link
              </button>
            </div>

            {megaTab === 'account' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">MEGA Email</label>
                  <input
                    type="email"
                    required
                    value={megaEmail}
                    onChange={(e) => setMegaEmail(e.target.value)}
                    placeholder="user@example.com"
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-rose-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">MEGA Password</label>
                  <input
                    type="password"
                    required
                    value={megaPassword}
                    onChange={(e) => setMegaPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-rose-500"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">
                    MEGA Shared Folder URL
                  </label>
                  <div className="relative">
                    <LinkIcon className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="url"
                      required
                      value={megaFolderUrl}
                      onChange={(e) => setMegaFolderUrl(e.target.value)}
                      placeholder="https://mega.nz/folder/xxxx#yyyy"
                      className="w-full pl-9 pr-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-rose-500"
                    />
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    All audio files and collection subfolders inside this link will be automatically indexed.
                  </p>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Drive Label (Optional)</label>
              <input
                type="text"
                value={megaLabel}
                onChange={(e) => setMegaLabel(e.target.value)}
                placeholder="e.g. Mega 20GB, Rock Collection"
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddMegaModal(false)}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Connecting...' : 'Connect to Harmony'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Disconnect Confirmation Modal */}
      {confirmRemoveAcc && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 w-full max-w-sm space-y-4">
            <div>
              <h3 className="text-base font-semibold text-zinc-100">Disconnect Drive</h3>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                Remove <strong className="text-zinc-200">{confirmRemoveAcc.label}</strong> and clear its indexed tracks from Harmony? Remote files will remain intact in cloud storage.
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
            <p className="text-xs text-zinc-400 mb-3">
              Choose the folder containing ENGLISH, BANGLA, HINDI, etc. on{' '}
              <span className="text-zinc-200">{folderPickerFor.label}</span>.
            </p>

            {/* Breadcrumbs */}
            <div className="flex items-center flex-wrap gap-1 text-xs text-zinc-400 mb-3 pb-2 border-b border-zinc-800/80">
              {folderBreadcrumbs.map((crumb, idx) => (
                <div key={crumb.id} className="flex items-center gap-1">
                  {idx > 0 && <ChevronRight className="w-3 h-3 text-zinc-600" />}
                  <button
                    type="button"
                    onClick={() => navigateBreadcrumb(idx)}
                    disabled={loadingFolders}
                    className={`hover:text-zinc-100 transition-colors cursor-pointer ${
                      idx === folderBreadcrumbs.length - 1
                        ? 'text-zinc-100 font-medium'
                        : 'text-zinc-400'
                    }`}
                  >
                    {crumb.name}
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {folderBreadcrumbs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const current = folderBreadcrumbs[folderBreadcrumbs.length - 1];
                    setRootFolder(folderPickerFor.id, current.id, current.name);
                  }}
                  disabled={loadingFolders}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium cursor-pointer border transition-colors ${
                    folderPickerFor.provider === 'mega'
                      ? 'bg-rose-950/40 border-rose-900/50 text-rose-200 hover:bg-rose-950/60'
                      : 'bg-emerald-950/40 border-emerald-900/50 text-emerald-200 hover:bg-emerald-950/60'
                  }`}
                >
                  Use "{folderBreadcrumbs[folderBreadcrumbs.length - 1].name}" as Root
                </button>
              )}

              {loadingFolders ? (
                <div className="py-6 text-center text-xs text-zinc-400">
                  Loading folders...
                </div>
              ) : driveFolders.length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">
                  No subfolders inside this directory.
                </div>
              ) : (
                driveFolders.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center gap-1.5 rounded-lg bg-zinc-800/80 hover:bg-zinc-800 transition-colors pr-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => setRootFolder(folderPickerFor.id, f.id, f.name)}
                      className="flex-1 flex items-center gap-2 text-left px-3 py-2 text-sm text-zinc-200 cursor-pointer min-w-0"
                    >
                      <FolderOpen
                        className={`w-4 h-4 shrink-0 ${
                          folderPickerFor.provider === 'mega'
                            ? 'text-rose-400'
                            : 'text-emerald-400'
                        }`}
                      />
                      <span className="truncate">{f.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => browseIntoFolder(f)}
                      title={`Open ${f.name}`}
                      aria-label={`Browse inside ${f.name}`}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/70 transition-colors cursor-pointer shrink-0"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setFolderPickerFor(null);
                setFolderBreadcrumbs([]);
              }}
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
