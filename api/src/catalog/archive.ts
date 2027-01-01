// Internet Archive adapter (Stage 3.2).
import { CatalogError, type CatalogAdapter, type CatalogDetail, type CatalogItem, type CatalogRow, type ResolvedSource } from "./types";
import type { Env } from "../types";

// env is handed in by registry.bindEnv (index.ts has the Env).
let envRef: Env | undefined;
export function bindEnv(env: Env): void {
  envRef = env;
}
function getEnv(): Env {
  if (!envRef) throw new CatalogError("upstream_timeout", "catalog env not bound");
  return envRef;
}

const UPSTREAM_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 6000;
const UA_PREFIX = "medoformovies/1.0";

function userAgent(env: Env): string {
  const origin = (env.PUBLIC_ORIGIN || "https://medoformovies.pages.dev").replace(/\/$/, "");
  return `${UA_PREFIX} (+${origin})`;
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      "User-Agent": userAgent(getEnv()),
      Accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.json();
}

// ---------- scrape / advancedsearch ----------

interface RawItem {
  identifier: string;
  title?: string;
  year?: number | string;
  description?: string | string[];
  subject?: string | string[];
  downloads?: number | string;
}

interface QueryResult {
  items: RawItem[];
  total: number;
  cursor: string | null;
}

async function scrapeSearch(env: Env, q: string, cursor?: string): Promise<QueryResult> {
  const u = new URL("https://archive.org/services/search/v1/scrape");
  u.searchParams.set("q", q);
  // NOTE: asking scrape for the `downloads` field currently returns a stale
  // canned response (81 unrelated Betty Boop items) for every query; omitting
  // it returns correct per-query results.
  u.searchParams.set("fields", "identifier,title,year,description,subject");
  u.searchParams.set("count", "100");
  if (cursor) u.searchParams.set("cursor", cursor);
  const data = await fetchJson(u.toString());
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    total: typeof data?.total === "number" ? data.total : 0,
    cursor: typeof data?.cursor === "string" ? data.cursor : null,
  };
}

async function advancedSearch(env: Env, q: string, page: number, sort?: string[]): Promise<{ items: RawItem[]; total: number }> {
  const u = new URL("https://archive.org/advancedsearch.php");
  u.searchParams.set("q", q);
  u.searchParams.set("rows", "24");
  u.searchParams.set("page", String(page));
  u.searchParams.set("output", "json");
  for (const f of ["identifier", "title", "year", "description"]) u.searchParams.append("fl[]", f);
  if (sort) for (const s of sort) u.searchParams.append("sort[]", s);
  const data = await fetchJson(u.toString());
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
  return { items: docs, total: typeof data?.response?.numFound === "number" ? data.response.numFound : docs.length };
}

async function queryArchive(env: Env, q: string, sort?: string[]): Promise<{ items: RawItem[]; total: number }> {
  // The scrape API (services/search/v1/scrape) currently ignores the query and
  // serves a canned response, so advancedsearch is the authoritative source.
  return advancedSearch(env, q, 1, sort ?? ["downloads desc"]);
}

// ---------- mapping ----------

function toYear(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = /^(\d{4})/.exec(v.trim());
    if (m) return parseInt(m[1], 10);
  }
  return undefined;
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x)).filter((x) => x.length > 0);
  if (typeof v === "string") return v.split(/[;,]/).map((s) => s.trim()).filter((s) => s.length > 0);
  return [];
}

function mapItem(raw: RawItem, kind: "movie" | "series" | "cartoon"): CatalogItem {
  return {
    id: `archive:${raw.identifier}`,
    sourceId: "archive",
    title: typeof raw.title === "string" && raw.title ? raw.title : raw.identifier,
    year: toYear(raw.year),
    poster: posterUrl(raw.identifier),
    kind,
    playable: true,
  };
}

// ---------- HTML / metadata helpers ----------

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLength(s: unknown): number | undefined {
  if (typeof s !== "string") return undefined;
  const hms = /^(\d+):(\d{2}):(\d{2})$/.exec(s.trim());
  if (hms) return parseInt(hms[1], 10) * 3600 + parseInt(hms[2], 10) * 60 + parseInt(hms[3], 10);
  const ms = /^(\d+):(\d{2})$/.exec(s.trim());
  if (ms) return parseInt(ms[1], 10) * 60 + parseInt(ms[2], 10);
  return undefined;
}

// ---------- pickVideoFile (shared by details() and resolve()) ----------

interface VideoFile {
  name: string;
  size: number;
  format?: string | string[];
  length?: string;
}

function pickVideoFile(files: unknown): VideoFile | null {
  if (!Array.isArray(files)) return null;
  const isVideoName = (f: Record<string, unknown>) =>
    typeof f.name === "string" && /\.(mp4|m4v|webm|ogv)$/i.test(f.name);
  const sized: VideoFile[] = [];
  for (const f of files) {
    if (!f || typeof f !== "object" || !isVideoName(f as Record<string, unknown>)) continue;
    const o = f as Record<string, unknown>;
    if (typeof o.name !== "string" || o.name.startsWith(".") || String(o.name).includes("/thumbs/")) continue;
    const size = typeof o.size === "number" ? o.size : Number(o.size);
    if (!Number.isFinite(size) || size <= 0) continue;
    sized.push({ name: o.name, size, format: o.format as string | string[] | undefined, length: o.length as string | undefined });
  }
  // drop anything under 5 MB
  let big = sized.filter((f) => f.size >= 5 * 1024 * 1024);
  // drop _512kb.mp4 style derivatives only if a bigger mp4 exists
  const mp4s = big.filter((f) => /\.mp4$/i.test(f.name));
  big = big.filter((f) => !/_512kb\./i.test(f.name) || mp4s.some((g) => g !== f && g.size > f.size));
  if (big.length === 0) return null;
  const hasCodec = (f: VideoFile) => {
    const fmt = Array.isArray(f.format) ? f.format.join(" ") : String(f.format ?? "");
    return /h\.264|MPEG4/i.test(fmt);
  };
  // prefer format containing h.264 or MPEG4, then the largest size
  big.sort((a, b) => (hasCodec(b) ? 1 : 0) - (hasCodec(a) ? 1 : 0) || b.size - a.size);
  return big[0];
}

function fileMetadataUrl(identifier: string, fileName: string): string {
  return `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(fileName)}`;
}

async function probeRange(env: Env, url: string): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { Range: "bytes=0-1023", "User-Agent": userAgent(env) },
    redirect: "follow",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  let status = res.status;
  try {
    await res.arrayBuffer();
  } catch {
    /* body drain is best-effort */
  }
  const ok = res.status === 206 || (res.status === 200 && res.headers.get("accept-ranges") === "bytes");
  return { ok, status };
}

// ---------- metadata fetch ----------

async function fetchMetadata(env: Env, identifier: string): Promise<{ md: any; files: unknown }> {
  const data = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
  if (!data || typeof data !== "object") throw new CatalogError("not_found", `metadata not found for ${identifier}`);
  const md = (data as any).metadata && typeof (data as any).metadata === "object" ? (data as any).metadata : data;
  if (!md || typeof md !== "object" || (md.identifier === undefined && md.title === undefined)) {
    throw new CatalogError("not_found", `metadata not found for ${identifier}`);
  }
  const files = Array.isArray(data?.files) ? data.files : Array.isArray(md.files) ? md.files : [];
  return { md, files };
}

// ---------- adapter implementation ----------

const ROW_DEFS: Array<{ key: string; title: string; q: string; sort?: string[]; kind: "movie" | "series" | "cartoon" }> = [
  { key: "films", title: "أفلام", q: "collection:feature_films AND mediatype:movies", sort: ["downloads desc"], kind: "movie" },
  { key: "series", title: "مسلسلات", q: "collection:classic_tv AND mediatype:movies", sort: ["downloads desc"], kind: "series" },
  { key: "cartoons", title: "كرتون", q: "collection:classic_cartoons AND mediatype:movies", sort: ["downloads desc"], kind: "cartoon" },
  { key: "recent", title: "مضاف حديثًا", q: "mediatype:movies AND collection:feature_films", sort: ["addeddate desc"], kind: "movie" },
  { key: "noir", title: "Film noir", q: "collection:film_noir AND mediatype:movies", sort: ["downloads desc"], kind: "movie" },
  { key: "arabic", title: "أفلام عربية", q: 'mediatype:movies AND subject:"arabic film"', sort: ["downloads desc"], kind: "movie" },
  { key: "horror", title: "رعب", q: "collection:feature_films AND mediatype:movies AND subject:horror", sort: ["downloads desc"], kind: "movie" },
  { key: "scifi", title: "خيال علمي", q: 'collection:feature_films AND mediatype:movies AND subject:"science fiction"', sort: ["downloads desc"], kind: "movie" },
  { key: "silent", title: "أفلام صامتة", q: "collection:silent_films AND mediatype:movies", sort: ["downloads desc"], kind: "movie" },
  { key: "animation", title: "أنيميشن", q: "collection:animationandcartoons AND mediatype:movies", sort: ["downloads desc"], kind: "cartoon" },
  { key: "comedy", title: "كوميدي", q: "collection:feature_films AND mediatype:movies AND subject:comedy", sort: ["downloads desc"], kind: "movie" },
  { key: "anime", title: "أنمي", q: "collection:anime AND mediatype:movies AND -subject:hentai", sort: ["downloads desc"], kind: "series" },
];

function posterUrl(identifier: string): string {
  return `https://archive.org/services/img/${encodeURIComponent(identifier)}`;
}

async function implRows(env: Env): Promise<CatalogRow[]> {
  const results = await Promise.all(
    ROW_DEFS.map(async (def) => {
      try {
        const { items } = await queryArchive(env, def.q, def.sort);
        return { def, items };
      } catch (err) {
        console.error("[MedoForMovies] row failed", def.key, err);
        return { def, items: [] as RawItem[] };
      }
    })
  );
  const rows: CatalogRow[] = [];
  for (const { def, items } of results) {
    if (items.length === 0) continue; // drop a shelf that came back empty
    rows.push({ key: def.key, title: def.title, items: items.slice(0, 24).map((raw) => mapItem(raw, def.kind)) });
  }
  return rows;
}

async function implSearch(env: Env, q: string, page: number): Promise<{ items: CatalogItem[]; hasMore: boolean; cursor?: string | null }> {
  const terms = q.trim();
  if (!terms) return { items: [], hasMore: false };
  // scrape API is unreliable (ignores the query); use advancedsearch paging
  const filtered = `${terms} AND mediatype:movies`;
  const res = await advancedSearch(env, filtered, page, ["downloads desc"]);
  return { items: res.items.map((raw) => mapItem(raw, "movie")), hasMore: page * 24 < res.total };
}

async function implDetailsInner(env: Env, identifier: string): Promise<CatalogDetail> {
  const { md, files } = await fetchMetadata(env, identifier);
  const title = typeof md.title === "string" && md.title ? md.title : identifier;
  const year = toYear(md.year !== undefined ? md.year : md.date);
  let overview: string | undefined;
  if (typeof md.description === "string" && md.description) overview = stripHtml(md.description).slice(0, 600);
  else if (Array.isArray(md.description)) overview = stripHtml(md.description.join(" ")).slice(0, 600);
  const file = pickVideoFile(files);
  const detail: CatalogDetail = {
    id: `archive:${identifier}`,
    sourceId: "archive",
    title,
    year,
    poster: posterUrl(identifier),
    kind: "movie",
    playable: file !== null,
  };
  if (overview) detail.overview = overview;
  if (file) {
    detail.runtimeSec = parseLength(file.length);
    detail.note = `playing the ${file.name}`;
  } else {
    detail.note = "no_playable_file";
  }
  return detail;
}

async function implResolveInner(env: Env, identifier: string): Promise<ResolvedSource> {
  const { md, files } = await fetchMetadata(env, identifier);
  const file = pickVideoFile(files);
  if (!file) throw new CatalogError("no_playable_file", `no playable file for ${identifier}`);
  const url = fileMetadataUrl(identifier, file.name);
  const probe = await probeRange(env, url);
  if (probe.status === 403 || probe.status === 404 || probe.status === 410) {
    throw new CatalogError("source_blocked", `file not reachable: ${url}`);
  }
  const title = typeof md.title === "string" && md.title ? md.title : identifier;
  const note = `${file.name}, ${formatSize(file.size)}`;
  return { kind: "file", url, title, poster: posterUrl(identifier), note, rangeOk: probe.ok };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function implDetails(env: Env, identifier: string): Promise<CatalogDetail> {
  try {
    return await implDetailsInner(env, identifier);
  } catch (err) {
    if (err instanceof CatalogError) throw err;
    throw new CatalogError("upstream_timeout", `upstream error for ${identifier}`);
  }
}

async function implResolve(env: Env, identifier: string): Promise<ResolvedSource> {
  try {
    return await implResolveInner(env, identifier);
  } catch (err) {
    if (err instanceof CatalogError) throw err;
    throw new CatalogError("upstream_timeout", `upstream error for ${identifier}`);
  }
}

const adapter: CatalogAdapter = {
  id: "archive",
  label: "Internet Archive",
  rows: () => implRows(getEnv()),
  search: (q, page) => implSearch(getEnv(), q, page),
  details: (nativeId) => implDetails(getEnv(), nativeId),
  resolve: (nativeId) => implResolve(getEnv(), nativeId),
};

export const archive: CatalogAdapter = adapter;
