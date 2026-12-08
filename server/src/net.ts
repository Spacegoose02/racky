import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { Ctx } from "./services/context.js";
import { HttpError } from "./util.js";

/**
 * Outgoing requests to addresses people type in (repo sources, watched accounts, Raccboard, files linked
 * from chat messages) must not reach the server's own network: the database host, the router, cloud
 * metadata at 169.254.169.254. Hostnames in RACKY_ALLOW_PRIVATE_URLS (a LAN Forgejo, say) are allowed.
 * Addresses an admin sets (AI, transcription) aren't checked.
 */

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16], ["192.0.0.0", 24], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const)
  blocked.addSubnet(net, bits, "ipv6");

/** Loopback, private, link-local, CGNAT and similar addresses, including IPv4 written as IPv6 (::ffff:10.0.0.1). */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, "ipv4");
  if (v !== 6) return true;
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^(?:0*:)*(?:ffff(?::0+)?:)?((?:\d{1,3}\.){3}\d{1,3})$/);
  if (mapped) return blocked.check(mapped[1]!, "ipv4");
  // ::ffff:a00:1 (hex form of a mapped IPv4 address)
  const hex = lower.match(/^(?:0*:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = (parseInt(hex[1]!, 16) << 16) | parseInt(hex[2]!, 16);
    return blocked.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."), "ipv4");
  }
  return blocked.check(ip, "ipv6");
}

const refuse = (why: string) => new HttpError(400, "blocked_address", why);
const hostOf = (u: URL) => u.hostname.toLowerCase().replace(/^\[|\]$/g, "");

/** Checks that need no DNS: http(s) only, and no literal private address or localhost (unless allowed). */
export function checkUrlShape(ctx: Ctx, raw: string | URL): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw refuse("not a valid address");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw refuse("only http and https addresses are allowed");
  const host = hostOf(u);
  if (ctx.config.allowPrivateUrls.includes(host)) return u;
  if (host === "localhost" || host.endsWith(".localhost") || (isIP(host) && isPrivateAddress(host)))
    throw refuse(`${host} is a private address; an admin can allow it with RACKY_ALLOW_PRIVATE_URLS`);
  return u;
}

/**
 * Refuses addresses that point into a private network, after resolving the hostname. Skipped (beyond the
 * shape check) when tests swap in ctx.fetch, which never touches the network.
 */
export async function assertPublicUrl(ctx: Ctx, raw: string | URL): Promise<URL> {
  const u = checkUrlShape(ctx, raw);
  const host = hostOf(u);
  if (ctx.fetch || ctx.config.allowPrivateUrls.includes(host) || isIP(host)) return u;
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new HttpError(502, "upstream", `can't find ${host}`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address)))
    throw refuse(`${host} points to a private address; an admin can allow it with RACKY_ALLOW_PRIVATE_URLS`);
  return u;
}

/**
 * fetch() for user-supplied addresses: checks the address, and follows up to 3 redirects by hand so every
 * hop is checked too. The Authorization header isn't sent on to a different origin.
 */
export async function safeFetch(ctx: Ctx, url: string, init: RequestInit = {}, maxRedirects = 3): Promise<Response> {
  const f = ctx.fetch ?? fetch;
  let current = await assertPublicUrl(ctx, url);
  let headers = init.headers;
  for (let hop = 0; ; hop++) {
    const res = await f(current.toString(), { ...init, headers, redirect: "manual" });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) return res;
    if (hop >= maxRedirects) throw new HttpError(502, "upstream", `too many redirects from ${current.host}`);
    void res.body?.cancel();
    const next = await assertPublicUrl(ctx, new URL(loc, current));
    if (next.origin !== current.origin) {
      const h = new Headers(headers);
      h.delete("authorization");
      h.delete("cookie");
      headers = h;
    }
    current = next;
  }
}

/** Reads a body up to `max` bytes, failing as soon as it goes over (nothing bigger is held in memory). */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number, tooBig: () => Error): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      void reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
