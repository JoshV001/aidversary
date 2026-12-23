import { randomUUID } from "node:crypto";
import { Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { SignJWT } from "jose";
import { decryptSecret, DEV_ORG_ID, encryptSecret, log, type AppConfig } from "@aidversary/shared";
import { z } from "zod";
import { ApiError, zodDetails } from "../errors";
import { PrismaService } from "../prisma.service";
import { APP_CONFIG } from "../tokens";
import { generateBootstrapKey, hashSecret, verifySecret } from "./crypto";

const INSTALL_ID = "default";
const USERNAME = /^[a-zA-Z0-9._-]{2,64}$/;

const setupSchema = z.object({
  bootstrapKey: z.string().min(1),
  username: z.string().regex(USERNAME),
  password: z.string().min(8).max(256),
});

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

type AttemptBucket = { count: number; resetAt: number };

@Injectable()
export class LocalAuthService implements OnModuleInit {
  private readonly attempts = new Map<string, AttemptBucket>();
  private announced = false;
  private installing: Promise<{
    id: string;
    bootstrapKeyHash: string | null;
    bootstrapKeyCiphertext: string | null;
    initializedAt: Date | null;
  }> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  isLocal(): boolean {
    return this.config.AUTH_MODE === "local";
  }

  async onModuleInit(): Promise<void> {
    if (this.isLocal()) await this.ensureInstall();
  }

  async status(): Promise<{ mode: "local" | "oidc"; initialized: boolean; needsSetup: boolean }> {
    if (!this.isLocal()) return { mode: "oidc", initialized: true, needsSetup: false };
    const install = await this.ensureInstall();
    const initialized = Boolean(install.initializedAt);
    return { mode: "local", initialized, needsSetup: !initialized };
  }

  async setup(body: unknown, clientKey: string): Promise<{ ok: true }> {
    this.assertLocal();
    this.guardAttempts(clientKey);
    const parsed = setupSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("VALIDATION", "Setup request is invalid", 400, zodDetails(parsed.error.issues));
    }
    const install = await this.ensureInstall();
    if (install.initializedAt) {
      throw new ApiError("CONFLICT_STATE", "This install is already initialized", 409);
    }
    if (!install.bootstrapKeyHash || !(await verifySecret(parsed.data.bootstrapKey, install.bootstrapKeyHash))) {
      this.recordFailure(clientKey);
      throw new ApiError("FORBIDDEN", "The first-launch key is incorrect", 403);
    }

    const orgId = this.config.LOCAL_AUTH_ORG_ID ?? DEV_ORG_ID;
    const userId = randomUUID();
    const operatorId = randomUUID();
    const passwordHash = await hashSecret(parsed.data.password);

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.localAuthInstall.findUnique({ where: { id: INSTALL_ID } });
      if (current?.initializedAt) {
        throw new ApiError("CONFLICT_STATE", "This install is already initialized", 409);
      }
      await tx.org.upsert({
        where: { id: orgId },
        update: {},
        create: { id: orgId, name: this.config.LOCAL_AUTH_ORG_NAME ?? "AIdversary" },
      });
      await tx.member.create({
        data: {
          id: randomUUID(),
          orgId,
          userId,
          displayName: parsed.data.username,
        },
      });
      await tx.roleAssignment.create({
        data: {
          id: randomUUID(),
          orgId,
          userId,
          role: "engagement_lead",
          missionId: null,
        },
      });
      await tx.localOperator.create({
        data: {
          id: operatorId,
          username: parsed.data.username,
          passwordHash,
          userId,
          orgId,
          displayName: parsed.data.username,
        },
      });
      await tx.localAuthInstall.update({
        where: { id: INSTALL_ID },
        data: {
          initializedAt: new Date(),
          bootstrapKeyHash: null,
          bootstrapKeyCiphertext: null,
        },
      });
    });

    this.clearFailures(clientKey);
    log("info", "local operator initialized", { username: parsed.data.username, orgId });
    return { ok: true };
  }

  async login(body: unknown, clientKey: string): Promise<{ access_token: string; token_type: "Bearer"; expires_in: number }> {
    this.assertLocal();
    this.guardAttempts(clientKey);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("VALIDATION", "Sign-in request is invalid", 400, zodDetails(parsed.error.issues));
    }
    const install = await this.ensureInstall();
    if (!install.initializedAt) {
      throw new ApiError("FORBIDDEN", "Complete first-launch setup before signing in", 403);
    }
    const operator = await this.prisma.localOperator.findUnique({ where: { username: parsed.data.username } });
    const passwordOk = operator ? await verifySecret(parsed.data.password, operator.passwordHash) : false;
    if (!operator || !passwordOk) {
      this.recordFailure(clientKey);
      throw new ApiError("UNAUTHORIZED", "Username or password is incorrect", 401);
    }
    this.clearFailures(clientKey);
    const expiresIn = this.config.LOCAL_AUTH_TTL_SECONDS ?? 3600;
    const accessToken = await new SignJWT({
      org_id: operator.orgId,
      name: operator.displayName ?? operator.username,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(operator.userId)
      .setIssuer(this.config.LOCAL_AUTH_ISSUER ?? "aidversary-local")
      .setAudience(this.audience())
      .setIssuedAt()
      .setExpirationTime(`${expiresIn}s`)
      .sign(this.signingKey());
    return { access_token: accessToken, token_type: "Bearer", expires_in: expiresIn };
  }

  signingKey(): Uint8Array {
    return new TextEncoder().encode(this.config.SERVICE_JWT_SECRET);
  }

  audience(): string {
    return this.config.LOCAL_AUTH_AUDIENCE ?? this.config.OIDC_AUDIENCE;
  }

  private assertLocal(): void {
    if (!this.isLocal()) throw new ApiError("NOT_FOUND", "Local auth is not enabled", 404);
  }

  private async ensureInstall() {
    if (!this.installing) {
      this.installing = this.loadOrCreateInstall().finally(() => {
        this.installing = null;
      });
    }
    return this.installing;
  }

  private async loadOrCreateInstall() {
    const existing = await this.prisma.localAuthInstall.findUnique({ where: { id: INSTALL_ID } });
    if (existing?.initializedAt) return existing;
    if (existing?.bootstrapKeyHash && existing.bootstrapKeyCiphertext) {
      this.announceBootstrapKey(decryptSecret(this.config.secretsKey, existing.bootstrapKeyCiphertext), false);
      return existing;
    }
    const bootstrapKey = generateBootstrapKey();
    const created = await this.prisma.localAuthInstall.upsert({
      where: { id: INSTALL_ID },
      update: {
        bootstrapKeyHash: await hashSecret(bootstrapKey),
        bootstrapKeyCiphertext: encryptSecret(this.config.secretsKey, bootstrapKey),
        initializedAt: null,
      },
      create: {
        id: INSTALL_ID,
        bootstrapKeyHash: await hashSecret(bootstrapKey),
        bootstrapKeyCiphertext: encryptSecret(this.config.secretsKey, bootstrapKey),
      },
    });
    this.announceBootstrapKey(bootstrapKey, true);
    return created;
  }

  private announceBootstrapKey(bootstrapKey: string, generated: boolean): void {
    if (this.announced && !generated) return;
    this.announced = true;
    const headline = generated ? "AIdversary first-launch key generated" : "AIdversary first-launch key still required";
    process.stdout.write(
      `\n${headline}\nType this key on the first-launch screen. It is shown only in the API process output.\n${bootstrapKey}\n\n`,
    );
  }

  private guardAttempts(clientKey: string): void {
    const now = Date.now();
    const bucket = this.attempts.get(clientKey);
    if (!bucket || bucket.resetAt <= now) return;
    if (bucket.count >= 8) {
      throw new ApiError("FORBIDDEN", "Too many failed attempts. Try again later.", 429);
    }
  }

  private recordFailure(clientKey: string): void {
    const now = Date.now();
    const bucket = this.attempts.get(clientKey);
    if (!bucket || bucket.resetAt <= now) {
      this.attempts.set(clientKey, { count: 1, resetAt: now + 15 * 60 * 1000 });
      return;
    }
    bucket.count += 1;
  }

  private clearFailures(clientKey: string): void {
    this.attempts.delete(clientKey);
  }
}
