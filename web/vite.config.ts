import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Fill in dist/sw.js: this build's id (each release installs a fresh app-shell cache) and the files to keep
 * for offline use: every page of the app and what it imports, plus KaTeX. Not the big optional extras
 * (Mermaid diagrams, Word export, the emoji list): those load when first used online.
 */
function serviceWorker(): Plugin {
  let outDir = "dist";
  let precache: string[] = [];
  return {
    name: "racky-sw",
    apply: "build",
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir); },
    generateBundle(_opts, bundle) {
      const src = path.resolve(import.meta.dirname, "src").replace(/\\/g, "/");
      const chunks = Object.values(bundle).filter((c) => c.type === "chunk");
      const byName = new Map(chunks.map((c) => [c.fileName, c]));
      const want = (c: (typeof chunks)[number]) => {
        const id = (c.facadeModuleId ?? "").replace(/\\/g, "/");
        if (c.isEntry) return true;
        if (!c.isDynamicEntry) return false;
        if (/\/(rehype-katex|katex)\//.test(id) || /katex\.min\.css/.test(id)) return true;
        return id.startsWith(src + "/") && !/exportDocx|EmojiPicker/.test(id);
      };
      const files = new Set<string>();
      const add = (name: string) => {
        const c = byName.get(name);
        if (!c || files.has(c.fileName)) return;
        files.add(c.fileName);
        for (const css of (c as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss ?? []) files.add(css);
        c.imports.forEach(add);
      };
      chunks.filter(want).forEach((c) => add(c.fileName));
      precache = [...files].map((f) => "/" + f);
    },
    closeBundle() {
      const file = path.join(outDir, "sw.js");
      if (!fs.existsSync(file)) return;
      fs.writeFileSync(
        file,
        fs.readFileSync(file, "utf8")
          .replace("__RACKY_BUILD__", Date.now().toString(36))
          // (CSS-only chunks leave an empty .js that Vite drops after generateBundle.)
          .replace("[/*__RACKY_PRECACHE__*/]", JSON.stringify(precache.filter((f) => fs.existsSync(path.join(outDir, f))))),
      );
    },
  };
}

// In dev, the API server runs on :8080 (npm run dev) and Vite proxies /api to it.
export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:8080" },
  },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 1500,
  },
});
