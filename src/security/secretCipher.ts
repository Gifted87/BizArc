import crypto from "node:crypto";

const CIPHER_PREFIX = "enc:v1:";
const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const DEV_FALLBACK_KEY = "bizarc-dev-only-deterministic-secret-do-not-use-in-production";

let devWarningLogged = false;

function deriveKey(): Buffer {
  const rawKey = process.env.ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!rawKey) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "[secretCipher] ENCRYPTION_KEY or JWT_SECRET must be set in production environment."
      );
    }
    if (!devWarningLogged) {
      devWarningLogged = true;
      console.warn(
        "[secretCipher] WARNING: Neither ENCRYPTION_KEY nor JWT_SECRET is set; using deterministic dev-only encryption key."
      );
    }
    return crypto.createHash("sha256").update(DEV_FALLBACK_KEY).digest();
  }

  return crypto.createHash("sha256").update(rawKey).digest();
}

export function isEncryptedSecret(value: string): boolean {
  return typeof value === "string" && value.startsWith(CIPHER_PREFIX);
}

export function encryptSecret(plaintext: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!isEncryptedSecret(ciphertext)) {
    return ciphertext;
  }

  const payload = ciphertext.slice(CIPHER_PREFIX.length);
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("[secretCipher] Malformed encrypted secret payload.");
  }

  const [ivHex, authTagHex, encryptedHex] = parts;
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const encrypted = Buffer.from(encryptedHex, "hex");

  const key = deriveKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString("utf8");
}
