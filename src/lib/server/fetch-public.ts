// Server-side only: downloads a file from a public https address for the Data library (a user's
// "Add by address" or the Assistant's save_data). Guards against reaching the server's own network:
// https only, standard port, every address the host resolves to (and every redirect's) must be
// public, the connection is pinned to the validated IP (preventing DNS rebinding), with a streaming
// size cap and time limit.
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

export class FetchRefused extends Error {}

const MAX_REDIRECTS = 4;

function publicIPv4(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || b === 0)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/** Expands a valid IPv6 literal (including :: compression and embedded dotted-quad IPv4) to 8 16-bit hextets. */
function expandIPv6(ip: string): number[] | null {
  let raw = ip.toLowerCase();
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups.
  const lastColon = raw.lastIndexOf(":");
  const tail = lastColon >= 0 ? raw.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split(".").map(Number) as [number, number, number, number];
    raw = `${raw.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const nums = part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : -1));
    return nums.every((n) => n >= 0 && n <= 0xffff) ? nums : null;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** True for addresses on the open internet; false for loopback, private, link-local, CGNAT, NAT64, multicast and reserved ranges. */
export function publicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
    return publicIPv4(a, b, c);
  }
  if (isIP(ip) === 6) {
    const g = expandIPv6(ip);
    if (!g) return false;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    // Unspecified (::/128), loopback (::1/128), and deprecated IPv4-compatible (::/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return false;
    // IPv4-mapped (::ffff:0:0/96, both dotted and hex-normalized) and IPv4-translated (::ffff:0:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && ((g4 === 0 && g5 === 0xffff) || (g4 === 0xffff && g5 === 0))) {
      return publicIPv4(g6 >> 8, g6 & 0xff, g7 >> 8);
    }
    // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
    if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 0x0001)) return false;
    // Discard-only (100::/64)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false;
    // Teredo (2001:0::/32), benchmarking (2001:2::/48), documentation (2001:db8::/32)
    if (g0 === 0x2001 && (g1 === 0x0000 || (g1 === 0x0002 && g2 === 0) || g1 === 0x0db8)) return false;
    // 6to4 (2002::/16): check the embedded IPv4 address
    if (g0 === 0x2002) return publicIPv4(g1 >> 8, g1 & 0xff, g2 >> 8);
    // Unique local (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8)
    if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00) return false;
    return true;
  }
  return false;
}

async function checkUrl(raw: string): Promise<{ url: URL; ip: string; family: 4 | 6 }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused("That isn't a web address.");
  }
  if (url.protocol !== "https:") throw new FetchRefused("Only https:// addresses can be added.");
  if (url.port && url.port !== "443") throw new FetchRefused("Only addresses on the standard https port can be added.");
  if (url.username || url.password) throw new FetchRefused("Addresses with a name or password in them can't be added.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((r) => r.address);
  if (!ips.length) throw new FetchRefused(`Couldn't find ${host}.`);
  if (!ips.every(publicAddress)) throw new FetchRefused("That address points inside a private network, so it can't be added.");
  const ip = ips[0]!;
  return { url, ip, family: isIP(ip) as 4 | 6 };
}

/** Issues one HTTPS GET pinned directly to the already-validated IP (no second DNS lookup). */
function getPinned(url: URL, ip: string, family: 4 | 6, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: "GET",
        signal,
        headers: { "user-agent": "Benchjot-Data/1.0" },
        lookup: (_hostname, options, cb) => {
          if (typeof options === "object" && options?.all) {
            (cb as (err: null, addresses: { address: string; family: number }[]) => void)(null, [{ address: ip, family }]);
          } else {
            cb(null, ip, family);
          }
        },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

function readLimited(res: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      res.destroy();
      reject(err);
    };
    const onAbort = () => fail(new FetchRefused("The download took too long."));
    signal.addEventListener("abort", onAbort, { once: true });
    res.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        fail(new FetchRefused(`That file is over ${Math.round(maxBytes / 1048576)} MB, the most one dataset can be.`));
        return;
      }
      chunks.push(chunk);
    });
    res.on("end", () => {
      signal.removeEventListener("abort", onAbort);
      if (settled) return;
      settled = true;
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        bytes.set(c, at);
        at += c.byteLength;
      }
      resolve(bytes);
    });
    res.on("error", () => {
      signal.removeEventListener("abort", onAbort);
      fail(new FetchRefused(signal.aborted ? "The download took too long." : "The download broke off. Try again."));
    });
  });
}

/** The file at a public https address, at most `maxBytes`, within `timeoutMs`. Throws FetchRefused with text for the user. */
export async function fetchPublic(raw: string, maxBytes: number, timeoutMs = 60_000): Promise<{ bytes: Uint8Array; type: string; finalUrl: URL }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let target = await checkUrl(raw);
  for (let hop = 0; ; hop++) {
    let res: IncomingMessage;
    try {
      res = await getPinned(target.url, target.ip, target.family, signal);
    } catch {
      throw new FetchRefused(signal.aborted ? "The download took too long." : `Couldn't reach ${target.url.hostname}.`);
    }
    const status = res.statusCode ?? 0;
    const location = typeof res.headers.location === "string" ? res.headers.location : undefined;
    if (status >= 300 && status < 400 && location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new FetchRefused("That address redirects too many times.");
      target = await checkUrl(new URL(location, target.url).toString());
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new FetchRefused(`${target.url.hostname} answered ${status}${status === 401 || status === 403 ? " (it needs a sign-in)" : status === 404 ? " (no file there)" : ""}.`);
    }
    const declared = Number(res.headers["content-length"] ?? 0);
    if (declared > maxBytes) {
      res.resume();
      throw new FetchRefused(`That file is ${Math.ceil(declared / 1048576)} MB; the most one dataset can be is ${Math.round(maxBytes / 1048576)} MB.`);
    }
    const bytes = await readLimited(res, maxBytes, signal);
    const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : "application/octet-stream";
    return { bytes, type: contentType.split(";")[0]!.trim(), finalUrl: target.url };
  }
}

/** A file name from an address's last path part ("…/data/iris.csv?x=1" → "iris.csv"), or "". */
export function nameFromUrl(url: URL): string {
  const last = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
  return last;
}
