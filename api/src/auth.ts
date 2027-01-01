// Access-code auth: stateless HMAC tokens + per-IP rate limit on /api/auth.
import type { Env } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const TOKEN_TTL_MS = 30 * DAY_MS;

export interface TokenPayload {
  v: number;
  exp: number;
  k: string;
}

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "unknown";
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  const data = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toHex(new Uint8Array(data));
}

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

async function hmacSha256(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

// k = first 8 bytes of sha256(ACCESS_CODE), hex
async function codeKey(code: string): Promise<string> {
  const digest = await sha256Hex(code);
  return digest.slice(0, 16);
}

export async function issueToken(env: Env): Promise<{ token: string; exp: number }> {
  const code = env.ACCESS_CODE ?? "";
  const k = await codeKey(code);
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload: TokenPayload = { v: 1, exp, k };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSha256(payloadB64, env.SESSION_SECRET ?? "");
  return { token: `${payloadB64}.${sig}`, exp };
}

export async function verifyToken(env: Env, token: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expectedSig = await hmacSha256(parts[0], env.SESSION_SECRET ?? "");
  if (expectedSig !== parts[1]) return false;
  let payload: TokenPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]))) as TokenPayload;
  } catch {
    return false;
  }
  if (payload.v !== 1 || typeof payload.exp !== "number" || payload.exp <= Date.now()) return false;
  if (typeof payload.k !== "string") return false;
  // bind the token to the current code (rotation of ACCESS_CODE kills old tokens)
  const expectedK = await codeKey(env.ACCESS_CODE ?? "");
  return payload.k === expectedK;
}

// 10 attempts per IP per 15 minutes -> false means "too many"
export async function authRateLimit(env: Env, ip: string): Promise<boolean> {
  const now = Date.now();
  const row = await env.DB
    .prepare("SELECT window_start, count FROM auth_attempts WHERE ip = ?1")
    .bind(ip)
    .first<{ window_start: number; count: number }>();
  if (!row || now - row.window_start > AUTH_WINDOW_MS) {
    await env.DB
      .prepare("INSERT OR REPLACE INTO auth_attempts (ip, window_start, count) VALUES (?1, ?2, 1)")
      .bind(ip, now)
      .run();
    return true;
  }
  if (row.count >= MAX_ATTEMPTS) return false;
  await env.DB.prepare("UPDATE auth_attempts SET count = count + 1 WHERE ip = ?1").bind(ip).run();
  return true;
}
