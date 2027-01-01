// Search page
import { api, makeCard, makeSkeletonRow, initShared, toast } from "/app.js";

initShared();

const params = new URLSearchParams(location.search);
const q = (params.get("q") || "").trim();
const input = document.getElementById("q-input");
const grid = document.getElementById("grid");
const empty = document.getElementById("empty");
const title = document.getElementById("results-title");
const moreWrap = document.getElementById("load-more-wrap");
const moreBtn = document.getElementById("load-more");

if (input) input.value = q;
let page = 1;
let loading = false;
let hasMore = false;
const seen = new Set();

function skeletonGrid() {
  grid.innerHTML = "";
  for (let i = 0; i < 12; i++) {
    const c = document.createElement("div");
    c.className = "sk-card";
    const p = document.createElement("div");
    p.className = "sk sk-poster";
    const l = document.createElement("div");
    l.className = "sk sk-line";
    c.append(p, l);
    grid.appendChild(c);
  }
}

async function load(reset = false) {
  if (loading) return;
  if (!q) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    empty.textContent = "اكتب كلمة في البحث الأول";
    title.textContent = "بحث";
    moreWrap.classList.add("hidden");
    return;
  }
  loading = true;
  if (reset) {
    page = 1;
    seen.clear();
    grid.innerHTML = "";
    empty.classList.add("hidden");
    moreWrap.classList.add("hidden");
    skeletonGrid();
  }
  if (moreBtn) moreBtn.disabled = true;
  try {
    const data = await api(`/api/catalog/search?q=${encodeURIComponent(q)}&page=${page}`, { timeout: 15000 });
    if (reset) grid.innerHTML = "";
    const items = (data && data.items) || [];
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      grid.appendChild(makeCard(item));
    }
    hasMore = !!(data && data.hasMore);
    title.textContent = `نتايج «${q}»`;
    if (!seen.size) {
      grid.innerHTML = "";
      empty.classList.remove("hidden");
      empty.textContent = "مفيش نتايج — جرّب كلمة تانية";
    }
    moreWrap.classList.toggle("hidden", !hasMore);
  } catch (err) {
    if (reset) grid.innerHTML = "";
    toast(err.message || "حصلت مشكلة في البحث", "err");
    if (!seen.size) {
      empty.classList.remove("hidden");
      empty.textContent = "حصلت مشكلة — جرّب تاني";
      title.textContent = `نتايج «${q}»`;
    }
  } finally {
    loading = false;
    if (moreBtn) moreBtn.disabled = false;
  }
}

if (moreBtn) {
  moreBtn.addEventListener("click", () => {
    if (!hasMore || loading) return;
    page += 1;
    load(false);
  });
}

load(true);
