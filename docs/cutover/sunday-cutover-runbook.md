# Yakshanba cutover: real sanoq bilan to'liq qayta boshlash (#291)

Bu hujjat production uchun **tartib**. Hech bir qadam egasining alohida GO tasdig'isiz
prodda bajarilmaydi. Prodga ulanadigan har bir skript `--production` va
`CUTOVER_GO_REFERENCE=<GO havolasi>` bo'lmasa ishga tushmaydi.

## Natija

- Faqat real sanalgan joylar (hozircha C-18, C-19, C-20) va bo'limlarda qoldiq qoladi.
- Sanalmagan joylar (boshqa konteynerlar, Ayvon, Namangan Markaziy Ombor, shu jumladan manfiy
  qatorlar) nolga tushiriladi. Har qator uchun OUT harakati (`reason=physical_count_reset`) va audit
  yozuvi qoladi. Harakat tarixi o'chirilmaydi.
- Real sanoqda yo'q nomlar: hech qayerda ishlatilmagan bo'lsa katalogdan o'chiriladi, tarixda
  ishlatilgan bo'lsa arxivlanadi (`active=false`).
- Tegilmaydi: sotuv tarixi, Top Mart katalogi, Distribution bot mahsulotlari, DM-001 mashina
  ombori, C-03.
- Migratsiya darvozasidagi 143 ta element har biri o'z **aniq nomli** identifikatoriga yopiladi.
  O'xshash nomlar avtomatik bog'lanmaydi.

## Tartib

| # | Qadam | Buyruq | Kutilgan natija |
|---|---|---|---|
| 1 | Yozishni to'xtatish | `psql -v reference="'GO-…'" -v changed_by="'…'" -f scripts/cutover/sql/maintenance-on.sql` | `system_mode=maintenance` |
| 2 | Backup | `pg_dump -Fc` → `pre-migration.dump`, `pg_restore -l` bilan tekshirish | arxiv o'qiladi |
| 3 | Migratsiya, 1-ishga tushirish | `scripts/cutover/migrate.sh "$DSN" --production …` | **exit 3** — darvozada 143 element |
| 4 | Qayta boshlash, quruq rejim | `python3 scripts/cutover/full_reset.py --dsn "$DSN" --production` | `DRY RUN — ROLLBACK`; hisobotni egasi ko'radi |
| 5 | Qayta boshlash, haqiqiy | o'sha buyruq + `--commit` | `02_full_reset` jurnalga yoziladi |
| 6 | Migratsiya, 2-ishga tushirish | `migrate.sh` qayta | exit 0, `verification.ok=true` |
| 7 | Yangi sanoqlar va bo'lim qoldiqlari | har joy uchun `daily_count.py --file sanoq.json` (avval quruq, keyin `--commit`) | `COMMITTED` |
| 8 | Tekshiruv | `cutover_tools.py acceptance` va `reconcile` | qabul shartlari |
| 9 | Yozishni ochish | `sql/maintenance-off.sql` | ilovalar yozadi |

Eslatmalar:
- 4–5-qadam `--counted` ro'yxatini oladi (standart `C-18,C-19,C-20`). Ro'yxatdagi har bir joyda
  `physical_count_adjustment` sanoq yozuvi bo'lishi shart. Aks holda skript to'xtaydi (exit 2).
- `full_reset.py` darvozadan oldin yoki 04-qadamdan keyin ishlamaydi. Ikkinchi marta ishga
  tushirilsa hech narsa yozmaydi.
- `daily_count.py` 99_complete dan keyin ishlaydi. C-03 va mashina omborini rad etadi. Bo'lim
  uchun `{"line": "Lenta 1", …}` yoziladi.

## Kunlik sanoq fayli

```json
{"location": "C-21", "count_date": "2026-11-29", "source": "attached_assets/IMG_….jpeg",
 "rows": [{"name": "PP Arqon 1Q 12mm Oq", "bags": 131, "kg": "933.05"},
          {"name": "Nuxta Toza Kichik", "pieces": 500, "bags": 5, "kg": "12.5"},
          {"name": "Passport Tola ip", "bags": 13, "kg": "648.50", "type": "raw"}]}
```

- Aynan bir xil nom bo'lsa, mavjud ID va SKU ishlatiladi. Arxivdagi mahsulot qayta faollashadi.
- Yangi nomga yangi ID va `SN-xxxxx` SKU beriladi.
- O'xshash nom topilsa (masalan `Arqon 12 mm` va `Arqon 12mm`) yozilmaydi (exit 3). Egasi bir xil
  mahsulot ekanini aytsa, katalogdagi aniq nom yoziladi. Boshqa mahsulot ekanini aytsa,
  `--allow-similar` bilan qayta yuboriladi.
- Birlik farqi (kg mahsulot dona bilan kelgan yoki teskarisi) rad etiladi (exit 4).
- Bir xil fayl qayta yuborilsa hech narsa yozilmaydi. O'sha kun uchun boshqa ma'lumot
  yuborilsa rad etiladi (exit 5). Qayta sanoq uchun `--revision 2` ishlatiladi.

## Rollback

- 5-qadamdan oldin: hech narsa yozilmagan. Faqat `maintenance-off.sql` ishlatiladi.
- 5-qadamdan keyin, 9-qadamdan oldin: `scripts/cutover/rollback.sh` 2-qadamdagi
  `pre-migration.dump` dan yangi bazani tayyorlaydi, tekshiradi va almashtiradi. Tiklangan baza
  maintenance holatida ochiladi. Repetitsiyada bu yo'l tekshirildi (`rollback_*` PASS).
- 9-qadamdan keyin rollback yangi kiritilgan yozuvlarni yo'qotadi. Faqat egasining qarori bilan.

## Repetitsiya natijasi (prod nusxasi, 2026-11-28, lokal klon)

- Darvoza → qayta boshlash → migratsiya: PASS. Qayta ishga tushirish: no-op.
- Sotuv, partiya va ish haqi hisobotlari o'zgarmadi.
- 169 qator nolga tushirildi (19 joy, Namangan 46 ta manfiy qator bilan).
  37 mahsulot arxivlandi, 20 xomashyo arxivlandi.
- Qabul sharti 1 hali **FAIL**: tarixdagi 2 juft nom faqat katta-kichik harf bilan farq qiladi
  (`PP 2 X 1500 / Qizil` va `PP 2 x 1500 / Qizil`, `Qop ip 100 talik` va `Qop Ip 100 talik`).
  Qoida bo'yicha ular avtomatik birlashtirilmaydi. Ularni dublikat nomlarni birlashtirish
  vazifasi (#293) hal qiladi.
- Qabul shartlari 2 va 7 ilova replay dalilini kutmoqda (PENDING).
