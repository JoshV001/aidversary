import { DEV_ORG_ID, log, loadConfig } from "@aidversary/shared";
import { createApp } from "./create-app";
import { PrismaService } from "./prisma.service";
import { seedDev } from "./seed";

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const app = await createApp(config);
  if (config.SEED_DEV === "true") {
    await seedDev(app.get(PrismaService));
    log("info", "dev org seeded", { orgId: DEV_ORG_ID });
  }
  await app.listen(config.PORT, "0.0.0.0");
  log("info", "api listening", { port: config.PORT });
}

bootstrap().catch((error: unknown) => {
  log("error", "api failed to start", { name: error instanceof Error ? error.name : "unknown" });
  process.exit(1);
});
