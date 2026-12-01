import { parseBlob } from 'music-metadata';
import { supabase, fetchDriveTokens } from './supabase';
import { saveLocalTracks } from './localStore';
import type { DriveAccount, Track } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
export const AUDIO_EXTS = /\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|wv|aiff|dsf|ac3|mka|webm)$/i;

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

async function compressPictureToDataUrl(
  picture?: { data: Uint8Array; format?: string }
): Promise<string | null> {
  if (!picture?.data) return null;
  try {
    const rawBytes = new Uint8Array(picture.data);
    const blob = new Blob([rawBytes.buffer], { type: picture.format || 'image/jpeg' });
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      return null;
    }
    ctx.drawImage(bmp, 0, 0, 128, 128);
    bmp.close();
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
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
    const meta = await parseBlob(blob, { skipPostHeaders: true });
    const cover_data_url = await compressPictureToDataUrl(meta.common?.picture?.[0]);
    return {
      title: meta.common?.title || fallbackTitle,
      artist: meta.common?.artist || 'Unknown Artist',
      album: meta.common?.album || 'Unknown Album',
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
  try {
    const res = await fetch(`${DRIVE_API}/${file.id}?alt=media`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Range: 'bytes=0-262143',
      },
    });
    if (!res.ok) {
      return {
        title: fallbackTitle,
        artist: 'Unknown Artist',
        album: 'Unknown Album',
        duration_sec: 0,
        cover_data_url: null,
      };
    }
    const blob = await res.blob();
    return extractMetadataFromBlob(blob, file.name);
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

async function walkCollection(
  folderId: string,
  token: string,
  collection: string,
  subpath = ''
): Promise<Array<DriveFileItem & { collection: string; subpath: string }>> {
  const found: Array<DriveFileItem & { collection: string; subpath: string }> = [];
  let pageToken: string | null = null;
  do {
    const data = await listFolderPage(folderId, token, pageToken);
    for (const item of data.files || []) {
      if (item.mimeType === 'application/vnd.google-apps.folder') {
        const nextSub = subpath ? `${subpath}/${item.name}` : item.name;
        found.push(...(await walkCollection(item.id, token, collection, nextSub)));
      } else if (AUDIO_EXTS.test(item.name) || item.mimeType?.startsWith('audio/')) {
        found.push({ ...item, collection, subpath });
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

    for (const folder of topFolders) {
      const colName = folder.name.trim().toUpperCase();
      onProgress?.(`${acc.label}: scanning ${colName}...`);
      const files = await walkCollection(folder.id, token, colName);
      remoteFiles.push(...files);
    }

    const { data: existingRows } = await supabase
      .from('tracks')
      .select('id, drive_file_id, modified_time')
      .eq('drive_account_id', acc.id);

    const existingMap = new Map(
      (existingRows || []).map((r: { id: string; drive_file_id: string; modified_time: string }) => [
        r.drive_file_id,
        r,
      ])
    );
    const remoteIds = new Set(remoteFiles.map((f) => f.id));

    const toDelete = (existingRows || [])
      .filter((r: { drive_file_id: string }) => !remoteIds.has(r.drive_file_id))
      .map((r: { id: string }) => r.id);

    if (toDelete.length > 0) {
      await supabase.from('tracks').delete().in('id', toDelete);
    }

    const toProcess = remoteFiles.filter((f) => {
      const ex = existingMap.get(f.id);
      if (!ex) return true;
      return new Date(ex.modified_time).getTime() !== new Date(f.modifiedTime || 0).getTime();
    });

    for (let i = 0; i < toProcess.length; i++) {
      const f = toProcess[i];
      onProgress?.(`${acc.label}: indexing ${i + 1}/${toProcess.length} (${f.name})`);
      const meta = await extractPartialMetadata(f, token);

      await supabase.from('tracks').upsert(
        {
          user_id: userId,
          drive_account_id: acc.id,
          drive_file_id: f.id,
          collection: f.collection,
          subpath: f.subpath,
          file_name: f.name,
          mime_type: f.mimeType || null,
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
  const fileArr = Array.from(files).filter((f) => AUDIO_EXTS.test(f.name) || f.type.startsWith('audio/'));
  const imported: Track[] = [];

  for (let i = 0; i < fileArr.length; i++) {
    const file = fileArr[i];
    onProgress?.(`Indexing local track ${i + 1}/${fileArr.length}: ${file.name}`);
    const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const segments = relPath.split('/').filter(Boolean);
    // e.g. MUSIC/ENGLISH/song.mp3 -> ENGLISH, or ENGLISH/song.mp3 -> ENGLISH, or flat -> LOCAL
    const collection =
      segments.length >= 3
        ? segments[1].trim().toUpperCase()
        : segments.length === 2
          ? segments[0].trim().toUpperCase()
          : 'LOCAL';
    const subpath = segments.length > 3 ? segments.slice(2, -1).join('/') : '';

    const slice = file.slice(0, Math.min(file.size, 524288));
    const meta = await extractMetadataFromBlob(slice, file.name);
    const id = `local-${collection}-${file.name}-${file.size}`;

    imported.push({
      id,
      user_id: 'local',
      drive_account_id: 'local',
      drive_file_id: id,
      collection,
      subpath,
      file_name: file.name,
      mime_type: file.type || null,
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
