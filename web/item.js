// Detail page
import { api, $, initShared, makePoster, toast, fmtTime, localRoomUrl, shareUrlOf } from "/app.js";
import { createFileAdapter } from "/room.js";

initShared();

const root = $("#detail-root");
const inlineHost = $("#inline-player");
const params = new URLSearchParams(location.search);
const id = params.get("id") || "";
let adapter = null;

function encodeId(v) {
  return String(v).split(":").map(encodeURIComponent).join(":");
}

function fail(msg, retry) {
  root.innerHTML = "";
  const box = document.createElement("div");
  box.className = "empty";
  const p = document.createElement("p");
  p.textContent = msg;
  box.appendChild(p);
  if (retry) {
    const b = document.createElement("button");
    b.className = "btn btn-primary";
    b.textContent = "حاول تاني";
    b.addEventListener("click", retry);
    box.appendChild(b);
  }
  root.appendChild(box);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function render(d) {
  root.innerHTML = "";
  const wrap = el("div", "detail");

  const posterCol = el("div", "detail-poster");
  posterCol.appendChild(makePoster({ title: d.title, poster: d.poster }));
  wrap.appendChild(posterCol);

  const info = el("div", "detail-info");
  const h1 = el("h1");
  h1.dir = "auto";
  h1.textContent = d.title || "بدون عنوان";
  info.appendChild(h1);

  const meta = el("div", "meta-row");
  if (d.year) meta.appendChild(el("span", "", d.year));
  if (d.runtimeSec) meta.appendChild(el("span", "", fmtTime(d.runtimeSec)));
  if (d.kind) meta.appendChild(el("span", "", d.kind === "movie" ? "فيلم" : d.kind === "series" ? "مسلسل" : "كرتون"));
  if (d.creator) {
    const c = el("span", "", "— " + (Array.isArray(d.creator) ? d.creator.join("، ") : d.creator));
    c.dir = "auto";
    meta.appendChild(c);
  }
  info.appendChild(meta);

  if (d.genres && d.genres.length) {
    const chips = el("div", "chips");
    for (const g of d.genres) {
      const c = el("span", "chip", g);
      c.dir = "auto";
      chips.appendChild(c);
    }
    info.appendChild(chips);
  }

  if (d.overview) {
    const ov = el("div", "overview", d.overview);
    ov.dir = "auto";
    info.appendChild(ov);
  }

  const playable = d.playable !== false;
  const actions = el("div", "actions");
  const aloneBtn = el("button", "btn btn-primary", "اتفرج لوحدي");
  aloneBtn.type = "button";
  const partyBtn = el("button", "btn", "واتش بارتي");
  partyBtn.type = "button";
  aloneBtn.disabled = !playable;
  partyBtn.disabled = !playable;
  actions.append(aloneBtn, partyBtn);
  const watchBtn = el("button", "btn", "أضف لقائمتي");
  watchBtn.type = "button";
  actions.append(watchBtn);
  info.appendChild(actions);

  // watchlist state (قائمتي)
  let inList = false;
  const setWatchLabel = () => { watchBtn.textContent = inList ? "شيل من قائمتي" : "أضف لقائمتي"; };
  setWatchLabel();
  api("/api/watchlist").then((res) => {
    inList = (res.items || []).some((x) => x.id === id);
    setWatchLabel();
  }).catch(() => {});
  watchBtn.addEventListener("click", async () => {
    watchBtn.disabled = true;
    try {
      if (inList) {
        await api("/api/watchlist/" + encodeId(id), { method: "DELETE" });
        inList = false;
        toast("اتشال من قائمتي");
      } else {
        await api("/api/watchlist", { method: "POST", body: { id } });
        inList = true;
        toast("اتضاف لقائمتي");
      }
      setWatchLabel();
    } catch (e) {
      toast(e.message || "مش قادر أحدّث قائمتي", "err");
    } finally {
      watchBtn.disabled = false;
    }
  });

  if (d.note) {
    const note = el("div", "note");
    note.dir = "auto";
    note.textContent = humanNote(d.note, playable);
    if (!playable) note.classList.add("warn");
    info.appendChild(note);
  } else if (!playable) {
    const note = el("div", "note warn", "الملف ده مش متاح للتشغيل في المتصفح.");
    info.appendChild(note);
  }

  wrap.appendChild(info);
  root.appendChild(wrap);

  aloneBtn.addEventListener("click", () => watchAlone(aloneBtn));
  partyBtn.addEventListener("click", () => startParty(partyBtn));
}

function humanNote(note, playable) {
  if (!playable) {
    if (note === "no_playable_file") return "مفيش ملف فيديو صالح للمتصفح (mp4/h264) للعنصر ده — جرّب عنوان تاني.";
    return "العنصر ده مش متاح للتشغيل حاليًا: " + note;
  }
  return note;
}

async function resolveSource(body) {
  return api("/api/catalog/resolve", { method: "POST", body, timeout: 15000 });
}

async function watchAlone(btn) {
  btn.disabled = true;
  inlineHost.innerHTML = "";
  const status = el("div", "note", "بجهّز الفيديو…");
  inlineHost.appendChild(status);
  try {
    const source = await resolveSource({ id });
    inlineHost.innerHTML = "";
    const box = el("div", "inline-player");
    const video = document.createElement("video");
    video.playsInline = true;
    video.preload = "metadata";
    video.controls = true;
    box.appendChild(video);
    inlineHost.appendChild(box);

    if (adapter) { try { adapter.destroy(); } catch { /* ignore */ } }
    adapter = createFileAdapter(video);
    adapter.on("error", (err) => {
      const msg = (err && err.message) || "مش قادر أشغّل الفيديو";
      toast(msg, "err");
      showRetry(msg, btn);
    });
    adapter.on("ready", () => {
      if (source.rangeOk === false) {
        const w = el("div", "note warn", "السيرفر مش بيدعم التقديم السريع — الـseek هيكون بطيء");
        inlineHost.prepend(w);
      }
    });
    await adapter.load(source);

    // resume from saved position ("كمّل مشاهدة")
    let lastSave = 0;
    let resumed = false;
    const saveProgress = (finished) => {
      const pos = adapter ? adapter.getTime() : 0;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      if (!finished && pos < 3) return;
      api("/api/progress", { method: "POST", body: { id, position: finished ? (dur || pos) : pos, duration: dur, finished: !!finished } }).catch(() => {});
    };
    api("/api/progress").then((res) => {
      const row = ((res && res.items) || []).find((x) => x.id === id);
      if (!row || row.finished || !(row.position > 5)) return;
      if (row.duration > 0 && row.position / row.duration >= 0.9) return;
      if (resumed) return;
      resumed = true;
      adapter.seek(row.position).then(() => {
        toast("هنكمل من " + fmtTime(row.position));
        if (!btn.disabled) { /* keep button state */ }
      }).catch(() => {});
    }).catch(() => {});
    video.addEventListener("timeupdate", () => {
      const now = Date.now();
      if (now - lastSave >= 5000) { lastSave = now; saveProgress(false); }
    });
    video.addEventListener("pause", () => saveProgress(false));
    video.addEventListener("ended", () => { saveProgress(true); toast("تم — اتسجلت في «شفتها»"); });

    try { await adapter.play(); } catch { /* user can press native play */ }
    inlineHost.scrollIntoView({ behavior: "smooth", block: "nearest" });
    btn.disabled = false;
  } catch (err) {
    inlineHost.innerHTML = "";
    const msg = err.message || "مش قادر أجيب مصدر الفيديو";
    showRetry(msg, btn);
  }
}

function showRetry(msg, btn) {
  const note = el("div", "note err", msg);
  const retry = el("button", "btn btn-sm", "جرّب تاني");
  retry.type = "button";
  retry.style.marginTop = "6px";
  retry.addEventListener("click", () => watchAlone(btn));
  note.appendChild(document.createElement("br"));
  note.appendChild(retry);
  inlineHost.prepend(note);
}

async function startParty(btn) {
  btn.disabled = true;
  try {
    const data = await api("/api/rooms", { method: "POST", body: { catalogItemId: id }, timeout: 15000 });
    const su = shareUrlOf(data);
    if (data && data.roomId && su) {
      location.href = localRoomUrl(su, data.roomId);
    } else {
      toast("مش قادر أعمل غرفة", "err");
    }
  } catch (err) {
    toast(err.message || "مش قادر أعمل غرفة", "err");
  } finally {
    btn.disabled = false;
  }
}

async function load() {
  if (!id) { fail("مفيش فيلم محدد", null); return; }
  try {
    const d = await api(`/api/catalog/item/${encodeId(id)}`, { timeout: 15000 });
    render(d);
  } catch (err) {
    fail(err.message || "مش قادر أجيب تفاصيل الفيلم", load);
  }
}

load();
