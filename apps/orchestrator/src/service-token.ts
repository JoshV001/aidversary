import { jwtVerify, SignJWT, type JWTPayload } from "jose";

const ISSUER = "aidversary-internal";
const AUDIENCE = "aidversary-api-internal";

const key = (secret: string) => new TextEncoder().encode(secret);

export function signServiceToken(secret: string, missionId: string): Promise<string> {
  return new SignJWT({ missionId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject("orchestrator")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key(secret));
}

export async function verifyServiceToken(secret: string, token: string): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { issuer: ISSUER, audience: AUDIENCE });
    return payload;
  } catch {
    return null;
  }
}

export async function postInternal(
  apiUrl: string,
  secret: string,
  missionId: string,
  path: string,
  body: unknown,
): Promise<{ ok: boolean; status: number; text: string }> {
  const response = await fetch(`${apiUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await signServiceToken(secret, missionId)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}
