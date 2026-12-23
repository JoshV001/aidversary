import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiClient, ApiRequestError, type McpApiConfig } from "./client";

function jsonText(data: unknown): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function toolError(error: unknown): { content: Array<{ type: "text"; text: string }>; isError: true } {
  if (error instanceof ApiRequestError) {
    const { code, status, message, details } = error;
    return { ...jsonText({ code, status, message, details }), isError: true };
  }
  return {
    isError: true,
    content: [{ type: "text", text: error instanceof Error ? error.message : "unknown error" }],
  };
}

async function runTool(call: () => Promise<unknown>) {
  try {
    return jsonText(await call());
  } catch (error) {
    return toolError(error);
  }
}

/** Strip exploit-step shaped fields if an upstream ever leaks them into list payloads. */
export function sanitizeEvidence(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => sanitizeEvidence(entry));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (/playbook|procedure|exploitStep|steps/i.test(key) && Array.isArray(entry)) {
      out[key] = `[${entry.length} steps redacted]`;
      continue;
    }
    out[key] = sanitizeEvidence(entry);
  }
  return out;
}

export function createMcpServer(config: McpApiConfig): McpServer {
  const api = new ApiClient(config);
  const server = new McpServer({ name: "aidversary", version: "0.1.0" });

  server.registerTool(
    "list_missions",
    {
      description: "List missions visible to the caller (same RBAC as GET /v1/missions).",
      inputSchema: { cursor: z.string().optional() },
    },
    async ({ cursor }) =>
      runTool(() => api.request("GET", cursor ? `/v1/missions?cursor=${encodeURIComponent(cursor)}` : "/v1/missions")),
  );

  server.registerTool(
    "get_mission",
    {
      description: "Get one mission by id (GET /v1/missions/:id).",
      inputSchema: { missionId: z.string().uuid() },
    },
    async ({ missionId }) => runTool(() => api.request("GET", `/v1/missions/${missionId}`)),
  );

  server.registerTool(
    "list_findings",
    {
      description: "List mission findings metadata only — never exploit steps (GET /v1/missions/:id/findings).",
      inputSchema: { missionId: z.string().uuid() },
    },
    async ({ missionId }) =>
      runTool(async () => sanitizeEvidence(await api.request("GET", `/v1/missions/${missionId}/findings`))),
  );

  server.registerTool(
    "list_chains",
    {
      description: "List exploit-chain metadata/hashes for a mission (GET /v1/missions/:id/exploit-chains).",
      inputSchema: { missionId: z.string().uuid() },
    },
    async ({ missionId }) =>
      runTool(async () => sanitizeEvidence(await api.request("GET", `/v1/missions/${missionId}/exploit-chains`))),
  );

  server.registerTool(
    "list_retests",
    {
      description: "List retest results for a mission (GET /v1/missions/:id/retests).",
      inputSchema: { missionId: z.string().uuid() },
    },
    async ({ missionId }) =>
      runTool(async () => sanitizeEvidence(await api.request("GET", `/v1/missions/${missionId}/retests`))),
  );

  server.registerTool(
    "get_agent_map",
    {
      description: "Mission agent-map snapshot (GET /v1/missions/:id/agent-map).",
      inputSchema: { missionId: z.string().uuid(), after: z.string().optional() },
    },
    async ({ missionId, after }) => {
      const path = `/v1/missions/${missionId}/agent-map`;
      return runTool(() => api.request("GET", after ? `${path}?after=${encodeURIComponent(after)}` : path));
    },
  );

  server.registerTool(
    "list_controls",
    {
      description: "Mission control impact records (GET /v1/missions/:id/controls).",
      inputSchema: { missionId: z.string().uuid() },
    },
    async ({ missionId }) => runTool(() => api.request("GET", `/v1/missions/${missionId}/controls`)),
  );

  server.registerTool(
    "authorize_mission",
    {
      description: "Authorize a draft mission. Engagement lead only; platform admin SoD applies (POST /v1/missions/:id/authorize).",
      inputSchema: { missionId: z.string().uuid() },
      annotations: { destructiveHint: true },
    },
    async ({ missionId }) => runTool(() => api.request("POST", `/v1/missions/${missionId}/authorize`, {})),
  );

  server.registerTool(
    "start_mission",
    {
      description: "Start red or blue side. SoD forbids platform admin (POST /v1/missions/:id/start).",
      inputSchema: { missionId: z.string().uuid(), side: z.enum(["red", "blue"]).optional() },
      annotations: { destructiveHint: true },
    },
    async ({ missionId, side }) => runTool(() => api.request("POST", `/v1/missions/${missionId}/start`, side ? { side } : {})),
  );

  server.registerTool(
    "pause_mission",
    {
      description: "Pause a running mission (POST /v1/missions/:id/pause).",
      inputSchema: { missionId: z.string().uuid() },
      annotations: { destructiveHint: true },
    },
    async ({ missionId }) => runTool(() => api.request("POST", `/v1/missions/${missionId}/pause`, {})),
  );

  server.registerTool(
    "kill_mission",
    {
      description: "Request mission kill (POST /v1/missions/:id/kill).",
      inputSchema: { missionId: z.string().uuid() },
      annotations: { destructiveHint: true },
    },
    async ({ missionId }) => runTool(() => api.request("POST", `/v1/missions/${missionId}/kill`, {})),
  );

  server.registerTool(
    "write_compensating_note",
    {
      description: "Write a compensating-control note (PUT /v1/missions/:id/controls/compensating).",
      inputSchema: {
        missionId: z.string().uuid(),
        findingId: z.string().uuid(),
        note: z.string().min(1).max(4000),
        owner: z.string().min(1).max(128),
      },
      annotations: { destructiveHint: true },
    },
    async ({ missionId, findingId, note, owner }) =>
      runTool(() => api.request("PUT", `/v1/missions/${missionId}/controls/compensating`, { findingId, note, owner })),
  );

  server.registerResource(
    "missions",
    "aidversary://missions",
    { description: "Mission list mirror of GET /v1/missions", mimeType: "application/json" },
    async () => ({
      contents: [
        {
          uri: "aidversary://missions",
          mimeType: "application/json",
          text: JSON.stringify(await api.request("GET", "/v1/missions"), null, 2),
        },
      ],
    }),
  );

  return server;
}
