import { Inject, Injectable } from "@nestjs/common";
import type { AppConfig } from "@aidversary/shared";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { LocalAuthService } from "./auth/local-auth.service";
import { ApiError } from "./errors";
import { discoveryUrl } from "./oidc-urls";
import { APP_CONFIG } from "./tokens";

export type ServiceIdentity = { sub: string; missionId: string };

@Injectable()
export class AuthService {
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(LocalAuthService) private readonly localAuth: LocalAuthService,
  ) {}

  async verifyHuman(token: string): Promise<JWTPayload> {
    try {
      if (this.localAuth.isLocal()) {
        const { payload } = await jwtVerify(token, this.localAuth.signingKey(), {
          issuer: this.config.LOCAL_AUTH_ISSUER ?? "aidversary-local",
          audience: this.localAuth.audience(),
          algorithms: ["HS256"],
        });
        return payload;
      }
      const { payload } = await jwtVerify(token, await this.keys(), {
        issuer: this.config.OIDC_ISSUER,
        audience: this.config.OIDC_AUDIENCE,
      });
      return payload;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("UNAUTHORIZED", "Invalid token", 401);
    }
  }

  async verifyService(token: string): Promise<ServiceIdentity> {
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(this.config.SERVICE_JWT_SECRET), {
        issuer: this.config.SERVICE_JWT_ISSUER,
        audience: this.config.SERVICE_JWT_AUDIENCE,
        algorithms: ["HS256"],
      });
      if (typeof payload.sub !== "string" || typeof payload.missionId !== "string") {
        throw new ApiError("UNAUTHORIZED", "Service token is missing missionId", 401);
      }
      return { sub: payload.sub, missionId: payload.missionId };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("UNAUTHORIZED", "Invalid service token", 401);
    }
  }

  private async keys(): Promise<ReturnType<typeof createRemoteJWKSet>> {
    if (this.jwks) return this.jwks;
    const uri = this.config.OIDC_JWKS_URI ?? (await this.discoverJwks());
    this.jwks = createRemoteJWKSet(new URL(uri));
    return this.jwks;
  }

  private async discoverJwks(): Promise<string> {
    const url = discoveryUrl(this.config);
    const response = await fetch(url);
    if (!response.ok) throw new ApiError("UNAUTHORIZED", "OIDC discovery failed", 401);
    const document = (await response.json()) as { jwks_uri?: string };
    if (!document.jwks_uri) throw new ApiError("UNAUTHORIZED", "OIDC discovery has no jwks_uri", 401);
    return document.jwks_uri;
  }
}
