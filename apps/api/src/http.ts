import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Sse, UseGuards } from "@nestjs/common";
import type { MessageEvent } from "@nestjs/common";
import type { Request } from "express";
import { Observable } from "rxjs";
import { deltaGraph, terminalMissionStatus, type AgentMap } from "./agent-map";
import { BenchmarkService } from "./benchmark.service";
import { ControlService, type FindingListQuery, type MissionListQuery, type OrgAuditQuery } from "./control.service";
import { ApiError } from "./errors";
import type { Actor } from "./guards";
import { JwtAuthGuard, ServiceAuthGuard } from "./guards";
import type { PageQuery } from "./pagination";

type Authed = Request & { user: Actor };
type ServiceRequest = Request & { service: { sub: string; missionId: string } };

@Controller("orgs/:orgId")
@UseGuards(JwtAuthGuard)
export class OrgsController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Get()
  get(@Req() request: Authed, @Param("orgId") orgId: string) {
    return this.control.getOrg(request.user, orgId);
  }

  @Post("members")
  @HttpCode(201)
  members(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.control.createMember(request.user, orgId, body);
  }

  @Put("roles")
  roles(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.control.assignRole(request.user, orgId, body);
  }

  @Get("model-profiles")
  getProfiles(@Req() request: Authed, @Param("orgId") orgId: string) {
    return this.control.getProfiles(request.user, orgId);
  }

  @Put("model-profiles")
  putProfiles(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.control.putProfiles(request.user, orgId, body);
  }

  @Get("provider-keys")
  listKeys(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: PageQuery) {
    return this.control.listProviderKeys(request.user, orgId, query);
  }

  @Post("provider-keys")
  @HttpCode(201)
  createKey(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.control.createProviderKey(request.user, orgId, body);
  }

  @Delete("provider-keys/:id")
  @HttpCode(204)
  deleteKey(@Req() request: Authed, @Param("orgId") orgId: string, @Param("id") id: string) {
    return this.control.deleteProviderKey(request.user, orgId, id);
  }

  @Get("agents")
  listAgents(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: PageQuery) {
    return this.control.listAgents(request.user, orgId, query);
  }

  @Get("controls")
  listControls(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: PageQuery) {
    return this.control.listOrgControls(request.user, orgId, query);
  }

  @Get("usage")
  usage(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: PageQuery) {
    return this.control.usage(request.user, orgId, query);
  }

  @Get("sandboxes")
  sandboxes(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: PageQuery) {
    return this.control.listSandboxes(request.user, orgId, query);
  }

  @Get("audit")
  audit(@Req() request: Authed, @Param("orgId") orgId: string, @Query() query: OrgAuditQuery) {
    return this.control.listOrgAudit(request.user, orgId, query);
  }

  @Get("attachments")
  attachments(
    @Req() request: Authed,
    @Param("orgId") orgId: string,
    @Query("kind") kind?: string,
  ) {
    return this.control.listAttachments(request.user, { orgId, kind });
  }

  @Post("attachments")
  @HttpCode(201)
  createOrgAttachment(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.control.createAttachment(request.user, { orgId, missionId: null }, body);
  }

  @Post("kill")
  @HttpCode(200)
  kill(@Req() request: Authed, @Param("orgId") orgId: string) {
    return this.control.globalKill(request.user, orgId);
  }
}

@Controller("missions")
@UseGuards(JwtAuthGuard)
export class MissionsController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Get()
  list(@Req() request: Authed, @Query() query: MissionListQuery) {
    return this.control.listMissions(request.user, query);
  }

  @Post()
  @HttpCode(201)
  create(@Req() request: Authed, @Body() body: unknown) {
    return this.control.createMission(request.user, body);
  }

  @Get(":id")
  get(@Req() request: Authed, @Param("id") id: string) {
    return this.control.getMission(request.user, id);
  }

  @Patch(":id")
  update(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.updateMission(request.user, id, body);
  }

  @Post(":id/archive")
  @HttpCode(200)
  archive(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.setMissionArchived(request.user, id, true, body);
  }

  @Post(":id/restore")
  @HttpCode(200)
  restore(@Req() request: Authed, @Param("id") id: string) {
    return this.control.setMissionArchived(request.user, id, false);
  }

  @Post(":id/authorize")
  @HttpCode(200)
  authorize(@Req() request: Authed, @Param("id") id: string) {
    return this.control.authorize(request.user, id);
  }

  @Post(":id/start")
  @HttpCode(200)
  start(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.start(request.user, id, body);
  }

  @Post(":id/pause")
  @HttpCode(200)
  pause(@Req() request: Authed, @Param("id") id: string) {
    return this.control.pause(request.user, id);
  }

  @Post(":id/kill")
  @HttpCode(200)
  kill(@Req() request: Authed, @Param("id") id: string) {
    return this.control.kill(request.user, id);
  }

  @Get(":id/agents")
  agents(@Req() request: Authed, @Param("id") id: string, @Query() query: PageQuery) {
    return this.control.listMissionAgents(request.user, id, query);
  }

  @Get(":id/audit")
  audit(@Req() request: Authed, @Param("id") id: string, @Query() query: PageQuery) {
    return this.control.listAudit(request.user, id, query);
  }

  @Get(":id/agent-map")
  async agentMap(@Req() request: Authed, @Param("id") id: string, @Query("after") after?: string | string[]) {
    const cursor = cursorOf(after);
    const graph = await this.control.agentMap(request.user, id);
    return cursor === undefined ? graph : deltaGraph(graph, cursor);
  }

  @Sse(":id/agent-map/stream")
  async agentMapStream(
    @Req() request: Authed,
    @Param("id") id: string,
    @Query("after") after?: string | string[],
  ): Promise<Observable<MessageEvent>> {
    const cursor = cursorOf(after) ?? cursorOf(request.headers["last-event-id"]);
    const graph = await this.control.agentMap(request.user, id);
    return new Observable<MessageEvent>((subscriber) => {
      let stopped = false;
      let since = cursor ?? graph.generatedAt;
      let quietMs = 0;
      const emit = (next: AgentMap) => {
        const delta = deltaGraph(next, since);
        if (delta.nodes.length === 0 && delta.edges.length === 0) return false;
        since = next.generatedAt;
        quietMs = 0;
        subscriber.next({ type: "update", id: next.generatedAt, data: delta });
        return true;
      };
      subscriber.next({
        type: "ready",
        id: graph.generatedAt,
        data: { missionId: id, generatedAt: graph.generatedAt },
      });
      if (cursor !== undefined) emit(graph);
      const finish = (next: AgentMap) => {
        const status = terminalMissionStatus(next);
        if (!status) return false;
        subscriber.next({ type: "end", id: next.generatedAt, data: { missionId: id, status } });
        subscriber.complete();
        return true;
      };
      if (finish(graph)) return;
      const timer = setInterval(() => {
        void this.control
          .agentMap(request.user, id)
          .then((next) => {
            if (stopped) return;
            const emitted = emit(next);
            if (finish(next)) return;
            quietMs += 1000;
            if (!emitted && quietMs >= 15000) {
              quietMs = 0;
              subscriber.next({ type: "ping", id: next.generatedAt, data: { missionId: id } });
            }
          })
          .catch((error: unknown) => {
            if (stopped) return;
            const code = error instanceof ApiError ? error.code : "INTERNAL";
            subscriber.next({ type: "error", id: new Date().toISOString(), data: { code } });
            subscriber.complete();
          });
      }, 1000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    });
  }

  @Get(":id/findings")
  findings(@Req() request: Authed, @Param("id") id: string, @Query() query: FindingListQuery) {
    return this.control.listFindings(request.user, id, query);
  }

  @Get(":id/exploit-chains")
  chains(@Req() request: Authed, @Param("id") id: string, @Query() query: PageQuery) {
    return this.control.listChains(request.user, id, query);
  }

  @Get(":id/retests")
  retests(@Req() request: Authed, @Param("id") id: string, @Query() query: PageQuery) {
    return this.control.listRetests(request.user, id, query);
  }

  @Get(":id/controls")
  controls(@Req() request: Authed, @Param("id") id: string, @Query() query: PageQuery) {
    return this.control.listControls(request.user, id, query);
  }

  @Put(":id/controls/compensating")
  compensate(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.writeCompensatingNote(request.user, id, body);
  }

  @Post(":id/exports/grc")
  @HttpCode(200)
  exportGrc(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.exportGrc(request.user, id, body);
  }

  @Post(":id/remediate/approve")
  @HttpCode(200)
  remediate(@Req() request: Authed, @Param("id") id: string) {
    return this.control.approveRemediate(request.user, id);
  }

  @Post(":id/remediate/draft")
  @HttpCode(201)
  remediateDraft(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.createRemediationDraft(request.user, id, body);
  }

  @Get(":id/packs")
  listMissionPacks(@Req() request: Authed, @Param("id") id: string) {
    return this.control.listMissionPacks(request.user, id);
  }

  @Post(":id/packs")
  @HttpCode(201)
  bindMissionPack(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.bindMissionPack(request.user, id, body);
  }

  @Delete(":id/packs/:packId")
  @HttpCode(200)
  unbindMissionPack(@Req() request: Authed, @Param("id") id: string, @Param("packId") packId: string) {
    return this.control.unbindMissionPack(request.user, id, packId);
  }

  @Get(":id/attachments")
  listAttachments(
    @Req() request: Authed,
    @Param("id") id: string,
    @Query("kind") kind?: string,
  ) {
    return this.control.listAttachments(request.user, { missionId: id, kind });
  }

  @Post(":id/attachments")
  @HttpCode(201)
  createAttachment(@Req() request: Authed, @Param("id") id: string, @Body() body: unknown) {
    return this.control.createAttachment(request.user, { missionId: id }, body);
  }
}

@Controller()
@UseGuards(JwtAuthGuard)
export class EvidenceController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Get("findings/:id")
  finding(@Req() request: Authed, @Param("id") id: string) {
    return this.control.getFinding(request.user, id);
  }

  @Post("findings/:id/reject")
  @HttpCode(200)
  reject(@Req() request: Authed, @Param("id") id: string) {
    return this.control.rejectFinding(request.user, id);
  }

  @Get("exploit-chains/:id")
  chain(@Req() request: Authed, @Param("id") id: string) {
    return this.control.getChain(request.user, id);
  }

  @Get("retests/:id")
  retest(@Req() request: Authed, @Param("id") id: string) {
    return this.control.getRetest(request.user, id);
  }

  @Get("lab/targets")
  labTargets(@Req() request: Authed) {
    return this.control.listLabTargets(request.user);
  }

  @Get("proofs")
  proofs(@Req() request: Authed, @Query("orgId") orgId: string | undefined, @Query() query: PageQuery) {
    if (!orgId) throw new ApiError("VALIDATION", "orgId is required", 400);
    return this.control.listProofs(request.user, orgId, query);
  }

  @Get("detection/rules")
  detectionRules(@Req() request: Authed) {
    return this.control.listDetectionRules(request.user);
  }

  @Post("detection/replay")
  @HttpCode(200)
  detectionReplay(@Req() request: Authed, @Body() body: unknown) {
    return this.control.replayDetection(request.user, body);
  }

  @Post("detection/export/ocsf")
  @HttpCode(200)
  detectionOcsf(@Req() request: Authed, @Body() body: unknown) {
    return this.control.exportDetection(request.user, "ocsf", body);
  }

  @Post("detection/export/sarif")
  @HttpCode(200)
  detectionSarif(@Req() request: Authed, @Body() body: unknown) {
    return this.control.exportDetection(request.user, "sarif", body);
  }

  @Post("detection/ingest/sarif")
  @HttpCode(200)
  detectionIngestSarif(@Req() request: Authed, @Body() body: unknown) {
    return this.control.ingestSarif(request.user, body);
  }

  @Get("templates/:kind")
  templates(@Req() request: Authed, @Param("kind") kind: string) {
    return this.control.listGovernanceTemplates(request.user, kind);
  }

  @Get("templates/:kind/:id")
  template(@Req() request: Authed, @Param("kind") kind: string, @Param("id") id: string) {
    return this.control.getGovernanceTemplate(request.user, kind, id);
  }

  @Get("attachments/:id")
  attachment(@Req() request: Authed, @Param("id") id: string) {
    return this.control.getAttachment(request.user, id);
  }

  @Get("packs")
  packs(@Req() request: Authed) {
    return this.control.listPacks(request.user);
  }

  @Get("packs/:packId")
  pack(@Req() request: Authed, @Param("packId") packId: string) {
    return this.control.getPack(request.user, packId);
  }
}

@Controller("internal")
@UseGuards(ServiceAuthGuard)
export class InternalController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Post("missions/:id/events")
  event(@Req() request: ServiceRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.control.internalEvent(request.service, id, body);
  }

  @Post("findings")
  finding(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalFinding(request.service, body);
  }

  @Post("exploit-chains")
  chain(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalChain(request.service, body);
  }

  @Post("retests")
  retest(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalRetest(request.service, body);
  }

  @Post("audit")
  audit(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalAudit(request.service, body);
  }

  @Post("controls")
  upsertControl(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalControl(request.service, body);
  }

  @Post("kill-ack")
  killAck(@Req() request: ServiceRequest, @Body() body: unknown) {
    return this.control.internalKillAck(request.service, body);
  }
}

@Controller()
@UseGuards(JwtAuthGuard)
export class OpsController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Get("gateway/status")
  gateway(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "gateway");
  }

  /** Installed Ollama tags only — for New Mission model chips. */
  @Get("ollama/models")
  ollamaModels(@Req() request: Authed) {
    return this.control.listOllamaInventory(request.user);
  }

  /** Multi-provider inventory (keyed hosted + Ollama + local GGUF/HF). Secrets never echoed. */
  @Get("providers/inventory")
  providerInventory(@Req() request: Authed) {
    return this.control.listProviderInventory(request.user);
  }

  /** Live or stub completion against a configured provider. Secrets never returned. */
  @Post("providers/probe")
  probeProvider(@Req() request: Authed, @Body() body: unknown) {
    return this.control.probeProvider(request.user, body);
  }

  @Get("proxy/status")
  proxy(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "proxy");
  }

  @Get("broker/status")
  broker(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "broker");
  }

  @Get("orchestrator/status")
  orchestrator(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "orchestrator");
  }

  @Get("eval/status")
  evalStatus(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "eval");
  }

  @Post("eval/run")
  @HttpCode(200)
  evalRun(@Req() request: Authed) {
    return this.control.runEval(request.user);
  }

  @Get("deploy/:feature/status")
  deploy(@Req() request: Authed, @Param("feature") feature: string) {
    return this.control.opsStatus(request.user, feature);
  }

  @Get("identity/workloads")
  identity(@Req() request: Authed) {
    return this.control.opsStatus(request.user, "spiffe");
  }

  @Get("identity/oidc/status")
  oidc(@Req() request: Authed) {
    return this.control.oidcStatus(request.user);
  }

  @Get("governance/:feature/status")
  governance(@Req() request: Authed, @Param("feature") feature: string) {
    return this.control.opsStatus(request.user, feature);
  }

  @Get("ops/:surface")
  ops(@Req() request: Authed, @Param("surface") surface: string) {
    return this.control.opsStatus(request.user, surface);
  }
}

@Controller()
@UseGuards(JwtAuthGuard)
export class BenchmarkController {
  constructor(@Inject(BenchmarkService) private readonly benchmark: BenchmarkService) {}

  @Get("benchmark/catalog")
  catalog(@Req() request: Authed) {
    return this.benchmark.catalog(request.user);
  }

  @Get("orgs/:orgId/benchmark/runs")
  list(@Req() request: Authed, @Param("orgId") orgId: string) {
    return this.benchmark.listRuns(request.user, orgId);
  }

  @Post("orgs/:orgId/benchmark/runs")
  @HttpCode(202)
  start(@Req() request: Authed, @Param("orgId") orgId: string, @Body() body: unknown) {
    return this.benchmark.startRun(request.user, orgId, body);
  }

  @Get("orgs/:orgId/benchmark/runs/:runId")
  get(@Req() request: Authed, @Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.benchmark.getRun(request.user, orgId, runId);
  }
}

@Controller()
export class HealthController {
  @Get("healthz")
  health() {
    return { ok: true };
  }
}

function cursorOf(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || raw === "") return undefined;
  if (Number.isNaN(Date.parse(raw))) {
    throw new ApiError("VALIDATION", "after must be an ISO-8601 timestamp", 400);
  }
  return raw;
}
