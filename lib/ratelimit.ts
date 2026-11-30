// Simple in-memory limiter against password guessing and sign-up spam.
// Good for one server (this app runs as a single process); counts reset on restart.
import { headers } from "next/headers";

interface Bucket { count: number; resetAt: number }
const g = globalThis as unknown as { __erpLimits?: Map<string, Bucket> };
const buckets = (g.__erpLimits ??= new Map<string, Bucket>());

function bucket(key: string, windowMs: number): Bucket {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  // Keep the map small: drop expired entries now and then.
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  return b;
}

/** Minutes until the key may try again, or 0 if it is under the limit. */
export function blockedFor(key: string, max: number, windowMs: number): number {
  const b = bucket(key, windowMs);
  return b.count >= max ? Math.max(1, Math.ceil((b.resetAt - Date.now()) / 60_000)) : 0;
}

export function hit(key: string, windowMs: number) {
  bucket(key, windowMs).count++;
}

export function clearLimit(key: string) {
  buckets.delete(key);
}

/** The visitor's IP. Behind the HTTPS proxy (Caddy) it is in X-Forwarded-For / X-Real-IP. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] || "local").trim().slice(0, 64);
}
