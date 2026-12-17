// Password-protected wallet backup files. The key is encrypted in the browser with AES-GCM under a key
// derived from the player's password (PBKDF2-SHA-256, 600,000 rounds); only the encrypted file is saved.
// Nothing here talks to a server.

export interface BackupFile {
  kind: "clink-wallet-backup";
  v: 1;
  network: "testnet";
  address: string;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string; data: string };
  note: string;
}

const ITERATIONS = 600_000;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Encrypt a 0x-hex private key into a backup file (JSON text). */
export async function makeBackup(keyHex: string, address: string, password: string, origin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await deriveKey(password, salt, ITERATIONS);
  // The address is bound in as associated data, so a file with an edited address won't decrypt.
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: new TextEncoder().encode(address) }, aes, new TextEncoder().encode(keyHex)));
  const file: BackupFile = {
    kind: "clink-wallet-backup",
    v: 1,
    network: "testnet",
    address,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: ITERATIONS, salt: b64(salt) },
    cipher: { name: "AES-GCM", iv: b64(iv), data: b64(data) },
    note: `Clink! wallet backup, encrypted with your password. To recover: open ${origin}/wallet in any browser, choose "Recover coins from a backup key", pick this file and enter the password.`,
  };
  return JSON.stringify(file, null, 2);
}

/** Is this text a backup file (rather than a bare key)? Returns the parsed file, or null. */
export function parseBackup(text: string): BackupFile | null {
  try {
    const f = JSON.parse(text);
    return f && f.kind === "clink-wallet-backup" && f.v === 1 && f.cipher?.data ? (f as BackupFile) : null;
  } catch {
    return null;
  }
}

/** Decrypt a backup file. Throws a plain message on a wrong password or a damaged file. */
export async function openBackup(file: BackupFile, password: string): Promise<string> {
  try {
    const aes = await deriveKey(password, unb64(file.kdf.salt), file.kdf.iterations);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(file.cipher.iv) as BufferSource, additionalData: new TextEncoder().encode(file.address) },
      aes,
      unb64(file.cipher.data) as BufferSource,
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("That password doesn't open this backup file (or the file was changed).");
  }
}
