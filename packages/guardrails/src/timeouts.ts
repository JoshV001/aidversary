import type { GuardrailConfig } from "./config";

export class ToolTimeoutError extends Error {
  constructor(
    readonly tool: string,
    readonly timeoutMs: number,
  ) {
    super(`${tool} exceeded its ${timeoutMs} ms limit`);
    this.name = "ToolTimeoutError";
  }
}

/** Configured limit for `tool`, never above `tools.maxTimeoutMs`. */
export function toolTimeoutMs(tool: string, config: Pick<GuardrailConfig, "tools">): number {
  const configured = config.tools.timeoutMs[tool] ?? config.tools.defaultTimeoutMs;
  return Math.min(configured, config.tools.maxTimeoutMs);
}

export function withTimeout<T>(work: Promise<T>, timeoutMs: number, tool: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolTimeoutError(tool, timeoutMs)), timeoutMs);
  });
  return Promise.race([work, expiry]).finally(() => clearTimeout(timer));
}
