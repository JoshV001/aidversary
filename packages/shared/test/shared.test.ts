import { describe, expect, it } from "vitest";
import { createSecrets, decodeSecretsKey, encryptSecret, decryptSecret, openSecrets, redact } from "../src/index";

describe("secrets", () => {
  const key = decodeSecretsKey(Buffer.from("local-dev-secrets-key-32bytes!!!").toString("base64"));

  it("round-trips ciphertext and never returns plaintext from the stored record", async () => {
    const memory = new Map<string, string>();
    const secrets = createSecrets(key, {
      async put(record) {
        memory.set(record.id, record.ciphertext);
      },
      async get(id) {
        return memory.get(id) ?? null;
      },
      async delete(id) {
        memory.delete(id);
      },
    });
    const stored = await secrets.put("sk-test-value");
    expect(stored.ciphertext).not.toContain("sk-test-value");
    expect(memory.get(stored.id)).toBe(stored.ciphertext);
    expect(await secrets.get(stored.id)).toBe("sk-test-value");
    await secrets.delete(stored.id);
    expect(await secrets.get(stored.id)).toBeNull();
  });

  it("rejects a short key and redacts secret-shaped log fields", () => {
    expect(() => decodeSecretsKey("nope")).toThrow(/SECRETS_KEY/);
    expect(decryptSecret(key, encryptSecret(key, "abc"))).toBe("abc");
    expect(() => openSecrets("azure-key-vault", null)).toThrow(/not configured/);
    expect(() => openSecrets("vault", null)).toThrow(/not configured/);
    expect(redact({ authorization: "Bearer secret", name: "lead", nested: { apiKey: "k" } })).toEqual({
      authorization: "[redacted]",
      name: "lead",
      nested: { apiKey: "[redacted]" },
    });
  });
});
