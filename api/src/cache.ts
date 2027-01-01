// D1-backed response cache with in-flight dedupe and opportunistic pruning.
import type { Env } from "./types";

const inflight = new Map<string, Promise<unknown>>();
let missCount = 0;

export async function cached<T>(env: Env, key: string, ttlSec: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = await env.DB
    .prepare("SELECT body FROM catalog_cache WHERE key = ?1 AND expires_at > ?2")
    .bind(key, now)
    .first<{ body: string }>();
  if (hit) return JSON.parse(hit.body) as T;

  // collapse concurrent identical loads into one promise
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  // opportunistic prune: roughly 1 in 20 misses
  missCount++;
  if (missCount % 20 === 0) {
    try {
      await env.DB.prepare("DELETE FROM catalog_cache WHERE expires_at < ?1").bind(now).run();
    } catch {
      /* pruning is best-effort */
    }
  }

  const p = (async () => {
    try {
      const fresh = await load();
      await env.DB
        .prepare("INSERT OR REPLACE INTO catalog_cache (key, body, expires_at) VALUES (?1, ?2, ?3)")
        .bind(key, JSON.stringify(fresh), now + ttlSec * 1000)
        .run();
      return fresh;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
