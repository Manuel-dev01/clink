// Generate testnet-only CKB keys for the hub, treasury and sponsor.
// Keys are written under .local/ (gitignored) and never printed.
// Usage: npx tsx scripts/keygen.ts hub treasury sponsor
import { ccc } from "@ckb-ccc/core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const names = process.argv.slice(2);
if (names.length === 0) {
  console.error("usage: keygen.ts <name> [name...]");
  process.exit(1);
}

const client = new ccc.ClientPublicTestnet();

for (const name of names) {
  // fnn expects the key file at <data-dir>/ckb/key, as hex without 0x.
  const dir = join(ROOT, ".local", "nodes", name, "ckb");
  const keyPath = join(dir, "key");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(keyPath)) {
    writeFileSync(keyPath, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  const hex = readFileSync(keyPath, "utf8").trim();
  // fnn encrypts the key file in place on first start; then it is no longer hex.
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    console.log(`${name}: key already encrypted by fnn; read the address from node_info`);
    continue;
  }
  const signer = new ccc.SignerCkbPrivateKey(client, "0x" + hex);
  const addr = await signer.getRecommendedAddress();
  console.log(`${name}: ${addr}`);
}

process.exit(0);
