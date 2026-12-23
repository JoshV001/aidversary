import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;

function scryptAsync(plaintext: string, salt: Buffer, keylen: number, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(plaintext, salt, keylen, { N: n, r, p }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

export function generateBootstrapKey(): string {
  return randomBytes(24).toString("base64url");
}

export async function hashSecret(plaintext: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(plaintext, salt, KEY_LEN, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifySecret(plaintext: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4] ?? "", "base64url");
  const expected = Buffer.from(parts[5] ?? "", "base64url");
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || salt.length === 0 || expected.length === 0) {
    return false;
  }
  const derived = await scryptAsync(plaintext, salt, expected.length, n, r, p);
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
