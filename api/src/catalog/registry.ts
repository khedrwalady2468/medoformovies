// Adapter registry: one line per source. Adding a second source = one file + one line here.
import { archive } from "./archive";
import { bindEnv as bindArchiveEnv } from "./archive";
import { bindEnv as bindTmdbEnv, tmdbAdapter } from "./tmdb";
import type { CatalogAdapter } from "./types";
import type { Env } from "../types";

const adapters: Record<string, CatalogAdapter> = { archive, tmdb: tmdbAdapter };

export function getAdapterBySourceId(sourceId: string): CatalogAdapter | undefined {
  return adapters[sourceId];
}

export function getAdapter(itemId: string): CatalogAdapter | undefined {
  const i = itemId.indexOf(":");
  if (i <= 0 || i === itemId.length - 1) return undefined;
  return adapters[itemId.slice(0, i)];
}

// index.ts has the Env; hand it to the adapters (they need it for UA / TMDB key).
export function bindEnv(env: Env): void {
  bindArchiveEnv(env);
  bindTmdbEnv(env);
}
