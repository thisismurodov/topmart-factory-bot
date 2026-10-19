# Top Mart — #85 hujjatini test muhitida tuzatish natijasi

## Joriy natija — tasnif ham yakunlandi, 2026-10-19

**PASS: 10 ta tekshiruv guruhi va qayta bajarilgan 168 ta regressiya testi.**
Faqat yangi, productiondan ajratilgan lokal PostgreSQL va 27 ta sun’iy
hujjat ishlatildi. `docs/topmart-payment-85-test-evidence.json` endi aynan shu
tasnif bilan yakunlangan sinovning before/after va haqiqiy API javoblarini
saqlaydi. Quyidagi oldingi sinovlar alohida tarixiy bo‘limlardir; ulardagi
“payment_type=naqd qolgan” cheklovi **joriy lokal sinovga tegishli emas**.

### To‘g‘ri qiymat va biznes qoida

Mavjud `artifacts/api-server/src/routes/sales.ts` nasiya uchun
**`payment_type='nasiya'`**, `status='pending'`, `paid_amount=0`,
`debt_amount=total_amount` qoidasini ishlatadi. Foydalanuvchining #85 bo‘yicha
haqiqiy naqd to‘lov bo‘lmaganligi haqidagi tasdig‘i shu holatga mos.
Bu yangi payment accounting mexanizmi emas — mavjud qiymat va qoida.

| #85 maydoni | Boshlang‘ich | Yakuniy |
|---|---|---|
| status | paid | pending |
| payment_type | naqd | nasiya |
| paid_amount, UZS | 1 434 576 | 0 |
| debt_amount, UZS | 0 | 1 434 576 |
| total_amount, UZS | 1 434 576 | 1 434 576 |

SQL before/after taqqoslash #85ning **faqat shu to‘rtta** tasnif/balans
maydoni o‘zgarganini isbotladi. Qolgan 26 hujjat, jumladan #61/#63/#71,
barcha sales maydonlari bo‘yicha o‘zgarishsiz. Barcha item satrlari ham teng.

### Tarixiy audit yozuvi — to‘lov emas

Mavjud oldingi tuzatishlar bilan bir xil `event_type='payment_type_corrected'`
ishlatildi. Schema yoki production event reader o‘zgartirilmadi.
`description` JSON matnida quyidagilar saqlandi:

- sabab: **“Tarixiy tasnif tuzatishi: mahsulot nasiyaga berilgan.
  Haqiqiy naqd to‘lov bo‘lmagan.”**;
- asos: foydalanuvchi tasdiqlagan biznes qoidasi va faqat lokal sinov ekanligi;
- to‘rtta maydonning oldingi va keyingi qiymatlari;
- `actualPayment: 0`, `cashMovement: false`, `refund: false`;
- fixture sun’iyligi; u tarixiy mahsulot/sana nusxasi emasligi.

`user_id` — autentifikatsiyadan o‘tgan sun’iy test admin; `created_at` — shu
tuzatishning vaqti. Event `amount=NULL`, `currency=UZS`: 1 434 576 yangi pul
tushumi/refund sifatida yozilmadi. Qarz o‘zgarishi descriptiondagi before/afterda.
`sale_payments` bo‘sh qoldi; `payment_added` yoki refund hodisasi yaratilmadi.
Oldingi tarix o‘chirilmadi yoki qayta yozilmadi.

### Atomiklik va haqiqiy API mosligi

- Boshlang‘ich holat, mijoz, valyuta, summa va payment yo‘qligi tranzaksiyada,
  #85 `FOR UPDATE` lockidan keyin tekshirildi.
- To‘rtta maydon UPDATE va event INSERT **bitta tranzaksiyada** bajarildi.
- Event INSERTdan keyingi ataylab xato barcha sales maydonlari va eventni
  rollback qildi. Snapshot aynan boshlang‘ich holatga qaytdi.
- Muvaffaqiyatli urinishdan keyin qayta chaqirish barcha to‘rtta yakuniy
  maydonni tekshirib `unchanged` qaytardi; yagona correction eventi saqlandi.
- Haqiqiy `/api/customers/:id/profile` tarixidagi #85:
  `pending / nasiya / paidAmount=0 / debtAmount=1434576`.
- Xuddi shu endpointning UZS xulosasi:
  **80 402 176 xarid / 0 paid / 80 402 176 qarz**, **0 / 0 / 27 status**.
- `/api/sales/85/payments`: HTTP 200, `[]`.
- `/api/sales/85/events`: HTTP 200, aynan 1 `payment_type_corrected`;
  sabab/before/after, actor, vaqt va `amount=null` alohida assert qilindi.
- Finance API Diyor xaridi va qarzi: **80 402 176 UZS**;
  Diyor payment qiymatlari bo‘sh. API ishonchlilik holatlari o‘zgartirilmadi.
- Authsiz 401, viewer uchun 403, noto‘g‘ri sana uchun 400 qayta tekshirildi.

API faqat `127.0.0.1`da ishladi; haqiqiy auth/router/SQL javoblari ishlatildi,
mock yo‘q. Browser ekranining avtomatlashtirilgan vizual testi bajarilmadi;
tarix mazmuni va xulosa haqiqiy HTTP javoblari orqali tekshirildi.

### Qayta bajarilgan regressiya va muhit

2026-10-19 **10:32:23 UTC**da boshlangan run: **7/7 suite, 168/168 test PASS**,
Vitest davomiyligi **11.75s**:
vehicle-handoff 116; generic-inventory-vehicle-guard 18;
vehicle-handoff-f3-f4-upgrade 12; inventory-v2-movement-weight 6;
field-sale-parity 11; topmart-sale-credit 3; vehicle-daily-sales 2.
Avvalgi `pg` parallel query deprecation ogohlantirishi saqlangan, failure yo‘q.

Takrorlanuvchi test-only ssenariy:
`artifacts/api-server/test/payment-85-isolated.ts`.
Quyidagi avvalgi bo‘limdagi buyruq endi yangilangan ssenariyni bajaradi.
Izolyatsiya tekshiruvlari (tozalangan environment, Railway URL yo‘qligi,
yangi loopback PG PID/port/data directory mosligi) yana o‘tdi.
Mavjud initializerlar faqat yangi tashlanadigan test clusterni tayyorladi;
mavjud/production schema migratsiyasi yoki startup o‘zgarishi qilinmadi.
Import-time querylar fixturegacha tugagani va xatosizligi qayta tekshirildi.
Dalillar saqlandi; test API va yangi lokal clusterlar yopildi/tozalandi.

### Production uchun tavsiya — bajarilmagan

Texnik sinov #85ning **to‘rtta maydonini birgalikda** tuzatish hamda shu
tranzaksiyada tarixiy `payment_type_corrected` auditini qo‘shish yo‘lini
tasdiqladi. Productionda oddiy status endpointini yoki yangi payment
hujjatini bu tuzatish o‘rniga ishlatish tavsiya etilmaydi.

**Faqat alohida ruxsatdan keyin:** joriy #85 va payment dalillarini qayta
tekshirish, oldingi snapshotni saqlash, row lock bilan preconditionlarni
tasdiqlash, mos kelmasa rollback/to‘xtash; mos kelsa yuqoridagi to‘rtta
maydon va haqiqiy ijrochi/sabab/before/after auditi bitta tranzaksiyada.
So‘ng boshqa hujjatlar o‘zgarmasligi va API xulosalari qayta tekshirilishi kerak.
Production o‘sha orada o‘zgargan bo‘lsa, 80 402 176 umumiy summani majburan
hosil qilish mumkin emas: yangi qonuniy hujjat/to‘lovlar alohida hisobga olinadi.

**Bu test production ma’lumotlarining hozirgi holatini tasdiqlamaydi va
production yozuviga ruxsat emas. Production/Railwayga ulanilmadi, real
hujjatlar o‘zgarmadi, deploy/restart/production migratsiyasi bajarilmadi.
Alohida tasdiq kutilmoqda.**

---

## Arxiv: faqat status/balans tuzatilgan oldingi lokal sinov, 2026-10-19

**PASS — faqat sun’iy nazorat to‘plami va yangi lokal test PostgreSQLda.**
Quyidagi avvalgi BLOCKED hisobot arxiv sifatida qoldirildi; joriy natija ushbu
yangilangan bo‘limda. Production tuzatilmadi, unga ulanilmadi.

### Dalil va qayta bajarish

- Test-only ssenariy: `artifacts/api-server/test/payment-85-isolated.ts`.
- Saqlangan DB before/after, haqiqiy API javoblari, izolyatsiya va cleanup:
  `docs/topmart-payment-85-test-evidence.json`.
- Bajarilgan buyruq:

```sh
env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 \
  pnpm --filter @workspace/scripts exec tsx \
  ../artifacts/api-server/test/payment-85-isolated.ts
```

Bu buyruq yangi vaqtinchalik DB/API yaratadi va yakunda yopadi. Mavjud bazaga
qarshi correction vositasi emas. Uni production uchun ishlatish taqiqlanadi.

### Izolyatsiya va startup nazorati

1. Jarayon bo‘sh environment bilan ochildi. Application importidan oldin
   `DATABASE_URL` va `RAILWAY_DATABASE_URL` yo‘qligi assert bilan tasdiqlandi.
   Keyin faqat helper yaratgan yangi `127.0.0.1` PostgreSQL URL berildi;
   Railway URL qo‘yilmadi. Workspace sirlarining qiymatlari o‘qilmadi.
2. SQL server host/port/data_directory qiymatlari, postmaster PID fayli va
   `/proc/.../cmdline` mosligi tekshirildi. Begona lokal baza yoki tunnelga
   shunchaki ishonish o‘rniga yangi cluster jarayoni tekshirildi.
3. Mavjud bot/API initializerlari faqat shu lokal URL bilan ishladi. Bu yangi
   test bazasida schema tayyorlash bo‘lib, production schema o‘zgarishi emas.
4. `app.ts` importidagi querylar vaqtincha test harness orqali kuzatildi:
   barcha chained querylar tugashi kutildi, yutilgan SQL xatolari yo‘qligi
   tekshirildi. Shundan keyingina 27 hujjat yozildi. Productiondagi
   `ensureSalesSchema`/`ensureCustomerColumns` yoki startup kodi o‘zgartirilmadi.
5. `index.ts` ochilmadi: printer monitor va route-score worker ishga tushmadi.
   Setupdan keyin dummy bot token ham olib tashlandi.
6. Haqiqiy Express API faqat `127.0.0.1`da tanlangan bo‘sh portda tingladi.
   Haqiqiy login va Bearer auth ishlatildi; javoblar mock qilinmadi.

### Sun’iy ma’lumotlar chegarasi

27 hujjat summasi saqlangan correction auditining **faqat hujjatma-hujjat
jadvalidan** olindi. Alohida test mijoz, ombor va foydalanuvchilar yaratildi.
Mahsulot satri va sana aniq sun’iy: har hujjatga bitta `SYNTHETIC aggregate
item`, 1 dona, narxi hujjat summasiga teng; sana 2026-10-19 09:00 +05:00.
Bu haqiqiy mahsulot, miqdor, sana yoki ombor harakati haqidagi dalil emas.

Boshlang‘ich payment/event jadvallari target uchun bo‘sh edi. Mavjud umumiy
finance rigidagi 1000 UZS xarid/200 UZS payment ishlatilmadi.

### Boshlang‘ich, o‘zgarish va yakuniy holat

| Ko‘rsatkich | Boshlang‘ich | Yakuniy |
|---|---:|---:|
| #85 status | paid | pending |
| #85 paid_amount, UZS | 1 434 576 | 0 |
| #85 debt_amount, UZS | 0 | 1 434 576 |
| Jami xarid, UZS | 80 402 176 | 80 402 176 |
| Jami paid, UZS | 1 434 576 | 0 |
| Jami qarz, UZS | 78 967 600 | 80 402 176 |
| Paid / partial / pending | 1 / 0 / 26 | 0 / 0 / 27 |
| sale_payments qatorlari | 0 | 0 |
| #85 correction eventi | 0 | 1 |

Correction tranzaksiyasida #85 `FOR UPDATE` bilan qulflandi; mijoz, valyuta,
summa, status, paid/debt va payment yo‘qligi qayta tekshirildi.
Faqat status/paid_amount/debt_amount yangilandi. Xuddi shu tranzaksiyada
oldingi/yangi qiymatlarni va “pul harakati emas” mazmunini saqlagan
`payment_classification_corrected` eventi yozildi.

- UPDATE va event INSERTdan keyin ataylab xato kiritildi: **ikkalasi ham
  rollback bo‘ldi**, barcha sales before snapshotga teng, event jadvali bo‘sh.
- Keyingi urinish COMMIT bo‘ldi.
- Qayta chaqirish `unchanged` qaytardi; ikkinchi event va qarz qo‘shilmadi.
- Barcha boshqa 26 hujjat **barcha sales maydonlari bo‘yicha** teng qoldi,
  jumladan #61/#63/#71. Barcha item satrlari ham o‘zgarishsiz.

### Haqiqiy API dalillari

| Tekshiruv | Natija |
|---|---|
| Test admin login | HTTP 200, haqiqiy session |
| Mijoz profile boshlang‘ich UZS | 80 402 176 / 1 434 576 / 78 967 600 |
| Mijoz profile yakuniy UZS | 80 402 176 / 0 / 80 402 176 |
| Profile sales tarixi | 27 qator; #85 pending, paid 0, debt 1 434 576 |
| `GET /api/sales/85/payments` | HTTP 200, `[]` |
| `GET /api/sales/85/events` | HTTP 200, aynan 1 correction; payment eventi emas |
| `GET /api/topmart/finance?from=2026-10-19&to=2026-10-19` | HTTP 200; Diyor qarzi va xaridi 80 402 176 UZS; payment qiymatlari bo‘sh |
| Authsiz profile | HTTP 401 |
| Viewer, to‘g‘ri sana bilan finance | HTTP 403 |
| Admin, noto‘g‘ri sana bilan finance | HTTP 400 |

Finance natijasidagi `partial`/`unavailable` ishonchlilik holatlari o‘zgarishsiz
saqlandi. Payment yozuvi yo‘qligi tarixning to‘liqligi yoki sof foyda
tasdiqlandi degani emas. Browser UI avtomatlashtirilgan sinovi bajarilmadi:
bu bosqichda mijozlar xulosasi va tarixi haqiqiy HTTP API orqali tekshirildi.

### Regressiya

Alohida yangi lokal clusterda, bo‘sh environment bilan
`scripts/src/v1-isolated-tests.ts` orqali **7 suite / 168 test o‘tdi**:

| Suite | O‘tgan testlar |
|---|---:|
| vehicle-handoff | 116 |
| generic-inventory-vehicle-guard.integration | 18 |
| vehicle-handoff-f3-f4-upgrade | 12 |
| inventory-v2-movement-weight | 6 |
| field-sale-parity | 11 |
| topmart-sale-credit | 3 |
| vehicle-daily-sales | 2 |

Vitest yakuni: 7/7 fayl, 168/168 test, 12.62s; 2026-10-19 10:26:11 UTC
boshlangan. `pg` clientida bir vaqtning o‘zida query chaqirish haqidagi
deprecation warning bor; testlar yiqilmadi. Bu barcha loyiha testlari yoki
maosh modulining alohida to‘liq regressiyasi bajarildi degani emas.

### Qolgan cheklov va yakuniy baza holati

**`payment_type=naqd` o‘zgartirilmadi.** Ruxsat berilgan uchta maydon tuzalgan,
ammo API sales tarixida `pending/naqd` qolmoqda. Shu bois naqd/nasiya
tasnifi to‘liq tuzatildi deb xulosa qilinmaydi. Uni almashtirish alohida
tasdiqlanadigan scope; bu testda qo‘shimcha o‘zgarish qilinmadi.

Yakuniy DB qatorlari va API javoblari JSON dalil fayliga yozildi. Shundan
keyin test HTTP server, pool va shu test yaratgan vaqtinchalik PG yopildi,
cluster katalogi helper orqali olib tashlandi (`cleanedUp: true`).
Qayd etilgan “yakuniy holat” — cleanupdan oldingi snapshot, saqlanayotgan
doimiy test bazasi emas. Regressiya runneri ham o‘z clusterini tozaladi.

Tayyorlashda uchta test harness nomuvofiqligi tuzatildi: inet matnidagi `/32`
format, auditning ikkinchi jadvalidagi takroriy IDlarni parserga qo‘shib olish,
viewer testida zarur sanani bermaslik. Dastlabki ikkita urinish correctiongacha
to‘xtadi; uchinchisi auth tekshiruvigacha yetdi. Har safar vaqtinchalik cluster
tozalandi; yakuniy to‘liq qayta sinov PASS. Production kodi o‘zgartirilmadi.

**Production/Railway ulanishi, production tuzatish, deploy, restart yoki
migratsiya bajarilmadi. Production amali uchun alohida tasdiq kutilmoqda.**

---

## Arxiv: ruxsat berilishidan oldingi BLOCKED tekshiruvi

## Natija

**BLOCKED — boshlang‘ich shart tasdiqlanmadi; tuzatish bajarilmadi.**

Tekshiruv vaqti: **2026-10-19 11:59:22, Toshkent vaqti**
(2026-10-19 06:59:22 UTC).

Foydalanuvchining 10-talabiga muvofiq, mavjud test bazasida #85 va uning
kutilgan boshlang‘ich qiymatlarini tasdiqlamasdan hech qanday tuzatish qilinmadi.
Bu “#85 bazada yo‘q” degan xulosa emas: ishlayotgan, ajratilgan test bazasiga
kirish imkoniyati topilmagani uchun hujjat tekshirilmadi.

## 1. Mavjud test muhiti tekshiruvi

Faqat lokal metadata, test bazasi kataloglaridagi PID metadata va loopback
portlar mavjudligi tekshirildi. Application yoki ORM import qilinmadi.

| Tekshiruv | Kuzatuv | Dalil |
|---|---|---|
| Oldingi finance test muhiti metadatasi | Fayl mavjud | `/tmp/finance-real-api-local.json` |
| Metadata manzili | Loopback ekanligi tekshirildi | Production/Railway manzili ishlatilmadi |
| Metadata ko‘rsatgan PostgreSQL porti | Ishlamayapti | `connect_ex = 111` — connection refused |
| Metadata ko‘rsatgan test API porti | Ishlamayapti | `connect_ex = 111` — connection refused |
| Alohida test DB override | Mavjud emas | `VEHICLE_TEST_DATABASE_ADMIN_URL` berilmagan |
| Qolgan vaqtinchalik lokal test PG kataloglari | 2 ta topildi; ikkisi ham ishlamayapti | PID metadatadagi loopback portlar: `connect_ex = 111` |

Metadata fayli yoki katalog mavjudligi ishlayotgan test bazasi borligini
isbotlamaydi. Yopiq portlarni ochish uchun server/DB start yoki restart
bajarilmadi. Real API workflow test bazasi o‘rniga ishlatilmadi.

Oldingi `finance-real-api.ts` rigini ishga tushirish ham bajarilmadi:
u bazani tayyorlash/initializerlarni ishga tushirish va sun’iy yozuvlar
yaratishni o‘z ichiga oladi; bu topshiriqda schema/migratsiya/restart va
kutilgan holat topilmaganda uni sun’iy yaratish ruxsat etilmagan.

## 2. Boshlang‘ich holat

Quyidagi qiymatlar **foydalanuvchi bergan kutilmalar**, bu safar test bazasidan
o‘qilgan natijalar emas:

| Maydon | Talab qilingan boshlang‘ich holat | Test bazasida tekshirildi? |
|---|---:|---|
| Hujjat ID | 85 | Yo‘q — baza ishlamayapti |
| Xarid summasi | 1 434 576 UZS | Yo‘q |
| Status | paid | Yo‘q |
| paid_amount | 1 434 576 UZS | Yo‘q |
| Haqiqiy to‘lov | 0 UZS — foydalanuvchi tasdig‘i | Payment yozuvlari bu safar o‘qilmadi |
| debt_amount | Oldingi auditda 0 | Joriy test holati tasdiqlanmadi |

Oldingi production auditi mavjud test bazasining joriy holati o‘rniga
ishlatilmadi. Productionga tekshirish yoki nusxa olish uchun ulanilmadi.

## 3. O‘zgarish

- `sales`: hech qanday yozuv o‘zgartirilmadi.
- `sale_payments`: to‘lov qo‘shilmadi, tahrirlanmadi, o‘chirilmadi.
- `sale_events`: audit hodisasi qo‘shilmadi — tuzatish bo‘lmaganida soxta
  tuzatish hodisasi yozish ham noto‘g‘ri.
- #61, #63, #71 va boshqa hujjatlarga hech qanday yozish amali yuborilmadi.
- DB tranzaksiyasi boshlanmadi; rollback talab qiladigan DB amali yo‘q.
- Yangi fixture, nusxa, schema yoki test bazasi yaratilmadi.

Faqat ushbu markdown hisobot yaratildi.

## 4. Yakuniy holat va kutilmalar

**Yakuniy moliyaviy natija tasdiqlanmadi.** Quyidagilar sinovdan o‘tgan
natija emas, davom ettirish uchun saqlangan maqsad qiymatlar:

| Ko‘rsatkich | Kutilgan yakuniy holat | Kuzatilgan test natijasi |
|---|---:|---|
| #85 status | pending | Tekshirilmagan |
| #85 paid_amount | 0 UZS | Tekshirilmagan |
| #85 debt_amount | 1 434 576 UZS | Tekshirilmagan |
| Jami xarid | 80 402 176 UZS | Qayta hisoblanmagan |
| To‘langan | 0 UZS | Qayta hisoblanmagan |
| Jami nasiya | 80 402 176 UZS | Qayta hisoblanmagan |
| Paid / partial / pending | 0 / 0 / 27 | Qayta hisoblanmagan |

Bu topshiriqda #61/#63/#71ga yozilmagani aniq, lekin ularning test bazasidagi
before/after qiymatlarini tenglashtirib tekshirishning imkoni bo‘lmadi.

## 5. Test dalillari va bajarilmagan tekshiruvlar

| Tekshiruv | Natija |
|---|---|
| Lokal test muhitini aniqlash | Bajarildi: metadata/kataloglar topildi |
| Test bazasi ulanishiga tayyorlik | O‘tmadi: portlar yopiq |
| #85 mavjudligi va boshlang‘ich summalar | Bloklangan |
| Bitta tranzaksiyada tuzatish + audit atomikligi | Bajarilmadi |
| Xato holatda rollback | Bajarilmadi |
| sale_payments o‘zgarmasligi bo‘yicha DB taqqoslash | Bajarilmadi; hech qanday yozuv yuborilmagan |
| #61/#63/#71 before/after solishtirish | Bajarilmadi |
| Mijozlar xulosasi / savdo tarixi / tegishli API | Bajarilmadi; test API ishlamayapti |
| Regression testlari | Bajarilmadi; mavjud runner bazani tayyorlaydi va initializerlarni ishga tushiradi, bu cheklovga zid |

Oldingi bosqichlarning test natijalari ushbu #85 tuzatish testi o‘tdi degan
dalil sifatida keltirilmaydi.

## 6. Davom ettirish sharti

Productiondan mustaqil, ishlayotgan va mavjud schema bilan tayyorlangan
test bazasida #85ning talab qilingan boshlang‘ich holati hamda 27 hujjatli
nazorat to‘plami mavjud bo‘lishi kerak. Tayyor muhitni tanlash/provision qilish
va test ma’lumotlarini yaratish zarur bo‘lsa, hozirgi cheklovlarni chetlab
o‘tmasdan alohida ruxsat kerak.

Shundan keyingina #85 boshlang‘ich holati SELECT orqali tekshirilib, aynan
tasdiqlangan maydonlar bitta tranzaksiyada o‘zgartirilishi va testlar
bajarilishi mumkin. Ushbu topshiriq doirasida `payment_type`ni yoki umumiy
payment accounting mexanizmini qo‘shimcha o‘zgartirish rejalashtirilmaydi.

**Productionga ulanish/yozish, Railwayga ulanish, deploy, restart yoki
migratsiya bajarilmadi. Test muvaffaqiyatli deb belgilanmadi. Production
tuzatishi uchun har qanday holatda ham alohida tasdiq talab qilinadi.**
