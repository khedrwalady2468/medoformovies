import { API_BASE } from "/config.js";

const form = document.getElementById("login-form");
const codeInput = document.getElementById("code");
const errDiv = document.getElementById("err");
const goBtn = document.getElementById("go");

let abortCtrl;

function showError(msg) {
  errDiv.textContent = msg;
}

function hideError() {
  errDiv.textContent = "";
}

function redirect() {
  const url = new URL(window.location);
  const next = url.searchParams.get("next");
  if (next && next.startsWith("/") && next !== "//") {
    window.location.href = next;
  } else {
    window.location.href = "/index.html";
  }
}

if (form) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    goBtn.disabled = true;
    hideError();
    const code = codeInput.value.trim();
    abortCtrl = new AbortController();
    const timeout = setTimeout(() => {
      abortCtrl.abort();
      showError("Network timeout — try again");
      goBtn.disabled = false;
    }, 12000);

    try {
      const response = await fetch(`${API_BASE}/api/auth`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ code }),
        signal: abortCtrl.signal
      });
      clearTimeout(timeout);

      if (response.status === 401) {
        showError("الكود غلط — جرّب تاني");
      } else if (response.status === 429) {
        showError("استنى شوية وجرّب تاني");
      } else if (response.ok) {
        const data = await response.json();
        const token = data.token;
        localStorage.setItem("mfm_token", token);
        redirect();
      } else {
        showError("مش قادر أوصل للسيرفر — جرّب تاني");
      }
    } catch (err) {
      clearTimeout(timeout);
      if (err.name === "AbortError") {
        showError("Network timeout — try again");
      } else {
        showError("مش قادر أوصل للسيرفر — جرّب تاني");
      }
    } finally {
      goBtn.disabled = false;
    }
  });
}
