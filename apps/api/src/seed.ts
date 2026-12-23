import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { loadLabTargets } from "@aidversary/lab-catalog";
import { DEV_LAB_MISSION_ID, DEV_ORG_ID, DEV_USERS } from "@aidversary/shared";

function seedAssetHost(): string {
  const override = (process.env.AIDVERSARY_SEED_ASSET_HOST ?? "").trim();
  if (override) return override;
  const targets = loadLabTargets();
  const preferred = targets.find((target) => target.groundTruth) ?? targets[0];
  return preferred?.host ?? "lab-target";
}

function seedModelProfiles() {
  const redModel = (process.env.AIDVERSARY_SEED_RED_MODEL ?? "").trim() || "smollm2:135m";
  const validatorModel = (process.env.AIDVERSARY_SEED_VALIDATOR_MODEL ?? "").trim() || "smollm2-fix:135m";
  const providerId = (process.env.AIDVERSARY_SEED_PROVIDER_ID ?? "").trim() || "ollama";
  return {
    red: { providerId, model: redModel },
    validator: { providerId, model: validatorModel },
  };
}

export async function seedDev(prisma: PrismaClient): Promise<void> {
  await prisma.org.upsert({
    where: { id: DEV_ORG_ID },
    update: { name: "Lab" },
    create: { id: DEV_ORG_ID, name: "Lab" },
  });

  const modelProfiles = seedModelProfiles();
  const scope = {
    assets: [{ kind: "host", value: seedAssetHost() }],
    exclusions: [],
    impactTierMax: "observe",
    approvers: [],
    modelProfiles,
  };
  const budgets = { maxTargets: 50, maxToolCalls: 5000, maxModelUsd: 25, maxSandboxMinutes: 120 };
  await prisma.mission.upsert({
    where: { id: DEV_LAB_MISSION_ID },
    update: { name: "Lab sample", orgId: DEV_ORG_ID },
    create: {
      id: DEV_LAB_MISSION_ID,
      schemaVersion: "0.1.0",
      orgId: DEV_ORG_ID,
      name: "Lab sample",
      status: "draft",
      impactTierMax: "observe",
      scope,
      modelProfiles,
      budgets,
      createdBy: DEV_USERS[1].userId,
      killSwitchArmed: true,
    },
  });

  for (const user of DEV_USERS) {
    await prisma.member.upsert({
      where: { orgId_userId: { orgId: DEV_ORG_ID, userId: user.userId } },
      update: { displayName: user.name },
      create: {
        id: randomUUID(),
        orgId: DEV_ORG_ID,
        userId: user.userId,
        displayName: user.name,
        email: `${user.name.toLowerCase().replace(/\s+/g, ".")}@lab.local`,
      },
    });
    const missionId = user.missionScoped ? DEV_LAB_MISSION_ID : null;
    const existing = await prisma.roleAssignment.findFirst({
      where: { orgId: DEV_ORG_ID, userId: user.userId, role: user.role, missionId },
    });
    if (existing) continue;
    await prisma.roleAssignment.create({
      data: {
        id: randomUUID(),
        orgId: DEV_ORG_ID,
        userId: user.userId,
        role: user.role,
        missionId,
      },
    });
  }
}
