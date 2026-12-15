import crypto from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP: Record<string, number> = Object.fromEntries(
  BASE32_ALPHABET.split("").map((ch, idx) => [ch, idx])
);

/**
 * Encodes a binary Buffer into an unpadded RFC 4648 Base32 string.
 */
export function base32Encode(buf: Buffer): string {
  if (!Buffer.isBuffer(buf)) {
    throw new TypeError("base32Encode expects a Buffer");
  }
  if (buf.length === 0) return "";

  let output = "";
  let bits = 0;
  let value = 0;

  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  }

  return output;
}

/**
 * Decodes an RFC 4648 Base32 string into a Buffer.
 * Ignores spaces and hyphens, is case-insensitive, strips trailing '=' padding,
 * and validates that all characters belong to A-Z2-7.
 */
export function base32Decode(str: string): Buffer {
  if (typeof str !== "string") {
    throw new TypeError("base32Decode expects a string");
  }

  const normalized = str.replace(/[\s-]+/g, "").replace(/=+$/, "").toUpperCase();
  if (normalized.length === 0) {
    return Buffer.alloc(0);
  }

  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const idx = BASE32_LOOKUP[ch];
    if (idx === undefined) {
      throw new Error(`Invalid Base32 character '${ch}' at position ${i}`);
    }

    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates a cryptographically random Base32-encoded TOTP secret.
 */
export function generateTotpSecret(bytes = 20): string {
  if (!Number.isInteger(bytes) || bytes <= 0) {
    throw new RangeError("TOTP secret byte length must be a positive integer");
  }
  return base32Encode(crypto.randomBytes(bytes));
}

/**
 * Builds an otpauth:// URI compatible with standard authenticator apps.
 */
export function buildOtpAuthUri(
  secret: string,
  email: string,
  issuer = "BizArc"
): string {
  const normalizedSecret = secret.replace(/[\s-]+/g, "").replace(/=+$/, "").toUpperCase();
  const encIssuer = encodeURIComponent(issuer);
  const encEmail = encodeURIComponent(email);
  return `otpauth://totp/${encIssuer}:${encEmail}?secret=${encodeURIComponent(
    normalizedSecret
  )}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * Generates an RFC 6238 HMAC-SHA1 TOTP code for the given Base32 secret and timestamp.
 */
export function generateTotpCode(
  secret: string,
  timeMs = Date.now(),
  stepSeconds = 30,
  digits = 6
): string {
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new RangeError("stepSeconds must be a positive number");
  }
  if (!Number.isInteger(digits) || digits < 1 || digits > 10) {
    throw new RangeError("digits must be an integer between 1 and 10");
  }

  const key = base32Decode(secret);
  if (key.length === 0) {
    throw new Error("TOTP secret cannot be empty");
  }

  const step = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(Math.max(0, step)));

  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const modulus = 10 ** digits;
  return String(binary % modulus).padStart(digits, "0");
}

/**
 * Verifies a TOTP code in constant time across [-windowSteps, +windowSteps].
 * Rejects malformed or non-N-digit codes cleanly without throwing.
 */
export function verifyTotpCode(
  secret: string,
  code: string,
  windowSteps = 1,
  timeMs = Date.now(),
  stepSeconds = 30,
  digits = 6
): boolean {
  if (typeof secret !== "string" || typeof code !== "string") {
    return false;
  }
  if (!Number.isInteger(digits) || digits < 1 || digits > 10) {
    return false;
  }
  if (!Number.isInteger(windowSteps) || windowSteps < 0) {
    return false;
  }

  const trimmedCode = code.trim();
  if (!new RegExp(`^\\d{${digits}}$`).test(trimmedCode)) {
    return false;
  }

  try {
    const key = base32Decode(secret);
    if (key.length === 0) {
      return false;
    }

    const expectedBuf = Buffer.from(trimmedCode, "utf8");
    let matched = false;

    for (let offset = -windowSteps; offset <= windowSteps; offset++) {
      const candidate = generateTotpCode(
        secret,
        timeMs + offset * stepSeconds * 1000,
        stepSeconds,
        digits
      );
      const candidateBuf = Buffer.from(candidate, "utf8");
      if (
        candidateBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(candidateBuf, expectedBuf)
      ) {
        matched = true;
      }
    }

    return matched;
  } catch {
    return false;
  }
}
