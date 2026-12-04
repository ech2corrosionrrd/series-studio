/**
 * In-memory sliding-window rate limiter (single process) and client IP resolution.
 */
const MAX_BUCKETS = 10_000;
const SWEEP_EVERY = 256;
const SWEEP_INTERVAL_SEC = 30;
const hits = new Map();
let opsSinceSweep = 0;
let lastSweepAt = 0;

function sweepExpired(now, windowSeconds) {
  for (const [k, v] of hits) {
    if (!v.length || now - v[v.length - 1] >= windowSeconds) hits.delete(k);
  }
  opsSinceSweep = 0;
  lastSweepAt = now;
}

export function allowRequest(key, limit, windowSeconds = Number(process.env.API_RATE_WINDOW_SECONDS || 60)) {
  const now = Date.now() / 1000;
  const existing = hits.get(key);
  const recent = existing ? existing.filter((t) => now - t < windowSeconds) : [];
  if (recent.length >= limit) {
    hits.delete(key);
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  if (existing) {
    hits.delete(key);
  } else if (hits.size >= MAX_BUCKETS) {
    sweepExpired(now, windowSeconds);
    if (hits.size >= MAX_BUCKETS) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
  }
  hits.set(key, recent);
  opsSinceSweep += 1;
  if (opsSinceSweep >= SWEEP_EVERY || now - lastSweepAt >= SWEEP_INTERVAL_SEC) {
    sweepExpired(now, windowSeconds);
  }
  return true;
}

export const resetRateLimits = () => {
  hits.clear();
  opsSinceSweep = 0;
  lastSweepAt = 0;
};

/**
 * Resolve client IP. Proxy headers are never trusted by default:
 * - CF-Connecting-IP only when TRUST_CLOUDFLARE=1
 * - X-Forwarded-For only when RATE_LIMIT_TRUST_XFF=1
 */
export function clientIp(req) {
  if (process.env.TRUST_CLOUDFLARE === "1") {
    const cf = String(req.headers["cf-connecting-ip"] || "").trim();
    if (cf) return cf;
  }
  if (process.env.RATE_LIMIT_TRUST_XFF === "1") {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || "unknown";
}

/** Throws a 429 error when the bucket for this client is exhausted. */
export function rateLimit(req, bucket, limit) {
  if (!allowRequest(`${bucket}:${clientIp(req)}`, limit)) {
    throw Object.assign(new Error("Too many requests"), { status: 429 });
  }
}
