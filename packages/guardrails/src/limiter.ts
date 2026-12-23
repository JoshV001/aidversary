import type { TargetLimits } from "./config";
import { canonicalHost } from "./platform";

/** The subset of Redis (ioredis) the limiter needs; keys are shared by every runner on the same Redis. */
export interface CounterStore {
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export type TargetGuard = "target_rate" | "target_concurrency";

export type Admission =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; guard: TargetGuard; limit: number; target: string };

const RETRY_MS = 100;

function globMatch(pattern: string, value: string): boolean {
  const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`, "i").test(value);
}

/**
 * Per-target request-rate (fixed window) and concurrency caps, keyed by host only so every
 * mission and port on one host shares the same budget.
 */
export class TargetLimiter {
  private readonly prefix: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly store: CounterStore,
    private readonly limits: TargetLimits,
    options: { prefix?: string; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.prefix = options.prefix ?? "aidversary:guard:target";
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  limitFor(host: string) {
    const override = this.limits.overrides.find((entry) => globMatch(entry.host, host));
    return override ?? this.limits.default;
  }

  async acquire(rawHost: string): Promise<Admission> {
    const host = canonicalHost(rawHost) ?? rawHost.trim().toLowerCase();
    const limit = this.limitFor(host);
    const deadline = this.now() + this.limits.maxWaitMs;
    for (;;) {
      const attempt = await this.tryAcquire(host, limit);
      if (attempt.ok) return attempt;
      const remaining = deadline - this.now();
      if (remaining <= 0) return attempt;
      await this.sleep(Math.min(remaining, attempt.guard === "target_rate" ? this.untilNextWindow(limit.windowMs) : RETRY_MS));
    }
  }

  private untilNextWindow(windowMs: number): number {
    return Math.max(1, windowMs - (this.now() % windowMs));
  }

  private async tryAcquire(host: string, limit: TargetLimits["default"]): Promise<Admission> {
    const slotKey = `${this.prefix}:${host}:inflight`;
    const inflight = await this.store.incr(slotKey);
    await this.store.pexpire(slotKey, this.limits.leaseMs);
    if (inflight > limit.concurrency) {
      await this.releaseSlot(slotKey);
      return { ok: false, guard: "target_concurrency", limit: limit.concurrency, target: host };
    }
    const window = Math.floor(this.now() / limit.windowMs);
    const rateKey = `${this.prefix}:${host}:rate:${limit.windowMs}:${window}`;
    const used = await this.store.incr(rateKey);
    if (used === 1) await this.store.pexpire(rateKey, limit.windowMs * 2);
    if (used > limit.maxRequests) {
      await this.releaseSlot(slotKey);
      return { ok: false, guard: "target_rate", limit: limit.maxRequests, target: host };
    }
    let released = false;
    return {
      ok: true,
      release: async () => {
        if (released) return;
        released = true;
        await this.releaseSlot(slotKey);
      },
    };
  }

  private async releaseSlot(key: string): Promise<void> {
    if ((await this.store.decr(key)) <= 0) await this.store.del(key);
  }
}
