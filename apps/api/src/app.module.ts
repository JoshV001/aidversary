import "reflect-metadata";
import { DynamicModule, Module } from "@nestjs/common";
import type { AppConfig } from "@aidversary/shared";
import { LocalAuthController } from "./auth/local-auth.controller";
import { LocalAuthService } from "./auth/local-auth.service";
import { AuthService } from "./auth.service";
import { BenchmarkService } from "./benchmark.service";
import { ControlService } from "./control.service";
import { GrcController } from "./grc.controller";
import { GrcService } from "./grc.service";
import { JwtAuthGuard, ServiceAuthGuard } from "./guards";
import { BenchmarkController, EvidenceController, HealthController, InternalController, MissionsController, OpsController, OrgsController } from "./http";
import { RolesController, RolesService } from "./roles";
import { PrismaService } from "./prisma.service";
import { APP_CONFIG } from "./tokens";

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, LocalAuthController, OrgsController, MissionsController, EvidenceController, OpsController, BenchmarkController, InternalController, RolesController, GrcController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        PrismaService,
        LocalAuthService,
        AuthService,
        GrcService,
        ControlService,
        BenchmarkService,
        RolesService,
        JwtAuthGuard,
        ServiceAuthGuard,
      ],
    };
  }
}
