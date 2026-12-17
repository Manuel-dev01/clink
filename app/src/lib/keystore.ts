// Tiny IndexedDB key-value store for the player's keys.
// Testnet only: keys are stored unencrypted in this origin's IndexedDB.
// Clearing site data loses the wallet, which is why every show ends with a cash-out prompt.

const DB = "gbam-keys";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface PlayerKeys {
  fiberKey: Uint8Array; // node identity
  ckbKey: Uint8Array; // on-chain key: receives the grant, funds the reserve, signs the close
  createdAt: number;
}

/** Load the player's keys, creating them on first use. `slot` lets the spike run several wallets. */
export async function loadOrCreateKeys(slot = "default"): Promise<{ keys: PlayerKeys; fresh: boolean }> {
  const k = `keys:${slot}`;
  const existing = await kvGet<PlayerKeys>(k);
  if (existing) return { keys: existing, fresh: false };
  const keys: PlayerKeys = {
    fiberKey: crypto.getRandomValues(new Uint8Array(32)),
    ckbKey: crypto.getRandomValues(new Uint8Array(32)),
    createdAt: Date.now(),
  };
  await kvSet(k, keys);
  return { keys, fresh: true };
}

/** True if this browser already holds a wallet in `slot` (never creates one). */
export async function hasKeys(slot = "default"): Promise<boolean> {
  return (await kvGet<PlayerKeys>(`keys:${slot}`)) != null;
}

/**
 * Make a backed-up on-chain key this browser's wallet. Only when the browser has no wallet yet, so an
 * existing wallet (and any channel it has open) is never overwritten. The node gets a fresh identity
 * (fiberKey); the address, and so the coins at it, come from the restored ckbKey.
 */
export async function restoreCkbKey(slot: string, ckbKeyHex: string): Promise<void> {
  const k = `keys:${slot}`;
  if (await kvGet<PlayerKeys>(k)) throw new Error("This browser already has a wallet, so nothing was changed.");
  const hex = ckbKeyHex.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("That isn't a valid key.");
  const ckbKey = Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
  await kvSet(k, { fiberKey: crypto.getRandomValues(new Uint8Array(32)), ckbKey, createdAt: Date.now() } satisfies PlayerKeys);
}
