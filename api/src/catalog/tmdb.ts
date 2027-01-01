// Optional TMDB enrichment (Stage 3.3). Without TMDB_KEY the app still works.
import { cached } from "../cache";
import type { Env } from "../types";
import { CatalogError, type CatalogAdapter, type CatalogDetail, type CatalogItem } from "./types";

// env is handed in by registry.bindEnv (index.ts has the Env).
let envRef: Env | undefined;
export function bindEnv(env: Env): void {
  envRef = env;
}

export function tmdbConfigured(env: Env): boolean {
  return typeof env.TMDB_KEY === "string" && env.TMDB_KEY.length > 0;
}

function normalizeTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0 && w !== "the" && w !== "a")
    .join(" ");
}

interface TmdbMatch {
  id: number;
  title: string;
  poster_path: string;
  overview?: string;
}

async function fetchTmdb(env: Env, title: string, year?: number): Promise<TmdbMatch | null> {
  const u = new URL("https://api.themoviedb.org/3/search/movie");
  u.searchParams.set("query", title);
  if (year) u.searchParams.set("year", String(year));
  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${env.TMDB_KEY}`, Accept: "application/json" },
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) return null;
  const data: any = await res.json();
  const results = Array.isArray(data?.results) ? data.results : [];
  for (const r of results) {
    if (normalizeTitle(String(r.title ?? "")) === normalizeTitle(title)) {
      return { id: r.id, title: r.title, poster_path: r.poster_path, overview: r.overview };
    }
  }
  return null;
}

export async function tmdbLookup(env: Env, title: string, year?: number): Promise<TmdbMatch | null> {
  if (!tmdbConfigured(env) || !title) return null;
  const norm = normalizeTitle(title);
  const key = year ? `tmdb:${norm}:${year}` : `tmdb:${norm}`;
  return cached(env, key, 30 * 24 * 3600, async () => {
    try {
      return await fetchTmdb(env, title, year);
    } catch {
      return null; // a TMDB failure must never fail a catalog response
    }
  });
}

function posterUrl(path: string, size: "w342" | "w500"): string {
  const p = path.startsWith("http") ? path : `/${path}`;
  return `https://image.tmdb.org/t/p/${size}${p}`;
}

// poster only (rows / search items)
export async function enrichItem(env: Env, item: CatalogItem, size: "w342" | "w500" = "w342"): Promise<CatalogItem> {
  if (!tmdbConfigured(env) || !item.title) return item;
  try {
    const match = await tmdbLookup(env, item.title, item.year);
    if (!match || !match.poster_path) return item;
    item.poster = posterUrl(match.poster_path, size);
  } catch {
    /* enrichment is best-effort */
  }
  return item;
}

// poster + overview (detail page)
export async function enrichDetail(env: Env, detail: CatalogDetail): Promise<CatalogDetail> {
  if (!tmdbConfigured(env) || !detail.title) return detail;
  try {
    const match = await tmdbLookup(env, detail.title, detail.year);
    if (!match || !match.poster_path) return detail;
    detail.poster = posterUrl(match.poster_path, "w500");
    if (detail.overview === undefined && match.overview) detail.overview = match.overview;
  } catch {
    /* enrichment is best-effort */
  }
  return detail;
}

// ---------- TMDB catalog lists (أحدث أفلام / الأعلى تقييم) ----------
// These are metadata-only rows: TMDB has no streams, so items are marked
// playable:false and their detail page shows the overview + rating.

const TMDB_IMG = "https://image.tmdb.org/t/p/w342";
const TMDB_IMG_BIG = "https://image.tmdb.org/t/p/w500";

interface TmdbListItem {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  poster_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  overview?: string;
  media_type?: string;
}

function tmdbYear(date?: string): number | undefined {
  const m = /^(\d{4})/.exec(date || "");
  return m ? parseInt(m[1], 10) : undefined;
}

function toItem(r: TmdbListItem, kind: "movie" | "series"): CatalogItem {
  const id = `tmdb:${kind}/${r.id}`;
  return {
    id,
    sourceId: "tmdb",
    title: r.title || r.name || r.original_title || `TMDB #${r.id}`,
    year: tmdbYear(r.release_date || r.first_air_date),
    poster: r.poster_path ? TMDB_IMG + r.poster_path : null,
    kind,
    playable: false,
  };
}

async function fetchTmdbList(env: Env, path: string, kind: "movie" | "tv"): Promise<TmdbListItem[]> {
  const u = new URL(`https://api.themoviedb.org/3/${path}`);
  u.searchParams.set("language", "ar-SA");
  u.searchParams.set("page", "1");
  if (kind === "tv") u.searchParams.set("region", "EG");
  else u.searchParams.set("region", "EG");
  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${env.TMDB_KEY}`, Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
  const data: any = await res.json();
  return Array.isArray(data?.results) ? data.results.slice(0, 24) : [];
}

export async function tmdbRows(env: Env): Promise<Array<{ key: string; title: string; items: CatalogItem[] }>> {
  if (!tmdbConfigured(env)) return [];
  const defs: Array<{ key: string; title: string; path: string; kind: "movie" | "tv"; itemKind: "movie" | "series" }> = [
    { key: "tmdb_now", title: "أحدث أفلام", path: "movie/now_playing", kind: "movie", itemKind: "movie" },
    { key: "tmdb_top", title: "أعلى تقييم", path: "movie/top_rated", kind: "movie", itemKind: "movie" },
    { key: "tmdb_tv", title: "أحدث مسلسلات", path: "tv/on_the_air", kind: "tv", itemKind: "series" },
  ];
  const out: Array<{ key: string; title: string; items: CatalogItem[] }> = [];
  for (const d of defs) {
    try {
      const items = await cached(env, `tmdb:rows:${d.key}`, 6 * 3600, async () => {
        const list = await fetchTmdbList(env, d.path, d.kind);
        return list.filter((x) => x && (x.title || x.name)).map((x) => toItem(x, d.itemKind));
      });
      if (items.length) out.push({ key: d.key, title: d.title, items: items.slice(0, 24) });
    } catch {
      /* a TMDB failure must never break home */
    }
  }
  return out;
}

// details for `tmdb:movie/<id>` and `tmdb:series/<id>`
export async function tmdbDetails(env: Env, nativeId: string): Promise<CatalogDetail> {
  const m = /^(movie|series)\/(\d+)$/.exec(nativeId);
  if (!m) throw new CatalogError("not_found", `bad tmdb id: ${nativeId}`);
  const kind = m[1] === "series" ? "tv" : "movie";
  const tmdbId = m[2];
  if (!tmdbConfigured(env)) throw new CatalogError("not_found", "TMDB not configured");
  const data = await cached(env, `tmdb:detail:${kind}:${tmdbId}`, 24 * 3600, async () => {
    const u = new URL(`https://api.themoviedb.org/3/${kind}/${tmdbId}`);
    u.searchParams.set("language", "ar-SA");
    const res = await fetch(u, {
      headers: { Authorization: `Bearer ${env.TMDB_KEY}`, Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new CatalogError("not_found", `TMDB HTTP ${res.status}`);
    return await res.json() as any;
  });
  const title: string = data.title || data.name || `TMDB #${tmdbId}`;
  const detail: CatalogDetail = {
    id: `tmdb:${nativeId}`,
    sourceId: "tmdb",
    title,
    year: tmdbYear(data.release_date || data.first_air_date),
    poster: data.poster_path ? TMDB_IMG_BIG + data.poster_path : null,
    kind: kind === "tv" ? "series" : "movie",
    playable: false,
  };
  if (typeof data.overview === "string" && data.overview.trim()) detail.overview = data.overview.trim().slice(0, 900);
  if (typeof data.runtime === "number" && data.runtime > 0) detail.runtimeSec = data.runtime * 60;
  else if (Array.isArray(data.episode_run_time) && data.episode_run_time[0] > 0) detail.runtimeSec = data.episode_run_time[0] * 60;
  if (Array.isArray(data.genres)) {
    const g = data.genres.map((x: any) => String(x?.name ?? "")).filter(Boolean);
    if (g.length) detail.genres = g;
  }
  if (typeof data.vote_average === "number" && data.vote_average > 0) {
    detail.note = `تقييم TMDB: ${data.vote_average.toFixed(1)}/10 (${data.vote_count || 0} صوت) — للعلم فقط، ده مش مصدر بث.`;
  }
  return detail;
}

export const tmdbAdapter: CatalogAdapter = {
  id: "tmdb",
  label: "TMDB",
  async rows() {
    const env = envRef;
    if (!env) return [];
    return await tmdbRows(env);
  },
  async search() { return { items: [], hasMore: false }; },
  async details(nativeId) {
    if (!envRef) throw new CatalogError("not_found", "env not bound");
    return await tmdbDetails(envRef, nativeId);
  },
  async resolve() { throw new CatalogError("no_playable_file", "TMDB is metadata only"); },
};
