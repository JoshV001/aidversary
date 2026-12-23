import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { ApiError } from "./errors";
import { AuthService } from "./auth.service";
import { PrismaService } from "./prisma.service";
import { isRole, type Assignment } from "./rbac";

export type Actor = { id: string; orgId: string; assignments: Assignment[] };

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: Actor }>();
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new ApiError("UNAUTHORIZED", "Missing bearer token", 401);
    }
    const payload = await this.auth.verifyHuman(header.slice("Bearer ".length).trim());
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      throw new ApiError("UNAUTHORIZED", "Token has no subject", 401);
    }
    const headerOrgValue = request.headers["x-org-id"];
    const headerOrg = Array.isArray(headerOrgValue) ? headerOrgValue[0] : headerOrgValue;
    const claimOrg = typeof payload.org_id === "string" ? payload.org_id : undefined;
    if (headerOrg && claimOrg && headerOrg !== claimOrg) {
      throw new ApiError("FORBIDDEN", "Org context does not match token", 403);
    }
    const orgId = headerOrg || claimOrg;
    if (!orgId) throw new ApiError("UNAUTHORIZED", "Missing org context", 401);
    const member = await this.prisma.member.findUnique({
      where: { orgId_userId: { orgId, userId: payload.sub } },
    });
    if (!member) throw new ApiError("FORBIDDEN", "Not a member of this org", 403);
    const roles = await this.prisma.roleAssignment.findMany({ where: { orgId, userId: payload.sub } });
    const assignments: Assignment[] = [];
    for (const role of roles) {
      if (!isRole(role.role)) continue;
      assignments.push({ role: role.role, missionId: role.missionId });
    }
    request.user = { id: payload.sub, orgId, assignments };
    return true;
  }
}

@Injectable()
export class ServiceAuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { service?: { sub: string; missionId: string } }>();
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new ApiError("UNAUTHORIZED", "Missing service token", 401);
    }
    request.service = await this.auth.verifyService(header.slice("Bearer ".length).trim());
    return true;
  }
}
