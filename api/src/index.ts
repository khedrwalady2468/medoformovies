// Worker entry: routing, CORS, auth, catalog routes, room creation, WS upgrade.
import { bindEnv, getAdapter, getAdapterBySourceId } from "./catalog/registry";
import { enrichItem, enrichDetail, tmdbRows } from "./catalog/tmdb";
import { verifyToken, issueToken, authRateLimit, clientIp, sha256Hex } from "./auth";
import { cached } from "./cache";
import * as rooms from "./rooms";
import { CatalogError } from "./catalog/types";
import type { CatalogAdapter, CatalogDetail, CatalogItem, ResolvedSource } from "./catalog/types";
import type { Env } from "./types";

export { Room } from "./room";

const ALLOWED_METHODS = "GET,POST,PUT,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Authorization,Content-Type";

// ---------- small helpers ----------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseJson(req: Request): any {
  return req.json().catch(() => null);
}

function isAllowedOrigin(origin: string | null, env: Env): boolean {
  return !!origin && (origin === env.PUBLIC_ORIGIN || origin === "https://localhost");
}

function applyCors(req: Request, env: Env, res: Response): Response {
  const origin = req.headers.get("origin");
  if (origin && isAllowedOrigin(origin, env)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
    res.headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
  }
  return res;
}

function handleOptions(req: Request, env: Env): Response {
  const origin = req.headers.get("origin");
  if (origin && !isAllowedOrigin(origin, env)) return new Response("forbidden", { status: 403 });
  const res = new Response(null, { status: 204 });
  if (origin && isAllowedOrigin(origin, env)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
    res.headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
  }
  return res;
}

// code -> HTTP status (Stage 3.1)
function catalogErrorResponse(err: unknown): Response {
  if (err instanceof CatalogError) {
    switch (err.code) {
      case "not_found": return json({ error: "not_found" }, 404);
      case "no_playable_file":
      case "unsupported": return json({ error: err.code }, 422);
      case "source_blocked": return json({ error: "source_blocked" }, 502);
      case "upstream_timeout": return json({ error: "upstream_timeout" }, 504);
    }
  }
  return json({ error: "internal_error" }, 500);
}

async function requireAuth(req: Request, env: Env): Promise<Response | null> {
  const h = req.headers.get("authorization");
  if (!h || !h.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  const token = h.slice(7).trim();
  if (!(await verifyToken(env, token))) return json({ error: "unauthorized" }, 401);
  return null;
}

// ---------- auth endpoints ----------

async function handleAuth(req: Request, env: Env): Promise<Response> {
  const ip = clientIp(req);
  if (!(await authRateLimit(env, ip))) return json({ error: "rate_limited" }, 429);
  const body = await parseJson(req);
  if (!body || typeof body.code !== "string") return json({ error: "bad_request" }, 400);
  if (body.code !== env.ACCESS_CODE) return json({ error: "unauthorized" }, 401);
  const { token, exp } = await issueToken(env);
  return json({ token, exp });
}

async function handleAuthCheck(req: Request, env: Env): Promise<Response> {
  const h = req.headers.get("authorization");
  if (!h || !h.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  const token = h.slice(7).trim();
  if (!(await verifyToken(env, token))) return json({ error: "unauthorized" }, 401);
  return json({ ok: true });
}

// ---------- catalog source resolution ----------

async function resolveSourceById(env: Env, itemId: string): Promise<ResolvedSource> {
  const adapter = getAdapter(itemId);
  if (!adapter) throw new CatalogError("not_found", `unknown adapter for ${itemId}`);
  const nativeId = itemId.slice(itemId.indexOf(":") + 1);
  return await adapter.resolve(nativeId);
}

async function probeUrl(env: Env, url: string): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { Range: "bytes=0-1023", "User-Agent": `medoformovies/1.0 (+${env.PUBLIC_ORIGIN.replace(/\/$/, "")})` },
    redirect: "follow",
    signal: AbortSignal.timeout(6000),
  });
  let status = res.status;
  try { await res.arrayBuffer(); } catch { /* drain best-effort */ }
  const ok = res.status === 206 || (res.status === 200 && res.headers.get("accept-ranges") === "bytes");
  return { ok, status };
}

async function youtubeTitle(env: Env, videoId: string): Promise<string> {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const data: any = await res.json();
      if (typeof data?.title === "string" && data.title) return data.title;
    }
  } catch { /* best-effort */ }
  return videoId;
}

async function sourceFromUrl(env: Env, url: string): Promise<ResolvedSource> {
  const yt = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (yt) {
    const id = yt[1];
    const title = await youtubeTitle(env, id);
    return { kind: "youtube", url: id, title, poster: null, note: "YouTube video", rangeOk: false };
  }
  if (/\.m3u8(\?.*)?$/i.test(url)) {
    return { kind: "hls", url, title: url, poster: null, note: "HLS playlist", rangeOk: false };
  }
  if (/\.(mp4|m4v|webm|ogv)(\?.*)?$/i.test(url)) {
    const probe = await probeUrl(env, url);
    if (probe.status === 403 || probe.status === 404 || probe.status === 410) {
      throw new CatalogError("source_blocked", `file not reachable: ${url}`);
    }
    return { kind: "file", url, title: url, poster: null, note: "Direct file URL", rangeOk: probe.ok };
  }
  throw new CatalogError("unsupported", `unsupported url: ${url}`);
}

// ---------- route handlers ----------

async function handleRows(req: Request, env: Env): Promise<Response> {
  const data = await cached(env, "rows:v3", 6 * 3600, async () => {
    const adapter: CatalogAdapter | undefined = getAdapterBySourceId("archive");
    if (!adapter) throw new CatalogError("not_found", "no archive adapter");
    const rows = await adapter.rows();
    // Workers Free allows 50 upstream subrequests per invocation. Cap TMDB
    // enrichment across the home rows so a cold cache stays well under that.
    let posterBudget = 12;
    const out: Array<{ key: string; title: string; items: CatalogItem[] }> = [];
    for (const r of rows) {
      const items: CatalogItem[] = [];
      for (const it of r.items) {
        if (posterBudget > 0) {
          posterBudget -= 1;
          items.push(await enrichItem(env, it));
        } else {
          items.push(it);
        }
      }
      out.push({ key: r.key, title: r.title, items });
    }
    // TMDB shelves (أحدث أفلام / أعلى تقييم / أحدث مسلسلات) when TMDB_KEY is set.
    const extra = await tmdbRows(env).catch(() => []);
    for (const r of extra) out.push({ key: r.key, title: r.title, items: r.items });
    return { rows: out };
  });
  return json(data);
}

async function handleSearch(req: Request, env: Env, params: URLSearchParams): Promise<Response> {
  const q = params.get("q") ?? "";
  const pageRaw = parseInt(params.get("page") ?? "1", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const norm = q.trim().toLowerCase().replace(/\s+/g, " ");
  const data = await cached(env, `search:${norm}:${page}`, 3600, async () => {
    const adapter: CatalogAdapter | undefined = getAdapterBySourceId("archive");
    if (!adapter) throw new CatalogError("not_found", "no archive adapter");
    const res = await adapter.search(q.trim(), page);
    const items = await Promise.all(res.items.map(async (it: CatalogItem) => enrichItem(env, it)));
    return { items, hasMore: res.hasMore, cursor: res.cursor ?? null };
  });
  return json(data);
}

async function handleItem(req: Request, env: Env, id: string): Promise<Response> {
  const adapter = getAdapter(id);
  if (!adapter) throw new CatalogError("not_found", `unknown item: ${id}`);
  const nativeId = id.slice(id.indexOf(":") + 1);
  const data = await cached(env, `item:v2:${id}`, 24 * 3600, async () => {
    const detail: CatalogDetail = await adapter.details(nativeId);
    return await enrichDetail(env, detail);
  });
  return json(data);
}

async function handleResolve(req: Request, env: Env): Promise<Response> {
  const body = await parseJson(req);
  if (!body || typeof body !== "object") return json({ error: "bad_request" }, 400);
  if (typeof body.id === "string" && body.id) {
    const cacheKey = `resolve:${body.id}`;
    const data = await cached(env, cacheKey, 6 * 3600, () => resolveSourceById(env, body.id));
    return json(data);
  } else if (typeof body.url === "string" && body.url) {
    const cacheKey = `resolve:url:${body.url}`;
    const data = await cached(env, cacheKey, 6 * 3600, () => sourceFromUrl(env, body.url));
    return json(data);
  } else {
    return json({ error: "bad_request" }, 400);
  }
}

async function handleListRooms(req: Request, env: Env): Promise<Response> {
  const rows = await rooms.listRooms(env);
  // never leak token_hash; share links are minted fresh via /revoke
  const out = rows.map((r) => ({
    id: r.id,
    roomId: r.id,
    title: r.title,
    itemId: r.item_id,
    kind: r.kind,
    url: r.url,
    poster: r.poster,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
  }));
  return json({ rooms: out });
}

async function handleCreateLink(req: Request, env: Env): Promise<Response> {
  const body = await parseJson(req);
  if (!body || typeof body.url !== "string" || !/^https?:\/\//i.test(body.url)) {
    return json({ error: "bad_request" }, 400);
  }
  const kind = /(?:youtube\.com|youtu\.be)/i.test(body.url) ? "youtube" : /\.m3u8(\?|$)/i.test(body.url) ? "hls" : "file";
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : body.url;
  const link = await rooms.createLink(env, { url: body.url.trim(), title, kind, poster: null });
  return json(link, 201);
}

async function handleCreateRoom(req: Request, env: Env): Promise<Response> {
  const body = await parseJson(req);
  if (!body || typeof body !== "object") return json({ error: "bad_request" }, 400);
  let source: ResolvedSource;
  if (typeof body.catalogItemId === "string" && body.catalogItemId) {
    const itemId = body.catalogItemId;
    source = await cached(env, `resolve:${itemId}`, 6 * 3600, () => resolveSourceById(env, itemId));
  } else if (typeof body.url === "string" && body.url) {
    const url = body.url;
    source = await cached(env, `resolve:url:${url}`, 6 * 3600, () => sourceFromUrl(env, url));
  } else {
    return json({ error: "bad_request" }, 400);
  }
  const room = await rooms.createRoom(env, {
    source,
    title: typeof body.title === "string" ? body.title : undefined,
    itemId: typeof body.catalogItemId === "string" ? body.catalogItemId : undefined,
  });
  // make sure the Durable Object knows the room's initial source
  try {
    const stub = env.ROOM.get(env.ROOM.idFromName(room.roomId));
    await stub.fetch(new Request("https://room.internal/init", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source }),
    }));
  } catch (err) {
    console.error("[MedoForMovies] room init failed", err);
  }
  return json(room);
}

async function handleRevoke(req: Request, env: Env, id: string): Promise<Response> {
  const result = await rooms.revokeRoom(env, id);
  return json({ roomId: result.roomId, shareUrl: result.shareUrl });
}

async function handleListLinks(req: Request, env: Env): Promise<Response> {
  const links = await rooms.listLinks(env);
  return json({ links });
}

async function handleDeleteLink(req: Request, env: Env, id: string): Promise<Response> {
  const ok = await rooms.deleteLink(env, id);
  return json({ ok });
}

// ---------- Watchlist (قائمتي) ----------
// Stored in D1, one shared list behind the access code.

function watchlistRowToItem(r: any): CatalogItem {
  return {
    id: String(r.item_id),
    sourceId: String(r.item_id).split(":")[0] || "archive",
    title: String(r.title || "بدون عنوان"),
    year: r.year ? Number(r.year) : undefined,
    poster: r.poster ? String(r.poster) : null,
    kind: (r.kind === "series" || r.kind === "cartoon") ? r.kind : "movie",
    playable: r.playable !== 0,
  };
}

async function handleListWatchlist(env: Env): Promise<Response> {
  const res = await env.DB.prepare(
    "SELECT item_id, title, year, poster, kind, playable, created_at FROM watchlist ORDER BY created_at DESC"
  ).all();
  const items = (res.results || []).map(watchlistRowToItem);
  return json({ items });
}

async function handleAddWatchlist(req: Request, env: Env): Promise<Response> {
  const body = await parseJson(req);
  if (!body || typeof (body as any).id !== "string" || !(body as any).id) return json({ error: "bad_request" }, 400);
  const id = String((body as any).id);
  const adapter = getAdapter(id);
  if (!adapter) return json({ error: "not_found" }, 404);
  let detail: CatalogDetail;
  try {
    detail = await cached(env, `item:v2:${id}`, 24 * 3600, async () => {
      const d = await adapter.details(id.slice(id.indexOf(":") + 1));
      return await enrichDetail(env, d);
    });
  } catch {
    return json({ error: "not_found" }, 404);
  }
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO watchlist (item_id, title, year, poster, kind, playable, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET title=excluded.title, poster=excluded.poster, year=excluded.year`
  ).bind(id, detail.title, detail.year ?? null, detail.poster ?? null, detail.kind || "movie", detail.playable === false ? 0 : 1, now).run();
  return json({ ok: true, item: { id, title: detail.title, year: detail.year, poster: detail.poster, kind: detail.kind, playable: detail.playable !== false } }, 201);
}

async function handleDeleteWatchlist(env: Env, id: string): Promise<Response> {
  await env.DB.prepare("DELETE FROM watchlist WHERE item_id = ?").bind(id).run();
  return json({ ok: true });
}

// ---------- Upload (ارفع فيديو واخد لينك) ----------
// Streams the multipart body straight through to catbox.moe (free, no ads,
// permanent direct links with Range support). Nothing is stored on our side.

async function handleUpload(req: Request, _env: Env): Promise<Response> {
  const ct = req.headers.get("content-type") || "";
  if (!ct.startsWith("multipart/form-data") || !req.body) {
    return json({ error: "bad_request", message: "expected multipart/form-data" }, 400);
  }
  // envs.sh (free, no ads, permanent-ish direct links). We tried catbox/litterbox
  // first, but they answer 412 "Invalid uploader" to Worker egress IPs.
  try {
    const upstream = await fetch("https://envs.sh", {
      method: "POST",
      headers: {
        "content-type": ct,
        "User-Agent": "medoformovies/1.0 (+https://medoformovies.pages.dev)",
      },
      body: req.body,
    });
    const text = (await upstream.text()).trim();
    if (!upstream.ok || !/^https:\/\/[^\s]+$/.test(text)) {
      return json({ error: "upload_failed", status: upstream.status, detail: text.slice(0, 200) }, 502);
    }
    return json({ ok: true, url: text });
  } catch (err) {
    return json({ error: "upload_failed", detail: String(err).slice(0, 200) }, 502);
  }
}

// ---------- Progress (كمّل مشاهدة) ----------

async function detailForItem(env: Env, id: string): Promise<CatalogDetail | null> {
  const adapter = getAdapter(id);
  if (!adapter) return null;
  try {
    return await cached(env, `item:v2:${id}`, 24 * 3600, async () => {
      const d = await adapter.details(id.slice(id.indexOf(":") + 1));
      return await enrichDetail(env, d);
    });
  } catch {
    return null;
  }
}

async function handleListProgress(env: Env): Promise<Response> {
  const res = await env.DB.prepare(
    "SELECT item_id, title, year, poster, kind, playable, position, duration, finished, updated_at FROM progress ORDER BY updated_at DESC LIMIT 60"
  ).all();
  const items = (res.results || []).map((r: any) => ({
    id: String(r.item_id),
    sourceId: String(r.item_id).split(":")[0] || "archive",
    title: String(r.title || "بدون عنوان"),
    year: r.year ? Number(r.year) : undefined,
    poster: r.poster ? String(r.poster) : null,
    kind: (r.kind === "series" || r.kind === "cartoon") ? r.kind : "movie",
    playable: r.playable !== 0,
    position: Number(r.position) || 0,
    duration: Number(r.duration) || 0,
    finished: !!r.finished,
    updatedAt: Number(r.updated_at) || 0,
  }));
  return json({ items });
}

async function handleSaveProgress(req: Request, env: Env): Promise<Response> {
  const body = await parseJson(req) as any;
  if (!body || typeof body.id !== "string" || !body.id) return json({ error: "bad_request" }, 400);
  const id = String(body.id);
  const position = Number.isFinite(Number(body.position)) ? Math.max(0, Number(body.position)) : 0;
  const duration = Number.isFinite(Number(body.duration)) ? Math.max(0, Number(body.duration)) : 0;
  const finished = body.finished === true || (duration > 0 && position / duration >= 0.9);
  const now = Date.now();
  const existing = await env.DB.prepare("SELECT title, year, poster, kind, playable FROM progress WHERE item_id = ?").bind(id).first<any>();
  let meta = existing;
  if (!meta) {
    const d = await detailForItem(env, id);
    meta = d ? { title: d.title, year: d.year ?? null, poster: d.poster ?? null, kind: d.kind || "movie", playable: d.playable === false ? 0 : 1 } : { title: id, year: null, poster: null, kind: "movie", playable: 1 };
  }
  await env.DB.prepare(
    `INSERT INTO progress (item_id, title, year, poster, kind, playable, position, duration, finished, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET position=excluded.position, duration=excluded.duration, finished=excluded.finished, updated_at=excluded.updated_at`
  ).bind(id, meta.title, meta.year ?? null, meta.poster ?? null, meta.kind || "movie", meta.playable ?? 1, position, duration, finished ? 1 : 0, now).run();
  return json({ ok: true, finished });
}

async function handleDeleteProgress(env: Env, id: string): Promise<Response> {
  await env.DB.prepare("DELETE FROM progress WHERE item_id = ?").bind(id).run();
  return json({ ok: true });
}

// ---------- WebSocket upgrade ----------

async function handleWs(req: Request, env: Env, url: URL): Promise<Response> {
  const roomId = url.pathname.slice("/api/ws/".length).split("/")[0];
  const k = url.searchParams.get("k");
  if (!k) return json({ error: "missing_token" }, 401);
  const row = await env.DB.prepare("SELECT * FROM rooms WHERE id = ?1").bind(roomId).first<{ token_hash: string; revoked_at: number | null }>();
  if (!row || row.revoked_at !== null) return json({ error: "room_not_found" }, 404);
  if ((await sha256Hex(k)) !== row.token_hash) return json({ error: "invalid_token" }, 403);
  const name = url.searchParams.get("name") || "guest";
  const cid = url.searchParams.get("cid") || crypto.randomUUID();
  const headers = new Headers(req.headers);
  headers.set("x-name", name);
  headers.set("x-client-id", cid);
  const doReq = new Request(req.url, { method: req.method, headers });
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  return stub.fetch(doReq);
}

// ---------- entry ----------

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    bindEnv(env);
    if (req.method === "OPTIONS") return handleOptions(req, env);
    const url = new URL(req.url);
    const path = url.pathname;

    // WebSocket upgrade (room token, no bearer). Don't wrap with CORS: 101
    // response headers from the Durable Object are immutable and must not be touched.
    if (req.method === "GET" && path.startsWith("/api/ws/")) {
      return await handleWs(req, env, url);
    }

    if (path === "/api/health") {
      return applyCors(req, env, json({ ok: true }));
    }
    if (path === "/api/auth" && req.method === "POST") {
      return applyCors(req, env, await handleAuth(req, env));
    }
    if (path === "/api/auth/check" && req.method === "POST") {
      return applyCors(req, env, await handleAuthCheck(req, env));
    }

    // everything else under /api/ needs a valid bearer token
    const authFailure = await requireAuth(req, env);
    if (authFailure) return applyCors(req, env, authFailure);

    try {
      if (path === "/api/catalog/rows" && req.method === "GET") return applyCors(req, env, await handleRows(req, env));
      if (path === "/api/catalog/search" && req.method === "GET") return applyCors(req, env, await handleSearch(req, env, url.searchParams));
      if (path.startsWith("/api/catalog/item/")) {
        const id = decodeURIComponent(path.slice("/api/catalog/item/".length));
        return applyCors(req, env, await handleItem(req, env, id));
      }
      if (path === "/api/catalog/resolve" && req.method === "POST") return applyCors(req, env, await handleResolve(req, env));
      if (path === "/api/rooms" && req.method === "GET") return applyCors(req, env, await handleListRooms(req, env));
      if (path === "/api/rooms" && req.method === "POST") return applyCors(req, env, await handleCreateRoom(req, env));
      if (path.startsWith("/api/rooms/") && path.endsWith("/revoke") && req.method === "POST") {
        const id = path.slice("/api/rooms/".length, path.length - "/revoke".length);
        return applyCors(req, env, await handleRevoke(req, env, id));
      }
      if (path === "/api/links" && req.method === "GET") return applyCors(req, env, await handleListLinks(req, env));
      if (path === "/api/links" && req.method === "POST") return applyCors(req, env, await handleCreateLink(req, env));
      if (path.startsWith("/api/links/") && req.method === "DELETE") {
        const id = path.slice("/api/links/".length);
        return applyCors(req, env, await handleDeleteLink(req, env, id));
      }
      if (path === "/api/upload" && req.method === "POST") return applyCors(req, env, await handleUpload(req, env));
      if (path === "/api/progress" && req.method === "GET") return applyCors(req, env, await handleListProgress(env));
      if (path === "/api/progress" && req.method === "POST") return applyCors(req, env, await handleSaveProgress(req, env));
      if (path.startsWith("/api/progress/") && req.method === "DELETE") {
        const id = decodeURIComponent(path.slice("/api/progress/".length));
        return applyCors(req, env, await handleDeleteProgress(env, id));
      }
      if (path === "/api/watchlist" && req.method === "GET") return applyCors(req, env, await handleListWatchlist(env));
      if (path === "/api/watchlist" && req.method === "POST") return applyCors(req, env, await handleAddWatchlist(req, env));
      if (path.startsWith("/api/watchlist/") && req.method === "DELETE") {
        const id = decodeURIComponent(path.slice("/api/watchlist/".length));
        return applyCors(req, env, await handleDeleteWatchlist(env, id));
      }
      return applyCors(req, env, json({ error: "not_found" }, 404));
    } catch (err) {
      console.error("[MedoForMovies] worker error", err);
      return applyCors(req, env, catalogErrorResponse(err));
    }
  },
} satisfies ExportedHandler<Env>;
