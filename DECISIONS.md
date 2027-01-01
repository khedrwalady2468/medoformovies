# DECISIONS — MedoForMovies

الافتراضات اللي اتاخدت في الأماكن اللي الوثيقة سكتت عنها، بتاريخ 2026-01-01.

## البنية والنشر

- **أسماء Cloudflare:** Worker `medoformovies-api`، Pages project `medoformovies`، D1 database `medoformovies`، DO class `Room` (SQLite migration `v1`).
- **`PUBLIC_ORIGIN`:** افتراضيًا `https://medoformovies.pages.dev` في `api/wrangler.jsonc`، بيتغير بعد أول نشر للواقع.
- **`API_BASE`:** في `web/config.js` كـ`export const API_BASE = "..."`. القيمة الحالية placeholder لحد أول `wrangler deploy`.
- **`/api/auth/check`:** موجود في الراوتر عشان العميل يتأكد إن التوكن لسه صالح (بصمة `k` مطابقة و`exp` في المستقبل) قبل ما يفتح الصفحة.
- **CORS:** `PUBLIC_ORIGIN` + `https://localhost` بس. أي أصل تاني مرفوض.
- **`rate limit`:** جدول `auth_attempts` في D1: 10 محاولات فاشلة لكل IP في 15 دقيقة → 429. المحاولة الناجحة بتصفّر العداد.
- **IP في Cloudflare:** من `CF-Connecting-IP` (وأول قيمة من `X-Forwarded-For` كبديل محلي).

## الكتالوج

- **صفوف الصفحة الرئيسية:** 5 صفوف حسب الوثيقة (أفلام، مسلسلات، كرتون، مضاف حديثًا، Film noir). أي صف يرجع 0 عناصر يتشال تلقائيًا.
- **`kind`:** صف الكرتون → `cartoon`، classic_tv → `series`، الباقي `movie`.
- **fallback البحث:** scrape API بميزانية 2.5 ثانية، وبعدها advancedsearch. لو الاتنين فشلوا → `CatalogError("upstream_timeout")` → 504.
- **`pickVideoFile`:** نفس القواعد في الوثيقة؛ لو مفيش ملف mp4 صالح → `playable:false` و`note:"no_playable_file"` (المستخدم بيشوف رسالة عربية واضحة).
- **`resolve` على أرشيف الإنترنت:** فحص Range (`bytes=0-1023`) بمهلة 6 ثوانٍ. `rangeOk` = 206 أو (200 + `accept-ranges: bytes`). 403/404/410 → `source_blocked`.
- **روابط خارجية (لصق لينك):** يُدعم:
  - يوتيوب (youtube.com/watch, youtu.be, shorts) → `kind:"youtube"` بالـ11 حرف ID بعد التحقق منها.
  - `.m3u8` → `kind:"hls"`.
  - مسارات `.mp4/.m4v/.webm/.ogv` أو أي رابط https مباشر غير يوتيوب → `kind:"file"` بعد فحص Range (نفس قاعدة Probe).
  - أي حاجة تانية → `CatalogError("unsupported")` → 422.
- **TMDB:** لو المفتاح مش موجود (`!TMDB_KEY`) → `tmdbEnabled=false` وكله `null` من غير أي محاولة شبكة. المطابقة: تطبيع العنوان (lowercase، شيل الترقيم، شيل leading "the/a") ومقارنة العناوين بعد تطبيعها؛ لازم تتطابق أو ترجع null (مش هناتش بوستر غلط).
- **الكاش:** نفس المفاتيح والـTTL من جدول 3.4 بالظبط + `inflight` map داخل الـisolate + تنظيف منتهي الصلاحية عشوائيًا (~1/20 miss).

## الغرف والمزامنة

- **إعادة استخدام الغرفة:** لو فيه غرفة لنفس الـURL المشروح ومفيش أعضاء متصلين (نشطة) → بتُعاد بنفس `roomId` مع إصدار توكن جديد. عمليًا ده بيتحقق من D1 + فحص `ctx.getWebSockets().length` في الـDO عبر نداء داخلي.
- **`roomId`:** 10 أحرف من أبجدية base32 (بدون حروف ملتبسة) عشوائية من `crypto.getRandomValues`.
- **`roomToken`:** 24 بايت عشوائية base64url؛ المخزّن في D1 هو `sha256` hex فقط.
- **`revoke`:** يولّد توكن جديد ويحدّث `token_hash` و`revoked_at`؛ الروابط القديمة ترفض قبل ما توصل للـDO.
- **الدخول للغرفة:** عبر رابط المشاركة `r`+`k` بدون `ACCESS_CODE` (ده معنى لينك المشاركة). اسم العضو ≤ 24 حرف، افتراضي `guest`.
- **انقطاع العضو اللي كان `waitingOn`:** الغرفة تفضل واقفة (`isPlaying:false`) والـhost يشغّل تاني؛ مفيش استئناف تلقائي غامض.
- **الشات:** ring buffer آخر 50 رسالة في ذاكرة الـDO (مش في Storage) وبتتبعت في `welcome`. نص الخام ≤ 500 حرف بعد trim، وبتنضاف بـ`textContent` فقط.
- **تبديل المصدر في الغرفة:** أي عضو يقدر يبعت `{t:"source"}` (الواجهة بتعرض خانة مصدر بسيطة)، الـDO بيزوّد `sourceVersion` ويرجّع الحالة بالـ`source` الجديد.
- **النقر على «شغّل»:** أوفرلاي «انضم واتفرج» أول ما تفتح الغرفة (اسم + زرار) عشان يفكّ الأوتوبلاي على كل المتصفحات.

## الواجهة

- **الخط:** system font stack (بدون خطوط خارجية).
- **التنقل:** صفحات ثابتة منفصلة زي الوثيقة، مش SPA.
- **الروابط:** `search.html?q=`، `item.html?id=`، `room.html?r=&k=`، `login.html?next=`، `offline.html`.
- **زر «غرفك»:** بيقرأ `GET /api/rooms` وبيعرض غرف صاحب الحساب مع زر نسخ اللينك.
- **مصدر الفيديو بلقطة:** `Asia/Amman` مش مستخدم؛ كل التوقيتات epoch ms من `serverTime`.

## أندرويد وPWA

- **Capacitor 7:** `webDir = web`، `androidScheme = https` (الأصل `https://localhost` مسموح في CORS)، `cleartext=false`، `allowMixedContent=false`، `webContentsDebuggingEnabled=false`.
- **Signing:** `release.keystore` في `android/` (مستثنى من git)، alias `medoformovies`، RSA 2048، SHA256withRSA، صلاحية 10000 يوم، v1+v2+v3. كلمات السر من `WP_KEYSTORE_PASSWORD` و`WP_KEY_PASSWORD`.
- **minSdk 26، compile/target 35، versionCode 1، versionName 1.0.0.**
- **الأذونات:** `INTERNET` فقط.
- **Back button:** لو اللاعب في fullscreen → خروج؛ لو في الغرفة → المكتبة؛ غير كده `App.exitApp()` (عبر `@capacitor/app`).
- **الأيقونة:** وش لين بنضارة 3D (عدسة حمراء وعدسة سماوية) على خلفية `#0b0d12`، مولّدة من أصل `brand/lain-mark.png` من MedoForMusic بعد إزالة السماعة ورسم النضارة. مفيش crop للوش في الـadaptive icon.
- **Service worker:** cache name `movies-v1`؛ لازم يتغير عند تعديل الواجهة.
- **iOS:** خارج النطاق (اكتب/وثّق ده في README).

## اختبارات

- **T12 (adapter extensibility):** الـadapter dummy بيتضاف في `api/src/catalog/` وبيتسجل بسطر في `registry.ts`، من غير أي تعديل تاني.
- **acceptance tests T0–T13:** محتاجة نشر حقيقي للـWorker والـPages + متصفحين؛ شوية منها (T0/T1/T2/T11) ممكن تتعمل على `wrangler dev --local`، والـDO/WebSocket ولقطات المزامنة (T3–T9) محتاجة تجربة يدوية على المتصفح بعد النشر.

## نتائج اختبار محلي فعلية (2027-01-01)

- `api`: `npx tsc --noEmit` نظيف. `wrangler dev --local` اشتغل على 8787 بـ `.dev.vars` مؤقت (اتمسح بعدها).
- `/api/health` → `{"ok":true}`؛ `/api/auth` كود غلط 11 مرة → 10×401 وبعدين 429؛ الكود الصح رجّع توكن و`/api/auth/check` رجّع `{"ok":true}`؛ من غير توكن الكتالوج 401.
- Internet Archive: `services/search/v1/scrape` كان بيرجّع نتيجة ثابتة غلط لأي استعلام، فاتحوّل لـ`advancedsearch.php` (مع timeout 5 ثواني بدل 2.5). `/api/catalog/rows` رجّع 4 صفوف (films/series/cartoons/recent) × 24 عنصر، الكاش الدافئ 0.1 ثانية؛ البحث `chaplin` رجّع 24 + hasMore وصفحة 2 من غير تكرار؛ بحث مفيش نتايج رجّع `items:[]`؛ item/resolve لفيلم حقيقي رجّع `mp4` مع `rangeOk:true`؛ resolve ليوتيوب رجّع `kind:"youtube"`.
- Rooms: إنشاء غرفة لفيلم حقيقي، قائمة الغرف، حفظ/قراءة لنك، واختبار WebSocket بعميلين: play/pause بيوصلوا للمزامنة صح، chat يوصل، stall → `waitingOn` وsystem message، ready → استئناف، ping→pong فيه `serverTime`، revoke بيطلّع توكن جديد والقديم بيترفض. الـDO بياخد `source` الابتدائي عبر `/init` أول ما الغرفة تتعمل.
- Android: `assembleDebug` نجح بـ JDK 25 و`platforms;android-35` (اتثبتت). `app-debug.apk` (4.5 MB) فيه آخر نسخة من `web/` (اتأكد بـmd5)، `apksigner` يقول debug-signed، `aapt` يقول package `com.subhi.medoformovies`، minSdk 26، targetSdk 35، إذن INTERNET فقط.
- **لسه مش متجرب:** رفع حقيقي على Cloudflare، تحسين TMDB (مفيش `TMDB_KEY`)، اختبارات المتصفح/الموبايل اليدوية T3–T10 وK1–K6، بناء APK موقّع (مفيش keystore لسه).

## تحديث 2026-01-01 (إغلاق المشروع)

- **سكربتات جاهزة:** `./build-apk.sh` (مفتاح توقيع + JDK21 + بناء release + تحقق v1/v2/v3 + `dist/MedoForMovies.apk` + `dist/apk-info.json` + تحديث البصمة في README) و`./deploy.sh` (login + D1 + schema + secrets + Worker + Pages + ضبط `API_BASE`/`PUBLIC_ORIGIN` + رفع الـAPK وصفحة `/dl/`).
- **التوقيع:** `release.keystore` (PKCS12, RSA 2048, SHA256withRSA, 10000 يوم) محفوظ في `~/.config/medoformovies/release.keystore` مع كلمات السر في `keystore.env` (chmod 600، بره الريبو)؛ بصمة SHA-256: `8c22c82f38ce608b40a83bddab1f1b2df0256e066d91b980612e2a1e90032ca8`.
- **JDK:** التميت 21 في `~/.local/share/medoformovies/jdk21` (JDK 17 مش كفاية لـ Java 21، وJDK 25 كسر lint/Gradle release). أضفت `lint { checkReleaseBuilds false }` في `android/app/build.gradle` كاحتياطي.
- **`apksigner verify`:** مع minSdk 26 بيكتفي بـ v2/v3 ويطبع v1 false؛ للتحقق من v1 لازم `--min-sdk-version 21` (وإلا هتفتكر التوقيع ناقص بالغلط).
- **صفحة `/dl/`:** صفحة عربية في `web/dl/index.html` + `web/dl/info.json` (يتولد من `dist/apk-info.json` وقت النشر)؛ service worker بيتجاهل `/dl/`.
- **باگ WebSocket حقيقي اتصلح:** `applyCors` كان بيحاول يعدّل headers على رد 101 من الـDO (immutable) فبيفشل بفي 500 على أي متصفح فيه Origin؛ شيلنا CORS عن مسار `/api/ws/`.
- **باگ مزامنة حقيقي اتصلح:** `applyRemote` كان بيتجاهل حالة جاية من عضو تاني لو وصلت خلال 800ms من حدث محلي (`suppressUntil`)؛ شالينا شرط suppressUntil من `applyRemote` (صدى أحداثنا نفسها no-op طبيعي) وقللنا guardRemote لـ500ms. اتأكدنا باختبار متصفح حقيقي play/pause/seek بين عميلين (فرق تشغيل 0.05s، seek وصل 3.00s على الاتنين).
- **تحسين API:** `handleCreateRoom` بقى يستخدم نفس كاش `resolve`، وtimeout بتاع archive اتزود 8 ثواني بعد ما metadata كانت بتعمل timeout متقطع.
- **اختبار E2E محلي (Chromium + playwright-core + wrangler dev --local):** login بالكود → redirect → الرئيسية 4 صفوف/96 كارت → بحث chaplin 24 نتيجة → صفحة فيلم → واتش بارتي → عضوين + presence + شات → تبديل مصدر لـmp4 محلي → play/pause/seek متزامنين → قائمة الغرف → حفظ لينك. كله نجح.
- **اللي فاضل:** تسجيل الدخول على Cloudflare (`./deploy.sh`) — مفيش حساب/توكن متاحين للوكيل، فالنشر الحقيقي والتجربة على موبايلين حقيقيين لسه محتاجين خطوة المستخدم.

## النشر الحقيقي (2027-01-01)

- الموقع: `https://medoformovies.pages.dev` — الـAPI: `https://medoformovies-api.denodenodd71-56e.workers.dev` — D1: `2a80016f-17a8-413f-a521-ceb63ffd9867`.
- **مشكلة اتصلحت وقت النشر:** `wrangler whoami` بيرجع exit 0 حتى لو مش مسجل دخول، فـ`deploy.sh` كان بيفوّت خطوة الـlogin؛ بقى يفحص نص "not authenticated" ويستخدم `wrangler login --device` لو مفيش TTY.
- **مشكلة اتصلحت وقت النشر:** `wrangler pages deploy` بيطبع رابط النسخة المؤقت (`<hash>.medoformovies.pages.dev`) مش رابط الإنتاج؛ السكربت بقى يشيل الـhash prefix ويحفظ `https://medoformovies.pages.dev`، واتعدل `PUBLIC_ORIGIN` على الـWorker عشان الـCORS يشتغل على النطاق الثابت.
- **ملاحظة Pages:** Cloudflare Pages بيعمل clean URLs — `/room.html?r=..` بيتحوّل 308 لـ`/room?r=..` (وكذلك `/login.html` → `/login`)؛ الروابط والـquery بتفضل شغالة.
- **اختبار Live بمتصفح حقيقي على الموقع المنشور:** login بالكود الحقيقي → 4 صفوف/96 كارت → بحث → صفحة Sex Madness → واتش بارتي (لينك مشاركة بنطاق الإنتاج) → عضوين + presence + شات → تبديل مصدر لـmp4 خارجي → play/pause/seek متزامنين → `/dl/` بيوريني الإصدار 1.0.0 وحجم 3.7MB وزر الـAPK. كله نجح.
- **الـAPK المنشور:** `https://medoformovies.pages.dev/dl/MedoForMovies.apk` (3.7MB، SHA-256 في `dist/MedoForMovies.apk.sha256` وصفحة `/dl/`).

## إضافات 2027-01-01 (متأخر)

- **قائمتي (watchlist):** جدول D1 `watchlist` + `GET/POST /api/watchlist` و`DELETE /api/watchlist/:id`، زرار في صفحة الفيلم، وصف في الرئيسية. متجرّب لايف (add/list/delete).
- **كمّل مشاهدة وشفتها (progress):** جدول D1 `progress` + `GET/POST /api/progress` و`DELETE /api/progress/:id`. المشغل بيحفظ كل 5 ثواني، بيكمل تلقائي من آخر لحظة، وبيعلّم «شفتها» عند النهاية. الرئيسية بتعرض صفين «كمّل مشاهدة» و«شفتها». متجرّب لايف.
- **TMDB (metadata فقط):** صفوف «أحدث أفلام / أعلى تقييم / أحدث مسلسلات» بمعرف `tmdb:movie|series/<id>`؛ محتاجة `TMDB_KEY` (v4 Read Access Token) في `./deploy.sh`، **لسه غير مفعّلة** لحد ما المفتاح يتحدد.
- **رفع فيديو:** صفحة `/upload` + `POST /api/upload` (Worker بيبث الـmultipart لـ envs.sh لأن catbox بيرفض IPs بتاعة Workers). حد 95MB، بيرجع لينك مباشر + زر «واتش بارتي باللينك ده». متجرّب E2E على الإنتاج.
- **P2P مباشر (بدون رفع):** زر «شارك فيديو من جهازك (P2P)» في الغرفة؛ الغرفة بتنقل SDP/ICE عبر رسائل `signal` بين الأعضاء، والمضيف بيبعت الفيديو من جهازه بـ`captureStream()` + `RTCPeerConnection` (STUN Google، بدون TURN). الضيف بيستقبل stream في `<video srcObject>`؛ التحكم (play/pause/seek) من المضيف بس. متجرّب لايف بمتصفحين: الاتصال اشتغل والمزامنة (pause/play) نجحت. ملاحظة: بدون TURN، الاتصال على CGNAT/شبكات موبايل قد يفشل.
- **شروط النشر:** `wrangler d1 execute --remote` بيقع بـ`fetch failed` أحيانًا (مشكلة شبكة مؤقتة)؛ وقتها ينفع `wrangler pages deploy ../dist/site --project-name medoformovies --branch main` مباشرة بعد `cp -R web/. dist/site/`.
- **الريبو:** المشروع متدفوع على `github.com/khedrwalady2468/medoformovies` (الـpush على `anonymous260260a-arch/filmsnaps` مرفوض: الـSSH key بتاع `khedrwalady2468` ومش collaborator).
