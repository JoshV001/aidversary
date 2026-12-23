import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import type { Actor } from "./guards";
import { JwtAuthGuard } from "./guards";
import { GrcService } from "./grc.service";

type Authed = Request & { user: Actor };

@Controller()
@UseGuards(JwtAuthGuard)
export class GrcController {
  constructor(@Inject(GrcService) private readonly grc: GrcService) {}

  @Get("grc/frameworks")
  frameworks(@Req() request: Authed) {
    return this.grc.listFrameworks(request.user);
  }

  @Get("grc/frameworks/:id")
  framework(@Req() request: Authed, @Param("id") id: string) {
    return this.grc.getFramework(request.user, id);
  }

  @Get("grc/coverage")
  coverage(@Req() request: Authed, @Query("framework") framework?: string, @Query("missionId") missionId?: string) {
    return this.grc.coverage(request.user, { framework, missionId });
  }

  @Get("grc/export")
  async export(
    @Req() request: Authed,
    @Res({ passthrough: true }) response: Response,
    @Query() query: { format?: string; framework?: string; missionId?: string; view?: string },
  ) {
    const result = await this.grc.export(request.user, query);
    response.setHeader("Content-Type", result.contentType);
    response.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    return typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
  }

  @Get("findings/:id/mappings")
  mappings(@Req() request: Authed, @Param("id") id: string) {
    return this.grc.listFindingMappings(request.user, id);
  }

  @Post("findings/:id/mappings")
  @HttpCode(201)
  addMapping(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.grc.addMapping(request.user, id, body);
  }

  @Delete("findings/:id/mappings/:framework/:controlId")
  @HttpCode(200)
  removeMapping(
    @Req() request: Authed,
    @Param("id") id: string,
    @Param("framework") framework: string,
    @Param("controlId") controlId: string,
  ) {
    return this.grc.removeMapping(request.user, id, framework, controlId);
  }

  @Post("missions/:id/grc/remap")
  @HttpCode(200)
  remap(@Req() request: Authed, @Param("id") id: string) {
    return this.grc.remapMission(request.user, id);
  }
}
