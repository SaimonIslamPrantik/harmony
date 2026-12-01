import { ensureCryptoSubtle, safeRandomUUID } from './cryptoPolyfill';
import { Storage, File as MegaFile } from 'megajs';
import { supabase } from './supabase';
import { saveLocalTracks, getLocalAccounts, saveLocalAccount } from './localStore';
import { extractMetadataFromBlob, AUDIO_EXTS } from './driveSync';
import type { DriveAccount, Track } from '../types';

ensureCryptoSubtle();

// In-memory cache for active Storage and Folder instances
const activeStorages = new Map<string, Storage>();
const activeFolders = new Map<string, MegaFile>();
const trackBlobCache = new Map<string, Blob>();

export async function getOrRestoreStorage(account: DriveAccount): Promise<Storage> {
  ensureCryptoSubtle();
  const existing = activeStorages.get(account.id);
  if (existing) return existing;

  const sessionJson = account.extra_config?.sessionJson;
  if (!sessionJson) {
    throw new Error('No saved Mega session found for this account.');
  }

  // Restore session from JSON
  const storage = Storage.fromJSON(sessionJson as any);
  await storage.ready;
  activeStorages.set(account.id, storage);
  return storage;
}

export async function loginMegaAccount(
  email: string,
  pass: string,
  label?: string,
  userId?: string
): Promise<DriveAccount> {
  const storage = await new Storage({ email, password: pass }).ready;
  const accountInfo = await storage.getAccountInfo().catch(() => ({
    spaceUsed: 0,
    spaceTotal: 21474836480,
  }));

  const sessionJson = storage.toJSON();
  const id = safeRandomUUID();

  const account: DriveAccount = {
    id,
    user_id: userId || 'local',
    provider: 'mega',
    label: label?.trim() || `MEGA (${email.split('@')[0]})`,
    google_email: `mega:${email}`,
    root_folder_id: 'root',
    storage_used_bytes: Number(accountInfo.spaceUsed || 0),
    storage_limit_bytes: Number(accountInfo.spaceTotal || 21474836480),
    extra_config: {
      megaType: 'account',
      sessionJson,
      email,
    },
    created_at: new Date().toISOString(),
  };

  activeStorages.set(id, storage);

  // Persist account to Supabase or localStore
  if (supabase && userId && userId !== 'local') {
    await supabase.from('drive_accounts').upsert({
      id: account.id,
      user_id: account.user_id,
      label: account.label,
      google_email: account.google_email,
      root_folder_id: account.root_folder_id,
      storage_used_bytes: account.storage_used_bytes,
      storage_limit_bytes: account.storage_limit_bytes,
      provider: 'mega',
      extra_config: account.extra_config,
    });
  }
  await saveLocalAccount(account);

  return account;
}

export async function addMegaFolderLink(
  folderUrl: string,
  label?: string,
  userId?: string
): Promise<DriveAccount> {
  const trimmedUrl = folderUrl.trim();
  if (!trimmedUrl.includes('mega.nz') && !trimmedUrl.includes('mega.co.nz')) {
    throw new Error('Please enter a valid mega.nz folder link (e.g. https://mega.nz/folder/...)');
  }

  const folder = MegaFile.fromURL(trimmedUrl);
  await folder.loadAttributes();

  let totalBytes = 0;
  function sumFiles(f: MegaFile) {
    if (f.children) {
      for (const child of f.children) {
        if (!child.directory) totalBytes += Number(child.size || 0);
        else sumFiles(child);
      }
    }
  }
  sumFiles(folder);

  const id = safeRandomUUID();
  const account: DriveAccount = {
    id,
    user_id: userId || 'local',
    provider: 'mega',
    label: label?.trim() || `MEGA: ${folder.name || 'Shared Folder'}`,
    google_email: `mega:folder:${folder.downloadId || id.slice(0, 8)}`,
    root_folder_id: trimmedUrl,
    storage_used_bytes: totalBytes,
    storage_limit_bytes: totalBytes > 0 ? totalBytes : 21474836480,
    extra_config: {
      megaType: 'folder',
      folderUrl: trimmedUrl,
    },
    created_at: new Date().toISOString(),
  };

  activeFolders.set(id, folder);

  if (supabase && userId && userId !== 'local') {
    await supabase.from('drive_accounts').upsert({
      id: account.id,
      user_id: account.user_id,
      label: account.label,
      google_email: account.google_email,
      root_folder_id: account.root_folder_id,
      storage_used_bytes: account.storage_used_bytes,
      storage_limit_bytes: account.storage_limit_bytes,
      provider: 'mega',
      extra_config: account.extra_config,
    });
  }
  await saveLocalAccount(account);

  return account;
}

async function extractMegaFileMetadata(file: MegaFile) {
  const fallbackTitle = (file.name || 'Untitled').replace(/\.[^/.]+$/, '');
  try {
    const chunk = await file.downloadBuffer({ start: 0, end: 196607 });
    if (chunk && chunk.length > 0) {
      const blob = new Blob([new Uint8Array(chunk)]);
      return await extractMetadataFromBlob(blob, file.name || 'track.mp3');
    }
  } catch {
    // If range request fails, proceed with fallback title
  }
  return {
    title: fallbackTitle,
    artist: 'Unknown Artist',
    album: 'Unknown Album',
    duration_sec: 0,
    cover_data_url: null,
  };
}

export async function syncMegaAccount(
  account: DriveAccount,
  onProgress?: (msg: string) => void
): Promise<Track[]> {
  onProgress?.(`Scanning ${account.label}...`);
  const tracks: Track[] = [];

  if (account.extra_config?.megaType === 'folder') {
    const url = account.root_folder_id || account.extra_config.folderUrl;
    if (!url) throw new Error('Missing Mega folder link');

    let folder = activeFolders.get(account.id);
    if (!folder) {
      folder = MegaFile.fromURL(url);
      await folder.loadAttributes();
      activeFolders.set(account.id, folder);
    } else {
      await folder.loadAttributes();
    }

    const folderName = (folder.name || 'MEGA').trim().toUpperCase();

    // Traverse directory structure
    const audioItems: Array<{ file: MegaFile; collection: string; subpath: string }> = [];

    function walkMegaFolder(node: MegaFile, currentCollection: string, currentSubpath = '') {
      if (!node.children) return;
      for (const child of node.children) {
        const childName = child.name || '';
        if (child.directory) {
          const nextCol = currentCollection === folderName ? childName.trim().toUpperCase() : currentCollection;
          const nextSub = currentSubpath ? `${currentSubpath}/${childName}` : childName;
          walkMegaFolder(child, nextCol, nextSub);
        } else if (AUDIO_EXTS.test(childName)) {
          audioItems.push({
            file: child,
            collection: currentCollection,
            subpath: currentSubpath,
          });
        }
      }
    }

    walkMegaFolder(folder, folderName, '');

    for (let i = 0; i < audioItems.length; i++) {
      const item = audioItems[i];
      onProgress?.(`${account.label}: indexing ${i + 1}/${audioItems.length} (${item.file.name})`);
      const meta = await extractMegaFileMetadata(item.file);
      const fileId = item.file.nodeId || item.file.downloadId || `${item.collection}-${item.file.name}`;
      const trackId = `mega-${account.id}-${fileId}`;

      tracks.push({
        id: trackId,
        user_id: account.user_id,
        drive_account_id: account.id,
        drive_file_id: fileId,
        provider: 'mega',
        collection: item.collection,
        subpath: item.subpath,
        file_name: item.file.name || 'track.mp3',
        mime_type: 'audio/mpeg',
        size_bytes: Number(item.file.size || 0),
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        duration_sec: meta.duration_sec,
        cover_data_url: meta.cover_data_url,
        source: 'mega',
      });
    }
  } else {
    // Mega Account Login
    const storage = await getOrRestoreStorage(account);
    const info = await storage.getAccountInfo().catch(() => null);
    if (info) {
      account.storage_used_bytes = Number(info.spaceUsed || 0);
      account.storage_limit_bytes = Number(info.spaceTotal || 21474836480);
      if (supabase && account.user_id !== 'local') {
        await supabase
          .from('drive_accounts')
          .update({
            storage_used_bytes: account.storage_used_bytes,
            storage_limit_bytes: account.storage_limit_bytes,
          })
          .eq('id', account.id);
      }
      await saveLocalAccount(account);
    }

    const audioItems: Array<{ file: any; collection: string; subpath: string }> = [];

    function walkStorage(node: any, colName: string, subpath = '') {
      if (!node.children) return;
      for (const child of node.children) {
        if (child.directory) {
          const nextCol = colName === 'ROOT' ? child.name.trim().toUpperCase() : colName;
          const nextSub = subpath ? `${subpath}/${child.name}` : child.name;
          walkStorage(child, nextCol, nextSub);
        } else if (AUDIO_EXTS.test(child.name || '')) {
          audioItems.push({
            file: child,
            collection: colName === 'ROOT' ? 'MEGA' : colName,
            subpath,
          });
        }
      }
    }

    walkStorage(storage.root, 'ROOT', '');

    for (let i = 0; i < audioItems.length; i++) {
      const item = audioItems[i];
      onProgress?.(`${account.label}: indexing ${i + 1}/${audioItems.length} (${item.file.name})`);
      const meta = await extractMegaFileMetadata(item.file);
      const fileId = item.file.nodeId || item.file.downloadId || item.file.name;
      const trackId = `mega-${account.id}-${fileId}`;

      tracks.push({
        id: trackId,
        user_id: account.user_id,
        drive_account_id: account.id,
        drive_file_id: fileId,
        provider: 'mega',
        collection: item.collection,
        subpath: item.subpath,
        file_name: item.file.name || 'track.mp3',
        mime_type: 'audio/mpeg',
        size_bytes: Number(item.file.size || 0),
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        duration_sec: meta.duration_sec,
        cover_data_url: meta.cover_data_url,
        source: 'mega',
      });
    }
  }

  // Upsert to Supabase if available
  if (supabase && account.user_id !== 'local') {
    for (const t of tracks) {
      await supabase.from('tracks').upsert(
        {
          id: t.id,
          user_id: t.user_id,
          drive_account_id: t.drive_account_id,
          drive_file_id: t.drive_file_id,
          provider: 'mega',
          collection: t.collection,
          subpath: t.subpath,
          file_name: t.file_name,
          mime_type: t.mime_type,
          size_bytes: t.size_bytes,
          title: t.title,
          artist: t.artist,
          album: t.album,
          duration_sec: t.duration_sec,
          cover_data_url: t.cover_data_url,
        },
        { onConflict: 'drive_account_id,drive_file_id' }
      );
    }
  }

  // Always save tracks locally in browser store
  await saveLocalTracks(tracks);
  onProgress?.(`Finished syncing ${tracks.length} track${tracks.length === 1 ? '' : 's'} from ${account.label}`);
  return tracks;
}

export async function getMegaTrackBlob(
  track: Track,
  onStatus?: (msg: string | null) => void
): Promise<Blob> {
  const cached = trackBlobCache.get(track.id);
  if (cached) return cached;

  onStatus?.(`Downloading ${track.title || track.file_name} from MEGA...`);

  // Find account info
  let account: DriveAccount | null = null;
  if (supabase && track.user_id !== 'local') {
    const { data } = await supabase.from('drive_accounts').select('*').eq('id', track.drive_account_id).maybeSingle();
    if (data) account = data as DriveAccount;
  }
  if (!account) {
    const localAccs = await getLocalAccounts();
    account = localAccs.find((a) => a.id === track.drive_account_id) || null;
  }

  if (!account) {
    throw new Error('Mega account not found for this track.');
  }

  let fileObj: any = null;

  if (account.extra_config?.megaType === 'folder') {
    const folderUrl = account.root_folder_id || account.extra_config.folderUrl;
    let folder = activeFolders.get(account.id);
    if (!folder) {
      folder = MegaFile.fromURL(folderUrl!);
      await folder.loadAttributes();
      activeFolders.set(account.id, folder);
    }

    function findInFolder(node: MegaFile): MegaFile | null {
      if (!node.children) return null;
      for (const child of node.children) {
        if (!child.directory) {
          const fid = child.nodeId || child.downloadId || `${track.collection}-${child.name}`;
          if (fid === track.drive_file_id || child.name === track.file_name) {
            return child;
          }
        } else {
          const res = findInFolder(child);
          if (res) return res;
        }
      }
      return null;
    }

    fileObj = findInFolder(folder);
  } else {
    const storage = await getOrRestoreStorage(account);
    fileObj = storage.files[track.drive_file_id];
    if (!fileObj) {
      fileObj = storage.find((f: any) => f.name === track.file_name || f.nodeId === track.drive_file_id);
    }
  }

  if (!fileObj) {
    throw new Error(`File ${track.file_name} could not be located in MEGA.`);
  }

  const buffer = await fileObj.downloadBuffer();
  const blob = new Blob([new Uint8Array(buffer)], { type: track.mime_type || 'audio/mpeg' });

  trackBlobCache.set(track.id, blob);
  onStatus?.(null);
  return blob;
}

export async function uploadTrackToMega(
  account: DriveAccount,
  collectionName: string,
  file: File,
  onProgress?: (msg: string) => void
): Promise<void> {
  if (account.extra_config?.megaType === 'folder') {
    throw new Error('Cannot upload to a shared folder link. Use a MEGA account.');
  }

  const storage = await getOrRestoreStorage(account);
  const targetCol = collectionName.trim().toUpperCase() || 'MUSIC';

  let targetFolder = (storage.root.children || []).find(
    (c: any) => c.directory && (c.name || '').trim().toUpperCase() === targetCol
  );

  if (!targetFolder) {
    targetFolder = await storage.root.mkdir(targetCol);
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = new Uint8Array(arrayBuffer);

  onProgress?.(`Uploading ${file.name} to MEGA [${account.label}/${targetCol}]...`);

  await new Promise<void>((resolve, reject) => {
    try {
      const stream = targetFolder.upload(
        {
          name: file.name,
          size: file.size,
        },
        buffer as any,
        (err: any) => {
          if (err) reject(err);
          else resolve();
        }
      );
      if (stream && typeof stream.on === 'function') {
        stream.on('error', (err: any) => reject(err));
      }
    } catch (e) {
      reject(e);
    }
  });
}
