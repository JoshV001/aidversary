import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectModelFamily,
  fetchHostedModelIds,
  LOCKED_PROVIDER_HINT,
  providerKeyPresence,
  resolveLocalModelDirs,
  scanLocalModels,
} from "../src/inventory";

describe("provider inventory helpers", () => {
  it("prefers AIDVERSARY_LOCAL_MODEL_DIRS over lab home defaults", () => {
    const dirs = resolveLocalModelDirs({
      AIDVERSARY_LOCAL_MODEL_DIRS: "/data/models:/opt/weights",
      HOME: "/home/someone",
    });
    expect(dirs).toEqual(["/data/models", "/opt/weights"]);
    expect(dirs.join(" ")).not.toMatch(/Documents\/AI/);
    expect(dirs.join(" ")).not.toMatch(/\.local\/share\/aidversary\/models/);
  });

  it("falls back to portable defaults only when env roots are unset", () => {
    const dirs = resolveLocalModelDirs({ HOME: "/home/lab" });
    expect(dirs[0]).toBe("/models");
    expect(dirs).toContain("/home/lab/.local/share/aidversary/models");
    expect(dirs.join(" ")).not.toMatch(/Documents\/AI/);
  });

  it("scans GGUF files and detects Qwen family without inventing hosted ids", () => {
    const root = mkdtempSync(join(tmpdir(), "aidversary-models-"));
    const nested = join(root, "Qwen2.5-Coder-14B-Instruct-GGUF");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "Qwen2.5-Coder-14B-Instruct-Q4_K_M.gguf"), "gguf");
    const models = scanLocalModels([root]);
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toContain("Qwen2.5-Coder");
    expect(models[0]?.family).toBe("qwen");
    expect(models[0]?.source).toBe("local-gguf");
    expect(detectModelFamily("smollm2:135m")).toBe("smollm");
  });

  it("reports key presence without echoing secrets", () => {
    expect(providerKeyPresence("openai", {})).toEqual({
      configured: false,
      source: null,
      envName: "OPENAI_API_KEY",
    });
    expect(providerKeyPresence("openai", { OPENAI_API_KEY: "sk-test" })).toMatchObject({
      configured: true,
      source: "env",
    });
    expect(providerKeyPresence("openai", {}, ["openai"])).toMatchObject({
      configured: true,
      source: "org",
    });
    expect(LOCKED_PROVIDER_HINT).toMatch(/API key/i);
  });

  it("fetches OpenAI-shaped model lists best-effort", async () => {
    const listed = await fetchHostedModelIds("openai", "sk-test", {
      fetchImpl: async () => ({
        status: 200,
        text: JSON.stringify({ data: [{ id: "gpt-4o" }, { id: "o3" }] }),
      }),
    });
    expect(listed.models).toEqual(["gpt-4o", "o3"]);
  });
});
