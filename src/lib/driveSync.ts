import { parseBlob } from 'music-metadata';
import { supabase, fetchDriveTokens } from './supabase';
import { saveLocalTracks } from './localStore';
import type { DriveAccount, Track } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
export const AUDIO_EXTS = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|wv|aiff|dsf|ac3|mka|webm)$/i;
export const COVER_IMAGE_RE = /^(cover|folder|front|album|albumart|artwork|thumb|art)\.(jpe?g|png|webp|gif|bmp)$/i;
export const ANY_IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;

export function inferAudioMimeType(fileName: string, explicitMime?: string | null): string {
  if (explicitMime && explicitMime.startsWith('audio/')) return explicitMime;
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'mp3':
      return 'audio/mpeg';
    case 'flac':
      return 'audio/flac';
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    case 'ogg':
      return 'audio/ogg';
    case 'opus':
      return 'audio/opus';
    case 'wav':
      return 'audio/wav';
    case 'webm':
      return 'audio/webm';
    default:
      return explicitMime || 'audio/mpeg';
  }
}

function sniffImageMime(bytes: Uint8Array, declaredFormat?: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  if (declaredFormat) {
    const f = declaredFormat.trim().toLowerCase();
    if (f === 'jpg' || f === 'jpeg' || f === 'image/jpg') return 'image/jpeg';
    if (f === 'png') return 'image/png';
    if (f.startsWith('image/')) return f;
  }
  return 'image/jpeg';
}

function drawCoverSquare(
  source: ImageBitmap | HTMLImageElement,
  srcW: number,
  srcH: number
): string | null {
  const size = 240;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Center-crop to square so rectangular artwork isn't distorted
  const side = Math.min(srcW, srcH);
  const sx = Math.max(0, Math.floor((srcW - side) / 2));
  const sy = Math.max(0, Math.floor((srcH - side) / 2));
  ctx.drawImage(source, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.78);
}

async function decodeImageElement(blob: Blob): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          resolve(drawCoverSquare(img, img.naturalWidth || 240, img.naturalHeight || 240));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressImageBlobToDataUrl(blob: Blob): Promise<string | null> {
  if (!blob || blob.size === 0) return null;
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      try {
        const result = drawCoverSquare(bmp, bmp.width, bmp.height);
        if (result) return result;
      } finally {
        bmp.close();
      }
    }
  } catch {
    // Fall through to HTMLImageElement decoder
  }
  return decodeImageElement(blob);
}

interface DriveFileItem {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime?: string;
}

async function listFolderPage(
  folderId: string,
  token: string,
  pageToken: string | null = null
): Promise<{ files?: DriveFileItem[]; nextPageToken?: string }> {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const url =
    `${DRIVE_API}?q=${q}` +
    `&fields=nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime)` +
    `&pageSize=1000${pageToken ? `&pageToken=${pageToken}` : ''}`;

  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Drive list failed (${res.status})`);
  return res.json();
}

export async function listDriveTopFolders(
  driveAccountId: string,
  parentId = 'root'
): Promise<Array<{ id: string; name: string }>> {
  const tokens = await fetchDriveTokens(driveAccountId);
  const token = tokens[driveAccountId];
  if (!token) throw new Error('Drive token unavailable');

  const q = encodeURIComponent(
    `'${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const res = await fetch(`${DRIVE_API}?q=${q}&fields=files(id,name)&pageSize=100`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Could not list folders (${res.status})`);
  const data = await res.json();
  return data.files || [];
}

export async function compressPictureToDataUrl(
  picture?: { data: Uint8Array; format?: string }
): Promise<string | null> {
  if (!picture?.data || picture.data.length < 16) return null;
  if (picture.format?.trim() === '-->') return null;
  const rawBytes = new Uint8Array(picture.data);
  const mime = sniffImageMime(rawBytes, picture.format);
  const blob = new Blob([rawBytes.buffer], { type: mime });
  return compressImageBlobToDataUrl(blob);
}

export async function extractMetadataFromBlob(
  blob: Blob,
  fileName: string
): Promise<{
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
  cover_data_url: string | null;
}> {
  const fallbackTitle = fileName.replace(/\.[^/.]+$/, '');
  try {
    const typedBlob =
      blob.type && blob.type.startsWith('audio/')
        ? blob
        : new Blob([blob], { type: inferAudioMimeType(fileName, blob.type) });
    const meta = await parseBlob(typedBlob, { skipPostHeaders: true });

    let cover_data_url: string | null = null;
    for (const pic of meta.common?.picture || []) {
      cover_data_url = await compressPictureToDataUrl(pic);
      if (cover_data_url) break;
    }

    return {
      title: meta.common?.title?.trim() || fallbackTitle,
      artist: meta.common?.artist?.trim() || 'Unknown Artist',
      album: meta.common?.album?.trim() || 'Unknown Album',
      duration_sec: meta.format?.duration || 0,
      cover_data_url,
    };
  } catch {
    return {
      title: fallbackTitle,
      artist: 'Unknown Artist',
      album: 'Unknown Album',
      duration_sec: 0,
      cover_data_url: null,
    };
  }
}

async function extractPartialMetadata(file: DriveFileItem, token: string) {
  const fallbackTitle = file.name.replace(/\.[^/.]+$/, '');
  const empty = {
    title: fallbackTitle,
    artist: 'Unknown Artist',
    album: 'Unknown Album',
    duration_sec: 0,
    cover_data_url: null as string | null,
  };

  try {
    const fileSize = Number(file.size || 0);
    const isMp4Family = /\.(m4a|mp4|aac)$/i.test(file.name);

    const fetchSlice = async (rangeHeader?: string) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (rangeHeader) headers.Range = rangeHeader;
      const res = await fetch(`${DRIVE_API}/${file.id}?alt=media`, { headers });
      if (!res.ok) return null;
      return res.blob();
    };

    // 1. Initial 512KB range covers most ID3/FLAC/Vorbis tags + album art
    const initialBlob = await fetchSlice('bytes=0-524287');
    if (!initialBlob) return empty;
    let meta = await extractMetadataFromBlob(initialBlob, file.name);

    // 2. If artwork is missing (e.g. >512KB embedded cover or trailing M4A moov atom), try larger slice
    if (!meta.cover_data_url && (fileSize === 0 || fileSize > 524288)) {
      if (isMp4Family && fileSize > 0 && fileSize <= 12 * 1024 * 1024) {
        const fullBlob = await fetchSlice();
        if (fullBlob) {
          const deeper = await extractMetadataFromBlob(fullBlob, file.name);
          meta = {
            ...deeper,
            title: deeper.title || meta.title,
            cover_data_url: deeper.cover_data_url || meta.cover_data_url,
          };
        }
      } else {
        const largerBlob = await fetchSlice('bytes=0-1572863');
        if (largerBlob) {
          const deeper = await extractMetadataFromBlob(largerBlob, file.name);
          meta = {
            ...deeper,
            title: deeper.title || meta.title,
            cover_data_url: deeper.cover_data_url || meta.cover_data_url,
          };
        }
      }
    }

    return meta;
  } catch {
    return empty;
  }
}

function scoreCoverCandidate(name: string): number {
  if (/^(cover|folder)\.(jpe?g|png|webp)$/i.test(name)) return 3;
  if (COVER_IMAGE_RE.test(name)) return 2;
  if (ANY_IMAGE_EXT.test(name)) return 1;
  return 0;
}

async function walkCollection(
  folderId: string,
  token: string,
  collection: string,
  subpath = '',
  coverFiles: Map<string, DriveFileItem> = new Map()
): Promise<Array<DriveFileItem & { collection: string; subpath: string }>> {
  const found: Array<DriveFileItem & { collection: string; subpath: string }> = [];
  let pageToken: string | null = null;
  const folderKey = `${collection}::${subpath}`;

  do {
    const data = await listFolderPage(folderId, token, pageToken);
    for (const item of data.files || []) {
      if (item.mimeType === 'application/vnd.google-apps.folder') {
        const nextSub = subpath ? `${subpath}/${item.name}` : item.name;
        found.push(...(await walkCollection(item.id, token, collection, nextSub, coverFiles)));
      } else if (AUDIO_EXTS.test(item.name) || item.mimeType?.startsWith('audio/')) {
        found.push({ ...item, collection, subpath });
      } else if (ANY_IMAGE_EXT.test(item.name)) {
        const existing = coverFiles.get(folderKey);
        if (!existing || scoreCoverCandidate(item.name) > scoreCoverCandidate(existing.name)) {
          coverFiles.set(folderKey, item);
        }
      }
    }
    pageToken = data.nextPageToken || null;
  } while (pageToken);
  return found;
}

export async function syncAllDrives(
  userId: string,
  accounts: DriveAccount[],
  onProgress?: (msg: string) => void
): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const tokens = await fetchDriveTokens();

  for (const acc of accounts) {
    const token = tokens[acc.id];
    if (!token) continue;
    onProgress?.(`Scanning ${acc.label}...`);

    const aboutRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=storageQuota(limit,usage)',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (aboutRes.ok) {
      const about = await aboutRes.json();
      await supabase
        .from('drive_accounts')
        .update({
          storage_used_bytes: Number(about?.storageQuota?.usage || 0),
          storage_limit_bytes: Number(about?.storageQuota?.limit || 16106127360),
        })
        .eq('id', acc.id);
    }

    const topFolders = await listDriveTopFolders(acc.id, acc.root_folder_id || 'root');
    const remoteFiles: Array<DriveFileItem & { collection: string; subpath: string }> = [];
    const coverFiles = new Map<string, DriveFileItem>();

    for (const folder of topFolders) {
      const colName = folder.name.trim().toUpperCase();
      onProgress?.(`${acc.label}: scanning ${colName}...`);
      const files = await walkCollection(folder.id, token, colName, '', coverFiles);
      remoteFiles.push(...files);
    }

    const { data: existingRows } = await supabase
      .from('tracks')
      .select('id, drive_file_id, modified_time, cover_data_url')
      .eq('drive_account_id', acc.id);

    const existingMap = new Map(
      (existingRows || []).map(
        (r: { id: string; drive_file_id: string; modified_time: string; cover_data_url?: string | null }) => [
          r.drive_file_id,
          r,
        ]
      )
    );
    const remoteIds = new Set(remoteFiles.map((f) => f.id));

    const toDelete = (existingRows || [])
      .filter((r: { drive_file_id: string }) => !remoteIds.has(r.drive_file_id))
      .map((r: { id: string }) => r.id);

    if (toDelete.length > 0) {
      await supabase.from('tracks').delete().in('id', toDelete);
    }

    // Re-index new files, modified files, or tracks still missing album art
    const toProcess = remoteFiles.filter((f) => {
      const ex = existingMap.get(f.id);
      if (!ex) return true;
      if (!ex.cover_data_url) return true;
      return new Date(ex.modified_time).getTime() !== new Date(f.modifiedTime || 0).getTime();
    });

    const folderCoverCache = new Map<string, string | null>();
    async function getFolderCover(collection: string, subpath: string): Promise<string | null> {
      const key = `${collection}::${subpath}`;
      if (folderCoverCache.has(key)) return folderCoverCache.get(key) ?? null;
      const imgFile = coverFiles.get(key) || (subpath ? coverFiles.get(`${collection}::`) : undefined);
      if (!imgFile) {
        folderCoverCache.set(key, null);
        return null;
      }
      try {
        const res = await fetch(`${DRIVE_API}/${imgFile.id}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          folderCoverCache.set(key, null);
          return null;
        }
        const dataUrl = await compressImageBlobToDataUrl(await res.blob());
        folderCoverCache.set(key, dataUrl);
        return dataUrl;
      } catch {
        folderCoverCache.set(key, null);
        return null;
      }
    }

    for (let i = 0; i < toProcess.length; i++) {
      const f = toProcess[i];
      onProgress?.(`${acc.label}: indexing ${i + 1}/${toProcess.length} (${f.name})`);
      const meta = await extractPartialMetadata(f, token);
      if (!meta.cover_data_url) {
        meta.cover_data_url = await getFolderCover(f.collection, f.subpath);
      }

      await supabase.from('tracks').upsert(
        {
          user_id: userId,
          drive_account_id: acc.id,
          drive_file_id: f.id,
          collection: f.collection,
          subpath: f.subpath,
          file_name: f.name,
          mime_type: inferAudioMimeType(f.name, f.mimeType),
          size_bytes: Number(f.size || 0),
          md5_checksum: f.md5Checksum || null,
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          duration_sec: meta.duration_sec || 0,
          cover_data_url: meta.cover_data_url || null,
          modified_time: f.modifiedTime || null,
        },
        { onConflict: 'drive_account_id,drive_file_id' }
      );
    }
  }
  onProgress?.('Sync complete.');
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}

export async function uploadLocalFolderToDrives(
  userId: string,
  accounts: DriveAccount[],
  onProgress?: (msg: string) => void
): Promise<void> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error('Folder picker requires Chrome or Edge on Android or Desktop.');
  }

  // Writable accounts: Google Drives and MEGA accounts (not read-only folder links)
  const writableAccounts = accounts.filter(
    (a) => a.provider !== 'mega' || a.extra_config?.megaType === 'account'
  );
  if (writableAccounts.length === 0) {
    throw new Error('Connect at least one Google Drive or writable MEGA account with available storage.');
  }

  const dirHandle = await picker({ mode: 'read' });

  // Get existing tracks from Supabase or IndexedDB
  let existingKeys = new Set<string>();
  if (supabase && userId && userId !== 'local') {
    const { data: existingTracks } = await supabase
      .from('tracks')
      .select('collection, file_name, size_bytes')
      .eq('user_id', userId);
    existingKeys = new Set(
      (existingTracks || []).map(
        (t: { collection: string; file_name: string; size_bytes: number }) =>
          `${t.collection}::${t.file_name}::${t.size_bytes}`
      )
    );
  } else {
    const { getLocalTracks } = await import('./localStore');
    const local = await getLocalTracks();
    existingKeys = new Set(
      local.map((t) => `${t.collection}::${t.file_name}::${t.size_bytes}`)
    );
  }

  const localQueue: Array<{ file: File; collection: string }> = [];

  async function walkLocal(handle: FileSystemDirectoryHandle, collection: string) {
    for await (const entry of handle.values()) {
      if (entry.kind === 'directory') {
        await walkLocal(entry as FileSystemDirectoryHandle, collection);
      } else if (entry.kind === 'file' && AUDIO_EXTS.test(entry.name)) {
        const file = await (entry as FileSystemFileHandle).getFile();
        const key = `${collection}::${file.name}::${file.size}`;
        if (!existingKeys.has(key)) {
          localQueue.push({ file, collection });
        }
      }
    }
  }

  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'directory') {
      await walkLocal(entry as FileSystemDirectoryHandle, entry.name.trim().toUpperCase());
    }
  }

  if (localQueue.length === 0) {
    onProgress?.('All local tracks are already synced across your connected cloud drives.');
    return;
  }

  const hasGoogle = writableAccounts.some((a) => a.provider !== 'mega');
  let tokens: Record<string, string> = {};
  if (hasGoogle && supabase) {
    tokens = await fetchDriveTokens();
  }

  const driveStates = writableAccounts
    .map((a) => ({
      ...a,
      free: Number(a.storage_limit_bytes) - Number(a.storage_used_bytes) - 200 * 1024 * 1024,
    }))
    .sort((a, b) => b.free - a.free);

  const folderCache = new Map<string, string>();

  async function ensureCollectionFolder(acc: DriveAccount, collectionName: string): Promise<string> {
    const cacheKey = `${acc.id}::${collectionName}`;
    if (folderCache.has(cacheKey)) return folderCache.get(cacheKey)!;
    const token = tokens[acc.id];
    const existing = await listDriveTopFolders(acc.id, acc.root_folder_id || 'root');
    const match = existing.find((f) => f.name.trim().toUpperCase() === collectionName);
    if (match) {
      folderCache.set(cacheKey, match.id);
      return match.id;
    }
    const createRes = await fetch(DRIVE_API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: collectionName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [acc.root_folder_id || 'root'],
      }),
    });
    if (!createRes.ok) throw new Error(`Failed to create folder ${collectionName}`);
    const created = await createRes.json();
    folderCache.set(cacheKey, created.id);
    return created.id;
  }

  const { uploadTrackToMega, syncMegaAccount } = await import('./megaSync');
  const touchedDriveIds = new Set<string>();

  for (let i = 0; i < localQueue.length; i++) {
    const { file, collection } = localQueue[i];
    const targetDrive = driveStates.find((d) => d.free > file.size);
    if (!targetDrive) throw new Error('All connected cloud drives are full.');

    onProgress?.(`Uploading ${i + 1}/${localQueue.length}: ${file.name} -> ${targetDrive.label}`);
    touchedDriveIds.add(targetDrive.id);

    if (targetDrive.provider === 'mega') {
      await uploadTrackToMega(targetDrive, collection, file, onProgress);
    } else {
      const parentId = await ensureCollectionFolder(targetDrive, collection);
      const token = tokens[targetDrive.id];

      const metadata = { name: file.name, parents: [parentId] };
      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', file);

      const upRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        }
      );
      if (!upRes.ok) throw new Error(`Upload failed for ${file.name}`);
    }

    targetDrive.free -= file.size;
  }

  // Resync touched accounts
  for (const acc of writableAccounts.filter((a) => touchedDriveIds.has(a.id))) {
    if (acc.provider === 'mega') {
      await syncMegaAccount(acc, onProgress);
    } else {
      await syncAllDrives(userId, [acc], onProgress);
    }
  }
}

export async function importLocalFilesToLibrary(
  files: FileList | File[],
  onProgress?: (msg: string) => void
): Promise<Track[]> {
  const allFiles = Array.from(files);
  const fileArr = allFiles.filter((f) => AUDIO_EXTS.test(f.name) || f.type.startsWith('audio/'));
  const coverMap = new Map<string, File>();

  const parseRel = (f: File) => {
    const relPath = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const segments = relPath.split('/').filter(Boolean);
    const collection =
      segments.length >= 3
        ? segments[1].trim().toUpperCase()
        : segments.length === 2
          ? segments[0].trim().toUpperCase()
          : 'LOCAL';
    const subpath = segments.length > 3 ? segments.slice(2, -1).join('/') : '';
    return { collection, subpath };
  };

  for (const f of allFiles) {
    if (ANY_IMAGE_EXT.test(f.name)) {
      const { collection, subpath } = parseRel(f);
      const key = `${collection}::${subpath}`;
      const existing = coverMap.get(key);
      if (!existing || scoreCoverCandidate(f.name) > scoreCoverCandidate(existing.name)) {
        coverMap.set(key, f);
      }
    }
  }

  const folderCoverDataCache = new Map<string, string | null>();
  async function getLocalFolderCover(collection: string, subpath: string): Promise<string | null> {
    const key = `${collection}::${subpath}`;
    if (folderCoverDataCache.has(key)) return folderCoverDataCache.get(key) ?? null;
    const coverFile = coverMap.get(key) || (subpath ? coverMap.get(`${collection}::`) : undefined);
    const dataUrl = coverFile ? await compressImageBlobToDataUrl(coverFile) : null;
    folderCoverDataCache.set(key, dataUrl);
    return dataUrl;
  }

  const imported: Track[] = [];

  for (let i = 0; i < fileArr.length; i++) {
    const file = fileArr[i];
    onProgress?.(`Indexing local track ${i + 1}/${fileArr.length}: ${file.name}`);
    const { collection, subpath } = parseRel(file);

    // Pass full File object so parseBlob can read trailing M4A moov atoms & large embedded art
    const meta = await extractMetadataFromBlob(file, file.name);
    if (!meta.cover_data_url) {
      meta.cover_data_url = await getLocalFolderCover(collection, subpath);
    }
    const id = `local-${collection}-${file.name}-${file.size}`;

    imported.push({
      id,
      user_id: 'local',
      drive_account_id: 'local',
      drive_file_id: id,
      collection,
      subpath,
      file_name: file.name,
      mime_type: inferAudioMimeType(file.name, file.type),
      size_bytes: file.size,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      duration_sec: meta.duration_sec,
      cover_data_url: meta.cover_data_url,
      modified_time: new Date(file.lastModified).toISOString(),
      source: 'local',
      localBlob: file,
    });
  }

  if (imported.length > 0) {
    await saveLocalTracks(imported);
  }
  onProgress?.(`Indexed ${imported.length} local track${imported.length === 1 ? '' : 's'}.`);
  return imported;
}
