import { Controller, Delete, Get, HttpCode, Inject, Injectable, Param, Query, Req, UseGuards } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { ApiError } from "./errors";
import type { Actor } from "./guards";
import { JwtAuthGuard } from "./guards";
import { pageParams } from "./pagination";
import { PrismaService } from "./prisma.service";
import { assertAllowed } from "./rbac";

type Authed = Request & { user: Actor };

export type RevocationFacts = {
  actorId: string;
  target: { userId: string; role: string; missionId: string | null };
  /** Other org-wide platform_admin assignments that would remain after the revoke. */
  remainingAdmins: number;
};

/** Separation-of-duties guards for taking a role away. Pure so they can be unit tested. */
export function assertRevocable(facts: RevocationFacts): void {
  const { target } = facts;
  if (target.role !== "platform_admin") return;
  if (target.userId === facts.actorId) {
    throw new ApiError("FORBIDDEN_SOD", "Administrators cannot revoke their own admin role", 403, { role: target.role });
  }
  if (facts.remainingAdmins < 1) {
    throw new ApiError("FORBIDDEN_SOD", "The org must keep at least one platform admin", 403, { role: target.role });
  }
}

@Injectable()
export class RolesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(actor: Actor, orgId: string, query: { userId?: string; limit?: string }) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "role.list");
    const page = pageParams({ limit: query.limit });
    const rows = await this.prisma.roleAssignment.findMany({
      where: { orgId, ...(query.userId ? { userId: query.userId } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: page.limit,
    });
    return { items: rows.map(view) };
  }

  async revoke(actor: Actor, orgId: string, assignmentId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "role.revoke");
    const target = await this.prisma.roleAssignment.findFirst({ where: { id: assignmentId, orgId } });
    if (!target) throw new ApiError("NOT_FOUND", "Role assignment not found", 404);
    const remainingAdmins =
      target.role === "platform_admin"
        ? await this.prisma.roleAssignment.count({
            where: { orgId, role: "platform_admin", missionId: null, id: { not: target.id } },
          })
        : 0;
    assertRevocable({ actorId: actor.id, target, remainingAdmins });
    await this.prisma.roleAssignment.delete({ where: { id: target.id } });
    await this.prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId,
        missionId: target.missionId ?? undefined,
        actorType: "user",
        actorId: actor.id,
        action: "role.revoke",
        resourceType: "role_assignment",
        resourceId: target.id,
        payload: { userId: target.userId, role: target.role, missionId: target.missionId },
      },
    });
    return { revoked: true, ...view(target) };
  }

  private sameOrg(actor: Actor, orgId: string) {
    if (actor.orgId !== orgId) throw new ApiError("FORBIDDEN", "Org context does not match the path", 403);
  }
}

function view(row: { id: string; userId: string; role: string; missionId: string | null }) {
  return { id: row.id, userId: row.userId, role: row.role, missionId: row.missionId };
}

@Controller("orgs/:orgId/roles")
@UseGuards(JwtAuthGuard)
export class RolesController {
  constructor(@Inject(RolesService) private readonly roles: RolesService) {}

  @Get()
  list(
    @Req() request: Authed,
    @Param("orgId") orgId: string,
    @Query() query: { userId?: string; limit?: string },
  ) {
    return this.roles.list(request.user, orgId, query);
  }

  @Delete(":assignmentId")
  @HttpCode(200)
  revoke(@Req() request: Authed, @Param("orgId") orgId: string, @Param("assignmentId") assignmentId: string) {
    return this.roles.revoke(request.user, orgId, assignmentId);
  }
}
