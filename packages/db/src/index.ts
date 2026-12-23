import { PrismaClient } from "@prisma/client";

const APPEND_ONLY = new Set(["update", "updateMany", "delete", "deleteMany", "upsert"]);

export function createPrismaClient(datasourceUrl?: string): PrismaClient {
  const client = new PrismaClient({
    datasources: datasourceUrl ? { db: { url: datasourceUrl } } : undefined,
  });
  client.$use(async (params, next) => {
    if (params.model === "AuditEvent" && APPEND_ONLY.has(params.action)) {
      throw new Error("AuditEvent is append-only");
    }
    return next(params);
  });
  return client;
}

export { PrismaClient };
