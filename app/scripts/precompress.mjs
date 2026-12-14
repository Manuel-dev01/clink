// After `vite build`: write a .gz next to each text asset in dist/assets, so nginx can serve it
// with `gzip_static on` instead of compressing on every request. The fiber-js bundle is 16.7 MB raw
// and 7.4 MB gzipped; compressing it per request costs ~1.2 s of CPU on the 1-vCPU VPS.
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync, constants } from "node:zlib";

const dir = resolve(import.meta.dirname, "../dist/assets");
const TEXT = /\.(js|mjs|css|json|svg|wasm|txt)$/;
let n = 0;
let raw = 0;
let gz = 0;
for (const name of readdirSync(dir, { recursive: true })) {
  const file = join(dir, name);
  if (!TEXT.test(file) || !statSync(file).isFile() || statSync(file).size < 1024) continue;
  const body = readFileSync(file);
  const out = gzipSync(body, { level: constants.Z_BEST_COMPRESSION });
  writeFileSync(`${file}.gz`, out);
  n++;
  raw += body.length;
  gz += out.length;
}
console.log(`precompress: ${n} files, ${(raw / 1e6).toFixed(1)} MB → ${(gz / 1e6).toFixed(1)} MB gzip`);
