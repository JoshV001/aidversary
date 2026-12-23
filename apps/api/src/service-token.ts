import { SignJWT } from "jose";
import type { AppConfig } from "@aidversary/shared";

export function signServiceToken(config: AppConfig, missionId: string): Promise<string> {
  return new SignJWT({ missionId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(config.SERVICE_JWT_ISSUER)
    .setAudience(config.SERVICE_JWT_AUDIENCE)
    .setSubject("api")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(config.SERVICE_JWT_SECRET));
}
