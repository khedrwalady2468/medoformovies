// Room Durable Object: sync state, chat, presence (Stages 6, 7, 13.4).
import type { Env } from "./types";
import type { ResolvedSource } from "./catalog/types";

export interface RoomState {
  position: number;      // seconds, position at the moment of the last event
  isPlaying: boolean;
  updatedAt: number;     // epoch ms, server clock, when position was last true
  source: ResolvedSource | null;
  sourceVersion: number; // bumped on every source change
  waitingOn: string | null; // clientId that stalled the room, if any
}

export interface ChatMsg {
  id: string;
  from: string;
  clientId: string;
  text: string;
  ts: number;
}

interface SocketIdentity {
  clientId: string;
  name: string;
}

interface Member {
  clientId: string;
  name: string;
}

export class Room implements DurableObject {
  private state: RoomState = { position: 0, isPlaying: false, updatedAt: Date.now(), source: null, sourceVersion: 0, waitingOn: null };
  private loaded = false;
  private chat: ChatMsg[] = [];
  constructor(private ctx: DurableObjectState, private env: Env) {}

  // ---------- Hibernation API ----------

  async fetch(req: Request) {
    if (req.headers.get("Upgrade") !== "websocket") {
      // internal init call from the Worker so a new room starts with its source
      const u = new URL(req.url);
      if (req.method === "POST" && u.pathname === "/init") {
        await this.load();
        const body = await req.json().catch(() => null) as { source?: ResolvedSource } | null;
        if (body && body.source) {
          const same = this.state.source && this.state.source.url === body.source.url;
          if (!same) {
            this.state = {
              ...this.state,
              source: body.source,
              sourceVersion: this.state.sourceVersion + 1,
              position: 0,
              isPlaying: false,
              waitingOn: null,
              updatedAt: Date.now(),
            };
            await this.ctx.storage.put("state", this.state);
          }
        }
        return new Response(JSON.stringify(this.snapshot()), { headers: { "content-type": "application/json" } });
      }
      return new Response("expected websocket", { status: 426 });
    }
    // the Worker has already verified the room token; it passes identity in headers
    const name = req.headers.get("x-name") || "guest";
    const clientId = req.headers.get("x-client-id") || crypto.randomUUID();
    const pair = new WebSocketPair();
    const client = (pair as unknown as [WebSocket, WebSocket])[0];
    const server = (pair as unknown as [WebSocket, WebSocket])[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ clientId, name });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- storage / state ----------

  private async load() {
    if (this.loaded) return;
    this.state = (await this.ctx.storage.get<RoomState>("state")) ?? this.state;
    this.loaded = true;
  }

  private nowPlaying(): number {
    const s = this.state;
    return s.isPlaying ? s.position + (Date.now() - s.updatedAt) / 1000 : s.position;
  }

  private snapshot() {
    return {
      t: "state",
      position: this.nowPlaying(),
      isPlaying: this.state.isPlaying,
      updatedAt: Date.now(),
      source: this.state.source,
      sourceVersion: this.state.sourceVersion,
      waitingOn: this.state.waitingOn,
      serverTime: Date.now(),
    };
  }

  private async commit(next: Partial<RoomState>) {
    const now = Date.now();
    // position as of THIS instant, computed with the OLD updatedAt, before we merge
    const current = this.state.isPlaying
      ? this.state.position + (now - this.state.updatedAt) / 1000
      : this.state.position;
    this.state = { ...this.state, ...next, updatedAt: now };
    if (next.position === undefined) this.state.position = current;
    await this.ctx.storage.put("state", this.state);
    this.broadcast(this.snapshot(), null);
  }

  // ---------- sockets ----------

  private identity(ws: WebSocket): SocketIdentity {
    const a = ws.deserializeAttachment() as SocketIdentity | undefined;
    if (!a || !a.clientId) throw new Error("socket has no attachment");
    return { clientId: a.clientId, name: String(a.name ?? "guest").slice(0, 24) };
  }

  private memberList(): Member[] {
    return this.ctx.getWebSockets()
      .map((ws) => {
        try {
          const a = ws.deserializeAttachment() as SocketIdentity | undefined;
          if (!a || !a.clientId) return null;
          return { clientId: a.clientId, name: String(a.name ?? "guest").slice(0, 24) };
        } catch {
          return null;
        }
      })
      .filter((m): m is Member => m !== null);
  }

  private broadcast(msg: unknown, except: string | null) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      let clientId: string | null = null;
      try {
        const a = ws.deserializeAttachment() as SocketIdentity | undefined;
        clientId = a?.clientId ?? null;
      } catch {
        /* socket died; hibernation cleans up */
      }
      if (clientId !== null && clientId === except) continue;
      try {
        ws.send(data);
      } catch {
        /* socket died; hibernation cleans up */
      }
    }
  }

  // ---------- messages ----------

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    await this.load();
    const { clientId, name } = this.identity(ws);
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }

    switch (m.t) {
      case "join": {
        ws.send(JSON.stringify({ t: "welcome", you: clientId, state: this.snapshot(), members: this.memberList(), chat: this.chat.slice(-50), serverTime: Date.now() }));
        this.broadcast({ t: "presence", members: this.memberList() }, clientId);
        break;
      }
      case "play":
        await this.commit({ isPlaying: true, position: typeof m.at === "number" ? m.at : this.state.position, waitingOn: null });
        break;
      case "pause":
        await this.commit({ isPlaying: false, position: typeof m.at === "number" ? m.at : this.state.position });
        break;
      case "seek":
        await this.commit({ position: typeof m.at === "number" ? m.at : this.state.position });
        break;
      case "source": {
        this.state.source = m.source ?? null;
        this.state.sourceVersion++;
        await this.commit({ position: typeof m.at === "number" ? m.at : 0, isPlaying: false });
        break;
      }
      case "stall": {
        if (!this.state.isPlaying) break;
        if (this.state.waitingOn === clientId) break; // one stall per stall
        await this.commit({ isPlaying: false, position: typeof m.at === "number" ? m.at : this.state.position, waitingOn: clientId });
        this.broadcast({ t: "system", text: `${name} is buffering…` }, null);
        break;
      }
      case "ready": {
        if (this.state.waitingOn !== clientId) break;
        await this.commit({ isPlaying: true, position: typeof m.at === "number" ? m.at : this.state.position, waitingOn: null });
        this.broadcast({ t: "system", text: "resuming" }, null);
        break;
      }
      case "signal": {
        // WebRTC signaling passthrough (P2P direct video share). The payload
        // is opaque SDP/ICE data; the DO never stores it.
        if (m.data && typeof m.data === "object") {
          this.broadcast({ t: "signal", from: clientId, name, to: typeof m.to === "string" ? m.to : null, data: m.data }, null);
        }
        break;
      }
      case "resync":
        ws.send(JSON.stringify(this.snapshot()));
        break;
      case "ping":
        ws.send(JSON.stringify({ t: "pong", ct: m.ct, serverTime: Date.now() }));
        break;
      case "chat": {
        const clean = String(m.text ?? "").slice(0, 500).replace(/\s+/g, " ").trim();
        if (clean) {
          const msg: ChatMsg = { id: crypto.randomUUID(), from: name, clientId, text: clean, ts: Date.now() };
          this.chat.push(msg);
          if (this.chat.length > 50) this.chat = this.chat.slice(-50);
          this.broadcast({ t: "chat", id: msg.id, from: name, clientId, text: clean, ts: msg.ts }, null);
        }
        break;
      }
      default:
        break;
    }
  }

  async webSocketClose(ws: WebSocket) {
    this.broadcast({ t: "presence", members: this.memberList() }, null);
    // a stalled client that leaves: the room stays paused, but never silently
    if (this.state.waitingOn !== null) {
      let stillThere = false;
      for (const w of this.ctx.getWebSockets()) {
        try {
          const a = w.deserializeAttachment() as SocketIdentity | undefined;
          if (a && a.clientId === this.state.waitingOn) { stillThere = true; break; }
        } catch { /* ignore */ }
      }
      if (!stillThere) {
        let stalledName = "Someone";
        for (const w of this.ctx.getWebSockets()) {
          try {
            const a = w.deserializeAttachment() as SocketIdentity | undefined;
            if (a && a.clientId === this.state.waitingOn) { stalledName = a.name; break; }
          } catch { /* ignore */ }
        }
        this.broadcast({ t: "system", text: `${stalledName} disconnected while buffering — the room stays paused` }, null);
      }
    }
  }
}
