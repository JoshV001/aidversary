import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth.service";
import { ControlService } from "../src/control.service";
import { GrcService } from "../src/grc.service";
import { EvidenceController, InternalController, MissionsController } from "../src/http";
import { PrismaService } from "../src/prisma.service";
import { APP_CONFIG } from "../src/tokens";

describe("finding severity reporting", () => {
  it("preserves all five severities across the HTTP write, list, and detail routes", async () => {
    const missionId = randomUUID();
    const orgId = randomUUID();
    const inputs = ["critical", "high", "medium", "low", "info"].map((severity) => ({
      id: randomUUID(),
      missionId,
      status: "candidate",
      title: "Synthetic finding",
      summary: "Reporting fixture only",
      severity,
      assetRefs: [],
      cweIds: [],
      attackTechniques: [],
    }));
    type StoredFinding = (typeof inputs)[number] & { createdAt: Date; updatedAt: Date };
    const rows = new Map<string, StoredFinding>();
    const prisma = {
      member: { findUnique: vi.fn().mockResolvedValue({}) },
      roleAssignment: { findMany: vi.fn().mockResolvedValue([{ role: "auditor" }]) },
      mission: { findUnique: vi.fn().mockResolvedValue({ id: missionId, orgId }) },
      org: { findUnique: vi.fn().mockResolvedValue({ settings: {} }) },
      findingControlMapping: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      finding: {
        create: async ({ data }: { data: (typeof inputs)[number] }) => {
          const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
          rows.set(data.id, row);
          return row;
        },
        findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
        findMany: async () => [...rows.values()],
      },
    };

    @Module({
      controllers: [EvidenceController, InternalController, MissionsController],
      providers: [
        ControlService,
        GrcService,
        { provide: PrismaService, useValue: prisma },
        { provide: APP_CONFIG, useValue: {} },
        {
          provide: AuthService,
          useValue: {
            verifyHuman: async () => ({ sub: "fixture-reader", org_id: orgId }),
            verifyService: async () => ({ sub: "fixture-writer", missionId }),
          },
        },
      ],
    })
    class FixtureModule {}

    const app: INestApplication = await NestFactory.create(FixtureModule, { logger: false, abortOnError: false });
    try {
      app.setGlobalPrefix("v1");
      await app.init();
      const client = request(app.getHttpServer());
      const authorize = (req: request.Test) => req.set("Authorization", "Bearer fixture");
      for (const input of inputs) {
        const { id, severity } = input;
        const result = await authorize(client.post("/v1/internal/findings")).send(input).expect(201);
        expect(result.body).toMatchObject({ id, severity });
        expect(rows.get(id)?.severity).toBe(severity);
        const detail = await authorize(client.get(`/v1/findings/${id}`)).expect(200);
        expect(detail.body).toMatchObject({ id, severity });
      }

      const list = await authorize(client.get(`/v1/missions/${missionId}/findings`)).expect(200);
      expect(list.body).toMatchObject({
        items: inputs.map(({ id, severity }) => ({ id, severity })),
        nextCursor: null,
      });
    } finally {
      await app.close();
    }
  });
});
