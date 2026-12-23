import { RequestMethod } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { AppConfig } from "@aidversary/shared";
import { AppModule } from "./app.module";
import { AllExceptionsFilter } from "./errors";

export async function createApp(config: AppConfig) {
  const app = await NestFactory.create(AppModule.register(config), { logger: false });
  app.setGlobalPrefix("v1", { exclude: [{ path: "healthz", method: RequestMethod.GET }] });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors({
    origin: config.CONSOLE_ORIGIN.split(",").map((origin) => origin.trim()),
    allowedHeaders: ["Authorization", "Content-Type", "X-Org-Id", "Last-Event-ID"],
  });
  await app.init();
  return app;
}
