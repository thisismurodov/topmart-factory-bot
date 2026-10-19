# Top Mart #85 — test muhitini tayyorlash imkoniyati auditi

Sana: 2026-10-19. Holat: **faqat statik audit; bajarish uchun ruxsat kutilmoqda.**

## 1. Xulosa

Ajratilgan PostgreSQL yaratish va haqiqiy Express API bilan ishlash uchun
**mavjud va hujjatlashtirilgan yo‘l bor**. Lekin #85 va 27 hujjatni tayyorlaydigan,
o‘zgartirmasdan ishga tushirish mumkin bo‘lgan tayyor ssenariy aniqlanmadi.

Mavjud rig:
- yangi, vaqtinchalik lokal PostgreSQL yaratadi;
- schema initializerlari va data-fixlarni shu bazada bajaradi;
- boshqa sun’iy moliyaviy yozuvlarni yaratadi;
- haqiqiy app/router/authni yuklaydi;
- #61–#87 nazorat to‘plamini yaratmaydi.

Shuning uchun avval **faqat test uchun provisioning, fixture va test harness
moslashtirish ruxsati** kerak. Oddiy API startupini o‘zgartirish shart emas;
production startup arxitekturasini tuzatish ushbu rejaga kirmaydi.
Hech qanday ishga tushirish bu audit doirasida bajarilmadi.

## 2. Ko‘rib chiqilgan hujjatlar va mavjud vositalar

Asosiy hujjatlar:
- `docs/topmart-payment-85-test-results.md`: avvalgi tekshiruvda test DB/API
  portlari yopiq bo‘lgani, #85 holati tekshirilmagani va tuzatish bajarilmagani.
  Bu auditda portlar qayta tekshirilmadi; o‘sha holat yangi runtime dalili emas.
- `docs/topmart-finance-startup-audit.md`: oldingi haqiqiy API integratsiyasi,
  qayta bajarish buyruqlari va startup yozuvlari.
- `docs/topmart-payment-correction-audit.md`: 27 hujjat bo‘yicha saqlangan
  raqamlar, #85 va oldingi #61/#63/#71 tuzatish dalillari.

| Fayl / konfiguratsiya | Vazifasi | Cheklov / xavf |
|---|---|---|
| `scripts/src/local-test-postgres.ts` | PostgreSQL 16 binarlarini topadi; yangi `/tmp/topmart-test-pg-*` katalogida `initdb`, TLS, loopback va bo‘sh port bilan vaqtinchalik cluster ochadi; yakunda to‘xtatib katalogni o‘chiradi | Bu read-only tekshiruv emas: DB yaratadi va ishga tushiradi. `fsync`, synchronous commit va full-page writes o‘chirilgan; durable saqlash uchun emas |
| Shu helperdagi `VEHICLE_TEST_DATABASE_ADMIN_URL` | Berilgan loopback bazani qayta ishlatishi mumkin | Faqat hostname tekshiriladi; yangi cluster yaratilmaydi, `stop()` hech narsa qilmaydi. Loopback mavjud bazaning xavfsizligini o‘zi isbotlamaydi |
| `artifacts/api-server/test/finance-real-api.ts` | Environment allowlist → lokal PG → uchta initializer → sun’iy fixture → haqiqiy `app.ts`; dashboard buildini ham serve qiladi | #85 fixture yo‘q; alohida 1000 UZS xarid va 200 UZS payment yaratadi. Test API `43219`, `0.0.0.0`da tinglaydi; port bandligi va tashqi kirish xavfi bor |
| `artifacts/api-server/test/topmart-finance-isolated.ts` | Minimal schema, sun’iy finance ma’lumotlari, hisoblash va route tekshiruvlari | To‘liq customer profile / savdo tarixi / production schema o‘rnini bosa olmaydi; #85 to‘plami emas |
| `scripts/src/v1-isolated-tests.ts` | Lokal baseline yaratadi; DB/bot envlarni tozalaydi; mavjud Vitest regressiyalarini ishlatadi; yakunda cluster tozalanadi | Helper environment tozalanishidan oldin chaqiriladi. Tashqaridan bo‘sh environment bilan chaqirish muhim; initializerlar va testlar yozadi |
| `artifacts/api-server/package.json` | `test` yuqoridagi isolated runnerga yo‘naltirilgan; `init-db` standalone initializer | Buyruq nomidagi “test” yozuvsiz ishlaydi degani emas |
| `artifacts/api-server/vitest.config.ts`, `test/global-setup.ts` | Global setup test PG tayyorlaydi, `DATABASE_URL` uchun keepalive SELECT ishlatadi | Oddiy `vitest`ni meros runtime environment bilan ishlatish mumkin emas: global setup tashqi URLni ping qilishi mumkin |
| `artifacts/api-server/test/helpers/vehicle-test-db.ts` | Faqat explicit loopback test admin URLdan child DBlar uchun yordamchilar | Runtime URLlarga fallback yo‘q; lekin aynan yangi lokal cluster ekanini tashqi provenance bilan tasdiqlash zarur |
| `artifacts/api-server/src/run-init-db.ts` | Alohida `initDb()` runner | “Schema-only” emas: data-fixlar ham bor; production URL bilan mutlaqo ishlatilmaydi |

Faqat fayl va executable yo‘llarining mavjudligi tekshirildi: `pnpm`, Python,
OpenSSL, Nix PostgreSQL 16 katalogi, `node_modules` va dashboardning oldingi
`dist/public/index.html` buildi mavjud. Bu dependencylar ishlashi yoki buildning
joriy kodga mosligi sinovdan o‘tdi degani emas. Paket o‘rnatilmadi/build bajarilmadi.

Startup auditida mavjud qayta bajarish yo‘riqnomasi:

```sh
# FAQAT MANBA YO‘RIQNOMASI — BU AUDITDA BAJARILMAGAN.
# O‘z holicha #85 testini bajarmaydi.
PORT=43219 BASE_PATH=/dashboard/ pnpm --filter @workspace/dashboard build
pnpm --filter @workspace/scripts exec tsx ../artifacts/api-server/test/finance-real-api.ts
```

Regressiya uchun o‘sha hujjatda `env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8`
bilan isolated runnerni chaqirish namunasi ham bor. Eski muvaffaqiyatli test
hisoblari yangi #85 testi muvaffaqiyatli degan dalil emas.

## 3. Productiondan mustaqillikni qanday tasdiqlash kerak?

Quyidagilar **keyingi ruxsatli bajarish uchun nazorat rejasi**, hozir bajarilmadi:

1. Yangi test jarayonini allowlist environment bilan yaratish; runtime DB
   URLlari, `PGHOST`/`PGSERVICE`, bot tokenlari va integratsiya kalitlari
   meros bo‘lmasin. `NODE_OPTIONS` orqali avtomatik preload ham qolmasin.
2. `VEHICLE_TEST_DATABASE_ADMIN_URL` override bermasdan yangi lokal cluster
   yaratish; eski `/tmp` metadata URLini avtomatik ravishda ishonchli deb olmaslik.
3. Cluster katalogi, postmaster PID, ishga tushirish argumentlari, tanlangan
   port va run identifikatorini bog‘lab qayd etish. Loopback port ortida tunnel
   yoki boshqa baza emas, aynan shu yangi postgres jarayoni turganini tekshirish.
4. Ulanish faqat shu tasdiqlangan lokal manzilga bo‘lgach,
   `current_database()`, `inet_server_addr()`, `inet_server_port()`,
   `SHOW data_directory` natijalarini cluster metadatasi bilan solishtirish.
   Mos kelmasa initializer/fixture ishga tushmasin.
5. API va Python child-processlari aynan shu test URLni olishini tekshirish;
   boshqa URLga fallback taqiqlansin. Connection string/kalitlarni hisobotga
   chiqarish shart emas.
6. API portini alohida va faqat loopbackda tutish; odatiy workspace yoki
   production API workflowga tegmaslik. Imkon bo‘lsa test jarayoni uchun
   tashqi tarmoqqa chiqishni ham bloklash; bunday to‘siq hozir mavjud deb
   da’vo qilinmaydi. Bot tokenlari olib tashlansin, workerlar ochilmasin.
7. Ruxsatli test tugagach dalillarni DBdan tashqarida saqlash; faqat shu run
   yaratgan DB/APIni yopish. Eski yoki begona clusterga cleanup qo‘llamaslik.

**Muhim:** `lib/db/src/index.ts` va distribution botning
`database/connection.py` qismi `RAILWAY_DATABASE_URL`ni `DATABASE_URL`dan
ustun qo‘yadi. Faqat `DATABASE_URL`ni almashtirish xavfsiz izolyatsiya emas.
Faqat `NODE_ENV=test`, alohida schema yoki loopback hostname ham yetarli emas.

## 4. Startup yozuvlari — joriy kod bilan solishtirish

| Manba | Schema/tarixiy ma’lumotga ta’sir | #85 testidagi xavf |
|---|---|---|
| `src/index.ts` → `app.ts` → routes importi | Route importlari `initDb()`dan oldin boshlanadi | Oddiy HTTP startni “faqat o‘qish” deb bo‘lmaydi |
| `routes/sales.ts`, `ensureSalesSchema()` | Sales ustun/indexlari, payment/event jadvallari; `status='paid' AND paid_amount=0 AND total_amount>0` bo‘lsa `paid_amount=total_amount` backfill | Tekshirilishi kerak bo‘lgan tarixiy holat import paytida o‘zgarishi mumkin |
| `routes/customers.ts`, `ensureCustomerColumns()` | `customers.deleted_at` ustuni qo‘shiladi | Schema yozuvi; ikkala import-time funksiya xatolarni yutadi va tashqaridan await qilinmaydi |
| `init-db.ts`, `initDb()` | Auth/session, mahsulot/xomashyo/maosh konfiguratsiyasi, savdo/payment/event, ombor/movement, Top Mart receipt/cost, WIP va boshqa schema obyektlari | Initializer oldindan faqat yangi test clusterda bajarilishi shart |
| `initDb()` data-fixlari | Faol SKUlar uchun `in_sales`; producer pay mode; tarixiy batch/BOM raw-material movement backfill; yetishmaydigan default admin | Ishlayotgan biznes bazasi ustida oddiy test setup sifatida bajarilmaydi |
| `initDb()` cost va receipt funksiyalari | Trigger/funksiyalar yaratiladi/almashtiriladi; mavjud tashqi xarid cost allocationlari o‘chirilib qayta hisoblanishi mumkin | “Idempotent” — “yozuvsiz” degani emas; triggerlar keyingi fixture yozuvlariga ham ta’sir qilishi mumkin |
| `PRODUCTION_LABELS_SCHEMA_APPROVED=1` | Label schema/immutability obyektlari | Flag o‘chirilsa boshqa startup yozuvlari to‘xtamaydi |
| `backfillRouteBizScores()` | Eski marshrut score/reasonlarini yangilaydi | Oddiy `index.ts`ni ishlatmaslik |
| `startPrintAgentHealthMonitor()` | Darhol va davriy printer health/notification yozuvlari; Telegram xabari mumkin | Testda worker/monitor boshlanmasligi kerak |
| Warehouse/distribution bot `init_db()`lari | Bo‘sh bazaning baseline schema va seed/backfilllari | API ularni o‘zi chaqirmaydi, ammo test runner chaqiradi; to‘liq yozuvchi setup deb qaraladi |

Haqiqiy app rigida `index.ts` emas, `app.ts` import qilinadi: route-score
backfill va printer monitor ochilmaydi. **Lekin app importidagi sales/customers
migratsiyalari bundan mustasno emas.** `GET /topmart/finance` ichidagi
READ ONLY tranzaksiya ham app startup yozuvlarini to‘smasligi aniq.

Tavsiya: yangi test clusterni tayyorlash, import-time amallar tugashi va
schema mosligini tekshirish **fixture boshlang‘ich snapshotidan oldin**
bo‘lsin. Tayyorlikni faqat HTTP port ochilgani yoki bir necha soniya kutish
bilan tasdiqlamaslik; local SQL holati/aktivligi bilan isbotlash. So‘ng nazorat
fixture yozilib, boshqa boshlang‘ich yozuv yo‘qligi tekshirilsin. Buni boshqarish
uchun test harnessga zarur moslashtirish alohida tasdiqlanishi kerak.

## 5. #85 va 27 hujjat ma’lumotlari qayerdan keladi?

### Mavjud manba — saqlangan audit va biznes tasdig‘i

`docs/topmart-payment-correction-audit.md`dagi jadvalda #61–#87 hujjatlar
uchun xarid, paid, debt, status va tasnif raqamlari bor:

- 27 hujjat; 80 402 176 UZS xarid.
- #85: 1 434 576 UZS; paid; paid_amount 1 434 576; debt 0.
- Qolgan 26 hujjat: pending; paid 0; qarz xaridga teng.
- #61/#63/#71 allaqachon tuzatilgan; ularni qayta o‘zgartirish yo‘q.
- O‘sha auditda shu hujjatlarga bog‘langan payment yozuvlari topilmagan.
- Foydalanuvchi #85 bo‘yicha haqiqiy to‘lov bo‘lmaganini tasdiqlagan.

Bu mavjud hisobot **yangi production ulanishisiz** kutilmalar uchun manba bo‘la
oladi. Ammo u to‘liq DB eksporti emas: barcha item satrlari, sana, bog‘langan
mahsulot yozuvlari, event maydonlari va ombor harakatlarini qayta tiklashga
yetarli emas. Bu tafsilotlarni tarixiy fakt sifatida taxmin qilish mumkin emas.

### Ikki xil tekshiruvni ajratish

**A. Tavsiya — sun’iy nazorat fixture bilan texnik tuzatish testi.**
Auditdagi 27 ta summa/statusni test kutilmasi sifatida ishlatish; shaxsiy
ma’lumotsiz test mijoz/ombor/user yaratish. Testdagi #85 raqami haqiqiy
production obyektiga murojaat emas, lokal nazorat IDsi bo‘ladi.
Yetishmayotgan sana, nom va item satrlari aniq `SYNTHETIC` deb belgilangan
texnik qiymatlar bo‘ladi, haqiqiy hujjat deb ko‘rsatilmaydi.
Bu variant summalar/statuslar va API hisoblash qoidasi uchun dalil beradi,
lekin real tarixning to‘liq nusxasi bilan reconciliation deyilmaydi.

**B. Haqiqiy hujjat darajasidagi to‘liq test.**
Foydalanuvchi tasdiqlagan, shaxsiy ma’lumotlardan tozalangan offline nazorat
paketi kerak: 27 header, barcha item satrlari, bog‘lanishlar, kerakli tarixiy
eventlar, to‘lovlar yo‘qligi/to‘liqligi manifesti. Ko‘rilgan audit va riglarda
bunday tayyor paket aniqlanmadi. Uni productiondan olish yoki eski bazalar/
backupdan o‘zboshimchalik bilan ko‘chirish bu rejaning qismi emas.

### Minimal fixture shartnomasi

- `customers`, `warehouses`, `distribution.topmart_config`: yagona test
  mijoz/omboriga aniq mapping; boshqa sun’iy xaridlar targetga aralashmasin.
- `sales`: #61–#87ning auditdagi qiymatlari, UZS, kerakli customer/warehouse
  bog‘lanishlari; serial ID sequence bilan keyingi to‘qnashuv oldi olinsin.
- `sale_items`: har hujjatda yig‘indi headerga teng. Bu muhim:
  `GET /customers/:id/profile` valyuta summalarini item satrlari va
  `paid_ratio`dan hisoblaydi; faqat sales headerlarini seed qilish yetarli emas.
- `sale_payments`: target hujjatlar uchun bo‘sh; oldingi rigdagi 200 UZS
  fixture paymentni bu mijozga qo‘shmaslik.
- `sale_events`: kerakli tarixiy test eventlari sun’iy provenance bilan;
  hujjat ID va event IDni aralashtirmaslik; correction testi uchun yangi
  hodisa faqat haqiqiy test UPDATE bilan bir tranzaksiyada.
- Test auth foydalanuvchilari va sessions: faqat sun’iy, real mijoz/user emas.
- Ombor regressiyasi uchun mavjud alohida test fixturelari ishlatiladi;
  27 ta headerdan haqiqiy ombor miqdori yoki tannarx yasalmaydi.

## 6. Ruxsatdan keyingi bajarish rejasi va nazorat darvozalari

1. **Scope tasdig‘i:** A yoki B ma’lumot usuli; yangi lokal DB/API start,
   mavjud initializerlarni faqat o‘sha bazada bajarish, test-only fixture/
   harness moslashtirish, lokal test yozuvlari va cleanup uchun aniq ruxsat.
   Production, umumiy accounting va oddiy startup arxitekturasi o‘zgarishsiz.
2. **Izolyatsiya:** 3-bo‘limdagi process/environment/cluster tekshiruvlari.
   Birortasi tasdiqlanmasa to‘xtash; tashqi bazaga fallback yo‘q.
3. **Setup:** mavjud helper va initializerlardan foydalanish; test API
   loopbackda, alohida portda; bot va monitorlarsiz. Default test admin
   yaratilishi sababli test HTTPni ommaga ochmaslik. Import-time yozuvlarni
   nazorat fixture bosqichidan oldin yakunlash.
4. **Fixture va baseline:** 27 hujjat va item summalari; 1 paid / 0 partial /
   26 pending; 1 434 576 paid; 78 967 600 qarz; 0 target payment.
   #61/#63/#71 va boshqa 26 hujjatning before snapshotini saqlash.
   Kutilma mos kelmasa correction qilmaslik.
5. **#85 testi:** row lock va aniq preconditionlar bilan bitta tranzaksiyada
   faqat `status=pending`, `paid_amount=0`, `debt_amount=1434576`; zarur audit
   hodisasi shu tranzaksiyada; payment qo‘shmaslik. Xatoda rollback;
   ikkinchi chaqiriqda takroriy hodisa/qarz o‘zgarishi bo‘lmasligini sinash.
   `payment_type` oldingi test ruxsatida o‘zgaradigan maydon emas: avtomatik
   almashtirmaslik. `pending/naqd` qolsa, uni alohida tasnif tafovuti deb
   ko‘rsatish; test ichida scope kengaytirmaslik.
6. **Haqiqiy API/UI:** test login orqali `/api/customers/:id/profile`,
   `/api/sales/:id/payments`, `/api/sales/:id/events` va tegishli finance GET.
   Mijoz profili ichidagi sales tarixi (limit 50) 27 hujjatni qamrashi kerak.
   Dashboard networki faqat test APIga ketganini qayd etish; to‘g‘ridan-to‘g‘ri
   SQL natijasini UI testi deb atamaslik. Sana, 401/403 va xato holatlari
   faqat lokal muhitda, asosiy fixturega zarar yetkazmaydigan ssenariyda.
7. **Yakuniy invariantlar:** 80 402 176 xarid; 0 paid; 80 402 176 qarz;
   0/0/27 status; #85dan tashqari hujjatlar va paymentlar o‘zgarishsiz.
   Alohida isolated runnerda savdo/ombor/mashina regressiyalari; #85ning
   correction bazasini regressiya initializerlari bilan qayta yozmaslik.
8. **Dalil va cleanup:** before/after, API javoblari, atomik rollback,
   takroriy chaqiriq, suite natijalari va qolgan tasnif tafovutlari hisobotga;
   so‘ng faqat yangi test resurslarini yopish. Production amali yo‘q.

## 7. Asosiy risklar

| Risk | Himoya / qoladigan cheklov |
|---|---|
| Meros Railway URL productionga ulaydi | Bo‘sh environment, yangi cluster provenance, importdan oldin tekshiruv |
| Loopback boshqa DB yoki tunnel bo‘lishi mumkin | Yangi data directory/PID/port va server SQL metadatasi bir-biriga mosligi |
| Startup baseline holatini yashirin o‘zgartiradi | Initializer/importlar avval; fixture va before snapshot keyin; yozuvlar tugaganiga dalil |
| Rigdagi begona 1000/200 UZS target jami summaga qo‘shiladi | Dedicated fixture va aniq customer/config mapping, 27 count assertion |
| API barcha interfeyslarda, sun’iy/default credentials bilan ochiladi | Faqat loopback test listener; test-only harness o‘zgarishiga ruxsat |
| Sun’iy item/sanalar haqiqiy hujjat deb qabul qilinadi | Provenance va A/B test turini hisobotda aniq ajratish |
| Vaqtinchalik PG o‘chsa natija yo‘qoladi | Dalillarni cleanupdan oldin faylga saqlash; bazani durable ombor deb ishlatmaslik |
| `status` tuzalib `payment_type=naqd` qoladi | Test ruxsatini kengaytirmaslik; qolgan tasnif tafovutini alohida ko‘rsatish |

## 8. Ushbu auditda bajarilgan/bajarilmagan ishlar

Faqat hujjatlar, skriptlar va konfiguratsiya manbalari o‘qildi, vosita/fayl
mavjudligi tekshirildi va ushbu hisobot yaratildi. SQL yoki HTTP so‘rovlari,
DB ulanishi, test, build, initializer, fixture yaratish yoki script importi
bajarilmadi. Kod, schema, mavjud ma’lumotlar, API va startup o‘zgartirilmadi.
Hech qanday xizmat ishga tushirilmadi/to‘xtatilmadi; deploy/restart/migratsiya yo‘q.

**Tavsiya: A variantini faqat alohida tasdiqdan keyin bajarish.
Hozirgi natija — tayyorlash auditi va reja, muvaffaqiyatli #85 testi emas.**
