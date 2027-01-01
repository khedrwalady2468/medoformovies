# MedoForMovies

مكتبة أفلام خاصة + غرف مشاهدة متزامنة (واتش بارتي) مع شات، تعمل بالكامل على الخطة المجانية لـ Cloudflare، وبنفس الكود كويب + PWA + تطبيق أندرويد (APK).

- **الكتالوج:** من Internet Archive (فيديوهات mp4 مباشرة) + TMDB (بوسترات ووصف، اختياري).
- **الغرف:** Durable Object واحد (SQLite) بيحفظ حالة التشغيل (الوقت/شغال/واقف/المصدر) والشات في الذاكرة.
- **مفيش رفع ومفيش تخزين فيديو:** الفيديو بيتشغّل من اللينك اللي المصدر بيرجّعه.

## الهيكل

```
MedoForMovies/
├─ api/        Worker (TypeScript) + Durable Object + D1
├─ web/        الموقع الساكن (HTML/CSS/ES modules) — نفس اللي بيتغلف في الـAPK
├─ android/    مشروع Capacitor (يتولد من web/)
├─ capacitor.config.ts
└─ README.md / DECISIONS.md
```

---

## الطريقة السريعة (أمرين بس)

```bash
cd ~/Projects/MedoForMovies
./deploy.sh      # ينشر الـAPI + الموقع + الـAPK على Cloudflare (أول مرة يفتح المتصفح لتسجيل الدخول)
./build-apk.sh   # يبني APK موقّع جديد بعد أي تعديل في الويب (اختياري لو مش هتوزّع APK)
```

- `deploy.sh` لوحده يكفي لأول مرة: ينشئ D1 والجداول والأسرار، ينشر الـWorker والموقع، ويطبع لك **رابط الموقع** و**كود الدخول**.
- البيانات السرية (كود الدخول + مفاتيح التوقيع) بتتحفظ في `~/.config/medoformovies/` مش في الريبو. **انسخ الفولدر ده في مكان آمن.**
- لما `deploy.sh` يخلص، هتلاقي الموقع + صفحة تحميل الـAPK على `/dl/` جاهزين تبعتهم لصحابك.
- بعد كده أي تعديل: `./build-apk.sh` ثم `./deploy.sh`.

---

## 1) تشغيل الباك-إند (أول مرة)

محتاج حساب Cloudflare مجاني. من فولدر `api/`:

```bash
cd api
npm install
npx wrangler login
npx wrangler d1 create medoformovies
```

الأمر الأخير هيطبع `database_id`. خد الرقم وحطه في `api/wrangler.jsonc` مكان `PASTE_D1_ID_HERE`.

بعدها اعمل الجداول:

```bash
npx wrangler d1 execute medoformovies --remote --file=./schema.sql
```

### الأسرار (secrets)

```bash
# كود الدخول اللي انت وصحابك هتستخدموه (اختاره طويل ومش سهل تخمينه)
npx wrangler secret put ACCESS_CODE

# مفتاح توقيع التوكنات: 32 بايت عشوائية base64
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET

# اختياري: مفتاح TMDB (Read Access Token) للبوسترات والوصف
npx wrangler secret put TMDB_KEY
```

- `ACCESS_CODE` و`SESSION_SECRET` إجباريين.
- `TMDB_KEY` اختياري: من غيره التطبيق شغال عادي بس البوسترات تبقى بلاطات متولدة (تدرّج + أول حرفين من العنوان).
- لو غيّرت `ACCESS_CODE` في أي وقت، كل التوكنات القديمة تموت لوحدها (لأنها مربوطة بهاش الكود).

### النشر

```bash
npx wrangler deploy
```

هيطبع رابط `https://medoformovies-api.<subdomain>.workers.dev`. افتح `web/config.js` وحط الرابط ده في `API_BASE`.

بعدها انشر الفرونت:

```bash
cd ../web
npx wrangler pages project create medoformovies --production-branch main
npx wrangler pages deploy . --project-name medoformovies --branch main
```

هيطبع رابط `https://medoformovies.pages.dev` (أو الاسم اللي اخترته). ارجع لـ `api/wrangler.jsonc` وحط الرابط ده في `PUBLIC_ORIGIN` ثم `npx wrangler deploy` مرة تانية من `api/`. ده مهم عشان الـCORS ولينكات المشاركة.

### اختبار سريع

1. افتح رابط Pages → صفحة الدخول → اكتب `ACCESS_CODE`.
2. الصفحة الرئيسية لازم تعرض ٤ صفوف (أفلام / مسلسلات / كرتون / مضاف حديثًا) ببوسترات أو بلاطات.
3. دوس على فيلم → «اتفرج لوحدي» → لازم يشتغل inline.
4. «واتش بارتي» → لينك الغرفة → افتحه في نافذة تانية (private) → شغّل/وقّف/قدّم → الاتنين لازم يكونوا مع بعض (±٠٫٤ ثانية للملف، ±١ ثانية ليوتيوب).
5. جرّب كلمة بحث مش موجودة → «مفيش نتايج — جرّب كلمة تانية».
6. الصق لينك يوتيوب في خانة اللينك بالصفحة الرئيسية → لازم يفتح غرفة عادي.

### تشغيل محلي بدون Cloudflare (اختياري)

```bash
cd api
npx wrangler dev --local
```

هيشتغل على `http://localhost:8787`. حط في `web/config.js` الرابط ده مؤقتًا، وافتح `web/` بأي static server.

---

## 2) إزاي تحدّث الموقع

- أي تعديل في `web/` → `cd web && npx wrangler pages deploy . --project-name medoformovies --branch main`.
- **Service Worker:** لو عدّلت ملفات الواجهة (HTML/JS/CSS) لازم تزوّد رقم النسخة في `web/sw.js` (`const CACHE = "movies-v1"` → `movies-v2`). من غير كده المتصفح ممكن يفضل على النسخة القديمة. الملفات القديمة بتتمسح لوحدها عند التفعيل.
- أي تعديل في `api/` → `cd api && npx wrangler deploy`.

---

## 3) تطبيق الأندرويد (APK)

التطبيق غلاف Capacitor حوالين نفس فولدر `web/` — مفيش واجهة تانية. الـPWA (manifest + service worker) شغالة زي ما هي.

### المتطلبات

- استخدم `./build-apk.sh` من جذر المشروع — بيعمل `cap sync` + البناء + التحقق من التوقيع + نسخ الناتج لـ`dist/MedoForMovies.apk` (وجهّز `dist/apk-info.json` لصفحة `/dl/`) لوحده.
- JDK 21 متسطّب محليًا في `~/.local/share/medoformovies/jdk21` (السكربت بيلاقيه لوحده). JDK 17 مش كفاية، وJDK 25 بيعمل مشاكل مع release/lint بتاع AGP 8.7.
- Android SDK (platforms;android-35 + build-tools 35.0.0) + `ANDROID_HOME` مضبوط (أو `~/Android/Sdk`).
- لو `platforms;android-35` ناقصة: `sdkmanager "platforms;android-35"`.
- اعمل `local.properties` في `android/` فيه `sdk.dir=/home/<user>/Android/Sdk` (أو صدّر `ANDROID_HOME`).
- بناء تجريبي سريع بدون توقيع (للتجربة على الموبايل): `JAVA_HOME=/usr/lib/jvm/java-25-openjdk ANDROID_HOME=$HOME/Android/Sdk ./gradlew assembleDebug` → `android/app/build/outputs/apk/debug/app-debug.apk` (موجود متبني فعلًا).

### بعد أي تعديل في الويب

```bash
cd /home/devilman/Projects/MedoForMovies
npx cap sync android      # ينسخ web/ جوه android/app/src/main/assets/public
```

### مفتاح التوقيع — مرة واحدة وبعدها تحافظ عليه

```bash
cd android
keytool -genkey -v -keystore release.keystore \
  -keyalg RSA -keysize 2048 -sigalg SHA256withRSA \
  -validity 10000 -alias medoformovies \
  -dname "CN=MedoForMovies, OU=Personal, O=Subhi, L=Cairo, C=EG"
```

- **انسخ `release.keystore` وكلمتي السر في مكان بره الريبو** (مدير كلمات سر + نسخة على فلاشة/ديسك تاني). لو ضاع المفتاح مش هتقدر تنزل تحديث تحت نفس اسم الحزمة أبدًا.
- كلمات السر بتتقرا من متغيرات البيئة: `WP_KEYSTORE_PASSWORD` و `WP_KEY_PASSWORD`، مش مكتوبة في الكود.

### البناء

```bash
cd android
export WP_KEYSTORE_PASSWORD='...'
export WP_KEY_PASSWORD='...'
./gradlew assembleRelease
# الناتج: android/app/build/outputs/apk/release/app-release.apk
```

### التحقق (إجباري قبل التوزيع)

```bash
$ANDROID_HOME/build-tools/35.0.0/apksigner verify --print-certs \
  app/build/outputs/apk/release/app-release.apk
keytool -list -v -keystore release.keystore -alias medoformovies \
  | grep -E "SHA256|Signature algorithm|Key Algorithm"
```

المطلوب: `Verified using v1 scheme: true` و`v2: true` و`v3: true`، والخوارزمية `SHA256withRSA` بمفتاح RSA 2048، وصلاحية حوالي 27 سنة.

**بصمة شهادة التطبيق (SHA-256):** `8c22c82f38ce608b40a83bddab1f1b2df0256e066d91b980612e2a1e90032ca8`

### توزيع الـAPK

- **التوزيع:** `./deploy.sh` بيرفع `dist/MedoForMovies.apk` مع صفحة `/dl/` عربية (زر تحميل + خطوات التثبيت + البصمة). رابط التحميل: `https://<project>.pages.dev/dl/`.
- **حد Pages:** 25 MiB للملف الواحد؛ الـAPK الحالي ~3.7 MB فمحتاج GitHub Releases لو كبر عن كده.
- **التثبيت:** اسمح بـ "install unknown apps" للمتصفح مرة واحدة، افتح الـAPK، ثبّت. Play Protect ممكن يظهر تحذير — ده متوقع لتطبيق self-signed.

### إزاي تخلي الويب اللي جوه التطبيق شغال (اختيارين)

1. **Bundled assets (الافتراضي):** `web/` جوه الـAPK. أسرع وبيشتغل أوفلاين، بس أي تعديل واجهة محتاج `npx cap sync android` + إعادة بناء APK.
2. **Remote shell:** في `capacitor.config.ts` حط `server: { url: "https://medoformovies.pages.dev", androidScheme: "https" }` واعمل build مرة. التطبيق بعدها بيفتح الموقع الحقيقي فالتحديثات توصل فورًا، بس محتاج نت لفتح التطبيق ومفيش offline shell.

### قائمة الإصدار

- `versionCode` في `android/app/build.gradle` يزيد ١ مع كل APK بتوزّعه.
- `versionName` رقم بشري (مثلًا `1.0.1`).

### حاجات مش في النطاق

- **iOS:** مش مدعوم. بناء iOS محتاج Mac + Xcode + حساب Apple Developer مدفوع ($99/سنة) ومش ممكن يتثبّت من ملف زي الـAPK. الآيفون يستخدم الويب/PWA.
- **الـPWA:** من Chrome أندرويد فيه زر «ثبّت التطبيق» في الهيدر، أو Add to Home Screen. على iOS Safari بتظهر تعليمات مرة واحدة.

---

## 4) حدود وحاجات تخلي بالك منها

- **الخطة المجانية:** Workers 100k طلب/يوم و10ms CPU؛ Durable Objects 100k طلب/يوم (وكل رسالة WebSocket = طلب)؛ D1 5M قراءة و100k كتابة و5GB/يوم؛ Pages غير محدود. الكاش بيقلل الاستهلاك جدًا: تقريبًا مفيش رسائل غير الـping كل ٣٠ ثانية وقت التشغيل.
- **أرشيف الإنترنت:** بطيء/بيقع أحيانًا (503). الكاش هو اللي بيحمي التطبيق. لو صف فاضي راجع `collection:` ids في `archive.ts`.
- **TMDB:** أغلب أفلام الأرشيف القديمة مش هتلاقي ليها بوستر — البلاطة المتولدة هي البديل الطبيعي.
- **الكوديك:** المتصفح بيشغّل mp4 (H.264 + AAC) فقط. `.mkv/.avi/H.265/AC3` مش هتشتغل — الـadapter بيستبعدها ويعلّم العنصر `playable:false`.
- **مفيش تخزين = مفيش نسخة احتياطية:** لو الملف اتشال من الأرشيف، الفيلم بيموت في نص الغرفة، بس الغرفة والشات بيفضلوا شغالين.
- **الشات مش محفوظ:** آخر 50 رسالة في ذاكرة الـDO؛ لو اتقفل التاريخ بيروح (مقصود).
- **يوتيوب:** ±1 ثانية، إعلان قبل الفيديو بيكسر التزامن، وبعض الفيديوهات بتمنع الـembed (101/150) والتطبيق بيقول السبب ويسيب الغرفة شغالة.
- **http مش هيشتغل** جوه https (mixed content).
- **خصوصية:** `noindex, nofollow` على كل الصفحات، مفيش تحليلات ولا إعلانات. الكود واحد مشترك، ولينك الغرفة بيدخل غرفة واحدة بس. متشاركش لينكات علنًا.
- **إسناد TMDB:** موجود في الفوتر في كل صفحة: `This product uses the TMDB API but is not endorsed or certified by TMDB.`، وفي صفحة التفاصيل: `Video courtesy of the Internet Archive`.
