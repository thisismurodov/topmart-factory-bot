# Top Mart #85 — production yozuvidan oldingi read-only tekshiruv

Sana: 2026-10-19.
**Holat: hujjat mos; yozuv bajarilmadi. Backup/tiklash tayyorligi
tasdiqlanmagani sababli production tuzatishiga o‘tish bloklangan.**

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
