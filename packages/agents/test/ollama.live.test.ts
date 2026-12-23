import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { complete, type GatewayCall } from "@aidversary/model-gateway";
import { assessClaim, labFixture, runClosedLoop } from "../src/index";

const live = process.env.OLLAMA_LIVE === "1";
const base = process.env.OLLAMA_BASE ?? "http://127.0.0.1:11434/v1";

async function ollamaFetch(url: string, init: { method: string; headers: Record<string, string>; body: string }) {
  const response = await fetch(url, init);
  return { status: response.status, text: await response.text() };
}

function gateway(call: GatewayCall) {
  return complete(call, { fetch: ollamaFetch, compatibleBase: base });
}

function labStatus(url: string): number {
  const result = spawnSync(
    "docker",
    ["run", "--rm", "--network", "container:juice-shop", "busybox:1.36", "wget", "-q", "-S", "-O", "/dev/null", url.replace("http://juice-shop:3000", "http://127.0.0.1:3000")],
    { encoding: "utf8" },
  );
  const line = `${result.stderr ?? ""}${result.stdout ?? ""}`.match(/HTTP\/\d(?:\.\d)?\s+(\d+)/);
  return Number(line?.[1] ?? 0);
}

describe.skipIf(!live)("local model loop", () => {
  it("validates the lab fixture through Ollama and closes it on a blocked retest", async () => {
    execFileSync("ollama", ["cp", "smollm2:135m", "smollm2-fix:135m"], { env: { ...process.env, OLLAMA_HOST: "127.0.0.1:11434" }, stdio: "ignore" });
    const red = { providerId: "ollama", model: "smollm2:135m" };
    const validator = { providerId: "ollama", model: "smollm2-fix:135m" };
    const result = await assessClaim(
      {
        missionId: randomUUID(),
        orgId: randomUUID(),
        redWorkerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
        validatorWorkerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2",
        url: labFixture.url,
        groundTruth: true,
        airGap: true,
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        gateway,
        replay: async () => ({ status: labStatus(labFixture.url) }),
        saveFinding: async () => undefined,
        saveChain: async () => undefined,
        saveProof: async () => undefined,
        redProfile: red,
        validatorProfile: validator,
      },
    );
    expect(result.status).toBe("validated");
    expect(result.meter?.providerId).toBe("ollama");
    expect(result.meter?.model).toBe("smollm2:135m");
    expect(result.contentHash).toBeTruthy();
    const closed = await runClosedLoop(
      {
        missionId: randomUUID(),
        orgId: randomUUID(),
        findingId: result.findingId,
        chainId: result.chainId ?? randomUUID(),
        redUserId: "44444444-4444-4444-8444-444444444444",
        blueUserId: "55555555-5555-4555-8555-555555555555",
        approverIds: ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"],
        blueWorkerId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        fixEvalWorkerId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        recommendation: "Keep the lab root observation behind the existing allowlist.",
        fixApplied: true,
        previouslyClosed: false,
        airGap: true,
        maxModelUsd: 1,
        spentUsd: 0,
        steps: [{ ordinal: 1 }],
      },
      {
        gateway,
        blueProfile: { providerId: "ollama", model: "smollm2:135m" },
        fixEvalProfile: { providerId: "ollama", model: "smollm2-fix:135m" },
        replay: async () => ({ blocked: true }),
        benign: async () => ({ ok: true }),
        setStatus: async () => undefined,
        saveRetest: async () => undefined,
        audit: async () => undefined,
      },
    );
    expect(closed.status).toBe("closed");
    expect(closed.outcome).toBe("blocked");
  });
});
