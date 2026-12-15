import dns from "node:dns";
import net from "node:net";

/**
 * Error thrown when an outbound URL is rejected by the SSRF guard.
 */
export class SsrfBlockedError extends Error {
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

const BLOCKED_EXACT_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_SUFFIX_HOSTNAMES = [
  ".localhost",
  ".local",
  ".internal",
  ".metadata.goog",
  ".instance-data",
];

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return true;
  if (BLOCKED_EXACT_HOSTNAMES.has(normalized)) return true;
  for (const suffix of BLOCKED_SUFFIX_HOSTNAMES) {
    if (normalized.endsWith(suffix)) return true;
  }
  return false;
}

function isBlockedIpv4Octets(o1: number, o2: number, o3: number, o4: number): boolean {
  if (
    !Number.isInteger(o1) ||
    !Number.isInteger(o2) ||
    !Number.isInteger(o3) ||
    !Number.isInteger(o4) ||
    o1 < 0 ||
    o1 > 255 ||
    o2 < 0 ||
    o2 > 255 ||
    o3 < 0 ||
    o3 > 255 ||
    o4 < 0 ||
    o4 > 255
  ) {
    return true;
  }

  // 0.0.0.0/8 — Unspecified / "this network"
  if (o1 === 0) return true;
  // 10.0.0.0/8 — RFC1918 private
  if (o1 === 10) return true;
  // 100.64.0.0/10 — Carrier-grade NAT (RFC 6598)
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true;
  // 127.0.0.0/8 — Loopback
  if (o1 === 127) return true;
  // 169.254.0.0/16 — Link-local / Cloud Metadata (AWS/GCP/Azure IMDS)
  if (o1 === 169 && o2 === 254) return true;
  // 172.16.0.0/12 — RFC1918 private
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
  // 192.168.0.0/16 — RFC1918 private
  if (o1 === 192 && o2 === 168) return true;
  // 224.0.0.0/4 — Multicast (224.0.0.0 - 239.255.255.255)
  if (o1 >= 224 && o1 <= 239) return true;
  // 240.0.0.0/4 — Reserved & broadcast (includes 255.255.255.255)
  if (o1 >= 240) return true;

  return false;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Parses an IPv6 address (including compressed `::` and dotted-quad IPv4-mapped forms
 * such as `::ffff:127.0.0.1` or `::ffff:7f00:1`) into eight 16-bit unsigned integers.
 */
function parseIpv6Groups(rawIp: string): number[] | null {
  const noZone = rawIp.split("%")[0].trim().toLowerCase();
  if (!noZone) return null;

  let working = noZone;

  // Handle trailing dotted-quad IPv4 (e.g., ::ffff:127.0.0.1 or ::169.254.169.254)
  if (working.includes(".")) {
    const lastColon = working.lastIndexOf(":");
    if (lastColon === -1) return null;
    const ipv4Part = working.slice(lastColon + 1);
    const octets = parseIpv4(ipv4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  let groupStrings: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    groupStrings = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groupStrings = working.split(":");
    if (groupStrings.length !== 8) return null;
  }

  const groups: number[] = [];
  for (const g of groupStrings) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const val = parseInt(g, 16);
    if (val < 0 || val > 0xffff) return null;
    groups.push(val);
  }
  return groups;
}

function isBlockedIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) {
    // Fail closed on unparseable IPv6
    return true;
  }

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  // :: — Unspecified
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
    return true;
  }
  // ::1 — Loopback
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true;
  }
  // fe80::/10 — Link-local
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // fc00::/7 — Unique Local Address (fc00:: - fdff::)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // ff00::/8 — Multicast
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }

  // ::ffff:0:0/96 — IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const o1 = (g6 >> 8) & 0xff;
    const o2 = g6 & 0xff;
    const o3 = (g7 >> 8) & 0xff;
    const o4 = g7 & 0xff;
    return isBlockedIpv4Octets(o1, o2, o3, o4);
  }

  // ::/96 — Legacy IPv4-compatible IPv6
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const o1 = (g6 >> 8) & 0xff;
    const o2 = g6 & 0xff;
    const o3 = (g7 >> 8) & 0xff;
    const o4 = g7 & 0xff;
    return isBlockedIpv4Octets(o1, o2, o3, o4);
  }

  // 64:ff9b::/96 — NAT64 well-known prefix embedding IPv4
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const o1 = (g6 >> 8) & 0xff;
    const o2 = g6 & 0xff;
    const o3 = (g7 >> 8) & 0xff;
    const o4 = g7 & 0xff;
    return isBlockedIpv4Octets(o1, o2, o3, o4);
  }

  return false;
}

function assertPublicIp(address: string): void {
  const clean = address.trim().replace(/^\[|\]$/g, "");
  const noZone = clean.split("%")[0];
  const ipVersion = net.isIP(noZone);

  if (ipVersion === 4) {
    const octets = parseIpv4(noZone);
    if (!octets || isBlockedIpv4Octets(octets[0], octets[1], octets[2], octets[3])) {
      throw new SsrfBlockedError(
        `Outbound request blocked: IP address '${clean}' is in a private, loopback, link-local, or reserved range.`
      );
    }
    return;
  }

  if (ipVersion === 6) {
    if (isBlockedIpv6(clean)) {
      throw new SsrfBlockedError(
        `Outbound request blocked: IPv6 address '${clean}' is in a private, loopback, link-local, or reserved range.`
      );
    }
    return;
  }

  throw new SsrfBlockedError(`Outbound request blocked: unresolved or invalid IP address '${clean}'.`);
}

/**
 * Validates that a URL is safe for server-side outbound HTTP(S) requests by:
 * 1. Requiring strict http: or https: protocol.
 * 2. Blocking internal/metadata hostnames immediately.
 * 3. Validating IP literals (IPv4, IPv6, IPv4-mapped IPv6) directly.
 * 4. Resolving DNS records via dns.promises.lookup({ all: true }) and rejecting
 *    any private, loopback, link-local, CGNAT, ULA, unspecified, multicast, or reserved IP.
 */
export async function assertSafeExternalUrl(urlStr: string): Promise<URL> {
  if (typeof urlStr !== "string" || urlStr.trim().length === 0) {
    throw new SsrfBlockedError("URL must be a non-empty string.");
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    throw new SsrfBlockedError("Invalid URL format.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Disallowed URL protocol '${parsed.protocol}'. Only http: and https: are permitted.`
    );
  }

  const rawHostname = parsed.hostname;
  if (!rawHostname) {
    throw new SsrfBlockedError("URL must include a valid hostname.");
  }

  // Strip brackets from IPv6 literals (URL.hostname preserves [ ... ] in Node)
  const unbracketed = rawHostname.replace(/^\[|\]$/g, "");

  if (isBlockedHostname(unbracketed)) {
    throw new SsrfBlockedError(
      `Outbound request to internal or metadata host '${unbracketed}' is blocked.`
    );
  }

  // Direct IP literal check (IPv4 or IPv6, including IPv4-mapped IPv6)
  const literalNoZone = unbracketed.split("%")[0];
  if (net.isIP(literalNoZone) !== 0) {
    assertPublicIp(unbracketed);
    return parsed;
  }

  // Resolve all A and AAAA records and validate EVERY resolved address
  let records: dns.LookupAddress[];
  try {
    records = await dns.promises.lookup(unbracketed, { all: true });
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : "DNS resolution failed";
    throw new SsrfBlockedError(
      `Outbound request blocked: failed to resolve hostname '${unbracketed}' (${reason}).`
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SsrfBlockedError(
      `Outbound request blocked: hostname '${unbracketed}' resolved to no IP addresses.`
    );
  }

  for (const rec of records) {
    assertPublicIp(rec.address);
  }

  return parsed;
}
