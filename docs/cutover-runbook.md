# Yagona tizimga cutover — runbook

Asos: `docs/production-issue-flow-plan-2026-11-27.md` §8.3–8.5.
Repetitsiya hisoboti: `docs/cutover/rehearsal-report-2026-11-28.md`.

> **Bu runbook faqat egasi alohida GO bergandan keyin bajariladi.**
> GO dan oldin prod bazaga hech qanday yozuv yoki ALTER yo'q.
> Quyidagi shartlar bajarilmaguncha GO so'ralmaydi:
> - #282 va #283 yakunlangan;
> - `scripts/cutover/migrate.sh` mavjud;
> - `rehearse.sh` yangi dump ustida **exit 0 / `CUTOVER-READY`** bilan tugagan. Exit 2 (`FAQAT INFRATUZILMA`) — migratsiya yoki qabul shartlari baholanmagan — GO uchun asos emas; exit 1 — NO-GO;
> - 8.5 qabul shartlari PENDING emas.

## 0. Rollar va aloqa
| Rol | Kim | Vazifa |
|---|---|---|
| Egasi | thisismurodov | GO / NO-GO, reconciliation hisobotini tasdiqlash |
| Operator | agent yoki dasturchi | buyruqlarni bajaradi, vaqtni yozadi |
| Ombor / agentlar | omborchi, DM-001 haydovchisi | oldindan ogohlantiriladi; yozuvsiz vaqtda bot «Tizim yangilanmoqda» deydi |

## 1. Rollback nishonlari (2026-11-28 holati, cutover kuni yangilanadi)
Railway'da hozir ishlayotgan relizlar (read-only so'rov bilan olingan):

| Xizmat (Railway) | Branch | Commit | Deployment ID |
|---|---|---|---|
| `topmart-factory-bot` (ombor boti) | `release/c03-confirmed-count-weights-20261124` | `cad53b51…` | `8bf860dd-d184-47a6-8ed5-28255917e814` |
| `keen-energy` | `main` | `a3f4b215…` | `75d83a49-b200-4a87-aede-6a8d1119d9ae` |
| `web` (API + dashboard) | `release/vehicle-count-sale-20261123` | `fe4baf0a…` | `fbddf762-a1af-4634-9974-50c217312088` |
| `worker` (practical-harmony) | `main` | `08982766…` | `f4e326bb-6409-4616-9f9f-a3c645db30b3` |

Railway deployment ID git SHA bilan bir xil emas. Rollback uchun **deployment ID** bo'yicha «Rollback» ishlatiladi (`canRollback=true`).
Cutover kuni 1-qadamda bu jadval qayta olinadi.

## 2. Tayyorgarlik (T−1 kun, yozuv yo'q)
1. Yangi read-only dump olinadi. 2026-11-28 da bu **229 s** davom etdi va tool chegarasiga yaqin keldi, shuning uchun dump workflow ichida olinadi:
   ```bash
   source scripts/cutover/lib.sh
   pg_dump "$RAILWAY_DATABASE_URL" -Fc -f backups/cutover-rehearsal/prod-$(date +%Y%m%d).dump
   ```
2. `bash scripts/cutover/rehearse.sh backups/cutover-rehearsal/prod-YYYYMMDD.dump`. Natija **exit 0, `NATIJA: CUTOVER-READY`** bo'lishi shart (`.local/state/cutover/<run>/verdict`).
3. Reconciliation hisobotidagi qo'lda tekshirish ro'yxati va «katalogda yo'q nomlar» egasi tomonidan hal qilingan bo'lishi kerak (§8.3-3, §8.3-4).
4. Yangi relizlar uchun 3 ta branch/commit tayyorlanadi:
   - ombor boti uchun release branch;
   - API + dashboard;
   - agent boti.

   Deploy hali qilinmaydi.
5. Ombor va agentlarga yozuvsiz vaqt e'lon qilinadi.
6. **Tavsiya etilgan oldingi qadam (alohida GO bilan):** maintenance'ni tushunadigan relizlarni (shu ishdagi API, dashboard, ikkala bot kodi) cutover'dan 1–2 kun oldin deploy qilish. `system_mode` jadvali yo'q paytda ular oddiy rejimda ishlaydi, shuning uchun bu deploy xulq-atvorni o'zgartirmaydi. Shunda 3.2 dan keyin foydalanuvchilar tushunarli «Tizim yangilanmoqda» xabarini ko'radi. Bu qadam qilinmasa, eski relizlar yozishga urinishda umumiy xato ko'rsatadi (yozuv baribir baza darajasida bloklanadi).

## 3. Cutover kuni

Kutilayotgan yozuvsiz vaqt: **35–50 daqiqa**. Yo'nalish: 3.2 dan 3.8 gacha.

| # | Qadam | Buyruq | Kutilgan vaqt | Repetitsiyada |
|---|---|---|---|---|
| 3.1 | Rollback nishonlarini yozib olish | Railway `listDeployments` (read-only) + asosiy jadvallar qator soni (`products`, `inventory`, `stock_movements`, `sales`, `distribution.savdolar`) | 2 daq | — |
| 3.2 | **Yozishni to'xtatish** | `psql "$DB" -v ON_ERROR_STOP=1 -v reference="'cutover-YYYYMMDD'" -v changed_by="'ism'" -f scripts/cutover/sql/maintenance-on.sql` | < 1 daq | 0.09 s, 82 jadval |
| 3.3 | Tekshiruv: yozuv bloklangan (**baza darajasida** — eski relizlar ham shu yerda tekshiriladi) | `psql "$DB" -c "UPDATE public.products SET name=name WHERE id=-1"` → `SYSTEM_MAINTENANCE` (TM503) xatosi; `SELECT count(*) FROM pg_trigger WHERE tgname='zz_system_mode_guard'` → 82. `GET /api/system/mode` va botlarning «Tizim yangilanmoqda» javobi faqat 2-bo'lim 6-qadam bajarilgan bo'lsa kutiladi | 2 daq | PASS |
| 3.4 | Oxirgi backup | `pg_dump "$DB" -Fc -f backups/cutover/final-YYYYMMDD.dump` (workflow orqali) va `pg_restore --list` bilan tekshiriladi | ~4–5 daq | lokal 1.3 s, prodda 229 s |
| 3.5 | Migratsiya | `scripts/cutover/migrate.sh "$DB"` (#282/#283 yaratadi; `PGOPTIONS='-c topmart.cutover_writer=on'` bilan) | noma'lum (repetitsiyada o'lchanadi) | SKIPPED |
| 3.6 | Migratsiyani qayta ishga tushirish (no-op tekshiruvi) | `scripts/cutover/migrate.sh "$DB"` — hech narsa o'zgarmasligi kerak | — | SKIPPED |
| 3.7 | Reconciliation | `python3 scripts/cutover/cutover_tools.py reconcile …`. Egasi hisobotni ko'radi. **NO-GO bo'lsa → 4-bo'lim** | 10–15 daq | 0.4 s |
| 3.8 | 3 ta relizni **bir vaqtda** deploy qilish | ombor boti release branch, API+dashboard, agent boti. Yangi relizlar maintenance paytida ishga tushadi: init guard'dan o'tadi | 5–10 daq | API boot 1.3 s; ikkala bot init PASS |
| 3.9 | Smoke | `GET /api/system/mode`; dashboard Ombor sahifasidagi jami kg = SQL; har bir bot `/start` buyrug'iga «Tizim yangilanmoqda» deb javob beradi; 8.5 qabul tekshiruvlari | 5–10 daq | PASS |
| 3.10 | **Yozishni ochish** | `psql "$DB" … -f scripts/cutover/sql/maintenance-off.sql` | < 1 daq | 0.08 s |
| 3.11 | Birinchi real amal | omborchi bitta kirim kiritadi; harakat soni va qoldiq tekshiriladi | 5 daq | — |

Muhim:
- **Replit'dagi dev workflow'lar** (API Server, bot workflow'lari) prod bazaga ulanadi. Ular 3.2 dan oldin to'xtatiladi va 3.10 dan keyin qayta yoqiladi. Aks holda eski kod init yoki yozuv bilan aralashadi.
- **Replit'dagi publish qilingan ilova** ham prod bazaga yozadi (2026-11-28 loglarida `POST /api/sales` bor). Shuning uchun u Railway `web` bilan bir vaqtda 3.8 qadamida qayta publish qilinadi, rollbackda esa Replit checkpoint/oldingi publish holatiga qaytariladi. Maintenance paytida bu ilova ham bazadagi guard sabab yozolmaydi.
- Eski bot nusxalari maintenance paytida ishlashda davom etadi va foydalanuvchiga «Tizim yangilanmoqda» deb javob beradi. Ular baribir yozolmaydi, chunki bazadagi guard trigger yozuvni rad etadi.
- Maintenance davrida kirish (`admin_sessions`) ochiq qoladi. Dashboard'da ma'lumotlarni ko'rish mumkin, saqlash tugmalari esa 503 va sariq banner ko'rsatadi.

## 4. Rollback (3.5–3.11 orasida muammo chiqsa)
Rollback repetitsiyada **aynan shu skript** bilan sinalgan: `scripts/cutover/rollback.sh` (prepare 6.8 s, swap 0.3 s lokal klonda).
Joyida `pg_restore --clean` ishlatilmaydi: u migratsiya yaratgan yangi obyektlarni qoldiradi va restore paytida yozuv to'sig'ini (trigger'larni) olib tashlaydi.

1. **Barcha yozuvchilarni to'xtatish:**
   - Railway: `web`, `topmart-factory-bot`, `keen-energy` xizmatlarining joriy deploymentini to'xtatish.
   - Replit: dev workflow'lar va publish qilingan ilova.

   Baza darajasidagi to'siq baribir ishlaydi, lekin swap ulanishlarni uzadi, va qayta ulangan eski kod migratsiyadan keyingi sxemaga mos kelmasligi mumkin.
2. Agar 3.10 bajarilgan bo'lsa, 3.10 dan keyingi yangi yozuvlar `created_at` bo'yicha eksport qilinadi (`stock_movements`, `sales`, `batches`, `distribution.*`), keyin qo'lda qayta kiritiladi.
3. **Tayyorlash** (joriy baza ishlab turibdi, lekin yozishdan yopiladi):
   ```bash
   STAMP=$(date +%Y%m%d%H%M%S) bash scripts/cutover/rollback.sh prepare "$SERVER" railway backups/cutover/final-YYYYMMDD.dump
   # → railway_rollback_<STAMP>
   ```
   Skript quyidagilarni bajaradi:
   - joriy bazada `maintenance-on` (idempotent);
   - **bo'sh yangi bazaga** `pg_restore --exit-on-error --single-transaction` — birinchi xatoda hech narsa qolmaydi;
   - tiklangan bazada `system_mode=maintenance` va guard trigger borligini tekshirish. Backup 3.2 dan keyin olingani uchun ular backup ichida bor.
4. **Tekshirish (swapdan oldin):** nomzod bazada asosiy jadvallar qator soni 3.4 dagi `pg_restore --list` va 3.1 dagi qiymatlar bilan solishtiriladi (`SELECT count(*)` — `products`, `inventory`, `stock_movements`, `sales`, `distribution.savdolar`).
5. **Swap:**
   ```bash
   STAMP=<o'sha STAMP> bash scripts/cutover/rollback.sh swap "$SERVER" railway railway_rollback_<STAMP>
   ```
   Skript eski bazaga yangi ulanishlarni yopadi, qolganlarini uzadi, `railway → railway_failed_<STAMP>` va `railway_rollback_<STAMP> → railway` qilib nomlarini almashtiradi. Ulanish satrlari o'zgarmaydi. Muvaffaqiyatsiz baza tahlil uchun qoladi.
6. Railway'da 3 ta xizmat 1-bo'limdagi deployment ID larga **Rollback** qilinadi. Ombor boti release branch'da qoladi, main'ga ulanmaydi. Replit publish oldingi holatiga qaytariladi.
7. 3.3 dagi baza darajasidagi tekshiruv (yozuv hali bloklangan), so'ng `maintenance-off.sql`, so'ng 3.9 smoke eski relizda.
8. Kutilgan rollback vaqti: 15–30 daqiqa. Prodda restore vaqti va `CREATE/ALTER DATABASE` huquqi hali throwaway bazada tekshirilmagan (#285).

## 5. Vositalar
| Fayl | Vazifasi |
|---|---|
| `scripts/cutover/sql/maintenance-on.sql` / `maintenance-off.sql` | yozishni to'xtatish va qayta ochish (idempotent) |
| `scripts/cutover/rehearse.sh` | prod dump'dan lokal PG18 klonda to'liq repetitsiya, har qadam vaqti bilan; exit 0 CUTOVER-READY / 1 NO-GO / 2 FAQAT INFRATUZILMA |
| `scripts/cutover/rollback.sh` | rollback: bo'sh bazaga tiklash + tekshirish + nom almashtirish (repetitsiya va prod bir xil) |
| `scripts/cutover/cutover_tools.py` | fingerprint, reconciliation, qabul shartlari; faqat lokal klonga ulanadi |
| `.local/state/cutover/<run>/` | repetitsiya natijalari (JSON, vaqtlar, loglar) |
| `docs/cutover/reconciliation-rehearsal.md` | egasi uchun reconciliation hisoboti |

Yozishni to'xtatish rejimi qanday ishlaydi:
- `public.system_mode` jadvali faqat `maintenance-on.sql` bilan yaratiladi. Init-kod uni yaratmaydi; jadval bo'lmasa rejim `active` hisoblanadi.
- API: barcha yozuvchi so'rovlar `503 {code: "SYSTEM_MAINTENANCE"}` qaytaradi. `/auth/login` va `/auth/logout` bundan mustasno.
- Dashboard: sariq banner ko'rsatiladi.
- Ombor va agent botlari: har qanday xabar yoki tugmaga «🛠 Tizim yangilanmoqda» deb javob beradi.
- Baza: har bir jadvalda statement-level trigger bor, xato kodi `TM503`. Bu ikkinchi himoya qatlami bo'lib, eski nusxalar va qo'lda yozilgan SQL ham bloklanadi.
- Faqat `SET topmart.cutover_writer = 'on'` qilingan sessiya (migratsiya va init) yoza oladi.
