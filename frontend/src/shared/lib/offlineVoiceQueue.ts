export interface OfflineVoiceItem {
  id: string;
  blob: Blob;
  timezone: string;
  weightKg: number;
  createdAt: string;
}

const DB_NAME = 'caloricheck_offline_v1';
const STORE_NAME = 'voice_queue';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not supported'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function enqueueOfflineVoice(
  blob: Blob,
  timezone: string,
  weightKg: number,
): Promise<OfflineVoiceItem> {
  const item: OfflineVoiceItem = {
    id: `off-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    blob,
    timezone,
    weightKg,
    createdAt: new Date().toISOString(),
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(item);
    tx.oncomplete = () => {
      db.close();
      resolve(item);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to save offline voice'));
    };
  });
}

export async function listOfflineVoices(): Promise<OfflineVoiceItem[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const items = (req.result as OfflineVoiceItem[]) || [];
        items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(items);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Failed to read offline queue'));
      };
    });
  } catch {
    return [];
  }
}

export async function removeOfflineVoice(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to delete offline voice'));
      };
    });
  } catch {
    // Best-effort cleanup
  }
}

export async function countOfflineVoices(): Promise<number> {
  const items = await listOfflineVoices();
  return items.length;
}
