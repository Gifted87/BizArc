import dns from "node:dns";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
} from "../src/security/secretCipher.js";
import {
  assertSafeExternalUrl,
  SsrfBlockedError,
} from "../src/security/ssrfGuard.js";
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from "../src/security/totp.js";
import {
  executeLlmCall,
  getLlmRuntimeConfig,
  LlmProviderNotConfiguredError,
  LlmSimulationForbiddenError,
  setLlmRuntimeConfig,
} from "../src/llm/llmEngine.js";

describe("Security Invariants", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("secretCipher (AES-256-GCM)", () => {
    it("round-trips plaintext including special characters and unicode with enc:v1: prefix", () => {
      const plaintext = "sk_live_bizarc!@#$%^&*()_+-=[]{}|;:',.<>?/🔐🚀日本語";
      const ciphertext = encryptSecret(plaintext);

      expect(ciphertext).not.toBe(plaintext);
      expect(ciphertext.startsWith("enc:v1:")).toBe(true);
      expect(isEncryptedSecret(ciphertext)).toBe(true);
      expect(isEncryptedSecret(plaintext)).toBe(false);

      const decrypted = decryptSecret(ciphertext);
      expect(decrypted).toBe(plaintext);
    });

    it("produces distinct ciphertexts for identical plaintext due to unique random 12-byte IV", () => {
      const plaintext = "circle_entity_secret_identical_input";
      const cipherA = encryptSecret(plaintext);
      const cipherB = encryptSecret(plaintext);

      expect(cipherA).not.toBe(cipherB);
      expect(decryptSecret(cipherA)).toBe(plaintext);
      expect(decryptSecret(cipherB)).toBe(plaintext);

      const ivA = cipherA.slice("enc:v1:".length).split(":")[0];
      const ivB = cipherB.slice("enc:v1:".length).split(":")[0];
      expect(ivA).toHaveLength(24); // 12 bytes in hex
      expect(ivB).toHaveLength(24);
      expect(ivA).not.toBe(ivB);
    });

    it("throws when ciphertext, authTag, or payload structure is tampered", () => {
      const ciphertext = encryptSecret("sensitive-api-credential-2026");
      const parts = ciphertext.slice("enc:v1:".length).split(":");
      expect(parts).toHaveLength(3);

      const [ivHex, authTagHex, encryptedHex] = parts;
      const flipFirstChar = (hex: string) =>
        (hex[0] === "a" ? "b" : "a") + hex.slice(1);

      const tamperedAuthTag = `enc:v1:${ivHex}:${flipFirstChar(authTagHex)}:${encryptedHex}`;
      const tamperedCiphertext = `enc:v1:${ivHex}:${authTagHex}:${flipFirstChar(encryptedHex)}`;
      const malformedPayload = "enc:v1:invalid";

      expect(() => decryptSecret(tamperedAuthTag)).toThrow();
      expect(() => decryptSecret(tamperedCiphertext)).toThrow();
      expect(() => decryptSecret(malformedPayload)).toThrow();
    });
  });

  describe("ssrfGuard (Outbound URL & DNS-Rebinding Protection)", () => {
    const blockedUrls = [
      "http://127.0.0.1",
      "http://localhost",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5",
      "http://192.168.1.1",
      "http://[::1]",
      "ftp://example.com",
    ];

    it.each(blockedUrls)("blocks unsafe or internal URL: %s", async (url) => {
      await expect(assertSafeExternalUrl(url)).rejects.toBeInstanceOf(
        SsrfBlockedError
      );
    });

    it("allows valid public URLs when DNS resolves to a public IP", async () => {
      const lookupSpy = vi
        .spyOn(dns.promises, "lookup")
        .mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as any);

      const parsed = await assertSafeExternalUrl(
        "https://api.example.com/webhook"
      );

      expect(parsed).toBeInstanceOf(URL);
      expect(parsed.protocol).toBe("https:");
      expect(parsed.hostname).toBe("api.example.com");
      expect(parsed.pathname).toBe("/webhook");
      expect(lookupSpy).toHaveBeenCalledWith("api.example.com", { all: true });
    });

    it("blocks DNS-rebinding when a public-looking hostname resolves to 127.0.0.1", async () => {
      vi.spyOn(dns.promises, "lookup").mockResolvedValue([
        { address: "127.0.0.1", family: 4 },
      ] as any);

      await expect(
        assertSafeExternalUrl("https://rebind.example.com/webhook")
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    });
  });

  describe("totp (RFC 6238 Two-Factor Authentication)", () => {
    it("generates a valid Base32 secret and round-trips base32Encode/base32Decode", () => {
      const secret = generateTotpSecret();
      expect(secret).toMatch(/^[A-Z2-7]+$/);
      expect(secret.length).toBeGreaterThanOrEqual(26);

      const decoded = base32Decode(secret);
      expect(Buffer.isBuffer(decoded)).toBe(true);
      expect(decoded.length).toBeGreaterThanOrEqual(16);
      expect(base32Encode(decoded)).toBe(secret);
    });

    it("formats an otpauth://totp/ URI with issuer, account email, and secret", () => {
      const secret = generateTotpSecret();
      const uri = buildOtpAuthUri(secret, "alice@bizarc.io", "BizArc");

      expect(uri.startsWith("otpauth://totp/")).toBe(true);
      const parsed = new URL(uri);
      expect(parsed.searchParams.get("secret")).toBe(secret);
      expect(parsed.searchParams.get("issuer")).toBe("BizArc");
      expect(decodeURIComponent(parsed.pathname)).toContain("alice@bizarc.io");
    });

    it("verifies current and adjacent-step codes, and rejects expired or invalid codes", () => {
      const secret = generateTotpSecret();
      const nowMs = 1_700_000_000_000;

      const currentCode = generateTotpCode(secret, nowMs);
      expect(currentCode).toMatch(/^\d{6}$/);
      expect(verifyTotpCode(secret, currentCode, 1, nowMs)).toBe(true);

      // Adjacent steps (-30s and +30s) should pass with windowSteps = 1
      const prevStepCode = generateTotpCode(secret, nowMs - 30_000);
      const nextStepCode = generateTotpCode(secret, nowMs + 30_000);
      expect(verifyTotpCode(secret, prevStepCode, 1, nowMs)).toBe(true);
      expect(verifyTotpCode(secret, nextStepCode, 1, nowMs)).toBe(true);

      // Expired code (+120s = 4 steps away) must fail with windowSteps = 1
      expect(verifyTotpCode(secret, currentCode, 1, nowMs + 120_000)).toBe(
        false
      );

      // Wrong numeric and non-numeric codes must fail
      const wrongNumeric = currentCode === "000000" ? "999999" : "000000";
      expect(verifyTotpCode(secret, wrongNumeric, 1, nowMs)).toBe(false);
      expect(verifyTotpCode(secret, "abcdef", 1, nowMs)).toBe(false);
    });
  });

  describe("LLM Simulation Gating (Real vs Demo Tenant)", () => {
    it("forces live mode & rejects simulation for real/new tenants while allowing demo toggle on org_halcyon", async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevOpenRouter = process.env.OPENROUTER_API_KEY;
      const prevLlm = process.env.LLM_API_KEY;
      const prevGemini = process.env.GEMINI_API_KEY;
      const prevOpenAi = process.env.OPENAI_API_KEY;

      process.env.NODE_ENV = "production";
      delete process.env.OPENROUTER_API_KEY;
      delete process.env.LLM_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.OPENAI_API_KEY;

      const realTenant = `org_real_acme_${Date.now()}`;
      try {
        const realCfg = getLlmRuntimeConfig(realTenant);
        expect(realCfg.mode).toBe("live");
        expect(realCfg.simulationAllowed).toBe(false);
        expect(realCfg.configured).toBe(false);

        expect(() => setLlmRuntimeConfig({ mode: "simulation" }, realTenant)).toThrow(
          LlmSimulationForbiddenError
        );

        await expect(
          executeLlmCall([{ role: "user", content: "hi" }], undefined, undefined, realTenant)
        ).rejects.toBeInstanceOf(LlmProviderNotConfiguredError);

        const demoCfg = getLlmRuntimeConfig("org_halcyon");
        expect(demoCfg.simulationAllowed).toBe(true);
        const liveDemo = setLlmRuntimeConfig({ mode: "live" }, "org_halcyon");
        expect(liveDemo.mode).toBe("live");
        expect(liveDemo.simulationAllowed).toBe(true);
        const simDemo = setLlmRuntimeConfig({ mode: "simulation" }, "org_halcyon");
        expect(simDemo.mode).toBe("simulation");
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        if (prevOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = prevOpenRouter;
        if (prevLlm !== undefined) process.env.LLM_API_KEY = prevLlm;
        if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
        if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
      }
    });
  });
});
