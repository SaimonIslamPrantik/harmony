import type { DriveAccount, Track } from '../types';

const DB_NAME = 'harmony-local-library';
const DB_VERSION = 2;
const TRACKS_STORE = 'tracks';
const ACCOUNTS_STORE = 'accounts';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TRACKS_STORE)) {
        db.createObjectStore(TRACKS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(ACCOUNTS_STORE)) {
        db.createObjectStore(ACCOUNTS_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getLocalTracks(): Promise<Track[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(TRACKS_STORE, 'readonly');
      const store = tx.objectStore(TRACKS_STORE);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as Track[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveLocalTracks(tracks: Track[]): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TRACKS_STORE, 'readwrite');
    const store = tx.objectStore(TRACKS_STORE);
    for (const track of tracks) {
      store.put(track);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function replaceLocalTracksForAccount(
  accountId: string,
  newTracks: Track[]
): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TRACKS_STORE, 'readwrite');
    const store = tx.objectStore(TRACKS_STORE);
    const getAllReq = store.getAll();
    getAllReq.onsuccess = () => {
      const existing = (getAllReq.result as Track[]) || [];
      for (const t of existing) {
        if (t.drive_account_id === accountId) {
          store.delete(t.id);
        }
      }
      for (const track of newTracks) {
        store.put(track);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearLocalTracks(): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TRACKS_STORE, 'readwrite');
    tx.objectStore(TRACKS_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalAccounts(): Promise<DriveAccount[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(ACCOUNTS_STORE, 'readonly');
      const store = tx.objectStore(ACCOUNTS_STORE);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as DriveAccount[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveLocalAccount(account: DriveAccount): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ACCOUNTS_STORE, 'readwrite');
    const store = tx.objectStore(ACCOUNTS_STORE);
    store.put(account);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteLocalAccount(accountId: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([ACCOUNTS_STORE, TRACKS_STORE], 'readwrite');
    const accStore = tx.objectStore(ACCOUNTS_STORE);
    accStore.delete(accountId);

    const trackStore = tx.objectStore(TRACKS_STORE);
    const getAllReq = trackStore.getAll();
    getAllReq.onsuccess = () => {
      const all = (getAllReq.result as Track[]) || [];
      for (const t of all) {
        if (t.drive_account_id === accountId) {
          trackStore.delete(t.id);
        }
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
