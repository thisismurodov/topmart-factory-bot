# Top Mart #85 — production yozuvidan oldingi read-only tekshiruv

Sana: 2026-10-19.
**Holat: hujjat mos; yozuv bajarilmadi. Backup/tiklash tayyorligi
tasdiqlanmagani sababli production tuzatishiga o‘tish bloklangan.**

## Yangilanish: foydalanuvchi skrinshotlari va faqat reja

2026-10-19 17:43 va 17:45 skrinshotlarda `sunny-expression / production /
Postgres` Backups oynasida **Pre-Security-Patch Backup — 1 month ago —
3.86 GB** ko‘rinadi. `No backup schedule` va `Point-in-time recovery is off`
ham ko‘rsatilgan. Qatorda Restore va Delete amallari bor; alohida tafsilot
sahifasi ochilgani tasdiqlanmagan.

Demak, quyidagi avvalgi auditdagi “backup ro‘yxati olinmadi” holatiga
qo‘shimcha UI dalili olindi: **kamida bitta eski backup ko‘rinadi**.
Aniq backup ID/sana va undan tiklash dalili esa hanuz yo‘q. UI’dagi nisbiy
yoshga ko‘ra bu backup 17-oktabrdagi #85ning hozirgi holatini himoyalash
uchun yetarli emas. Backupdan real restore bajarilgani taxmin qilinmaydi.

Dalil fayllari:
- `attached_assets/Screenshot_2026-10-19_at_17.43.31_1792413815293.png`;
- `attached_assets/Screenshot_2026-10-19_at_17.45.55_1792413959480.png`.

Foydalanuvchi hozircha faqat yangi backup/recovery **rejasini** tayyorlashni
tasdiqladi. Reja: `docs/topmart-payment-85-backup-recovery-plan.md`.
Backup yaratish, data export, restore yoki production tuzatishiga ruxsat
berilmagan. Backup/tiklash xavfsizlik sharti ochiq qolmoqda.

## Qo‘shimcha backup tekshiruvi — 2026-10-19

**Natija: ochiq shart yopilmadi; eng oxirgi backup sanasi va tiklash
dalili tasdiqlanmadi. Hech qanday backup/restore amali bajarilmadi.**
Quyidagi natija backup yo‘qligini bildirmaydi.

### Aynan qaysi baza va volume tekshirildi?

Railwayning read-only `describeService` javobi orqali qayta tekshirildi:

| Identifikator | Qiymat |
|---|---|
| Loyiha | sunny-expression — `de263d99-ec0e-4cef-a698-dc81c3c18c35` |
| Environment | production — `deca062e-668d-4d9f-b571-4b46b1b7da26` |
| PostgreSQL service | `8eb62b32-b494-407b-ba61-e5eec482df37` |
| Volume | postgres-volume — `eaa5bb2f-4aa7-4e5b-a986-9b8e01067afe` |
| Mount | `/var/lib/postgresql/data` |
| Region / state | iad / live |
| TCP proxy | `crossover.proxy.rlwy.net:16873` → 5432 |
| Staged changes | Bo‘sh |

Bu bog‘lanish avvalgi #85 preflightida aniqlangan production endpointga mos.
Ammo **volume identifikatsiyasi backup identifikatsiyasi emas**: backup IDsi
va environmentga tegishli volume-instance bog‘lanishi olinmagan.
Volume ID bilan volume-instance IDni bir xil deb taxmin qilish mumkin emas.
Ushbu qo‘shimcha tekshiruvda production SQLga ulanilmadi, #85 qayta o‘qilmadi.

### Oxirgi backup sanasi nega aniqlanmadi?

- Ulangan Railway integratsiyasi MCP orqali ishlaydi; uning mavjud vositalari
  orasida backup/snapshot ro‘yxatini olish yoki umumiy GraphQL query yuborish
  vositasi yo‘q.
- `describeService` javobida volume/mount/proxy bor, lekin backup ro‘yxati,
  `createdAt`, `expiresAt`, backup ID yoki restore natijasi yo‘q.
- Integratsiya tavsifi faqat o‘rnatilgan MCP vositalaridan foydalanishni
  belgilaydi; credential olish yoki yashirin HTTP yo‘li bilan bu chegarani
  chetlab o‘tish bajarilmadi.
- Railway rasmiy Public API hujjatida read-only
  `volumeInstanceBackupList(volumeInstanceId: ...)` querysi mavjud.
  Bu Railwayda imkoniyat borligini tasdiqlaydi, **biz shu queryni bajardik
  yoki bu bazada backup topdik degani emas**.

| So‘ralgan dalil | Holat |
|---|---|
| Eng so‘nggi backup/snapshot sanasi | Aniqlanmadi |
| Backup ID / expiration | Aniqlanmadi |
| Backup aynan shu production volume-instancega tegishliligi | Tasdiqlanmadi |
| Backupdan muvaffaqiyatli PostgreSQL tiklanganligi | Dalil olinmadi |
| #85 va tegishli ma’lumotlar tiklangan bazada tekshirilganligi | Bajarilmagan |

Deploymentning sanasi, volume hajmi, live holati yoki avvalgi sun’iy
test bazasining PASS natijasi bu kataklarni to‘ldirish uchun dalil emas.

### Rasmiy tiklash mexanizmi va izolyatsiya cheklovi

Railwayning quyidagi rasmiy sahifalari ushbu auditda o‘qildi:

1. <https://docs.railway.com/volumes/backups>
   (matn nusxasi: <https://docs.railway.com/volumes/backups.md>)
2. <https://docs.railway.com/integrations/api/manage-volumes>

Hujjatga ko‘ra:
- Volume backuplari tegishli service ichidagi **Backups** oynasida ko‘rinadi.
- Restore yangi volume tayyorlab, mount almashtirishni staged change sifatida
  qo‘yadi; eski volume unmount holatida saqlanadi.
- Yakuniy Deploy xizmatni qayta deploy qiladi.
- **Backup faqat o‘sha project + environment ichida tiklanadi.**

Shuning uchun production backupini alohida test environmentga bevosita
tiklashning xavfsiz yo‘li ushbu hujjatlar bilan tasdiqlanmadi.
Restore tugmasini bosishning o‘zi ham staged infratuzilma o‘zgarishini
boshlaydi; bu read-only tekshiruv emas va bajarilmadi.
`volumeInstanceBackupRestore`, create, lock yoki delete mutationlari ham
chaqirilmadi. “Restore → Deploy”ni productiondan mustaqil sinov deb
ko‘rsatish noto‘g‘ri bo‘ladi.

### Tiklash qobiliyatini tasdiqlash uchun yetishmayotgan dalil

Faqat backup ro‘yxati/screenshot mavjudligi yetarli emas. Kerakli dalillar:

1. Aynan yuqoridagi project/environment/servicega tegishli **volume instance**
   bilan bog‘langan backup ID, yaratilgan vaqt va muddati; eng so‘nggi backupni
   tanlash uchun mavjud ro‘yxatning yetarli qamrovi.
2. Backupning sanasi tuzatishdan oldingi kerakli holatni qamrashi; undan
   keyingi qonuniy operatsiyalar yo‘qolish xavfini baholash.
3. Production volume/mount, trafik, bot va APIga tegmaydigan tiklash nishoni
   hamda rasmiy qo‘llab-quvvatlanadigan mexanizmning aniq tasdig‘i.
   Hozirgi cross-environment cheklovini taxmin bilan chetlab o‘tmaslik.
4. Faqat alohida ruxsatli mashqdan keyin: tiklash muvaffaqiyatli yakunlangani,
   PostgreSQL ochilgani, kerakli schema/hujjat/payment/event yaxlitligi,
   #85ning mijoz/ombor bog‘lanishi va recovery vaqti bo‘yicha tekshiruv protokoli.

Bu dalillar hali olinmagan. Eski backupni butun productionga tiklash
bir hujjatni qaytarishning xavfsiz usuli deb qabul qilinmaydi.

**Xulosa:** backup/tiklash nazorati BLOCKED holatida qoladi. Keyingi
dalil — aynan shu service Backups oynasidagi ID/sana/tegishlilik ma’lumotlari
yoki ruxsatli read-only Public API natijasi; bundan keyin ham tiklash
qobiliyati alohida isbotlanishi kerak. Hozir tekshiruv to‘xtatildi.
Production ma’lumotlariga, #85ga, schema yoki startupga tegilmadi;
deploy, restart, migratsiya, backup yaratish yoki restore bajarilmadi.
Alohida tasdiq kutilmoqda.

## Ruxsat chegarasi

Foydalanuvchi yuklagan topshiriq faqat #85 va unga tegishli dalillarni o‘qish,
production manzilini tekshirish va yozuvdan oldin to‘xtashni ruxsat qiladi.
Bu hujjat yozishga ruxsat emas.

Application, bot yoki initializer import qilinmadi. Standalone PostgreSQL
ulanishi `default_transaction_read_only=on`, timeoutlar bilan ochildi;
asosiy tekshiruv REPEATABLE READ edi. Faqat SELECT bajarildi, yakunda
ROLLBACK va disconnect qilindi. `FOR UPDATE`, DDL yoki DML ishlatilmadi.

## 1. Baza identifikatsiyasi

- Railway loyiha: `sunny-expression`, environment: `production`.
- Postgres service: `8eb62b32-b494-407b-ba61-e5eec482df37`.
- Railway read-only service metadatasidagi TCP proxy:
  `crossover.proxy.rlwy.net:16873` → PostgreSQL 5432.
- Amaldagi `RAILWAY_DATABASE_URL`ning credentialsiz host/port qismi shu
  proxy bilan mos. To‘liq URL, parol yoki token chiqarilmadi.
- SQL database: `railway`; database OID: `16384`.
- Server manzili tekshiruvda `10.160.102.108`, ichki port 5432;
  PostgreSQL `18.6 (Debian 18.6-1.pgdg13+2)`.
- Tranzaksiya `read_only=on`.

Database OID yolg‘iz o‘zi global identifikator emas; project/service/proxy
va hujjatning mijoz/ombor bog‘lanishi bilan birgalikda tekshirildi.

## 2. #85ning amaldagi holati

Asosiy snapshot: **2026-10-19 12:29:19 UTC / 17:29:19 Toshkent**.

| Maydon | Hozirgi qiymat | Taklif, hali bajarilmagan |
|---|---|---|
| Hujjat | 85 | 85 |
| Mijoz | 32 — Top Mart | O‘zgarishsiz |
| Ombor | 9 — C-03 | O‘zgarishsiz |
| Xarid | 1 434 576 UZS | O‘zgarishsiz |
| status | paid | pending |
| payment_type | naqd | nasiya |
| paid_amount | 1 434 576 UZS | 0 UZS |
| debt_amount | 0 UZS | 1 434 576 UZS |

`distribution.topmart_config`dagi customer_id=32 va central_warehouse_id=9
aynan hujjatdagi qiymatlarga mos. Faqat hujjat raqamiga tayanilmadi.

- Hujjat yaratilgan vaqt: 2026-10-17 04:54:03.316979 UTC.
- `sale_items`: 1 satr, UZS summasi 1 434 576; headerga mos.
- `sale_payments WHERE sale_id=85`: **0 yozuv**.
- `sale_events WHERE sale_id=85`: **1 yozuv** — event #87, `created`,
  description `naqd | UZS 1434576.00`.
  Bu cash tasnifi bilan hujjat yaratilganini ko‘rsatadi, haqiqiy pul
  tushganini isbotlamaydi.
- Haqiqiy naqd to‘lov bo‘lmagani haqidagi biznes dalili —
  foydalanuvchining oldingi aniq tasdig‘i. Payment jadvali bo‘shligi yolg‘iz
  o‘zi tashqi bank/kassa tarixining to‘liqligini isbotlamaydi.

### Parallel o‘zgarish nazorati

Mustaqil yangi read-only ulanish bilan qayta tekshiruv:
**2026-10-19 12:30:42 UTC / 17:30:42 Toshkent**.
Mijoz, ombor, summa, valyuta, to‘rtta tuzatish maydoni mos qoldi;
row version `xmin=546014` ikkala tekshiruvda bir xil;
payment soni 0, event soni 1.

Bu ikki nuqta orasida ko‘rinadigan o‘zgarish aniqlanmaganini bildiradi.
**Kelajakda parallel yozuv bo‘lmasligiga kafolat emas.**
Keyingi alohida ruxsatli yozuvdan oldin row lock ostida barcha precondition
va payment/event dalillari yana tekshirilishi kerak. Faol eski payment
writerlarining lock/atomiklik xatti-harakati ham yozuv xavfsizligi sharti;
bu audit writerlar to‘xtatilgan yoki barcha race holatlari yo‘q deb
tasdiqlamaydi.

## 3. Ishlayotgan API va startup xavfi

Railway `keen-energy` API service metadatasi:
- service live, oxirgi deployment `SUCCESS`;
- deployment yaratilgan vaqt 2026-10-19 03:39:35 UTC;
- staged o‘zgarish yo‘q;
- tasdiqlangan domain orqali `GET /api/healthz` → **HTTP 200,
  `{"status":"ok"}`**.

Health javobi DB yozish xavfsizligi yoki backup mavjudligining isboti emas.
Servisning secret qiymatlari olinmadi. Baza proxy identifikatsiyasi alohida
tasdiqlandi; API environment qiymatlarini DB URL bilan bevosita taqqoslash
bajarilmadi.

Repositorydagi startup auditiga va qayta ko‘rilgan manbalarga ko‘ra:
- `app.ts` route importida `ensureSalesSchema` schema yozadi va
  paid/zero-paid eski yozuvlarni to‘ldirishi mumkin;
- customers importi ustun qo‘shishi mumkin;
- `initDb()` schema/data-fix, cost allocation rebuild va boshqa backfilllarni
  bajarishi mumkin;
- oddiy index printer monitor va route-score backfillni boshlaydi.

Bu manba auditi; deployed bundle butunligi yoki barcha deployed kod
repository bilan aynan tengligi bu tekshiruvda tasdiqlanmadi.
**Tuzatish uchun API/botni start/restart qilish yoki import qilish mumkin emas.**
Hech biri bajarilmadi.

## 4. Backup va rollback — yopilmagan xavfsizlik sharti

Railway metadatasida `postgres-volume` mavjudligi tasdiqlandi.
**Volume borligi backup mavjudligi degani emas.**
Ko‘rilgan metadata orqali restore point/backup sanasi, uning successful
holati va undan tiklash sinovi tasdiqlanmadi. Bu “backup yo‘q” degan
xulosa emas — zarur dalil hozircha yo‘q.

Yangi backup yaratilmagan. Hozirgi hisobotdagi qiymatlar to‘liq row export
yoki tiklash mumkinligi tekshirilgan backup o‘rnini bosmaydi.
Replit checkpointi tashqi Railway bazasi uchun backup sifatida olinmaydi.

Yozuvdan oldin talab qilinadigan tayyorgarlik:
1. Aynan shu DB/volume uchun amaldagi backup/restore nuqtasini, vaqtini
   va tiklash yo‘lini tasdiqlash; imkon qadar izolyatsiyalangan tiklash dalili.
2. Alohida ruxsatli amaliyotda #85ning to‘liq original row, itemlari,
   mavjud eventlari va paymentlar yo‘qligi bilan vaqt/versionli snapshotni
   credentialsiz, xavfsiz saqlash; integrity checksum va qamrovni qayd etish.
3. Amaliyotning haqiqiy ijrochisini belgilash; eski `created` hodisasining
   user_id qiymatini avtomatik ravishda tuzatish ijrochisi deb olmaslik.
4. Oldingi shartlar o‘zgargan yoki parallel payment xavfi nazorat qilinmagan
   bo‘lsa, yozmaslik.

Rollback rejasi:
- **COMMITgacha:** har qanday xato/assertionda bir tranzaksiyadagi UPDATE
  va audit INSERT to‘liq ROLLBACK bo‘ladi.
- **COMMITdan keyin:** ko‘r-ko‘rona eski qiymatni qaytarish yo‘q. Keyingi
  qonuniy payment/eventlar va hujjat versiyasi tekshirilgach, alohida
  ruxsat bilan kompensatsion tuzatish va yangi audit hodisasi.
  Oldingi auditni o‘chirish yoki butun DBni qaytarib boshqa operatsiyalarni
  yo‘qotish bu bir hujjatli tuzatishning odatiy rollback yo‘li emas.

**Backup/tiklash dalili tasdiqlanmagani uchun shu yerda yozuvga o‘tish
bloklanadi. Barcha xavfsizlik shartlari bajarildi deb hisoblanmaydi.**

## 5. Kutilayotgan moliyaviy ta’sir

Aynan #85 uchun: xarid o‘zgarishi **0**; paid kamayishi **1 434 576 UZS**;
qarz oshishi **1 434 576 UZS**. Cash tushumi/refund yoki yangi payment yo‘q.

Quyidagilar faqat oldingi auditdagi tegishli 27 hujjatning boshqa qiymatlari
o‘zgarmagan bo‘lsa kutiladi:

| Ko‘rsatkich | Shartli yakuniy natija |
|---|---:|
| Jami xarid | 80 402 176 UZS |
| Paid | 0 UZS |
| Nasiya | 80 402 176 UZS |
| Paid / partial / pending | 0 / 0 / 27 |

**Ushbu topshiriq “faqat #85ni o‘qi” degani uchun qolgan 26 hujjat qayta
o‘qilmadi. Jadval joriy production aggregati deb taqdim etilmaydi.**
Keyingi ruxsatli post-check aynan tasdiqlangan 27 hujjat doirasida bo‘lishi,
yangi yoki boshqa hujjatlar hisobiga bu summalar majburan tenglashtirilmasligi kerak.

## 6. Faqat keyingi alohida tasdiqdan keyingi amaliyot

Xavfsizlik dalillari yopilgach va aniq yakuniy ruxsat olingach:
- BEGIN; #85ni mijoz/ombor bilan tanlash, lock va boshlang‘ich shartlarni qayta tekshirish;
- faqat status/payment_type/paid_amount/debt_amountni yuqoridagi qiymatlarga tuzatish;
- bitta `payment_type_corrected` eventi: original/yangi qiymatlar, naqd
  to‘lov bo‘lmagani sababi, biznes tasdig‘i, haqiqiy ijrochi va tuzatish vaqti;
- eventni pul harakati deb yozmaslik: payment yoki refund yaratmaslik;
- precondition/invariant xatosida ROLLBACK, aks holda COMMIT;
- ruxsatli doirada boshqa hujjatlar o‘zgarmasligi va API xulosasini tekshirish.

**Hozir to‘xtaldi. Productionga yozuv, deploy, restart, migratsiya,
schema/startup yoki application kodi o‘zgarishi bajarilmadi.**
