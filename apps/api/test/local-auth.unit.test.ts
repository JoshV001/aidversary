import { describe, expect, it } from "vitest";
import { generateBootstrapKey, hashSecret, verifySecret } from "../src/auth/crypto";

describe("local auth crypto", () => {
  it("hashes secrets without storing the plaintext", async () => {
    const key = generateBootstrapKey();
    const hashed = await hashSecret(key);
    expect(hashed).not.toContain(key);
    expect(await verifySecret(key, hashed)).toBe(true);
    expect(await verifySecret("other-key", hashed)).toBe(false);
  });
});
