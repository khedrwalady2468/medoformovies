#!/usr/bin/env bash
# MedoForMovies — بناء APK موقّع جاهز للتثبيت.
# أول مرة: يولّد مفتاح التوقيع ويحفظه في ~/.config/medoformovies (بره الريبو).
# كل مرة: يزامن web/ جوه android، يبني release، يتحقق من التوقيع، ويحط الناتج في dist/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CFG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/medoformovies"
KEY_ENV="$CFG_DIR/keystore.env"
KEYSTORE="$CFG_DIR/release.keystore"
mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

say() { printf '\n\033[1;36m▸ %s\033[0m\n' "$*"; }
ok()  { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn(){ printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"

# اختيار JDK 21 (المفضل لـ Capacitor 7 / AGP 8.7؛ JDK 25 بيعمل مشاكل مع lint وGradle)
# ولو مش موجود نقبل أي إصدار >= 21.
pick_java() {
  local cand
  for cand in "$HOME/.local/share/medoformovies/jdk21" "${JAVA_HOME:-}" /usr/lib/jvm/java-21-openjdk /usr/lib/jvm/java-25-openjdk /usr/lib/jvm/java-24-openjdk /usr/lib/jvm/java-26-openjdk /usr/lib/jvm/java-27-openjdk /usr/lib/jvm/default; do
    [ -n "$cand" ] && [ -x "$cand/bin/java" ] || continue
    local major
    major="$("$cand/bin/java" -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1)"
    if [ -n "$major" ] && [ "$major" -ge 21 ]; then echo "$cand"; return 0; fi
  done
  return 1
}

say "1/6 — فحص البيئة"
command -v keytool >/dev/null || die "محتاج JDK (keytool)."
command -v node >/dev/null || die "محتاج Node.js."
[ -d "$ANDROID_HOME" ] || die "مش لاقي Android SDK في $ANDROID_HOME — صدّر ANDROID_HOME."
JAVA_HOME="$(pick_java)" || die "محتاج JDK 21 أو أحدث (المتاح 17 مش كفاية لـ Capacitor 7)."
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
ok "JDK: $JAVA_HOME"
if [ ! -d "$ANDROID_HOME/platforms/android-35" ]; then
  warn "منصة android-35 ناقصة — هحاول أنزّلها"
  if [ -x "$SDKMANAGER" ]; then
    yes | "$SDKMANAGER" "platforms;android-35" >/dev/null 2>&1 || true
  fi
  [ -d "$ANDROID_HOME/platforms/android-35" ] || die "ثبّت platforms;android-35 من Android Studio SDK Manager."
fi
ok "Android SDK: $ANDROID_HOME"

say "2/6 — مفتاح التوقيع"
if [ ! -f "$KEYSTORE" ]; then
  PASS="$(node -e 'console.log(require("crypto").randomBytes(24).toString("base64url"))')"
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" -storetype PKCS12 \
    -alias medoformovies -keyalg RSA -keysize 2048 -sigalg SHA256withRSA \
    -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=MedoForMovies, OU=Personal, O=Subhi, L=Cairo, C=EG" >/dev/null
  umask 077
  printf 'WP_KEYSTORE_PASSWORD=%s\nWP_KEY_PASSWORD=%s\n' "$PASS" "$PASS" > "$KEY_ENV"
  chmod 600 "$KEY_ENV"
  ok "مفتاح جديد اتولد في $KEYSTORE"
  warn "انسخ فولدر $CFG_DIR كله على فلاشة/مكان آمن — لو ضاع مش هتقدر تنزل تحديث بنفس اسم الحزمة."
else
  [ -f "$KEY_ENV" ] || die "مفتاح التوقيع موجود في $KEYSTORE بس كلمة السر مش موجودة في $KEY_ENV."
  ok "مفتاح التوقيع موجود"
fi
# shellcheck disable=SC1090
set -a; . "$KEY_ENV"; set +a
cp -f "$KEYSTORE" "$ROOT/android/release.keystore"
chmod 600 "$ROOT/android/release.keystore"

say "3/6 — نسخ الويب جوه التطبيق"
cd "$ROOT"
if grep -q "example\\.workers\\.dev" web/config.js; then
  die "web/config.js لسه فيه رابط الـAPI التجريبي (example.workers.dev) — شغّل ./deploy.sh الأول عشان يتظبط، وبعدين ابني الـAPK."
fi
[ -d node_modules ] || npm install --no-audit --no-fund >/dev/null
npx --no-install cap sync android >/dev/null
ok "web/ اتنسخ"

say "4/6 — بناء release APK"
cd "$ROOT/android"
./gradlew assembleRelease --no-daemon -q 2>&1 | grep -vE "WARNING:|native-access|^$" || true
APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] || die "البناء مطلّعش APK."

say "5/6 — التحقق من التوقيع"
if [ -x "$ANDROID_HOME/build-tools/35.0.0/apksigner" ]; then
  APKSIGNER="$ANDROID_HOME/build-tools/35.0.0/apksigner"
else
  APKSIGNER="$(find "$ANDROID_HOME/build-tools" -maxdepth 2 -name apksigner -type f 2>/dev/null | sort -V | tail -1)"
fi
[ -n "$APKSIGNER" ] || die "مش لاقي apksigner في build-tools."
# --min-sdk-version 21 يجبر apksigner يتحقق من v1 كمان (مع minSdk 26 بيكتفي بـv2/v3).
VERIFY_OUT="$("$APKSIGNER" verify --verbose --print-certs --min-sdk-version 21 "$APK" 2>&1)"
printf '%s\n' "$VERIFY_OUT" | grep -q "Verified using v1 scheme (JAR signing): true" || { printf '%s\n' "$VERIFY_OUT" >&2; die "v1 مش متحقق."; }
printf '%s\n' "$VERIFY_OUT" | grep -q "Verified using v2 scheme (APK Signature Scheme v2): true" || { printf '%s\n' "$VERIFY_OUT" >&2; die "v2 مش متحقق."; }
printf '%s\n' "$VERIFY_OUT" | grep -q "Verified using v3 scheme (APK Signature Scheme v3): true" || { printf '%s\n' "$VERIFY_OUT" >&2; die "v3 مش متحقق."; }
FINGERPRINT="$(printf '%s\n' "$VERIFY_OUT" | grep -E '(Signer #1 certificate|Signer: certificate) SHA-256 digest:' | head -1 | sed 's/^.*SHA-256 digest: //')"
ok "التوقيع سليم (v1+v2+v3)"
ok "بصمة الشهادة SHA-256: $FINGERPRINT"

say "6/6 — تجهيز الناتج"
mkdir -p "$ROOT/dist"
cp -f "$APK" "$ROOT/dist/MedoForMovies.apk"
SHA="$(sha256sum "$ROOT/dist/MedoForMovies.apk" | awk '{print $1}')"
printf '%s  MedoForMovies.apk\n' "$SHA" > "$ROOT/dist/MedoForMovies.apk.sha256"
SIZE="$(stat -c %s "$ROOT/dist/MedoForMovies.apk")"
VER="$(sed -n 's/.*versionName "\([^"]*\)".*/\1/p' "$ROOT/android/app/build.gradle" | head -1)"
VCODE="$(sed -n 's/.*versionCode \([0-9]*\).*/\1/p' "$ROOT/android/app/build.gradle" | head -1)"
node - "$ROOT/dist/apk-info.json" "$FINGERPRINT" "$SIZE" "$SHA" "$VER" "$VCODE" <<'EOF'
const fs = require("fs");
const [file, fingerprint, size, sha256, version, versionCode] = process.argv.slice(2);
fs.writeFileSync(file, JSON.stringify({
  version, versionCode: Number(versionCode), size: Number(size), sha256, fingerprint,
  builtAt: new Date().toISOString(),
}, null, 2));
EOF
# حدّث البصمة في README
node - "$ROOT/README.md" "$FINGERPRINT" <<'EOF'
const fs = require("fs");
const [file, fp] = process.argv.slice(2);
let s = fs.readFileSync(file, "utf8");
s = s.replace(/\*\*بصمة شهادة التطبيق \(SHA-256\):\*\*[^\n]*/, `**بصمة شهادة التطبيق (SHA-256):** \`${fp}\``);
fs.writeFileSync(file, s);
EOF
ok "الـAPK: $ROOT/dist/MedoForMovies.apk ($(numfmt --to=iec "$SIZE" 2>/dev/null || echo "$SIZE bytes"))"
printf '\n  انشره على الموقع: ./deploy.sh  (هيرفع الموقع + صفحة /dl/ بالـAPK)\n'
printf '  أو ثبّته على الموبايل مباشرة من dist/MedoForMovies.apk\n\n'
