// MedoForMovies — player adapters + room sync client + chat
import { api, $, initShared, toast, API_BASE } from "/app.js";

initShared();

// ======================================================================
// Player adapters (Stage 5)
// ======================================================================
export function createFileAdapter(videoEl) {
  const handlers = {};
  let destroyed = false;
  let hls = null;
  let currentKind = "file";

  const emit = (ev, data) => {
    for (const h of handlers[ev] || []) {
      try { h(data); } catch (e) { console.error(e); }
    }
  };

  function mediaError() {
    const err = videoEl.error;
    const code = err ? err.code : 0;
    let msg;
    if (code === 3) msg = "الملف مش mp4/h264+aac، أو اللينك خلص";
    else if (code === 2) msg = "السيرفر رفض أو اللينك انتهى";
    else if (code === 4) msg = "المتصفح مش قادر يشغّل الصيغة دي";
    else msg = "حصلت مشكلة في تشغيل الفيديو";
    let host = "";
    try { host = new URL(videoEl.currentSrc || videoEl.src || "").host; } catch { /* ignore */ }
    console.error("[MedoForMovies] media error", code, host, msg);
    return new Error(msg);
  }

  const onLoaded = () => emit("ready");
  const onPlay = () => emit("play");
  const onPause = () => { videoEl.playbackRate = 1; emit("pause"); };
  const onSeeked = () => emit("seeked");
  const onWaiting = () => emit("stall");
  const onPlaying = () => emit("playing");
  const onEnded = () => emit("ended");
  const onError = () => emit("error", mediaError());

  videoEl.addEventListener("loadedmetadata", onLoaded);
  videoEl.addEventListener("play", onPlay);
  videoEl.addEventListener("pause", onPause);
  videoEl.addEventListener("seeked", onSeeked);
  videoEl.addEventListener("waiting", onWaiting);
  videoEl.addEventListener("playing", onPlaying);
  videoEl.addEventListener("ended", onEnded);
  videoEl.addEventListener("error", onError);

  return {
    kind: () => currentKind,
    async load(source) {
      currentKind = source.kind === "hls" ? "hls" : "file";
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      if (currentKind === "hls") {
        const native = videoEl.canPlayType("application/vnd.apple.mpegurl");
        if (native) {
          videoEl.src = source.url;
          videoEl.load();
          return;
        }
        let Hls;
        try {
          const mod = await import("https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js");
          Hls = mod.Hls || mod.default || window.Hls;
          if (!Hls) throw new Error("no Hls export");
        } catch (e) {
          const err = new Error("مش قادر أشغّل HLS على المتصفح ده");
          err.code = "hls_unsupported";
          emit("error", err);
          return;
        }
        hls = new Hls({ lowLatencyMode: false });
        hls.loadSource(source.url);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (data && data.fatal) {
            console.error("[MedoForMovies] hls fatal", data.type, source.url);
            const err = new Error("مشكلة في بث HLS — اللينك يمكن انتهى");
            err.code = "hls_error";
            emit("error", err);
          }
        });
      } else {
        videoEl.src = source.url;
        videoEl.load();
      }
    },
    async play() { try { await videoEl.play(); } catch { /* autoplay blocked: user presses play */ } },
    async pause() { videoEl.pause(); },
    async seek(t) {
      const d = videoEl.duration;
      let target = Math.max(0, Number(t) || 0);
      if (Number.isFinite(d) && d > 0) target = Math.min(target, Math.max(0, d - 0.1));
      videoEl.currentTime = target;
    },
    getTime() { return Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0; },
    setRate(r) {
      const clamped = Math.min(1.1, Math.max(0.9, Number(r) || 1));
      try { videoEl.playbackRate = clamped; } catch { /* ignore */ }
    },
    isPaused() { return videoEl.paused; },
    isReady() { return videoEl.readyState >= 1; },
    on(event, handler) { (handlers[event] ||= []).push(handler); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      videoEl.removeEventListener("loadedmetadata", onLoaded);
      videoEl.removeEventListener("play", onPlay);
      videoEl.removeEventListener("pause", onPause);
      videoEl.removeEventListener("seeked", onSeeked);
      videoEl.removeEventListener("waiting", onWaiting);
      videoEl.removeEventListener("playing", onPlaying);
      videoEl.removeEventListener("ended", onEnded);
      videoEl.removeEventListener("error", onError);
      try { videoEl.pause(); videoEl.removeAttribute("src"); videoEl.load(); } catch { /* ignore */ }
    },
  };
}

let ytApiPromise = null;
function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((res, rej) => {
    window.onYouTubeIframeAPIReady = () => res();
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => { ytApiPromise = null; rej(new Error("yt_api_blocked")); };
    document.head.appendChild(s);
  });
  return ytApiPromise;
}

const YT_ERRORS = {
  100: "الفيديو مش موجود أو خاص",
  101: "صاحب الفيديو مانع التضمين (101)",
  150: "صاحب الفيديو مانع التضمين (150)",
  2: "معرّف الفيديو غلط",
  5: "مشكلة تشغيل HTML5 في يوتيوب",
};

export function createYouTubeAdapter(containerEl) {
  const handlers = {};
  let player = null;
  let ready = false;
  let destroyed = false;
  const emit = (ev, data) => {
    for (const h of handlers[ev] || []) {
      try { h(data); } catch (e) { console.error(e); }
    }
  };
  const inner = document.createElement("div");
  inner.id = "yt-player-" + Math.random().toString(36).slice(2);
  inner.style.position = "absolute";
  inner.style.inset = "0";
  inner.style.width = "100%";
  inner.style.height = "100%";
  containerEl.appendChild(inner);

  return {
    kind: () => "youtube",
    async load(source) {
      const id = source.url;
      await loadYouTubeApi();
      if (destroyed) return;
      await new Promise((res, rej) => {
        if (window.YT && window.YT.Player) return res();
        window.onYouTubeIframeAPIReady = () => res();
        const s = document.createElement("script");
        s.src = "https://www.youtube.com/iframe_api";
        s.onerror = () => rej(new Error("yt_api_blocked"));
        document.head.appendChild(s);
      }).catch((e) => { emit("error", new Error("مش قادر أحمّل مشغّل يوتيوب")); throw e; });
      player = new window.YT.Player(inner.id, {
        width: "100%",
        height: "100%",
        videoId: id,
        playerVars: { origin: location.origin, enablejsapi: 1, playsinline: 1, rel: 0, modestbranding: 1, controls: 1 },
        events: {
          onReady: () => { ready = true; emit("ready"); },
          onStateChange: (e) => {
            if (e.data === 1) emit("play");
            else if (e.data === 2) emit("pause");
            else if (e.data === 3) emit("stall");
            else if (e.data === 0) emit("ended");
            else if (e.data === 5) emit("ready");
          },
          onError: (e) => {
            const code = e.data;
            const msg = YT_ERRORS[code] || `مشكلة في يوتيوب (${code})`;
            console.error("[MedoForMovies] youtube error", code, id);
            emit("error", new Error(msg));
          },
        },
      });
    },
    async play() { try { player && player.playVideo(); } catch { /* ignore */ } },
    async pause() { try { player && player.pauseVideo(); } catch { /* ignore */ } },
    async seek(t) { try { player && player.seekTo(Math.max(0, Number(t) || 0), true); } catch { /* ignore */ } },
    getTime() { try { return player ? player.getCurrentTime() || 0 : 0; } catch { return 0; } },
    setRate() { /* no-op for YouTube */ },
    isPaused() { try { return !player ? true : player.getPlayerState() !== 1; } catch { return true; } },
    isReady() { return ready; },
    on(event, handler) { (handlers[event] ||= []).push(handler); },
    destroy() {
      destroyed = true;
      try { player && player.destroy(); } catch { /* ignore */ }
      player = null;
      inner.remove();
    },
  };
}

// ======================================================================
// Room page
// ======================================================================
const TOLERANCE = { file: 0.4, hls: 0.4, archive: 0.4, youtube: 1.0 };

function initRoomPage() {
  const roomId = new URLSearchParams(location.search).get("r") || "";
  const roomToken = new URLSearchParams(location.search).get("k") || "";
  if (!roomId || !roomToken) {
    document.getElementById("gate").innerHTML = '<div class="note err">لينك الغرفة ناقص — اطلب اللينك الكامل تاني</div>';
    return;
  }

  const playerBox = $("#player-box");
  const gate = $("#gate");
  const joinName = $("#join-name");
  const joinBtn = $("#join-btn");
  const statusPill = $("#status");
  const statusText = $("#status-text");
  const syncPill = $("#sync-pill");
  const membersEl = $("#members");
  const roomNote = $("#room-note");
  const retryBtn = $("#retry-btn");
  const fullscreenBtn = $("#fullscreen-btn");
  const sourceForm = $("#source-form");
  const sourceInput = $("#source-input");
  const roomTitle = $("#room-title");
  const chatEl = $("#chat");
  const chatList = $("#chat-list");
  const chatForm = $("#chat-form");
  const chatInput = $("#chat-input");
  const chatToggle = $("#chat-toggle");
  const chatDisabled = $("#chat-disabled");
  const unreadEl = $("#unread");

  const NAME_KEY = "mfm_name_" + roomId;
  const CID_KEY = "mfm_cid_" + roomId;
  let myName = localStorage.getItem(NAME_KEY) || "";
  let myClientId = localStorage.getItem(CID_KEY);
  if (!myClientId) {
    myClientId = (crypto.randomUUID && crypto.randomUUID()) || (Date.now().toString(36) + Math.random().toString(36).slice(2));
    localStorage.setItem(CID_KEY, myClientId);
  }
  if (joinName && myName) joinName.value = myName;

  let ws = null;
  let joined = false;
  let state = null;
  let offsetMs = 0;
  let applyingRemote = false;
  let suppressUntil = 0;
  let loadedSourceVersion = -1;
  let adapter = null;
  let currentSource = null;
  let stalled = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let unread = 0;
  let pingTimer = null;
  let lastMsgAt = 0;
  let reconnectingShown = false;

  // ---------- P2P local video share (WebRTC, host → guests directly) ----------
  const RTC_CONF = { iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] };
  let p2pLocal = null;          // { id, name, url } on the host
  let p2pVideoEl = null;        // current <video> for a p2p source
  let p2pIsGuest = false;       // true when receiving a remote stream
  let p2pPeers = new Map();     // host: clientId -> RTCPeerConnection
  let p2pGuestPc = null;        // guest: RTCPeerConnection
  let p2pGuestHostId = null;
  let p2pGuestCandidates = [];
  let lastMembers = [];

  const wsBase = API_BASE.replace(/\/$/, "").replace(/^http/i, "ws");

  function setStatus(text, cls) {
    if (statusText) statusText.textContent = text;
    if (statusPill) statusPill.className = "status-pill" + (cls ? " " + cls : "");
  }
  function showNote(text, cls = "") {
    if (!roomNote) return;
    roomNote.className = "note" + (cls ? " " + cls : "");
    roomNote.textContent = text;
  }
  function hideNote() { if (roomNote) roomNote.className = "note hidden"; }

  function setChatConnected(ok) {
    if (chatDisabled) chatDisabled.classList.toggle("hidden", ok);
    if (chatInput) chatInput.disabled = !ok;
    if (chatForm) chatForm.querySelector("button").disabled = !ok;
  }

  // ---------- expected position ----------
  function expectedPosition() {
    if (!state) return 0;
    const now = Date.now() + offsetMs;
    return state.position + (state.isPlaying ? (now - state.updatedAt) / 1000 : 0);
  }
  function tol() {
    return TOLERANCE[(state && state.source && state.source.kind) || (currentSource && currentSource.kind) || "file"] ?? 0.4;
  }

  function send(obj) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
    }
    return false;
  }

  function guardRemote(ms = 800) {
    applyingRemote = true;
    clearTimeout(guardRemote._t);
    guardRemote._t = setTimeout(() => { applyingRemote = false; }, ms);
  }

  async function hardSeek(t) {
    if (!adapter || p2pIsGuest) return;
    guardRemote(800);
    await adapter.seek(Math.max(0, t));
  }

  // ---------- P2P helpers ----------
  function closeHostPeers() {
    for (const pc of p2pPeers.values()) { try { pc.close(); } catch { /* ignore */ } }
    p2pPeers.clear();
  }
  function closeGuestPc() {
    if (p2pGuestPc) { try { p2pGuestPc.close(); } catch { /* ignore */ } }
    p2pGuestPc = null;
    p2pGuestHostId = null;
    p2pGuestCandidates = [];
  }
  function isHostingP2P() {
    return !!(p2pLocal && currentSource && currentSource.kind === "p2p" && currentSource.url === "p2p:" + p2pLocal.id);
  }
  function ensureHostPeers() {
    if (!isHostingP2P() || p2pIsGuest || !p2pVideoEl) { return; }
    const ids = new Set(lastMembers.map((m) => m.clientId).filter((id) => id && id !== myClientId));
    for (const [id, pc] of p2pPeers) {
      if (!ids.has(id) || ["failed", "closed"].includes(pc.connectionState)) {
        try { pc.close(); } catch { /* ignore */ }
        p2pPeers.delete(id);
      }
    }
    if (p2pVideoEl.readyState < 2) return; // no frames yet; retry on loadeddata
    for (const id of ids) {
      if (p2pPeers.has(id)) continue;
      createHostPeer(id);
    }
  }
  async function createHostPeer(peerId) {
    if (!p2pVideoEl || p2pPeers.has(peerId)) return;
    let pc;
    try { pc = new RTCPeerConnection(RTC_CONF); } catch { toast("المتصفح مش بيدعم الاتصال المباشر", "err"); return; }
    p2pPeers.set(peerId, pc);
    try {
      const stream = p2pVideoEl.captureStream ? p2pVideoEl.captureStream() : null;
      if (stream) for (const track of stream.getTracks()) pc.addTrack(track, stream);
    } catch { /* captureStream unavailable; offer still sent */ }
    pc.onicecandidate = (e) => { if (e.candidate) send({ t: "signal", to: peerId, data: { candidate: e.candidate } }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        showNote("الاتصال المباشر مع ضيف فشل — غالبًا الشبكة (ممكن يجرّب Wi-Fi أو يستخدم اللينك المرفوع).", "warn");
      }
    };
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      send({ t: "signal", to: peerId, data: { type: "offer", sdp: offer.sdp } });
    } catch {
      p2pPeers.delete(peerId);
      try { pc.close(); } catch { /* ignore */ }
    }
  }
  async function handleSignal(m) {
    const d = m.data;
    if (!d || typeof d !== "object") return;
    const from = m.from;
    if (!from || from === myClientId) return;
    if (d.type === "offer" && p2pVideoEl && p2pIsGuest) {
      closeGuestPc();
      p2pGuestHostId = from;
      try {
        const pc = new RTCPeerConnection(RTC_CONF);
        p2pGuestPc = pc;
        pc.onicecandidate = (e) => { if (e.candidate) send({ t: "signal", to: from, data: { candidate: e.candidate } }); };
        pc.ontrack = (ev) => {
          if (!p2pVideoEl) return;
          const stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
          p2pVideoEl.srcObject = stream;
          p2pVideoEl.play().catch(() => { /* user can press play */ });
          showNote("متصل مباشرة بصاحب الغرفة (P2P)");
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed") showNote("الاتصال المباشر فشل — اطلب من صاحبك يرفع الفيديو لينك.", "err");
        };
        await pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
        for (const c of p2pGuestCandidates.splice(0)) {
          try { await pc.addIceCandidate(c); } catch { /* ignore */ }
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        send({ t: "signal", to: from, data: { type: "answer", sdp: answer.sdp } });
      } catch {
        closeGuestPc();
      }
      return;
    }
    if (d.type === "answer") {
      const pc = p2pPeers.get(from);
      if (pc) { try { await pc.setRemoteDescription({ type: "answer", sdp: d.sdp }); } catch { /* ignore */ } }
      return;
    }
    if (d.candidate) {
      const hostPc = p2pPeers.get(from);
      if (hostPc) { try { await hostPc.addIceCandidate(d.candidate); } catch { /* ignore */ } return; }
      if (p2pGuestPc && from === p2pGuestHostId) {
        if (p2pGuestPc.remoteDescription) { try { await p2pGuestPc.addIceCandidate(d.candidate); } catch { /* ignore */ } }
        else p2pGuestCandidates.push(d.candidate);
      }
    }
  }

  // ---------- source loading ----------
  async function loadSource(source, version) {
    if (!source) return;
    if (version === loadedSourceVersion && currentSource && currentSource.url === source.url) return;
    loadedSourceVersion = version;
    currentSource = source;
    stalled = false;
    hideNote();
    if (adapter) { try { adapter.destroy(); } catch { /* ignore */ } adapter = null; }
    closeHostPeers();
    if (!(source.kind === "p2p" && isHostingP2P())) { /* keep host share only if still the active source */ }
    if (source.kind !== "p2p" || !isHostingP2P()) closeGuestPc();
    p2pVideoEl = null;
    p2pIsGuest = false;
    // clear player box but keep gate removed
    playerBox.querySelectorAll("video, iframe, .player-inner").forEach((n) => n.remove());
    roomTitle.textContent = source.title || "";
    document.title = (source.title ? source.title + " — " : "") + "MedoForMovies";
    if (source.poster) {
      // subtle poster tint behind the player while loading
      playerBox.style.background = `#000 url("${source.poster}") center/cover no-repeat`;
    } else {
      playerBox.style.background = "#000";
    }

    const p2pSource = source.kind === "p2p";
    const p2pHost = p2pSource && isHostingP2P();
    if (p2pSource) p2pIsGuest = !p2pHost;
    if (source.kind === "youtube") {
      const host = document.createElement("div");
      host.className = "player-inner";
      playerBox.appendChild(host);
      adapter = createYouTubeAdapter(host);
    } else {
      const video = document.createElement("video");
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.preload = "metadata";
      video.controls = true;
      if (p2pSource) {
        p2pVideoEl = video;
        if (p2pHost) {
          video.src = p2pLocal.url;
          video.muted = false;
          try { video.load(); } catch { /* ignore */ }
        } else {
          video.autoplay = true;
          showNote("مستني الاتصال المباشر من صاحب الغرفة…");
        }
      }
      playerBox.appendChild(video);
      adapter = createFileAdapter(video);
      if (p2pSource && p2pHost) {
        video.addEventListener("loadeddata", () => ensureHostPeers());
        video.addEventListener("playing", () => ensureHostPeers());
      }
    }

    // local actions → server
    adapter.on("play", () => {
      if (p2pIsGuest) return;
      if (applyingRemote || Date.now() < suppressUntil) return;
      suppressUntil = Date.now() + 800;
      send({ t: "play", at: adapter.getTime() });
    });
    adapter.on("pause", () => {
      if (p2pIsGuest) return;
      if (applyingRemote || Date.now() < suppressUntil) return;
      suppressUntil = Date.now() + 800;
      send({ t: "pause", at: adapter.getTime() });
    });
    adapter.on("seeked", () => {
      stalled = false;
      if (p2pIsGuest) return;
      if (applyingRemote || Date.now() < suppressUntil) return;
      suppressUntil = Date.now() + 800;
      send({ t: "seek", at: adapter.getTime() });
    });
    adapter.on("stall", () => {
      if (p2pIsGuest) return;
      if (stalled) return;
      if (state && state.isPlaying) {
        stalled = true;
        send({ t: "stall", at: adapter.getTime() });
      }
    });
    adapter.on("playing", () => {
      if (stalled && state && state.waitingOn === myClientId) {
        stalled = false;
        send({ t: "ready", at: adapter.getTime() });
      }
    });
    adapter.on("error", (err) => {
      if (p2pIsGuest) return;
      const msg = (err && err.message) || "مش قادر أشغّل الفيديو";
      showNote("الفيديو مش شغال: " + msg + " — الغرفة والشات لسه شغالين. جرّب المصدر تاني أو غيّره.", "err");
      toast(msg, "err");
    });
    adapter.on("ended", () => {
      if (applyingRemote) return;
      // let the server state stand; host can press play again
    });

    if (!p2pIsGuest && !p2pHost) {
      try {
        await adapter.load(source);
      } catch (err) {
        showNote("مش قادر أحمّل الفيديو: " + (err.message || ""), "err");
        return;
      }
    }
    if (p2pHost) {
      try { await adapter.play(); } catch { /* user can press play */ }
    }
    if (p2pHost) ensureHostPeers();
    if (source.kind !== "youtube" && source.kind !== "p2p" && source.rangeOk === false) {
      showNote("السيرفر مش بيدعم التقديم السريع — الـseek هيكون بطيء", "warn");
    }
    if (!ws || ws.readyState !== 1) return;
    // adopt current room snapshot if it is playing
    if (state && state.sourceVersion === loadedSourceVersion) {
      if (state.isPlaying) {
        guardRemote(1200);
        try { await adapter.play(); } catch { /* ignore */ }
        const exp = expectedPosition();
        if (!p2pIsGuest && adapter.isReady() && Math.abs(adapter.getTime() - exp) > tol()) await hardSeek(exp);
      }
    }
  }

  // ---------- apply server state ----------
  async function applyRemote(m) {
    if (m.clientId && m.clientId === myClientId) return;
    // Don't drop remote state while our own suppressUntil window is active:
    // another member's action can arrive 100ms after ours and must not be lost
    // (own echoes are no-ops below because the local player already matches).
    if (m.sourceVersion !== loadedSourceVersion) {
      if (m.source) await loadSource(m.source, m.sourceVersion);
      return;
    }
    if (!adapter) return;
    // our own stalled client: don't pause it while waiting for buffer
    const selfStalled = m.waitingOn === myClientId && !m.isPlaying;
    if (!selfStalled) {
      if (m.isPlaying && adapter.isPaused()) {
        guardRemote(500);
        try { await adapter.play(); } catch { /* ignore */ }
      }
      if (!m.isPlaying && !adapter.isPaused()) {
        guardRemote(500);
        try { await adapter.pause(); } catch { /* ignore */ }
      }
      if (!p2pIsGuest) {
        const exp = expectedPosition();
        if (adapter.isReady() && Math.abs(adapter.getTime() - exp) > tol()) {
          await hardSeek(exp);
        }
      }
    }
  }

  // ---------- chat & presence ----------
  function renderChat(msg) {
    const row = document.createElement("div");
    row.className = "chat-msg";
    if (msg.from) {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = msg.from;
      row.appendChild(who);
    }
    const text = document.createElement("span");
    text.dir = "auto";
    text.textContent = msg.text || "";
    row.appendChild(text);
    if (msg.ts) {
      const when = document.createElement("span");
      when.className = "when";
      const d = new Date(msg.ts);
      when.textContent = d.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
      row.appendChild(when);
    }
    appendChatRow(row);
  }
  function renderSystem(text) {
    const row = document.createElement("div");
    row.className = "chat-msg sys";
    row.textContent = text;
    appendChatRow(row);
    toast(text);
    showNote(text);
  }
  function appendChatRow(row) {
    chatList.appendChild(row);
    while (chatList.children.length > 100) chatList.removeChild(chatList.firstChild);
    const atBottom = chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 60;
    const collapsed = chatEl.classList.contains("collapsed");
    if (collapsed || document.visibilityState !== "visible") {
      unread += 1;
      updateUnread();
    } else if (atBottom) {
      chatList.scrollTop = chatList.scrollHeight;
    }
  }
  function updateUnread() {
    if (!unreadEl) return;
    if (unread > 0) { unreadEl.textContent = String(unread); unreadEl.classList.remove("hidden"); }
    else unreadEl.classList.add("hidden");
  }
  function renderMembers(members) {
    if (Array.isArray(members)) { lastMembers = members; if (isHostingP2P()) ensureHostPeers(); }
    if (!membersEl || !Array.isArray(members)) return;
    membersEl.innerHTML = "";
    for (const m of members) {
      const sp = document.createElement("span");
      sp.className = "member" + (m.clientId === myClientId ? " me" : "");
      sp.textContent = (m.name || "guest") + (m.clientId === myClientId ? " (أنت)" : "");
      membersEl.appendChild(sp);
    }
  }

  // ---------- websocket ----------
  function buildWsUrl() {
    return `${wsBase}/api/ws/${encodeURIComponent(roomId)}?k=${encodeURIComponent(roomToken)}&name=${encodeURIComponent(myName || "guest")}&cid=${encodeURIComponent(myClientId)}`;
  }
  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    setChatConnected(false);
    try {
      ws = new WebSocket(buildWsUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      reconnectAttempt = 0;
      lastMsgAt = Date.now();
      setChatConnected(true);
      setStatus("متصل", "live");
      syncPill.textContent = "مزامنة";
      send({ t: "join" });
      send({ t: "resync" });
    };
    ws.onmessage = onWsMessage;
    ws.onclose = () => {
      setChatConnected(false);
      if (!joined) return;
      scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delays = [1000, 2000, 4000, 8000, 15000];
    const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
    reconnectAttempt += 1;
    setStatus("بيعيد الاتصال…", "warn");
    syncPill.textContent = "بيفصل";
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (joined) connect();
    }, delay);
  }

  // ping only while tab visible
  function sendPing() {
    if (document.visibilityState !== "visible") return;
    if (ws && ws.readyState === 1) send({ t: "ping", ct: Date.now() });
  }

  // ---------- join gate ----------
  function startJoin() {
    const n = (joinName.value || "").trim().slice(0, 24);
    myName = n || "guest";
    localStorage.setItem(NAME_KEY, myName);
    joined = true;
    gate.classList.add("hidden");
    gate.style.display = "none";
    // ws URL captured name at module creation; reconnect logic uses same query — server reads x-name from URL at connect time, but if name changed after load, reconnect uses old name. Rebuild:
    connect();
    pingTimer = setInterval(sendPing, 30000);
    chatInput.focus({ preventScroll: true });
  }
  function onWsMessage(e) {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    lastMsgAt = Date.now();
    if (typeof m.serverTime === "number") offsetMs = m.serverTime - Date.now();
    switch (m.t) {
      case "welcome":
        if (m.you) { myClientId = m.you; localStorage.setItem(CID_KEY, myClientId); }
        state = m.state || null;
        if (Array.isArray(m.members)) renderMembers(m.members);
        if (Array.isArray(m.chat)) for (const h of m.chat) renderChat(h);
        if (Array.isArray(m.history)) for (const h of m.history) renderChat(h);
        if (state && state.source) loadSource(state.source, state.sourceVersion);
        break;
      case "state":
        state = m;
        if (m.sourceVersion !== loadedSourceVersion && m.source) loadSource(m.source, m.sourceVersion);
        else applyRemote(m);
        break;
      case "signal": handleSignal(m); break;
      case "chat": renderChat(m); break;
      case "presence": renderMembers(m.members || []); break;
      case "system": renderSystem(m.text || ""); break;
      case "pong": break;
      case "error": showNote(m.message || m.code || "حصل خطأ", "err"); break;
    }
  }

  joinBtn.addEventListener("click", startJoin);
  joinName.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); startJoin(); } });

  // ---------- local correction loop (every second, no network) ----------
  setInterval(() => {
    if (!state || !state.isPlaying || !adapter) return;
    if (p2pIsGuest) return;
    if (document.visibilityState !== "visible") return;
    if (!adapter.isReady() || adapter.isPaused()) return;
    const t = tol();
    const drift = adapter.getTime() - expectedPosition();
    if (Math.abs(drift) > t * 2.5) {
      hardSeek(expectedPosition());
    } else if (Math.abs(drift) > t) {
      if (adapter.kind() !== "youtube") adapter.setRate(drift > 0 ? 1 - t / 2 : 1 + t / 2);
    } else {
      if (adapter.kind() !== "youtube") adapter.setRate(1);
    }
  }, 1000);

  // ---------- visibility / reconnect / heartbeat ----------
  document.addEventListener("visibilitychange", () => {
    if (!joined) return;
    if (document.visibilityState === "visible") {
      if (!ws || ws.readyState === 3 || ws.readyState === 2) {
        reconnectAttempt = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        connect();
      } else if (ws.readyState === 1) {
        send({ t: "resync" });
      }
    }
  });

  // reconnect chip after 3s without a message while visible & playing
  setInterval(() => {
    if (!joined) return;
    if (document.visibilityState !== "visible") return;
    const stale = lastMsgAt && Date.now() - lastMsgAt > 3000;
    if (stale && ws && ws.readyState !== 1) setStatus("بيعيد الاتصال…", "warn");
    else if (stale && reconnectingShown) setStatus("متصل", "live");
    reconnectingShown = stale;
  }, 2000);

  // ---------- chat interactions ----------
  function toggleChat() {
    chatEl.classList.toggle("collapsed");
    const collapsed = chatEl.classList.contains("collapsed");
    if (chatToggle) chatToggle.textContent = collapsed ? "افتح" : "اقفل";
    if (!collapsed) {
      unread = 0; updateUnread();
      chatList.scrollTop = chatList.scrollHeight;
      chatInput.focus({ preventScroll: true });
    }
  }
  if (chatToggle) chatToggle.addEventListener("click", toggleChat);
  if (chatEl && chatEl.classList.contains("collapsed") && chatToggle) chatToggle.textContent = "افتح";

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = (chatInput.value || "").slice(0, 500).replace(/\s+/g, " ").trim();
    if (!text) return;
    if (!send({ t: "chat", text })) { toast("الشات مش متصل دلوقتي", "err"); return; }
    chatInput.value = "";
  });
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.requestSubmit ? chatForm.requestSubmit() : chatForm.dispatchEvent(new Event("submit"));
    }
  });
  chatInput.addEventListener("input", () => {
    chatInput.style.height = "auto";
    chatInput.style.height = Math.min(100, chatInput.scrollHeight) + "px";
  });

  // ---------- switch source (host) ----------
  sourceForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = (sourceInput.value || "").trim();
    if (!raw) return;
    const btn = sourceBtnDisable(true);
    try {
      const body = /^https?:\/\//i.test(raw) ? { url: raw } : { id: raw };
      const source = await api("/api/catalog/resolve", { method: "POST", body, timeout: 15000 });
      if (send({ t: "source", source, at: 0 })) {
        sourceInput.value = "";
        toast("بيغيّر المصدر…");
      } else {
        // offline fallback: load locally
        loadSource(source, loadedSourceVersion + 1);
      }
    } catch (err) {
      toast(err.message || "مش قادر أجيب المصدر ده", "err");
    } finally {
      btn();
    }
  });
  function sourceBtnDisable(dis) {
    const b = $("#source-btn");
    if (b) b.disabled = dis;
    return () => { if (b) b.disabled = false; };
  }

  // ---------- share room link (APK has no address bar) ----------
  const shareBtn = $("#share-btn");
  if (shareBtn) {
    shareBtn.addEventListener("click", async () => {
      const shareUrl = `${location.origin}/room.html?r=${encodeURIComponent(roomId)}&k=${encodeURIComponent(roomToken)}`;
      const shareData = { title: "واتش بارتي على MedoForMovies", text: "تعال نتفرج مع بعض", url: shareUrl };
      if (navigator.share) {
        try { await navigator.share(shareData); return; } catch { /* cancelled or unsupported → copy */ }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        toast("اتنسخ لينك الغرفة — ابعته لصاحبك");
      } catch {
        const ta = document.createElement("textarea");
        ta.value = shareUrl;
        ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); toast("اتنسخ لينك الغرفة — ابعته لصاحبك"); }
        catch { toast("مش قادر أنسخ اللينك — انسخه من المتصفح", "err"); }
        ta.remove();
      }
    });
  }

  // ---------- P2P share local video (no upload) ----------
  const p2pBtn = $("#p2p-btn");
  const p2pFile = $("#p2p-file");
  if (p2pBtn && p2pFile) {
    p2pBtn.addEventListener("click", () => p2pFile.click());
    p2pFile.addEventListener("change", () => {
      const file = p2pFile.files && p2pFile.files[0];
      p2pFile.value = "";
      if (!file) return;
      if (p2pLocal) { try { URL.revokeObjectURL(p2pLocal.url); } catch { /* ignore */ } }
      closeHostPeers();
      closeGuestPc();
      p2pLocal = { id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) , name: file.name || "فيديو", url: URL.createObjectURL(file) };
      const source = { kind: "p2p", url: "p2p:" + p2pLocal.id, title: p2pLocal.name, poster: null, note: "P2P direct from host", rangeOk: false };
      if (!send({ t: "source", source, at: 0 })) {
        // offline fallback: just play locally
        loadSource(source, loadedSourceVersion + 1);
      }
      showNote("البث المباشر من جهازك — صاحبك لازم يفضل متصل في نفس الوقت.");
    });
  }

  // ---------- retry current source ----------
  retryBtn.addEventListener("click", async () => {
    if (!currentSource) return;
    retryBtn.disabled = true;
    hideNote();
    try {
      const old = currentSource;
      let fresh;
      try {
        fresh = await api("/api/catalog/resolve", { method: "POST", body: { url: old.url }, timeout: 15000 });
      } catch {
        fresh = old;
      }
      // keep same version so we don't fight room state; just reload adapter
      loadedSourceVersion = -1;
      currentSource = null;
      await loadSource(fresh, state ? state.sourceVersion : 0);
    } catch (err) {
      showNote("الفيديو مش شغال: " + (err.message || ""), "err");
    } finally {
      retryBtn.disabled = false;
    }
  });

  // ---------- fullscreen ----------
  fullscreenBtn.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (playerBox.requestFullscreen) {
        await playerBox.requestFullscreen();
        try { screen.orientation && screen.orientation.lock && await screen.orientation.lock("landscape"); } catch { /* silent */ }
      }
    } catch { /* silent */ }
  });
  document.addEventListener("fullscreenchange", () => {
    fullscreenBtn.textContent = document.fullscreenElement ? "خروج من ملء الشاشة" : "ملء الشاشة";
  });

  // Capacitor back button (inside APK): exit fullscreen → library; never close app mid-room
  try {
    const Cap = window.Capacitor;
    const AppPlugin = Cap && Cap.Plugins && Cap.Plugins.App;
    if (AppPlugin && AppPlugin.addListener) {
      AppPlugin.addListener("backButton", async () => {
        if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { /* ignore */ } }
        else if (/room\.html/.test(location.pathname)) location.href = "/index.html";
        else { if (Cap.Plugins.App.exitApp) Cap.Plugins.App.exitApp(); }
      });
    }
  } catch { /* not in Capacitor */ }

  // expose minimal debug hook (no secrets)
  window.__mfmRoom = { getState: () => state, getTime: () => (adapter ? adapter.getTime() : 0), expected: expectedPosition, debug: () => ({ applyingRemote, suppressUntil, now: Date.now(), ws: ws && ws.readyState, version: loadedSourceVersion }) };
}

if (document.getElementById("player-box")) initRoomPage();
