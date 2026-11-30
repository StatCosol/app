/**
 * Per-user question budget for Ask StatCo (on top of the route @Throttle).
 *
 * Each question can cost several model calls, so the budget is deliberately
 * smaller than the global API limit: a short burst window plus a daily cap.
 * In-memory per instance — good enough to stop runaway clicks and scripted
 * loops; the daily cap bounds cost even across a restart.
 */
export interface RateDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class AssistantRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly burstLimit = 10,
    private readonly burstWindowMs = 5 * 60_000,
    private readonly dailyLimit = 80,
    private readonly dayMs = 24 * 60 * 60_000,
  ) {}

  take(userId: string, now = Date.now()): RateDecision {
    const kept = (this.hits.get(userId) || []).filter(
      (t) => now - t < this.dayMs,
    );
    const inBurst = kept.filter((t) => now - t < this.burstWindowMs);
    if (inBurst.length >= this.burstLimit) {
      this.hits.set(userId, kept);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(
          (this.burstWindowMs - (now - inBurst[0])) / 1000,
        ),
      };
    }
    if (kept.length >= this.dailyLimit) {
      this.hits.set(userId, kept);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((this.dayMs - (now - kept[0])) / 1000),
      };
    }
    kept.push(now);
    this.hits.set(userId, kept);
    if (this.hits.size > 5000) this.prune(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(now: number) {
    for (const [key, list] of this.hits)
      if (!list.some((t) => now - t < this.dayMs)) this.hits.delete(key);
  }
}
