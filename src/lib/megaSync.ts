import { ensureCryptoSubtle, safeRandomUUID } from './cryptoPolyfill';
import { Storage, File as MegaFile } from 'megajs';
import { supabase } from './supabase';
import {
  replaceLocalTracksForAccount,
  getLocalAccounts,
  getLocalTracks,
  saveLocalAccount,
} from './localStore';
import {
  extractMetadataFromBlob,
  compressImageBlobToDataUrl,
  inferAudioMimeType,
  AUDIO_EXTS,
  COVER_IMAGE_RE,
  ANY_IMAGE_EXT,
} from './driveSync';
import type { DriveAccount, Track } from '../types';

ensureCryptoSubtle();

// In-memory cache for active Storage and Folder instances
const activeStorages = new Map<string, Storage>();
const activeFolders = new Map<string, MegaFile>();
const trackBlobCache = new Map<string, Blob>();

export async function getOrRestoreStorage(account: DriveAccount): Promise<Storage> {
  ensureCryptoSubtle();
  const existing = activeStorages.get(account.id);
  if (existing && existing.root) {
    (existing as any).status = 'ready';
    return existing;
  }

  const sessionJson = account.extra_config?.sessionJson;
  if (!sessionJson) {
    throw new Error('No saved Mega session found for this account.');
  }

  try {
    // Restore session from cloned JSON so megajs never mutates stored config
    const clonedSession = JSON.parse(JSON.stringify(sessionJson));
    const storage = Storage.fromJSON(clonedSession);
    await storage.ready;

    // Storage.fromJSON sets autoload: false, so storage.root is undefined until reload() runs
    if (!storage.root) {
      await storage.reload(true);
    }

    if (!storage.root && Array.isArray((storage as any).mounts) && (storage as any).mounts.length > 0) {
      storage.root = (storage as any).mounts[0];
    }

    if (!storage.root) {
      throw new Error('MEGA directory tree is empty or unavailable. Please reconnect your account.');
    }

    (storage as any).status = 'ready';
    activeStorages.set(account.id, storage);
    return storage;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('ESID') || msg.includes('-15')) {
      throw new Error('MEGA session expired. Please disconnect and re-connect your MEGA account.');
    }
    throw err;
  }
}

async function loadSharedMegaFolder(
  accountId: string,
  url: string,
  forceReload = false
): Promise<MegaFile> {
  if (!forceReload) {
    const cached = activeFolders.get(accountId);
    if (cached && Array.isArray(cached.children)) {
      return cached;
    }
  }
  const folder = MegaFile.fromURL(url);
  const loaded = await folder.loadAttributes();
  const resolved = (loaded as MegaFile) || folder;
  activeFolders.set(accountId, resolved);
  return resolved;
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
  const loaded = await folder.loadAttributes();
  const resolvedFolder = (loaded as MegaFile) || folder;

  let totalBytes = 0;
  function sumFiles(f?: MegaFile | null) {
    if (!f?.children) return;
    for (const child of f.children) {
      if (!child.directory) totalBytes += Number(child.size || 0);
      else sumFiles(child);
    }
  }
  sumFiles(resolvedFolder);

  const id = safeRandomUUID();
  const account: DriveAccount = {
    id,
    user_id: userId || 'local',
    provider: 'mega',
    label: label?.trim() || `MEGA: ${folder.name || 'Shared Folder'}`,
    google_email: `mega:folder:${folder.downloadId || id.slice(0, 8)}`,
    root_folder_id: 'root',
    storage_used_bytes: totalBytes,
    storage_limit_bytes: totalBytes > 0 ? totalBytes : 21474836480,
    extra_config: {
      megaType: 'folder',
      folderUrl: trimmedUrl,
      rootFolderName: folder.name || 'Shared Folder Root',
    },
    created_at: new Date().toISOString(),
  };

  activeFolders.set(id, resolvedFolder);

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
  const fileName = file.name || 'track.mp3';
  const fallbackTitle = fileName.replace(/\.[^/.]+$/, '');
  const empty = {
    title: fallbackTitle,
    artist: 'Unknown Artist',
    album: 'Unknown Album',
    duration_sec: 0,
    cover_data_url: null as string | null,
  };

  try {
    const fileSize = Number(file.size || 0);
    const mime = inferAudioMimeType(fileName);
    const isMp4Family = /\.(m4a|mp4|aac)$/i.test(fileName);

    const clampEnd = (targetBytes: number) =>
      fileSize > 0 ? Math.min(targetBytes - 1, Math.max(0, fileSize - 1)) : targetBytes - 1;

    // 1. Initial 512KB range covers most ID3/FLAC/Vorbis tags + album art
    const firstEnd = clampEnd(524288);
    const chunk = await file.downloadBuffer({ start: 0, end: firstEnd });
    if (!chunk || chunk.length === 0) return empty;

    let meta = await extractMetadataFromBlob(
      new Blob([new Uint8Array(chunk)], { type: mime }),
      fileName
    );

    // 2. If artwork is missing (large embedded cover >512KB or trailing M4A moov atom), try larger slice
    if (!meta.cover_data_url && (fileSize === 0 || fileSize > 524288)) {
      if (isMp4Family && fileSize > 0 && fileSize <= 12 * 1024 * 1024) {
        const fullBuf = await file.downloadBuffer({});
        if (fullBuf && fullBuf.length > 0) {
          const deeper = await extractMetadataFromBlob(
            new Blob([new Uint8Array(fullBuf)], { type: mime }),
            fileName
          );
          meta = {
            ...deeper,
            title: deeper.title || meta.title,
            cover_data_url: deeper.cover_data_url || meta.cover_data_url,
          };
        }
      } else {
        const secondEnd = clampEnd(1572864);
        if (secondEnd > firstEnd) {
          const largeChunk = await file.downloadBuffer({ start: 0, end: secondEnd });
          if (largeChunk && largeChunk.length > 0) {
            const deeper = await extractMetadataFromBlob(
              new Blob([new Uint8Array(largeChunk)], { type: mime }),
              fileName
            );
            meta = {
              ...deeper,
              title: deeper.title || meta.title,
              cover_data_url: deeper.cover_data_url || meta.cover_data_url,
            };
          }
        }
      }
    }

    return meta;
  } catch {
    return empty;
  }
}

function findMegaFolderNode(rootNode: any, targetId?: string, folderUrl?: string): any {
  if (!rootNode) return null;
  if (!targetId || targetId === 'root' || (folderUrl && targetId === folderUrl)) {
    return rootNode;
  }
  function search(node: any): any {
    if (!node?.children) return null;
    for (const child of node.children) {
      if (child.directory) {
        const cid = child.nodeId || child.downloadId || child.name;
        if (cid === targetId) return child;
        const found = search(child);
        if (found) return found;
      }
    }
    return null;
  }
  return search(rootNode) || rootNode;
}

export async function listMegaFolders(
  account: DriveAccount,
  parentId = 'root'
): Promise<Array<{ id: string; name: string }>> {
  ensureCryptoSubtle();
  let rootNode: any = null;
  const folderUrl = account.extra_config?.folderUrl;

  if (account.extra_config?.megaType === 'folder') {
    const url = folderUrl || account.root_folder_id;
    if (!url || !url.includes('mega.')) {
      throw new Error('Missing MEGA shared folder link');
    }
    rootNode = await loadSharedMegaFolder(account.id, url, false);
  } else {
    const storage = await getOrRestoreStorage(account);
    rootNode = storage.root;
  }

  const targetNode = findMegaFolderNode(rootNode, parentId, folderUrl);
  const dirs = (targetNode?.children || [])
    .filter((c: any) => c.directory)
    .map((c: any) => ({
      id: c.nodeId || c.downloadId || c.name,
      name: c.name || 'Unnamed Folder',
    }))
    .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));

  return dirs;
}

function scoreMegaCoverName(name: string): number {
  if (/^(cover|folder)\.(jpe?g|png|webp)$/i.test(name)) return 3;
  if (COVER_IMAGE_RE.test(name)) return 2;
  if (ANY_IMAGE_EXT.test(name)) return 1;
  return 0;
}

export async function syncMegaAccount(
  account: DriveAccount,
  onProgress?: (msg: string) => void
): Promise<Track[]> {
  ensureCryptoSubtle();
  onProgress?.(`Scanning ${account.label}...`);
  const tracks: Track[] = [];
  const folderCoverFiles = new Map<string, MegaFile>();
  const folderCoverDataCache = new Map<string, string | null>();

  // Preserve previously extracted covers if a quick sync can't re-read a very large cover
  const existingLocal = await getLocalTracks();
  const prevCoverByFileId = new Map<string, string>();
  for (const t of existingLocal) {
    if (t.drive_account_id === account.id && t.cover_data_url) {
      prevCoverByFileId.set(t.drive_file_id, t.cover_data_url);
    }
  }

  async function getMegaFolderCover(collection: string, subpath: string): Promise<string | null> {
    const key = `${collection}::${subpath}`;
    if (folderCoverDataCache.has(key)) return folderCoverDataCache.get(key) ?? null;
    const imgFile =
      folderCoverFiles.get(key) || (subpath ? folderCoverFiles.get(`${collection}::`) : undefined);
    if (!imgFile) {
      folderCoverDataCache.set(key, null);
      return null;
    }
    try {
      const buf = await imgFile.downloadBuffer({});
      const dataUrl = await compressImageBlobToDataUrl(new Blob([new Uint8Array(buf)]));
      folderCoverDataCache.set(key, dataUrl);
      return dataUrl;
    } catch {
      folderCoverDataCache.set(key, null);
      return null;
    }
  }

  if (account.extra_config?.megaType === 'folder') {
    const url = account.extra_config?.folderUrl || account.root_folder_id;
    if (!url || !url.includes('mega.')) throw new Error('Missing Mega folder link');

    const folder = await loadSharedMegaFolder(account.id, url, true);
    const targetRoot: MegaFile = findMegaFolderNode(folder, account.root_folder_id, url) || folder;
    const rootCollectionLabel = (targetRoot?.name || folder?.name || 'MEGA').trim().toUpperCase();

    // Traverse directory structure from picked root
    const audioItems: Array<{ file: MegaFile; collection: string; subpath: string }> = [];

    function walkMegaFolder(node: MegaFile | null | undefined, currentCollection: string, currentSubpath = '') {
      if (!node?.children) return;
      for (const child of node.children) {
        const childName = child.name || '';
        if (child.directory) {
          const nextCol =
            currentCollection === rootCollectionLabel
              ? childName.trim().toUpperCase()
              : currentCollection;
          const nextSub = currentSubpath ? `${currentSubpath}/${childName}` : childName;
          walkMegaFolder(child, nextCol, nextSub);
        } else if (AUDIO_EXTS.test(childName)) {
          audioItems.push({
            file: child,
            collection: currentCollection,
            subpath: currentSubpath,
          });
        } else if (ANY_IMAGE_EXT.test(childName)) {
          const folderKey = `${currentCollection}::${currentSubpath}`;
          const existingImg = folderCoverFiles.get(folderKey);
          if (!existingImg || scoreMegaCoverName(childName) > scoreMegaCoverName(existingImg.name || '')) {
            folderCoverFiles.set(folderKey, child);
          }
        }
      }
    }

    walkMegaFolder(targetRoot, rootCollectionLabel, '');

    for (let i = 0; i < audioItems.length; i++) {
      const item = audioItems[i];
      const fileName = item.file.name || 'track.mp3';
      onProgress?.(`${account.label}: indexing ${i + 1}/${audioItems.length} (${fileName})`);
      const meta = await extractMegaFileMetadata(item.file);
      const fileId = item.file.nodeId || item.file.downloadId || `${item.collection}-${fileName}`;
      const trackId = `mega-${account.id}-${fileId}`;

      if (!meta.cover_data_url) {
        meta.cover_data_url =
          (await getMegaFolderCover(item.collection, item.subpath)) ||
          prevCoverByFileId.get(fileId) ||
          null;
      }

      tracks.push({
        id: trackId,
        user_id: account.user_id,
        drive_account_id: account.id,
        drive_file_id: fileId,
        provider: 'mega',
        collection: item.collection,
        subpath: item.subpath,
        file_name: fileName,
        mime_type: inferAudioMimeType(fileName),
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

    const targetRoot = findMegaFolderNode(storage.root, account.root_folder_id) || storage.root;
    if (!targetRoot) {
      throw new Error('Could not locate root directory in MEGA storage.');
    }
    const defaultCollection =
      targetRoot !== storage.root && targetRoot.name
        ? targetRoot.name.trim().toUpperCase()
        : 'MEGA';

    const audioItems: Array<{ file: any; collection: string; subpath: string }> = [];

    function walkStorage(node: any, colName: string, subpath = '') {
      if (!node?.children) return;
      for (const child of node.children) {
        const childName = child.name || '';
        if (child.directory) {
          const nextCol = colName === 'ROOT' ? childName.trim().toUpperCase() : colName;
          const nextSub = subpath ? `${subpath}/${childName}` : childName;
          walkStorage(child, nextCol, nextSub);
        } else if (AUDIO_EXTS.test(childName)) {
          audioItems.push({
            file: child,
            collection: colName === 'ROOT' ? defaultCollection : colName,
            subpath,
          });
        } else if (ANY_IMAGE_EXT.test(childName)) {
          const actualCol = colName === 'ROOT' ? defaultCollection : colName;
          const folderKey = `${actualCol}::${subpath}`;
          const existingImg = folderCoverFiles.get(folderKey);
          if (!existingImg || scoreMegaCoverName(childName) > scoreMegaCoverName(existingImg.name || '')) {
            folderCoverFiles.set(folderKey, child);
          }
        }
      }
    }

    walkStorage(targetRoot, 'ROOT', '');

    for (let i = 0; i < audioItems.length; i++) {
      const item = audioItems[i];
      const fileName = item.file.name || 'track.mp3';
      onProgress?.(`${account.label}: indexing ${i + 1}/${audioItems.length} (${fileName})`);
      const meta = await extractMegaFileMetadata(item.file);
      const fileId = item.file.nodeId || item.file.downloadId || fileName;
      const trackId = `mega-${account.id}-${fileId}`;

      if (!meta.cover_data_url) {
        meta.cover_data_url =
          (await getMegaFolderCover(item.collection, item.subpath)) ||
          prevCoverByFileId.get(fileId) ||
          null;
      }

      tracks.push({
        id: trackId,
        user_id: account.user_id,
        drive_account_id: account.id,
        drive_file_id: fileId,
        provider: 'mega',
        collection: item.collection,
        subpath: item.subpath,
        file_name: fileName,
        mime_type: inferAudioMimeType(fileName),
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

  // Sync tracks cleanly to Supabase if available (remove tracks outside picked folder)
  if (supabase && account.user_id !== 'local') {
    const { data: existingRows } = await supabase
      .from('tracks')
      .select('id, drive_file_id')
      .eq('drive_account_id', account.id);
    const newIds = new Set(tracks.map((t) => t.drive_file_id));
    const toDelete = (existingRows || [])
      .filter((r: { drive_file_id: string }) => !newIds.has(r.drive_file_id))
      .map((r: { id: string }) => r.id);
    if (toDelete.length > 0) {
      await supabase.from('tracks').delete().in('id', toDelete);
    }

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

  // Always replace tracks for this account in local browser store
  await replaceLocalTracksForAccount(account.id, tracks);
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
    const folderUrl = account.extra_config?.folderUrl || account.root_folder_id;
    const folder = await loadSharedMegaFolder(account.id, folderUrl!, false);

    function findInFolder(node: MegaFile | null | undefined): MegaFile | null {
      if (!node?.children) return null;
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
  const baseFolder = findMegaFolderNode(storage.root, account.root_folder_id) || storage.root;
  if (!baseFolder) {
    throw new Error('Could not locate destination folder in MEGA.');
  }

  let targetFolder = (baseFolder.children || []).find(
    (c: any) => c.directory && (c.name || '').trim().toUpperCase() === targetCol
  );

  if (!targetFolder) {
    targetFolder = await baseFolder.mkdir(targetCol);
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
