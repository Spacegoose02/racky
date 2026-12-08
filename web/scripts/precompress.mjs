// Writes .br and .gz copies of the built text assets in web/dist, so the server can send them
// compressed without spending CPU per request (see server/src/compress.ts). Run after vite build.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const dist = path.resolve(import.meta.dirname, "..", "dist");
const COMPRESSIBLE = /\.(js|mjs|css|html|svg|json|webmanifest|txt|map)$/i;
let n = 0;
let before = 0;
let after = 0;
for (const name of fs.readdirSync(dist, { recursive: true })) {
  const file = path.join(dist, String(name));
  if (!COMPRESSIBLE.test(file) || !fs.statSync(file).isFile()) continue;
  const data = fs.readFileSync(file);
  if (data.length < 1024) continue;
  const br = zlib.brotliCompressSync(data, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  });
  const gz = zlib.gzipSync(data, { level: 9 });
  // Only keep copies that are actually smaller.
  if (br.length < data.length) fs.writeFileSync(file + ".br", br);
  if (gz.length < data.length) fs.writeFileSync(file + ".gz", gz);
  n++;
  before += data.length;
  after += Math.min(br.length, data.length);
}
console.log(`precompress: ${n} files, ${(before / 1024).toFixed(0)} kB -> ${(after / 1024).toFixed(0)} kB (brotli)`);
