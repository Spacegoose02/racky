// Response compression. Kept in one file (and one middleware) so it stays out of the way of
// auth and the routes.
//
// - API JSON, the HTML shell and any text served without a precompressed copy: gzip on the fly
//   (Hono's compress, which skips small bodies, 206s, event streams and Cache-Control: no-transform).
// - Built assets: web/scripts/precompress.mjs writes .br and .gz next to them at build time, and
//   `precompressed()` picks one by Accept-Encoding.
// - Never: Ask (SSE), the live-editing websocket, attachment downloads (Range, mostly compressed
//   media already) and MCP (its own streaming).
import fs from "node:fs";
import type { MiddlewareHandler } from "hono";
import { compress } from "hono/compress";

const SKIP = [/^\/api\/ask(\/|$)/, /^\/api\/live(\/|$)/, /^\/api\/attachments\//, /^\/api\/notes\/[^/]+\/attachments\//, /^\/mcp$/];

export function compression(): MiddlewareHandler {
  const gzip = compress({ encoding: "gzip" });
  return (c, next) => {
    const p = c.req.path;
    if (SKIP.some((re) => re.test(p)) || c.req.header("range")) return next();
    return gzip(c, next);
  };
}

const COMPRESSIBLE = /\.(js|mjs|css|html|svg|json|webmanifest|txt|map)$/i;

/** A precompressed copy of a built file that the client accepts, if one was made. */
export function precompressed(file: string, acceptEncoding: string | undefined): { path: string; encoding: "br" | "gzip" } | null {
  if (!acceptEncoding || !COMPRESSIBLE.test(file)) return null;
  const accepts = acceptEncoding.toLowerCase().split(",").map((s) => s.trim());
  const ok = (enc: string) => accepts.some((a) => a === enc || (a.startsWith(enc + ";") && !/q=0(\.0*)?$/.test(a)));
  if (ok("br") && fs.existsSync(file + ".br")) return { path: file + ".br", encoding: "br" };
  if (ok("gzip") && fs.existsSync(file + ".gz")) return { path: file + ".gz", encoding: "gzip" };
  return null;
}
