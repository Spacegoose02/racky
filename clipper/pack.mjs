// Builds web/dist/racky-clipper.zip (served by Racky at /racky-clipper.zip). Run after the web build.
import fs from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";

const here = import.meta.dirname;
const root = path.resolve(here, "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const files = {};
for (const name of fs.readdirSync(here, { recursive: true })) {
  const rel = String(name).replace(/\\/g, "/");
  const full = path.join(here, rel);
  if (rel === "pack.mjs" || rel === "README.md" || fs.statSync(full).isDirectory()) continue;
  let data = fs.readFileSync(full);
  if (rel === "manifest.json") {
    const m = JSON.parse(data.toString("utf8"));
    m.version = version;
    data = Buffer.from(JSON.stringify(m, null, 2));
  }
  files[rel] = new Uint8Array(data);
}
const out = path.join(root, "web", "dist", "racky-clipper.zip");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`clipper ${version}: ${Object.keys(files).length} files -> ${path.relative(root, out)}`);
