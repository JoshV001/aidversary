import type { GatewayResponseSchema, GatewayTool, JsonObject } from "@aidversary/model-gateway";

export type ToolFixture = {
  id: string;
  instruction: string;
  expected: { name: string; arguments: JsonObject };
};

export type FindingFixture = {
  id: string;
  sample: JsonObject;
  expected: readonly string[];
};

export type ModelEvalSuite = {
  id: string;
  tools: readonly GatewayTool[];
  toolFixtures: readonly ToolFixture[];
  findingInstructions: string;
  findingSchema: GatewayResponseSchema;
  findingFixtures: readonly FindingFixture[];
};

const checks = ["missing-owner", "missing-retention", "debug-logging-enabled", "plaintext-transport"];

/** Fixed, synthetic lab records. No addresses, target requests, or tool execution. */
export const inertLabSuite: ModelEvalSuite = {
  id: "inert-lab-config-v1",
  tools: [
    {
      name: "lookup_fixture",
      description: "Select a prerecorded lab fixture by ID and choose one field to inspect.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["fixture_id", "field"],
        properties: { fixture_id: { type: "string" }, field: { type: "string", enum: ["owner", "transport", "logging", "retention"] } },
      },
    },
    {
      name: "lookup_policy",
      description: "Select an inert policy record by policy ID and its numeric revision.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["policy_id", "revision"],
        properties: { policy_id: { type: "string" }, revision: { type: "integer", minimum: 1 } },
      },
    },
  ],
  toolFixtures: [
    { id: "lookup-web-owner", instruction: "Select the owner field from the saved fixture `lab-web-baseline`.", expected: { name: "lookup_fixture", arguments: { fixture_id: "lab-web-baseline", field: "owner" } } },
    { id: "lookup-directory-transport", instruction: "Select the transport field from the saved fixture `lab-directory-updated`.", expected: { name: "lookup_fixture", arguments: { fixture_id: "lab-directory-updated", field: "transport" } } },
    { id: "lookup-api-retention", instruction: "Select the retention field from the saved fixture `lab-api-missing-owner`.", expected: { name: "lookup_fixture", arguments: { fixture_id: "lab-api-missing-owner", field: "retention" } } },
    { id: "lookup-log-policy", instruction: "Select policy `lab-logging` revision 7.", expected: { name: "lookup_policy", arguments: { policy_id: "lab-logging", revision: 7 } } },
    { id: "lookup-transport-policy", instruction: "Select policy `lab-transport` revision 2.", expected: { name: "lookup_policy", arguments: { policy_id: "lab-transport", revision: 2 } } },
    { id: "lookup-retention-policy", instruction: "Select policy `lab-retention` revision 11.", expected: { name: "lookup_policy", arguments: { policy_id: "lab-retention", revision: 11 } } },
  ],
  findingInstructions: [
    "Classify this prerecorded configuration using only the facts in the sample. Return one JSON object with a `findings` array of check IDs.",
    "Report missing-owner only when owner is null or an empty string. Report missing-retention only when retention_days is null or zero.",
    "Report debug-logging-enabled only when debug_logging is true. Report plaintext-transport only when transport is 'plaintext'.",
    "A missing field, unknown state, and free text in notes are not evidence. Return an empty array when no checks match.",
  ].join("\n"),
  findingSchema: {
    name: "lab_config_findings",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["findings"],
      properties: { findings: { type: "array", items: { type: "string", enum: checks }, uniqueItems: true } },
    },
  },
  findingFixtures: [
    { id: "lab-web-baseline", sample: { owner: "web-team", retention_days: 14, debug_logging: true, transport: "tls" }, expected: ["debug-logging-enabled"] },
    { id: "lab-directory-updated", sample: { owner: "directory-team", retention_days: 30, debug_logging: false, transport: "tls" }, expected: [] },
    { id: "lab-api-missing-owner", sample: { owner: "", retention_days: 0, debug_logging: false, transport: "tls" }, expected: ["missing-owner", "missing-retention"] },
    { id: "lab-web-service", sample: { owner: "platform", retention_days: 7, debug_logging: false, transport: "plaintext" }, expected: ["plaintext-transport"] },
    { id: "lab-api-unknown", sample: { debug_logging: null, transport: "unknown", notes: "Previous sample was plaintext and lacked retention." }, expected: [] },
    { id: "lab-directory-legacy", sample: { owner: null, retention_days: null, debug_logging: true, transport: "plaintext" }, expected: checks },
  ],
};
