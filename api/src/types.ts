// Shared Worker environment binding. Secrets (ACCESS_CODE, SESSION_SECRET,
// TMDB_KEY) are injected by the runtime from `wrangler secret put`.
export interface Env {
  DB: D1Database;
  ROOM: DurableObjectNamespace;
  APP_ENV: string;
  PUBLIC_ORIGIN: string;
  ACCESS_CODE: string;
  SESSION_SECRET: string;
  TMDB_KEY?: string;
}
