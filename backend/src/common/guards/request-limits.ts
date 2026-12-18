/** An env override only counts if it parses to a positive number. */
function positiveIntEnv(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

export function requestLimits() {
  return {
    ttl: positiveIntEnv(process.env.THROTTLE_TTL_MS, 60000),
    limit: positiveIntEnv(process.env.THROTTLE_LIMIT, 120),
  };
}
