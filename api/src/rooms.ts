// D1 room CRUD + saved links (Stage 2 room links).
import type { Env } from "./types";
import type { ResolvedSource } from "./catalog/types";
import { sha256Hex } from "./auth";

export interface RoomRow {
  id: string;
  title: string;
  item_id: string | null;
  kind: string;
  url: string;
  poster: string | null;
  token_hash: string;
  created_by: string;
  created_at: number;
  revoked_at: number | null;
  last_seen_at: number | null;
}

export interface RoomInput {
  source?: ResolvedSource;
  title?: string;
  itemId?: string;
}

export interface RoomResult {
  roomId: string;
  shareUrl: string;
  source: ResolvedSource;
}

export interface SavedLink {
  id: string;
  title: string;
  kind: string;
  url: string;
  poster: string | null;
  created_at: number;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function randomBase32(len: number): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += BASE32[b % BASE32.length];
  return s;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function genToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function genRoomId(): string {
  return randomBase32(10);
}

function shareUrl(env: Env, roomId: string, token: string): string {
  const origin = new URL(env.PUBLIC_ORIGIN).origin;
  return `${origin}/room.html?r=${roomId}&k=${token}`;
}

export async function createRoom(env: Env, input: RoomInput): Promise<RoomResult> {
  const source = input.source;
  if (!source) throw new Error("createRoom needs a source");
  const title = input.title ?? source.title ?? "Watch room";
  const kind = source.kind;
  const url = source.url;
  const now = Date.now();

  // reuse a live room for the same resolved URL (empty room)
  const existing = await env.DB
    .prepare("SELECT id FROM rooms WHERE url = ? AND revoked_at IS NULL LIMIT 1")
    .bind(url)
    .first<{ id: string }>();
  if (existing) {
    // the room row is reused, but a fresh token is issued (old links die)
    const token = genToken();
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare("UPDATE rooms SET token_hash = ?1 WHERE id = ?2").bind(tokenHash, existing.id).run();
    return { roomId: existing.id, shareUrl: shareUrl(env, existing.id, token), source };
  }

  const roomId = genRoomId();
  const token = genToken();
  const tokenHash = await sha256Hex(token);
  await env.DB
    .prepare(
      "INSERT INTO rooms (id, title, item_id, kind, url, poster, token_hash, created_by, created_at, revoked_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, NULL)"
    )
    .bind(roomId, title, input.itemId ?? null, kind, url, source.poster ?? null, tokenHash, "host", now)
    .run();
  return { roomId, shareUrl: shareUrl(env, roomId, token), source };
}

export async function getRoom(env: Env, id: string): Promise<RoomRow | null> {
  return await env.DB.prepare("SELECT * FROM rooms WHERE id = ?1").bind(id).first<RoomRow>();
}

export async function findRoomByToken(env: Env, token: string): Promise<RoomRow | null> {
  const tokenHash = await sha256Hex(token);
  return await env.DB
    .prepare("SELECT * FROM rooms WHERE token_hash = ?1 AND revoked_at IS NULL LIMIT 1")
    .bind(tokenHash)
    .first<RoomRow>();
}

export async function revokeRoom(env: Env, id: string): Promise<{ roomId: string; token: string; shareUrl: string }> {
  const room = await getRoom(env, id);
  if (!room) throw new Error("room not found");
  const token = genToken();
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare("UPDATE rooms SET token_hash = ?1 WHERE id = ?2").bind(tokenHash, id).run();
  return { roomId: id, token, shareUrl: shareUrl(env, id, token) };
}

export async function listRooms(env: Env): Promise<RoomRow[]> {
  const res = await env.DB.prepare("SELECT * FROM rooms ORDER BY created_at DESC").all<RoomRow>();
  return res.results;
}

// ---------- saved links ----------

export async function createLink(env: Env, input: { url: string; title: string; kind: string; poster?: string | null }): Promise<SavedLink> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB
    .prepare("INSERT INTO saved_links (id, title, kind, url, poster, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(id, input.title, input.kind, input.url, input.poster ?? null, now)
    .run();
  return { id, title: input.title, kind: input.kind, url: input.url, poster: input.poster ?? null, created_at: now };
}

export async function listLinks(env: Env): Promise<SavedLink[]> {
  const res = await env.DB.prepare("SELECT * FROM saved_links ORDER BY created_at DESC").all<SavedLink>();
  return res.results;
}

export async function deleteLink(env: Env, id: string): Promise<boolean> {
  const res = await env.DB.prepare("DELETE FROM saved_links WHERE id = ?1").bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}
