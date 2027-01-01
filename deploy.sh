#!/usr/bin/env bash
# MedoForMovies — نشر كامل على Cloudflare بأمر واحد.
# يعمل: تسجيل الدخول، إنشاء D1، الجداول، الأسرار، نشر الـWorker، نشر الموقع، وضبط الروابط تلقائيًا.
# تشغيل تاني = تحديث الموقع والـWorker بنفس الكود والبيانات المحفوظة (الأكواد والغرف متضيعش).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CFG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/medoformovies"
STATE_FILE="$CFG_DIR/state.env"
mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

say() { printf '\n\033[1;36m▸ %s\033[0m\n' "$*"; }
ok()  { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn(){ printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

export WRANGLER_SEND_METRICS=false
export NO_COLOR=1

command -v node >/dev/null || die "محتاج Node.js مثبت."
command -v npm >/dev/null || die "محتاج npm مثبت."

if [ -f "$STATE_FILE" ]; then set -a; . "$STATE_FILE"; set +a; fi
ACCESS_CODE="${ACCESS_CODE:-}"
SESSION_SECRET="${SESSION_SECRET:-}"
TMDB_KEY="${TMDB_KEY:-}"
D1_ID="${D1_ID:-}"
WORKER_URL="${WORKER_URL:-}"
PAGES_URL="${PAGES_URL:-}"

save_state() {
  umask 077
  {
    printf 'ACCESS_CODE=%q\n' "$ACCESS_CODE"
    printf 'SESSION_SECRET=%q\n' "$SESSION_SECRET"
    printf 'TMDB_KEY=%q\n' "$TMDB_KEY"
    printf 'D1_ID=%q\n' "$D1_ID"
    printf 'WORKER_URL=%q\n' "$WORKER_URL"
    printf 'PAGES_URL=%q\n' "$PAGES_URL"
  } > "$STATE_FILE"
  chmod 600 "$STATE_FILE"
}

say "1/8 — تجهيز الحزم"
[ -d "$ROOT/node_modules" ] || (cd "$ROOT" && npm install --no-audit --no-fund >/dev/null)
[ -d "$ROOT/api/node_modules" ] || (cd "$ROOT/api" && npm install --no-audit --no-fund >/dev/null)
ok "الحزم جاهزة"

say "2/8 — الدخول على Cloudflare"
# ملحوظة: wrangler whoami بيرجع exit code 0 حتى لو مش مسجل، فلازم نقرأ النص.
WHO_OUT="$(cd "$ROOT/api" && npx --no-install wrangler whoami 2>&1 || true)"
if printf '%s' "$WHO_OUT" | grep -qi "not authenticated"; then
  echo "هتفتح صفحة Cloudflare (أو هيطبع لك لينك وكود) — كمّل الخطوة في المتصفح."
  if [ -t 0 ] && [ -t 1 ]; then
    (cd "$ROOT/api" && npx --no-install wrangler login) || true
  else
    (cd "$ROOT/api" && npx --no-install wrangler login --device) || true
  fi
  WHO_OUT="$(cd "$ROOT/api" && npx --no-install wrangler whoami 2>&1 || true)"
fi
if printf '%s' "$WHO_OUT" | grep -qi "not authenticated"; then
  printf '%s\n' "$WHO_OUT" >&2
  die "الدخول ما كملش. شغّل ./deploy.sh من ترمنال عادي وجرّب تاني."
fi
ok "تم الدخول"

say "3/8 — قاعدة البيانات D1"
if [ -z "$D1_ID" ]; then
  LIST_JSON="$(cd "$ROOT/api" && npx --no-install wrangler d1 list --json 2>/dev/null || true)"
  D1_ID="$(printf '%s' "$LIST_JSON" | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      try{const a=JSON.parse(s);const r=(Array.isArray(a)?a:[]).find(x=>x.name==="medoformovies");if(r)process.stdout.write(r.uuid||r.database_id||"");}catch{}
    });')"
fi
if [ -z "$D1_ID" ]; then
  CREATE_OUT="$(cd "$ROOT/api" && npx --no-install wrangler d1 create medoformovies 2>&1 || true)"
  D1_ID="$(printf '%s' "$CREATE_OUT" | grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || true)"
  [ -n "$D1_ID" ] || { printf '%s\n' "$CREATE_OUT" >&2; die "معرفتش أنشئ قاعدة البيانات."; }
fi
ok "D1: $D1_ID"
node - "$ROOT/api/wrangler.jsonc" "$D1_ID" <<'EOF'
const fs = require("fs");
const [file, id] = process.argv.slice(2);
const src = fs.readFileSync(file, "utf8");
fs.writeFileSync(file, src.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${id}$2`));
EOF

say "4/8 — الجداول"
(cd "$ROOT/api" && npx --no-install wrangler d1 execute medoformovies --remote --file=./schema.sql >/dev/null)
ok "الجداول جاهزة"

say "5/8 — أكواد الدخول والأسرار"
if [ -z "$ACCESS_CODE" ]; then
  ACCESS_CODE="$(node -e '
    const c="abcdefghjkmnpqrstuvwxyz23456789";let s="";
    for(let i=0;i<8;i++){s+=c[Math.floor(Math.random()*c.length)];}
    console.log(s.slice(0,4)+"-"+s.slice(4));')"
fi
if [ -z "$SESSION_SECRET" ]; then
  SESSION_SECRET="$(openssl rand -base64 32 | tr -d '\n')"
fi
printf '%s' "$ACCESS_CODE" | (cd "$ROOT/api" && npx --no-install wrangler secret put ACCESS_CODE >/dev/null)
printf '%s' "$SESSION_SECRET" | (cd "$ROOT/api" && npx --no-install wrangler secret put SESSION_SECRET >/dev/null)
if [ -n "$TMDB_KEY" ]; then
  printf '%s' "$TMDB_KEY" | (cd "$ROOT/api" && npx --no-install wrangler secret put TMDB_KEY >/dev/null)
  ok "مفتاح TMDB متسجل"
else
  warn "مفيش TMDB_KEY — البوسترات هتبقى بلاطات بديلة. لو عايزها: TMDB_KEY=xxx ./deploy.sh"
fi
save_state
ok "الأسرار اتحفظت"

say "6/8 — نشر الـWorker"
DEPLOY_OUT="$(cd "$ROOT/api" && npx --no-install wrangler deploy 2>&1)"
WORKER_URL="$(printf '%s' "$DEPLOY_OUT" | grep -Eo 'https://[a-zA-Z0-9._-]+\.workers\.dev' | head -1 || true)"
[ -n "$WORKER_URL" ] || { printf '%s\n' "$DEPLOY_OUT" >&2; die "نشر الـWorker فشل."; }
WORKER_URL="${WORKER_URL%/}"
ok "الـWorker شغال على: $WORKER_URL"

say "7/8 — ضبط واجهة الموقع"
node - "$ROOT/web/config.js" "$WORKER_URL" <<'EOF'
const fs = require("fs");
const [file, url] = process.argv.slice(2);
const src = fs.readFileSync(file, "utf8");
fs.writeFileSync(file, src.replace(/(export const API_BASE\s*=\s*")[^"]*(")/, `$1${url}$2`));
EOF

# تجهيز مجلد النشر مع APK لو موجود
SITE="$ROOT/dist/site"
rm -rf "$SITE"
mkdir -p "$SITE"
cp -R "$ROOT/web/." "$SITE/"
if [ -f "$ROOT/dist/MedoForMovies.apk" ]; then
  mkdir -p "$SITE/dl"
  cp "$ROOT/dist/MedoForMovies.apk" "$SITE/dl/MedoForMovies.apk"
  if [ -f "$ROOT/dist/MedoForMovies.apk.sha256" ]; then
    cp "$ROOT/dist/MedoForMovies.apk.sha256" "$SITE/dl/MedoForMovies.apk.sha256"
  fi
  if [ -f "$ROOT/dist/apk-info.json" ]; then
    cp "$ROOT/dist/apk-info.json" "$SITE/dl/info.json"
  fi
  ok "الـAPK هيتحط في صفحة التحميل"
else
  warn "مفيش APK لسه — صفحة /dl/ هتقول إن التطبيق مش جاهز. شغّل ./build-apk.sh ثم ./deploy.sh"
fi

say "8/8 — نشر الموقع على Pages"
(cd "$ROOT/api" && npx --no-install wrangler pages project list 2>/dev/null | grep -q 'medoformovies') || \
  (cd "$ROOT/api" && npx --no-install wrangler pages project create medoformovies --production-branch main >/dev/null 2>&1 || true)
PAGES_OUT="$(cd "$ROOT/api" && npx --no-install wrangler pages deploy "$SITE" --project-name medoformovies --branch main --commit-dirty=true 2>&1)"
# wrangler pages deploy بيطبع لينك النسخة (وده رابط hash مؤقت زي 948777ab.medoformovies.pages.dev).
# العنوان الثابت للمشروع هو https://medoformovies.pages.dev — بنشيل الـhash prefix.
PAGES_URL="$(printf '%s' "$PAGES_OUT" | grep -Eo 'https://[a-zA-Z0-9._-]+\.pages\.dev' | head -1 | sed -E 's|//[0-9a-f]{8}\.|//|' || true)"
if [ -z "$PAGES_URL" ]; then
  printf '%s\n' "$PAGES_OUT" >&2
  die "نشر الموقع فشل."
fi
ok "الموقع شغال على: $PAGES_URL"

say "ضبط عنوان الموقع في الـWorker (CORS ولينكات الغرف)"
node - "$ROOT/api/wrangler.jsonc" "$PAGES_URL" <<'EOF'
const fs = require("fs");
const [file, url] = process.argv.slice(2);
const src = fs.readFileSync(file, "utf8");
fs.writeFileSync(file, src.replace(/("PUBLIC_ORIGIN"\s*:\s*")[^"]*(")/, `$1${url}$2`));
EOF
DEPLOY_OUT="$(cd "$ROOT/api" && npx --no-install wrangler deploy 2>&1)"
WORKER_URL="$(printf '%s' "$DEPLOY_OUT" | grep -Eo 'https://[a-zA-Z0-9._-]+\.workers\.dev' | head -1 || echo "$WORKER_URL")"
WORKER_URL="${WORKER_URL%/}"
save_state
ok "تم"

printf '\n\033[1;32m════════════════════════════════════════\033[0m\n'
printf '  الموقع:       %s\n' "$PAGES_URL"
printf '  كود الدخول:   %s\n' "$ACCESS_CODE"
printf '  الـAPI:        %s\n' "$WORKER_URL"
printf '  حفظت البيانات في: %s\n' "$STATE_FILE"
printf '\033[1;32m════════════════════════════════════════\033[0m\n'
printf '  افتح الرابط في المتصفح، اكتب كود الدخول، وجرّب.\n'
printf '  كل مرة تعمل تحديث للويب/الـAPI: شغّل ./deploy.sh تاني.\n'
