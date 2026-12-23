import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import type { AppConfig } from "@aidversary/shared";
import { APP_CONFIG } from "./tokens";

const APPEND_ONLY = new Set(["update", "updateMany", "delete", "deleteMany", "upsert"]);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super({ datasources: { db: { url: config.DATABASE_URL } } });
    this.$use(async (params, next) => {
      if (params.model === "AuditEvent" && APPEND_ONLY.has(params.action)) {
        throw new Error("AuditEvent is append-only");
      }
      return next(params);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
