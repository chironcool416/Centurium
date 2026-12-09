/**
 * Saved tick history (Backtest page). Deriv only serves the last 24 hours of
 * ticks, so every download is merged into a copy kept in this browser
 * (IndexedDB). Over days of use the saved history grows beyond 24 hours.
 *
 * Saved history is per browser and device. If storage isn't available
 * (private browsing, blocked storage) every call quietly does nothing, and
 * the page falls back to Deriv's 24 hours.
 */

const DB_NAME = 'centurium-ticks';
const STORE = 'history';

export interface StoredTicks {
  symbol: string;
  times: number[];
  prices: number[];
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'symbol' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest | null): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => {
            db.close();
            resolve(req ? ((req.result as T) ?? null) : null);
          };
          tx.onerror = () => {
            db.close();
            resolve(null);
          };
          tx.onabort = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      })
  );
}

export async function getStoredTicks(symbol: string): Promise<StoredTicks | null> {
  const rec = await run<StoredTicks>('readonly', (s) => s.get(symbol));
  if (!rec || !Array.isArray(rec.times) || !Array.isArray(rec.prices) || rec.times.length !== rec.prices.length) return null;
  return rec;
}

export async function putStoredTicks(rec: StoredTicks): Promise<void> {
  await run('readwrite', (s) => s.put(rec));
}

export async function clearStoredTicks(): Promise<void> {
  await run('readwrite', (s) => s.clear());
}

/** How much history is saved for each symbol, in hours. */
export async function storedHours(symbols: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const sym of symbols) {
    const rec = await getStoredTicks(sym);
    out[sym] = rec && rec.times.length > 1 ? (rec.times[rec.times.length - 1] - rec.times[0]) / 3600 : 0;
  }
  return out;
}
