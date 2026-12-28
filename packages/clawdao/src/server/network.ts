/**
 * src/network.ts — list non-loopback IPv4 addresses so the launcher can
 * print a Vite-style "Local/Network" banner.
 *
 * Skipped: IPv6 and IPv4 alias enumeration — Vite's banner shows only
 * the first IPv4 per interface; copy that, add later when LAN IPv6 needed.
 */
import { networkInterfaces } from 'node:os';

/**
 * Return every IPv4 address that is reachable on the LAN and distinct
 * from `boundHost` (so we never show "Network: 127.0.0.1").
 *
 * @example
 *   listNetworkUrls('127.0.0.1', 5291)
 *   // => ['http://192.168.2.144:5291/']
 */
export function listNetworkUrls(boundHost: string, port: number): string[] {
  const ifaces = networkInterfaces();
  const out: string[] = [];
  const seen = new Set<string>();

  // Compare by stripped octets — `127.0.0.1` vs `127.0.0.1` vs `127.0.0.01`.
  const normalizedBound = boundHost.replace(/^::ffff:/i, '');
  const isLoopback = (addr: string) =>
    addr === '127.0.0.1' || addr === '::1' || /^127\./.test(addr);

  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4') continue;
      if (info.internal) continue;
      if (isLoopback(info.address)) continue;
      if (info.address === normalizedBound) continue;
      if (seen.has(info.address)) continue;
      seen.add(info.address);
      out.push(`http://${info.address}:${port}/`);
    }
  }

  return out;
}
