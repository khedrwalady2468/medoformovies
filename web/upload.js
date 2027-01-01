// Upload a video and get a direct shareable link (streamed through our Worker).
import { API_BASE, $, initShared, getToken, toast, localRoomUrl, shareUrlOf } from "/app.js";

initShared();

const form = $("#up-form");
const fileInput = $("#up-file");
const titleInput = $("#up-title");
const btn = $("#up-btn");
const progress = $("#up-progress");
const result = $("#up-result");
const linkInput = $("#up-link");
const preview = $("#up-preview");
const partyBtn = $("#up-party");
const copyBtn = $("#up-copy");

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const file = fileInput.files && fileInput.files[0];
  if (!file) { toast("اختار فيديو الأول", "err"); return; }
  const token = getToken();
  if (!token) { location.href = "/login.html?next=" + encodeURIComponent("/upload.html"); return; }

  const fd = new FormData();
  if (file.size > 95 * 1024 * 1024) {
    toast("الحد الأقصى للفيديو 95 ميجا", "err");
    return;
  }
  fd.append("file", file, file.name || "video.mp4");

  btn.disabled = true;
  result.classList.add("hidden");
  progress.classList.remove("hidden");
  progress.textContent = "بيترفع… 0%";

  const xhr = new XMLHttpRequest();
  xhr.open("POST", API_BASE + "/api/upload");
  xhr.setRequestHeader("Authorization", "Bearer " + token);
  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      progress.textContent = "بيترفع… " + pct + "%";
    }
  };
  xhr.onload = () => {
    btn.disabled = false;
    let data = null;
    try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
    if (xhr.status >= 200 && xhr.status < 300 && data && data.url) {
      progress.classList.add("hidden");
      linkInput.value = data.url;
      preview.src = data.url;
      result.classList.remove("hidden");
      toast("خلص الرفع — خد اللينك");
    } else {
      progress.textContent = "الرفع فشل: " + ((data && (data.detail || data.error)) || ("HTTP " + xhr.status));
      toast("الرفع فشل", "err");
    }
  };
  xhr.onerror = () => {
    btn.disabled = false;
    progress.textContent = "مش قادر أرفع — اتأكد من النت وجرّب تاني";
    toast("الرفع فشل", "err");
  };
  xhr.send(fd);
});

copyBtn.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(linkInput.value); toast("اتنسخ اللينك"); }
  catch { linkInput.select(); document.execCommand("copy"); toast("اتنسخ اللينك"); }
});

partyBtn.addEventListener("click", async () => {
  const url = linkInput.value;
  if (!url) return;
  partyBtn.disabled = true;
  try {
    const title = titleInput.value.trim() || "فيديو مرفوع";
    const res = await fetch(API_BASE + "/api/rooms", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer " + getToken() },
      body: JSON.stringify({ url, title }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "مش قادر أعمل غرفة");
    const su = shareUrlOf(data);
    location.href = localRoomUrl(su, data.roomId);
  } catch (e) {
    toast(e.message || "مش قادر أعمل غرفة", "err");
    partyBtn.disabled = false;
  }
});
