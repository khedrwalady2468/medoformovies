// MedoForMovies — shared helpers + home page
import { API_BASE } from "/config.js";
export { API_BASE };

export const TOKEN_KEY = "mfm_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY) || "";
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function timeAgo(ts) {
  const d = Math.max(0, Date.now() - ts);
  if (d < 60000) return "دلوقتي";
  if (d < 3600000) return `${Math.floor(d / 60000)} د`;
  if (d < 86400000) return `${Math.floor(d / 3600000)} س`;
  return new Date(ts).toLocaleDateString("ar-EG");
}

export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h) return `${h}س ${m}د`;
  if (m) return `${m}د ${r}ث`;
  return `${r}ث`;
}

// ---------- toast ----------
export function toast(text, type = "") {
  let host = $(".toast-host");
  if (!host) {
    host = document.createElement("div");
    host.className = "toast-host";
    document.body.appendChild(host);
  }
  const t = document.createElement("div");
  t.className = "toast" + (type ? " " + type : "");
  t.textContent = text;
  host.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

// ---------- API ----------
export async function api(path, opts = {}) {
  const { timeout = 10000, noAuth = false, body, headers: extra, ...rest } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const headers = { ...(extra || {}) };
  const tok = getToken();
  if (tok && !noAuth) headers.Authorization = "Bearer " + tok;
  let payload = body;
  if (body && typeof body !== "string" && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  try {
    const res = await fetch(API_BASE + path, { ...rest, headers, body: payload, signal: ctrl.signal });
    if (res.status === 401) {
      if (!noAuth) {
        clearToken();
        const next = location.pathname + location.search;
        location.href = "/login.html?next=" + encodeURIComponent(next);
      }
      const e = new Error("unauthorized"); e.status = 401; throw e;
    }
    if (res.status === 429) {
      const e = new Error("استنى شوية وجرّب تاني"); e.status = 429; throw e;
    }
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch { /* ignore */ }
      const e = new Error((data && (data.error || data.message)) || `request_failed_${res.status}`);
      e.status = res.status;
      e.code = data && data.code;
      throw e;
    }
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    return ct.includes("json") ? res.json() : res.text();
  } catch (err) {
    if (err && err.name === "AbortError") { const e = new Error("السيرفر مش بيرد — جرّب تاني"); e.network = true; throw e; }
    if (err instanceof TypeError) { const e = new Error("مفيش نت أو السيرفر مش شغال"); e.network = true; throw e; }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- posters ----------
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function fallbackGradient(title) {
  const h = hashStr(String(title || "?"));
  const a = h % 360, b = (a + 40 + (h >> 9) % 80) % 360;
  return `linear-gradient(150deg, hsl(${a} 55% 34%), hsl(${b} 60% 18%))`;
}
export function initials(title) {
  const words = String(title || "?").trim().split(/\s+/).filter(Boolean);
  const s = (words[0]?.[0] || "?") + (words[1]?.[0] || words[0]?.[1] || "");
  return s.toUpperCase();
}
export function makeFallback(title) {
  const d = document.createElement("div");
  d.className = "poster-fallback";
  d.style.background = fallbackGradient(title);
  const sp = document.createElement("span");
  sp.textContent = initials(title);
  d.appendChild(sp);
  return d;
}
export function makePoster(item) {
  const wrap = document.createElement("div");
  wrap.className = "poster-wrap";
  if (item.poster) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = item.title || "";
    img.referrerPolicy = "no-referrer";
    img.src = item.poster;
    img.onerror = () => { img.remove(); wrap.appendChild(makeFallback(item.title)); };
    wrap.appendChild(img);
  } else {
    wrap.appendChild(makeFallback(item.title));
  }
  return wrap;
}
export function makeCard(item) {
  const a = document.createElement("a");
  a.className = "card";
  a.href = "/item.html?id=" + encodeURIComponent(item.id);
  a.appendChild(makePoster(item));
  const t = document.createElement("div");
  t.className = "card-title";
  t.dir = "auto";
  t.textContent = item.title || "بدون عنوان";
  a.appendChild(t);
  if (item.year) {
    const y = document.createElement("div");
    y.className = "card-year";
    y.textContent = item.year;
    a.appendChild(y);
  }
  if (item.playable === false) {
    const b = document.createElement("span");
    b.className = "badge";
    b.textContent = "مش متاح للعب";
    a.appendChild(b);
  }
  return a;
}
export function makeSkeletonRow(n = 6) {
  const row = document.createElement("div");
  row.className = "shelf-row";
  for (let i = 0; i < n; i++) {
    const c = document.createElement("div");
    c.className = "sk-card";
    const p = document.createElement("div");
    p.className = "sk sk-poster";
    const l1 = document.createElement("div");
    l1.className = "sk sk-line";
    const l2 = document.createElement("div");
    l2.className = "sk sk-line";
    l2.style.width = "55%";
    c.append(p, l1, l2);
    row.appendChild(c);
  }
  return row;
}

// ---------- header helpers ----------
export function initShared() {
  // service worker
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  // logout link if present
  const out = $("#logout-btn");
  if (out) out.addEventListener("click", (e) => { e.preventDefault(); clearToken(); location.href = "/login.html"; });
  initInstall();
}

// ---------- install UX (Stage 9.3) ----------
let deferredPrompt = null;
export function initInstall() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return;
  const btn = $("#install-btn");
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (btn) btn.classList.remove("hidden");
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    if (btn) btn.classList.add("hidden");
  });
  if (btn) {
    btn.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch { /* ignore */ }
      deferredPrompt = null;
      btn.classList.add("hidden");
    });
  }
  // iOS Safari one-time hint
  const ua = navigator.userAgent || "";
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document);
  const isSafari = isIOS && !/CriOS|FxiOS|EdgiOS/.test(ua);
  if (isSafari && localStorage.getItem("mfm_ios_install_hint") !== "1") {
    const sheet = document.createElement("div");
    sheet.className = "install-sheet";
    sheet.innerHTML = `<div class="sheet">
      <strong>ثبّت التطبيق على الشاشة</strong>
      <p>اضغط زر المشاركة <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6ea8ff" stroke-width="2" style="vertical-align:-3px"><path d="M12 16V4M8 8l4-4 4 4"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/></svg> بعدها اختار <b>Add to Home Screen</b>.</p>
      <button class="btn btn-primary" id="ios-hint-ok">تمام</button>
    </div>`;
    document.body.appendChild(sheet);
    sheet.querySelector("#ios-hint-ok").addEventListener("click", () => {
      localStorage.setItem("mfm_ios_install_hint", "1");
      sheet.remove();
    });
  }
}

// ---------- room link helpers ----------
export function shareUrlOf(r) {
  if (!r) return null;
  if (typeof r.shareUrl === "string" && r.shareUrl) return r.shareUrl;
  if (typeof r.share_link === "string" && r.share_link) return r.share_link;
  if (typeof r.link === "string" && r.link) return r.link;
  if (r.roomId && r.token) return `${location.origin}/room.html?r=${r.roomId}&k=${r.token}`;
  return null;
}
export function localRoomUrl(shareUrl, roomId) {
  try {
    const u = new URL(shareUrl, location.origin);
    const r = u.searchParams.get("r") || roomId;
    const k = u.searchParams.get("k");
    if (r && k) return `/room.html?r=${encodeURIComponent(r)}&k=${encodeURIComponent(k)}`;
  } catch { /* ignore */ }
  return shareUrl;
}

// ---------- HOME PAGE ----------
async function initHome() {
  const shelves = $("#shelves");
  if (!shelves) return;
  // skeleton rows
  shelves.innerHTML = "";
  for (let i = 0; i < 4; i++) {
    const sec = document.createElement("section");
    sec.className = "shelf";
    const h = document.createElement("div");
    h.className = "shelf-head";
    const skt = document.createElement("div");
    skt.className = "sk sk-line";
    skt.style.width = "120px";
    h.appendChild(skt);
    sec.append(h, makeSkeletonRow());
    shelves.appendChild(sec);
  }
  try {
    const data = await api("/api/catalog/rows");
    const rows = (data && data.rows) || [];
    shelves.innerHTML = "";
    if (!rows.length) {
      const p = document.createElement("div");
      p.className = "empty";
      p.textContent = "المكتبة فاضية دلوقتي — جرّب تاني بعد شوية";
      shelves.appendChild(p);
    }
    // watchlist shelf (قائمتي) on top
    try {
      const wl = await api("/api/watchlist");
      const wlItems = (wl && wl.items) || [];
      if (wlItems.length) {
        const wrow = { key: "watchlist", title: "قائمتي", items: wlItems.slice(0, 24) };
        shelves.appendChild(renderRow(wrow));
      }
    } catch { /* watchlist failure must not hide the catalog */ }
    // continue watching shelf (كمّل مشاهدة)
    try {
      const pr = await api("/api/progress");
      const allPr = (pr && pr.items) || [];
      const cont = allPr.filter((x) => !x.finished && x.position > 5).slice(0, 24);
      if (cont.length) {
        shelves.appendChild(renderRow({ key: "continue", title: "كمّل مشاهدة", items: cont }));
      }
      const done = allPr.filter((x) => x.finished).slice(0, 24);
      if (done.length) {
        shelves.appendChild(renderRow({ key: "watched", title: "شفتها", items: done }));
      }
    } catch { /* progress failure must not hide the catalog */ }
    for (const row of rows) {
      shelves.appendChild(renderRow(row));
    }
  } catch (err) {
    shelves.innerHTML = "";
    const box = document.createElement("div");
    box.className = "empty";
    const msg = document.createElement("p");
    msg.textContent = err.message || "مش قادر أجيب المكتبة";
    const retry = document.createElement("button");
    retry.className = "btn btn-primary";
    retry.textContent = "حاول تاني";
    retry.addEventListener("click", initHome);
    box.append(msg, retry);
    shelves.appendChild(box);
  }
  loadRooms();
  initLinks();
  initOpenLink();
}

function renderRow(row) {
  const sec = document.createElement("section");
  sec.className = "shelf";
  const head = document.createElement("div");
  head.className = "shelf-head";
  const h2 = document.createElement("h2");
  h2.textContent = row.title || row.key || "";
  const arrows = document.createElement("div");
  arrows.className = "shelf-arrows";
  const left = document.createElement("button");
  left.className = "icon-btn"; left.setAttribute("aria-label", "السابق");
  left.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>`;
  const right = document.createElement("button");
  right.className = "icon-btn"; right.setAttribute("aria-label", "التالي");
  right.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 6l-6 6 6 6"/></svg>`;
  arrows.append(left, right);
  head.append(h2, arrows);
  const strip = document.createElement("div");
  strip.className = "shelf-row";
  for (const item of row.items || []) strip.appendChild(makeCard(item));
  const step = () => Math.max(200, strip.clientWidth * 0.8);
  // RTL: positive scrollLeft moves toward start visually; use scrollBy with delta sign based on button
  left.addEventListener("click", () => strip.scrollBy({ left: -step(), behavior: "smooth" }));
  right.addEventListener("click", () => strip.scrollBy({ left: step(), behavior: "smooth" }));
  sec.append(head, strip);
  return sec;
}

async function loadRooms() {
  const host = $("#rooms-list");
  if (!host) return;
  try {
    const data = await api("/api/rooms");
    const rooms = Array.isArray(data) ? data : (data.rooms || data.items || []);
    host.innerHTML = "";
    if (!rooms.length) {
      const p = document.createElement("div");
      p.className = "muted small";
      p.textContent = "لسه معملتش غرف — افتح أي فيلم واضغط «واتش بارتي».";
      host.appendChild(p);
      return;
    }
    for (const r of rooms) {
      const div = document.createElement("div");
      div.className = "link-row";
      const t = document.createElement("div");
      t.className = "t"; t.dir = "auto";
      t.textContent = r.title || r.id || r.roomId || "غرفة";
      div.appendChild(t);
      const url = shareUrlOf(r);
      if (url) {
        const open = document.createElement("a");
        open.className = "btn btn-sm btn-primary"; open.textContent = "افتح";
        open.href = localRoomUrl(url, r.id || r.roomId);
        const copy = document.createElement("button");
        copy.className = "btn btn-sm"; copy.textContent = "نسخ اللينك";
        copy.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(localRoomUrl(url, r.id || r.roomId).startsWith("/") ? location.origin + localRoomUrl(url, r.id || r.roomId) : url); toast("اتنسخ"); }
          catch { prompt("انسخ اللينك:", url); }
        });
        div.append(open, copy);
      } else {
        const fresh = document.createElement("button");
        fresh.className = "btn btn-sm"; fresh.textContent = "لينك جديد";
        fresh.addEventListener("click", async () => {
          const id = r.id || r.roomId;
          try {
            const res = await api(`/api/rooms/${encodeURIComponent(id)}/revoke`, { method: "POST" });
            const u = shareUrlOf({ ...r, ...res, id });
            if (u) { await navigator.clipboard.writeText(u).catch(() => {}); toast("اتعمل لينك جديد واتنسخ"); }
            loadRooms();
          } catch (e) { toast(e.message || "مش قادر أعمل لينك", "err"); }
        });
        div.appendChild(fresh);
      }
      host.appendChild(div);
    }
  } catch (err) {
    host.innerHTML = "";
    const p = document.createElement("div");
    p.className = "muted small";
    p.textContent = err.message || "مش قادر أجيب الغرف";
    host.appendChild(p);
  }
}

async function initLinks() {
  const form = $("#link-form");
  if (!form) return;
  const list = $("#links-list");
  const load = async () => {
    if (!list) return;
    try {
      const data = await api("/api/links");
      const links = Array.isArray(data) ? data : (data.links || data.items || []);
      list.innerHTML = "";
      if (!links.length) return;
      for (const l of links) {
        const row = document.createElement("div");
        row.className = "link-row";
        const t = document.createElement("div");
        t.className = "t"; t.dir = "auto";
        t.textContent = l.title || l.url;
        const open = document.createElement("button");
        open.className = "btn btn-sm btn-primary"; open.textContent = "شوف";
        open.addEventListener("click", () => openLinkAsRoom(l.url, l.title));
        const del = document.createElement("button");
        del.className = "btn btn-sm btn-danger"; del.textContent = "حذف";
        del.addEventListener("click", async () => {
          try { await api(`/api/links/${encodeURIComponent(l.id)}`, { method: "DELETE" }); load(); }
          catch (e) { toast(e.message || "مش قادر أحذف", "err"); }
        });
        row.append(t, open, del);
        list.appendChild(row);
      }
    } catch { /* ignore links errors on home */ }
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const urlEl = form.querySelector('[name="url"]');
    const titleEl = form.querySelector('[name="title"]');
    const url = (urlEl.value || "").trim();
    const title = (titleEl.value || "").trim() || url;
    if (!url) return;
    try {
      await api("/api/links", { method: "POST", body: { url, title } });
      urlEl.value = ""; titleEl.value = "";
      toast("اتحفظ اللينك");
      load();
    } catch (err) { toast(err.message || "مش قادر أحفظ اللينك", "err"); }
  });
  load();
}

async function openLinkAsRoom(url, title) {
  try {
    const data = await api("/api/rooms", { method: "POST", body: { url, title: title || "لينك" } });
    const su = shareUrlOf(data);
    if (su) location.href = localRoomUrl(su, data.roomId || data.id);
    else toast("مش قادر أفتح الغرفة", "err");
  } catch (err) {
    toast(err.message || "اللينك ده مش مدعوم", "err");
  }
}

function initOpenLink() {
  const form = $("#open-link-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = (form.querySelector('[name="url"]').value || "").trim();
    const title = (form.querySelector('[name="title"]').value || "").trim();
    if (!url) return;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    await openLinkAsRoom(url, title || "لينك");
    if (btn) btn.disabled = false;
  });
}

initShared();
initHome();
