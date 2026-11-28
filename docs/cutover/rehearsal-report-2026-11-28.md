# Cutover repetitsiyasi — yakuniy hisobot (2026-11-28)

**Manba:** production bazaning 2026-11-28 dagi read-only dump'i (`pg_dump`, 2.98 MB, 229 s).
**Klon:** lokal PG18 klaster. Production bazaga hech qanday yozuv yoki ALTER bajarilmagan.
**Buyruq:** `bash scripts/cutover/rehearse.sh backups/cutover-rehearsal/prod-20261128.dump`. Oxirgi run: `20261128-041737`. Natija: **FAIL 0, verdikt `FAQAT INFRATUZILMA` (exit 2)** — yozishni to'xtatish, backup, smoke va rollback ishlaydi, lekin migratsiya hali yo'q va 7 ta tekshiruv baholanmagan. Bu holatda GO so'rash mumkin emas; GO uchun verdikt `CUTOVER-READY` (exit 0) bo'lishi kerak.

Runbook: `docs/cutover-runbook.md`. Reconciliation: `docs/cutover/reconciliation-rehearsal.md`.

## 1. Bajarilgan ishlar
1. **Yozishni to'xtatish rejimi** — bot, API, dashboard va bazada:
   - `scripts/cutover/sql/maintenance-on.sql` va `maintenance-off.sql`. Ikkalasi idempotent. Init-kod hech narsa yaratmaydi.
   - API: yozuvchi so'rovlar `503 SYSTEM_MAINTENANCE` qaytaradi. Kirish va chiqish ochiq qoladi. Qo'shilgan endpoint: `GET /api/system/mode`, OpenAPI va codegen yangilangan.
   - Dashboard: «Tizim yangilanmoqda» sariq banneri; rejim har 15 s da tekshiriladi.
   - Ombor boti va agent boti har qanday xabar yoki tugmaga «🛠 Tizim yangilanmoqda» deb javob beradi.
   - Baza: 82 jadvalga statement-level guard trigger qo'yiladi. U eski nusxalar va qo'lda yozilgan SQL'ni ham bloklaydi.
   - Init istisnosi: yangi relizlar maintenance paytida ishga tushishi kerak. API va ikkala bot init sessiyasi `topmart.cutover_writer` belgisi bilan guard'dan o'tadi. Belgi faqat shu ulanishda turadi.
2. **Repetitsiya vositalari**:
   - `rehearse.sh`: klon, yozishni to'xtatish, backup va restore, migratsiya slotini ikki marta ishga tushirish, reconciliation, smoke, yozishni ochish, rollback. Har bir qadam vaqti o'lchanadi.
   - `cutover_tools.py`: fingerprint (har jadval uchun qator soni + md5, hamda 5 ta tarixiy hisobot), reconciliation, 8.5 qabul shartlari. Bu vosita faqat lokal klonga ulanadi.
3. **Reconciliation hisoboti**:
   - joy × mahsulot kesimida eski va yangi qoldiq;
   - konteyner qoldig'i va xomashyo ustuni farqi;
   - qo'lda tekshirish ro'yxati;
   - katalogda yo'q nomlar.
4. **Rollback nishonlari**: Railway'dagi 4 ta xizmatning hozirgi deployment ID, branch va commit'i runbookka yozildi.
5. **Runbook**: cutover kuni bajariladigan aniq buyruqlar, kutilgan yozuvsiz vaqt (35–50 daqiqa) va rollback qadamlari.

## 2. Bajarilmagan ishlar
- **Migratsiyaning o'zi.** Uni #282 (yagona katalog) va #283 (yagona ledger) yaratadi. Ikkalasi hali boshlanmagan.
  - `rehearse.sh` da `scripts/cutover/migrate.sh` uchun joy tayyor. Skript qo'shilganda ikki marta ishga tushiriladi va fingerprint taqqoslanadi.
  - Shu sababli «migratsiya ikkinchi marta ko'chmaydi» tekshiruvi hozir **SKIPPED**.
- **8.5 qabul shartlarining 4 tasi** yangi sxemasiz tekshirib bo'lmaydi: 1, 2, 4, 7 (3-bo'limga qarang).
- **Prodda restore vaqti** o'lchanmagan. Lokalda restore 10.9 s davom etdi. Masofaviy restore sekinroq bo'ladi (memory: per-object round-trip).
- **Production cutover** qilinmagan. Egasining GO tasdig'i kutilmoqda.

## 3. Test natijalari
### Repetitsiya tekshiruvlari (oxirgi run, barchasi PASS yoki SKIPPED)
| Tekshiruv | Natija |
|---|---|
| Maintenance paytida ilova yozuvi bloklanadi (public va distribution) | PASS — 82 jadval |
| Migratsiya sessiyasi (`cutover_writer`) yoza oladi | PASS |
| Maintenance-on hech bir ma'lumotni o'zgartirmaydi | PASS |
| Backup → restore bir xil (82 jadval, qator soni + md5) | PASS |
| Migratsiya ikki marta ishga tushirilganda no-op | SKIPPED (skript yo'q) |
| API maintenance paytida ishga tushadi (init guard'dan o'tadi) | PASS, 1.3 s |
| `GET /api/system/mode` = maintenance; kirish ishlaydi; `POST /customers` → 503 | PASS |
| API va SQL bir xil: xomashyo 24 = 24, mahsulot 190 = 190, konteyner/ayvon 30 joy va 229 565.61 kg | PASS |
| Ombor boti va agent boti `init_db` maintenance paytida o'tadi | PASS |
| Init'dan keyin oddiy sessiya hali ham bloklangan (istisno sizib chiqmaydi) | PASS |
| Ikkala bot rejimni o'qiydi | PASS |
| Maintenance-off'dan keyin yozuv ochiladi, trigger qolmaydi | PASS |
| Rollback (`rollback.sh`, prod bilan bir xil protsedura): joriy baza avval yozishdan yopiladi | PASS |
| Backup bo'sh yangi bazaga `--exit-on-error --single-transaction` bilan tiklanadi, swapdan oldin backup bilan bir xil | PASS |
| Swap ulanib turgan eski sessiyani uzadi | PASS |
| Rollbackdan keyin: baza backup bilan bir xil, migratsiya yaratgan obyekt yo'q, yozuv to'sig'i saqlangan | PASS |
| Rollbackdan keyin maintenance-off yozuvni ochadi | PASS |
| Qabul shartlari 1, 2, 4 | PENDING |
| Qabul sharti 3 (migratsiyadan oldingi holat) | BASELINE |
| Qabul sharti 7 / migratsiya ikki marta | SKIPPED |

### Qadam vaqtlari (lokal klon)
| Qadam | s |
|---|---:|
| Prod dump'ni klonga tiklash | 10.6 |
| Maintenance-on | 0.09 |
| Backup | 1.3 |
| Restore tekshiruvi | 10.5 |
| Reconciliation | 0.4 |
| API build / boot | 4.6 / 1.3 |
| Maintenance-off | 0.08 |
| Rollback: tayyorlash (bo'sh bazaga restore + tekshiruv) / swap | 6.8 / 0.3 |
| Prod'dan read-only dump (masofaviy) | 229 |

### 8.5 qabul shartlari (hozirgi bazada)
| # | Shart | Holat |
|---|---|---|
| 1 | Bir mahsulot = bitta product_id | PENDING — `product_id` ustuni yo'q. Katalog ichida dublikat yo'q (0) |
| 2 | Bir operatsiya = bitta harakat | PENDING — idempotency kaliti #283 da |
| 3 | Umumiy = Σ konteynerlar | **Hozir bajarilmaydi** — 24 xomashyodan 9 tasida `raw_materials.current_stock` ≠ konteyner kg (pastda) |
| 4 | Eski mexanizmlardan yozuv yo'q | PENDING — doimiy taqiq trigger'i #283 da |
| 5 | Bot, API, dashboard bir xil | PASS (smoke) — joriy o'qish yo'llari bo'yicha |
| 6 | Tarixiy hisobotlar saqlanadi | PASS — 5 ta hisobot oldin va keyin bir xil |
| 7 | Takroriy so'rov ikki marta yozmaydi | PENDING — migratsiya skripti va #283 |

### Unit va regression testlar
- Yangi `system-mode-guard.test.ts` testi 6/6 o'tdi.
- API test to'plami: distribution-bot F8 testlari tuzatildi. Avtomatik to'ldirish so'rovlari 2026-11-24 da ataylab o'chirilgan edi (`replenishment_policy`), testlar esa eski xulqni kutardi. Endi eski yordamchilar yoqilgan holatda tekshiriladi, ishlab chiqarishdagi o'chirilgan standart holat uchun alohida test qo'shildi.
- Dashboard va API typecheck toza.

## 4. Reconciliation — egasi ko'rishi kerak bo'lgan asosiy topilmalar
- **Qoldiq o'zgarmaydi:** 359 ta joy × mahsulot qatori; jami 223 118.6 kg va 305 441 dona/qop; farq 0.
- **Ikki manba farqi (9 xomashyo):**

  | Xomashyo | Eski ustun | Konteyner | Farq |
  |---|---:|---:|---:|
  | 0.5 mm Babin Qora | 2 334.3 | 3 238.0 | −903.7 |
  | 0.5 mm Babin Sariq | −345.7 | 1 065.5 | −1 411.2 |
  | Polipropilen CF 1000D Oq | 7 200 | 6 030 | +1 170 |
  | Polipropilen CF 1000D Qizil | 3 720 | 3 330 | +390 |
  | Qop ip 800 gramm | 2 140 | 1 890 | +250 |
  | Polipropilen CF 1500D Qizil | 3 540 | 3 300 | +240 |
  | Polipropilen CF 1000D Ko'k | 3 840 | 3 630 | +210 |
  | Polipropilen CF 1500D Ko'k | 2 970 | 2 790 | +180 |
  | Polipropilen CF 1500D Sariq | 2 880 | 2 730 | +150 |

  Rejaga ko'ra ochilish qoldig'i konteyner sanog'idan olinadi, eski ustun ko'chirilmaydi. Bu egasiga berilgan 1-savol.
- **Qo'lda tekshirish (1 ta):** «Qop ip 800 gramm» — xomashyo kg da yuritiladi, mahsulot #90 esa dona da. Avtomatik birlashtirilmaydi.
- **Katalogda umuman yo'q xomashyolar (11 ta):** «FDY Polyester (Raw)» va 10 ta «Polipropilen CF …». Ular yangi mahsulot sifatida ochiladi.
- **Asosiy to'siq:** ledgerda 153 ta nom (3 510 qator) mahsulot katalogida yo'q.
  - Faqat `inventory` jadvalining o'zida 43 ta shunday nom bor, ulardan 32 tasi xomashyo ham emas. Masalan: «Sholcha Oq», «Shlanka FDY / Qora», «Qop ip - 80 talik», «Ikki Qavat Arqon / 4 kg».
  - Bular asosan fizik sanoqdan kelgan nomlar.
  - §8.3-4 ga ko'ra `product_id` to'ldirilmagan qator qolsa migratsiya to'xtaydi. Shuning uchun bu ro'yxatni #282 boshlanishida egasi bilan hal qilish kerak.

## 5. Xavflar
1. **Prodda restore vaqti noma'lum.** Rollback 15–30 daqiqa deb taxmin qilingan, lekin o'lchanmagan. GO dan oldin uni throwaway bazaga restore qilib o'lchash taklif qilinadi; buning uchun egasining ruxsati kerak.
2. **Prod dump 229 s davom etdi**, tool chegarasi 300 s. Cutover kuni dump workflow orqali yoki `-Fd -j4` bilan olinadi.
3. **Prod bazaga yozadigan 5 ta nusxa bor:**
   - Railway: `web`, `topmart-factory-bot`, `keen-energy`;
   - Replit: publish qilingan ilova va dev workflow'lar.

   Bazadagi guard hammasini bloklaydi. Lekin yangi relizlar bir vaqtda chiqarilishi va dev workflow'lar to'xtatilishi kerak.
4. **Init istisnosi:** maintenance paytida eski nusxa qayta ishga tushsa, uning init'i ham yoza oladi (idempotent DDL/seed). Migratsiya bilan ziddiyat chiqmasligi uchun runbookda eski nusxalarni migratsiya vaqtida qayta ishga tushirmaslik yozilgan.
5. **Prodda ~90 ta qoldiq test sxemasi** (`topmart_*_test_*`) bor. Ular cutoverga ta'sir qilmaydi (guard faqat public va distribution sxemalarida), lekin backup hajmini oshiradi.
6. **Migratsiya vaqti noma'lum.** Yozuvsiz vaqt bahosi (35–50 daqiqa) migratsiya bir necha daqiqa davom etadi degan farazga asoslangan.

## 6. Egasidan kerak
- 3 ta ochiq savolga javob:
  1. Ochilish qoldig'i konteyner sanog'idan olinsinmi?
  2. Yozuvsiz vaqt uchun qaysi kun va soat qulay?
  3. Ishlatilmay qolgan xomashyo bo'limda qolsinmi?
- 153 ta katalogda yo'q nom bo'yicha qaror (#282 doirasida).
- Production cutover uchun **GO** — faqat #282 va #283 tugagach va repetitsiya migratsiya bilan FAIL 0 berganidan keyin.
