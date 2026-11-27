# Ishlab chiqarishga chiqim jarayoni — texnik reja va test ssenariylari

Sana: 2026-11-27 · Holat: **TAKLIF** (production DB va ishlayotgan botga hech qanday o‘zgarish qilinmagan)
Manba talablar:
- `attached_assets/Pasted-PRODUCT-TYPE-FLEXIBLE-PRODUCT-ROLES-ERP-UPDATE-…txt` (mahsulot turi va ruxsatlar)
- `attached_assets/Pasted-ERP-PRODUCTION-ISSUE-FLOW-UPDATED-REQUIREMENTS-…txt` (chiqim jarayoni)

Ikkala hujjat bir-biriga bog‘liq: chiqim jarayoni mahsulot turi va ruxsat belgilariga tayanadi, shuning uchun reja bitta.

---

## 1. Hozirgi holat (read-only tahlil, 2026-11-27)

| Soha | Hozir qanday | Talabga to‘siq |
|---|---|---|
| Katalog | Ikki jadval: `products` (190) va `raw_materials` (24). 13 nom ikkalasida ham bor | «Bir mahsulot — bitta qoldiq» buziladi |
| Mahsulot turi | Mahsulotda yo‘q; har bir ombor qatorida `inventory.product_type` (finished/raw/pre-finished) | Tur profildan o‘qilmaydi |
| Ruxsatlar | `products.in_sales` (127), `products.in_production` (100). `in_production` = **ishlovchi partiya ro‘yxatida chiqadi (natija)**, xomashyo sifatida sarflanish emas | `can_be_used_in_production` boshqa ma’no — yangi belgi kerak |
| BOM | `product_materials`: 7 qator, 7 mahsulot, 5 xomashyo; nom orqali; komponent faqat `raw_materials` dan | Xomashyo→mahsulot ro‘yxatini chiqarishga ma’lumot deyarli yo‘q |
| Sarf | Partiya ochilganda bot BOM bo‘yicha faqat `raw_materials.current_stock` ni kamaytiradi; konteyner qoldig‘i kamaymaydi. 90 kunda 201 partiyadan 167 tasida BOM yo‘q | Ikki qoldiq ajralib ketadi (masalan 0.5 mm Babin Sariq −345,70 kg) |
| Bot chiqimi | Ombor → mahsulot → miqdor → OUT (maqsadsiz, bo‘limsiz) | Maqsad, bo‘lim, buyurtma yo‘q |
| Bo‘lim ledgeri | `wip_movements` jadvali bor (line_id, product, raw_material, *_item_id), prodda 0 qator; dashboard «Material Flow» RECEIVE/PRODUCE ishlatadi | Ishlatsa bo‘ladi — qayta yaratish shart emas |
| Bo‘limlar | `production_lines` 5 ta; `production_line_workers`: Arqon Bo‘lim 3 — 11, Qop Ip — 2, qolgan 3 tasida 0 xodim | Xodimlar avtomatik chiqishi uchun biriktirish to‘ldirilishi kerak |
| Ishlab chiqaruvchi bo‘lim | `products.line_id` — 190 dan 23 tasida to‘ldirilgan | Qolganlarida bo‘lim aniqlanmaydi |
| ID | `item_id` ustunlari 10 jadvalda bor, lekin asosan bo‘sh; identifikatsiya nom orqali | «Faqat ID orqali» talabi |
| Joylar | 27 konteyner, 3 ayvon, 6 general, 1 mashina | Qoldiq tekshiruvi hammasini qamrashi kerak |

Muhim muhit cheklovi: dev workflowlar ham prod Railway bazasiga ulanadi va ishga tushganda init-kod orqali `ALTER` bajaradi. Demak init-kodni o‘zgartirishning o‘zi prodga yozish hisoblanadi — kod faqat tasdiqlangan GO oynasida birlashtiriladi, testlar vaqtinchalik alohida bazada.

---

## 2. Maqsadli model

### 2.1 Mahsulot profili (`products`, additive migration)
- `product_kind` — `RAW_MATERIAL | SEMI_FINISHED | FINISHED_GOOD` (CHECK, NOT NULL, boshlang‘ich qiymat migratsiyada hisoblanadi).
- `can_be_sold` — boshlang‘ich = `in_sales`.
- `can_be_used_in_production` — **yangi**, xomashyo sifatida sarflanadi (boshlang‘ich = BOMda komponent bo‘lsa yoki `raw_materials`da bo‘lsa).
- `can_be_used_as_semi_finished` — yangi.
- `in_production` o‘z ma’nosida qoladi (partiyada ishlab chiqariladi) — payroll buzilmasligi uchun.
- Chiqim maqsadi = tur matritsasi ∩ ruxsat belgilari:
  - Production: tur ∈ {RAW, SEMI} **va** `can_be_used_in_production`
  - Sale: `can_be_sold`
  - Transfer: hamma tur
- Har bir profil o‘zgarishi `audit_logs` ga.

### 2.2 Yagona katalog (bitta qoldiq)
- `raw_materials` dagi 24 nom `products` ga bog‘lanadi: 13 dubl — mavjud products qatoriga, 11 tasi — yangi products qatori (tur RAW). `raw_materials` o‘chirilmaydi: `product_id` bilan bog‘lanib, mos-kelish (compat) qatlami sifatida qoladi, toki barcha o‘quvchilar (dashboard, hisobotlar, bot) yangisiga o‘tmaguncha.
- Qoldiq qoidasi: **umumiy qoldiq = Σ joylar (konteyner/ayvon/general) + Σ bo‘lim (WIP) qoldig‘i**. Chiqim konteynerni kamaytiradi va bo‘limni oshiradi; korxona umumiy qoldig‘i faqat haqiqiy sarf (partiya), sotuv yoki brak bilan kamayadi. (Hujjatdagi «umumiy qoldiq kamayadi» ni «omborlardagi qoldiq kamayadi» deb tushundim — 7-bo‘limdagi savol №1.)

### 2.3 Retsept (BOM) — ID orqali
- Yangi `product_recipes(id, product_id, component_product_id, qty_per_unit, unit, norm_note, active, created_at, created_by)`; UNIQUE(product_id, component_product_id).
- Mavjud 7 qator ko‘chiriladi; 3 ta o‘z-o‘zini sarflovchi qator (0.5/0.6 mm Babin Sariq, 1-5 metr Sholcha Sariq) ko‘chirilmaydi — yagona katalogda keraksiz.
- «Xomashyoga profil orqali bog‘langan mahsulotlar» = shu xomashyo komponent bo‘lgan faol retseptlar.

### 2.4 Ishlab chiqarish topshirig‘i
`production_orders`:
`id, output_product_id, line_id, source_warehouse_id, status (DRAFT|CANCELLED|ISSUED|CLOSED), stock_check JSONB (joylar kesimida snapshot), existing_stock_total, override_reason_code (NEW_ORDER|NOT_ENOUGH|RESERVE|OTHER), override_note, workers_snapshot JSONB, created_by, created_at, issued_at`
- CHECK: qoldiq > 0 bo‘lsa reason majburiy; OTHER bo‘lsa note bo‘sh bo‘lmasin.

`production_order_issues` (bir topshiriqda bir nechta xomashyo bo‘lishi mumkin):
`id, production_order_id, component_product_id, source_warehouse_id, weight_kg, bags, quantity, stock_movement_id, wip_movement_id`

`stock_movements` va `wip_movements` ga `production_order_id` (nullable FK) qo‘shiladi.

### 2.5 Chiqim tranzaksiyasi (bitta txn)
1. `production_orders` qatorini FOR UPDATE; status DRAFT bo‘lsin (ikki marta bosishdan himoya — idempotency key).
2. Manba `inventory` qatorini FOR UPDATE; yetarlimi tekshirish (kg va qop).
3. Inventory kamayadi → `stock_movements` OUT, `reason='production_issue'`, `production_order_id`.
4. `wip_movements` RECEIVE → `line_id`, `production_order_id`.
5. `audit_logs` yozuvi; status → ISSUED.
Biror qadam xato bo‘lsa hammasi bekor.

### 2.6 Ikki marta ayirishning oldini olish (eng xavfli joy)
Hozir partiya BOM bo‘yicha `raw_materials.current_stock` ni kamaytiradi. Yangi oqim bilan xomashyo chiqimda allaqachon bo‘limga o‘tgan bo‘ladi. Shuning uchun:
- Yangi oqimga o‘tgan mahsulot partiyasi xomashyoni **WIP dan** (PRODUCE) yechadi, global raw’dan emas.
- O‘tish mahsulot bo‘yicha bayroq bilan (`uses_issue_flow`), aralash holat bo‘lmasin.
- Payroll (`batches`, line_role_config, kun yopish) o‘zgarmaydi.

---

## 3. Bot oqimi (omborchi, «➖ Chiqim»)

1. Ombor/konteyner tanlash (hozirgidek; ayvon ham).
2. Shu joydagi mahsulotlar (qoldiq bilan).
3. Mahsulot tanlanadi → profil turi va ruxsatlar → faqat ruxsat etilgan maqsad tugmalari: **Ishlab chiqarish / Sotuv / Ko‘chirish**. Ruxsat yo‘q bo‘lsa tugma chiqmaydi; serverda ham qayta tekshiriladi.
4. *Sotuv* → mavjud sotuv oqimiga yo‘naltirish (yangi sotuv mantiqi yozilmaydi). *Ko‘chirish* → mavjud transfer oqimi.
5. *Ishlab chiqarish* → shu xomashyodan tayyorlanadigan mahsulotlar ro‘yxati → bittasini tanlash.
6. **Qoldiq tekshiruvi (retseptdan oldin)**: barcha joylar (konteyner, ayvon, general, mashina) kesimida nom, joy, kg/dona, jami.
   - Jami 0 → to‘g‘ridan 7-qadamga.
   - Jami > 0 → «Ushbu mahsulot omborda mavjud. Ishlab chiqarishni davom ettirmoqchimisiz?» → [JARAYONNI TO‘XTATISH] [ISHLAB CHIQARISHGA BERISH]. To‘xtatish → DRAFT CANCELLED, hech qanday ombor yozuvi yo‘q. Davom → sabab (4 variant), «Boshqa sabab» → izoh majburiy.
7. Retsept, xomashyo sarfi, mahsulot standarti, me’yorlar ko‘rsatiladi.
8. Bo‘lim = mahsulot profilidagi `line_id` (bo‘sh bo‘lsa — jarayon to‘xtaydi va admin bo‘limni belgilashi kerakligi aytiladi). Shu bo‘limning faol xodimlari `production_line_workers` dan ko‘rsatiladi (qayta yaratilmaydi).
9. Miqdor: kg + qop/o‘ram (sizning oldingi talabingiz bo‘yicha). Konteynerdagi mavjud qoldiqdan oshmasin.
10. Tasdiqlash → 2.5 tranzaksiya → xabar: topshiriq raqami, konteyner, bo‘lim, miqdor.

Inline tugmalar per-keyboard token bilan (eskirgan tugma noto‘g‘ri mahsulotni tanlamasligi uchun — mavjud amaliyot).

## 4. Dashboard
- Mahsulot profili: tur, 3 ta ON/OFF, ishlab chiqaruvchi bo‘lim, retsept tahriri (komponent mahsulot ro‘yxatidan, ID bilan).
- Ishlab chiqarish topshiriqlari ro‘yxati: holat, sabab, qoldiq snapshot, chiqimlar.
- Sotuv va ishlab chiqarish tanlovlari profil ruxsatlari bo‘yicha filtrlanadi (API darajasida ham).

---

## 5. Bosqichlar (har biri alohida tasdiq bilan)

| Bosqich | Mazmuni | Prodga ta’siri |
|---|---|---|
| A | Profil maydonlari + boshlang‘ich qiymatlar hisobotı (dry-run): har bir mahsulot uchun taklif qilingan tur/ruxsat — siz ko‘rib tasdiqlaysiz | Yo‘q (faqat hisobot) |
| B | Migratsiya: products ga yangi ustunlar, raw_materials↔products bog‘lash, `product_recipes`, `production_orders`, `production_order_issues`, `production_order_id` ustunlari. Additive, hech narsa o‘chirilmaydi | Ha — GO kerak |
| C | Dashboard profil va retsept tahriri; sotuv/ishlab chiqarish filtrlari | Ha — deploy GO |
| D | Bot chiqim oqimi (3-bo‘lim) | Ha — bot deploy GO (release branchga) |
| E | Partiyani WIP dan yechishga o‘tkazish (mahsulot bo‘yicha bayroq) | Ha — GO, birinchi bitta mahsulotda pilot |

Pilot taklifi: **Passport Tola ip → Passport Strupa / 16 talik va / 24 talik** (sizning misolingiz), bo‘lim va retsept siz bergan qiymatlar bilan.

---

## 6. Test ssenariylari

Hammasi vaqtinchalik alohida bazada (prod sxemasi nusxasi), keyin pilot.

**Profil va ruxsatlar**
1. RAW + can_be_sold + can_be_used_in_production → Ishlab chiqarish, Sotuv, Ko‘chirish tugmalari.
2. FINISHED_GOOD → faqat Sotuv, Ko‘chirish; API ga Production so‘rovi qo‘lda yuborilsa → 422.
3. RAW, can_be_sold=false → sotuv ro‘yxatida yo‘q; API sotuvni rad etadi.
4. Ruxsat o‘chirilgandan keyin eski inline tugma bosilsa → rad, ombor o‘zgarmaydi.
5. Profil o‘zgarishi audit_logs ga eski/yangi qiymat bilan yoziladi.

**Qoldiq tekshiruvi**
6. Tayyor mahsulot hech qayerda yo‘q → sabab so‘ralmaydi, retseptga o‘tadi.
7. 2 konteyner + 1 ayvonda bor → har biri va jami to‘g‘ri; savol + 2 tugma.
8. TO‘XTATISH → topshiriq CANCELLED, stock_movements/wip_movements/inventory o‘zgarmagan.
9. Davom + «Yangi buyurtma» → sabab saqlanadi.
10. «Boshqa sabab» + bo‘sh izoh → qabul qilinmaydi; izoh bilan → saqlanadi.
11. Qoldiq tekshiruvi retseptdan oldin chiqadi (xabar tartibi tekshiriladi).
12. Kg mahsulot va dona mahsulot aralash joylarda — birliklar to‘g‘ri ko‘rsatiladi.

**Bo‘lim va xodimlar**
13. Profilda bo‘lim bor → avtomatik; xodimlar production_line_workers dan.
14. Profilda bo‘lim yo‘q → jarayon to‘xtaydi, ombor o‘zgarmaydi.
15. Bo‘limda xodim yo‘q → ogohlantirish (qaror: to‘xtatilsinmi yoki davom — savol №5).

**Chiqim tranzaksiyasi**
16. C-19 dan 100 kg / 4 qop Passport Tola ip → C-19 −100 kg −4 qop; bo‘lim +100 kg; jami korxona qoldig‘i o‘zgarmagan; 1 OUT + 1 RECEIVE bir xil production_order_id bilan; audit bor.
17. Mavjuddan ko‘p so‘ralsa → rad, hech narsa yozilmaydi.
18. Ikki omborchi bir vaqtda oxirgi qoldiqni chiqarsa → bittasi o‘tadi, ikkinchisi rad (manfiy yo‘q).
19. Tasdiq tugmasi ikki marta bosilsa → bitta chiqim (idempotency).
20. Tranzaksiya o‘rtasida xato (sun’iy) → to‘liq rollback.
21. C-03 va mashina (vehicle) joylaridan chiqim bloklanadi (mavjud qoida saqlanadi).

**Mavjud funksiyalar buzilmasligi (regressiya)**
22. Eski partiya oqimi (yangi oqimga o‘tmagan mahsulot) — payroll, etiketka, BOM ayirish avvalgidek.
23. Yangi oqimdagi mahsulot partiyasi — xomashyo WIP dan yechiladi, global raw’dan **qayta** ayrilmaydi.
24. Kun yopish va line_role_config hisobi o‘zgarmagan.
25. Oddiy kirim, transfer, sotuv, Top Mart va DM-001 oqimlari — mavjud test to‘plamlari yashil.
26. Fresh-DB boot: bot `init_db()` + API `initDb()` bo‘sh bazada xatosiz; schema-drift tekshiruvi yashil.
27. Eski hisobotlar (dashboard xomashyo, rentabellik) raw_materials compat qatlami orqali avvalgi raqamlarni beradi.

---

## 7. Foydalanuvchi javoblari (2026-11-28) — reja shularga moslandi

1. **Qoldiq harakati:** chiqimda tanlangan ombor −, tanlangan ishlab chiqaruvchi bo‘lim +. Xodimdan mahsulot qabul qilinganda kg belgilanadi → xodimga maosh yoziladi → kirim uchun ombor tanlanadi → o‘sha omborga +. Sotuvda xomashyo ham, tayyor mahsulot ham korxonadan chiqib ketadi.
2. **Standart va me’yor:** mahsulot standarti, ishlab chiqarish me’yori (1 kg xomashyodan chiqish, dona vazni, chiqindi %), texnik talablar — profilda saqlanadi va chiqimda ko‘rsatiladi.
3. **DM-001 mashina va C-03** qoldiq tekshiruvidan butunlay mustasno.
4. **Sotuv** → mavjud sotuv jarayoni; xomashyo, yarim tayyor va tayyor mahsulot ham sotiladi (`can_be_sold` bo‘yicha).
5. **Bo‘lim avtomatik emas — tanlanadi**; ro‘yxatda faqat xodim biriktirilgan bo‘limlar chiqadi.
6. **Passport:** 1 kg mahsulot = 1 kg Passport Tola ip; bo‘lim chiqimda tanlanadi (masalan Strupa bo‘limi).
7. **190 mahsulot uchun taklif hisoboti bekor.** Real sanoqdagi mahsulotlarning turi/ruxsatlarini foydalanuvchi o‘zi dashboard profilidan to‘g‘rilaydi; agent tizimni tayyorlaydi. A bosqichi (dry-run hisobot) olib tashlandi.

Natijada o‘zgargan joylar: 3-bo‘lim 6-qadam (DM-001/C-03 yo‘q), 8-qadam (bo‘lim tanlanadi, faqat xodimli bo‘limlar), test №14–15 (xodimsiz bo‘lim ro‘yxatda chiqmaydi), test №7 (mashina/C-03 hisobga olinmaydi).

---

## 8. Yagona faol tizim: arxitektura va cutover rejasi (2026-11-28, egasi tasdig‘i kutilmoqda)

Manba: `attached_assets/Pasted-CRITICAL-ARCHITECTURE-REQUIREMENT-SINGLE-ACTIVE-SYSTEM-…txt` va 282-topshiriq uchun 10 ta aniqlik.
Bu bo‘lim 2-bo‘limdagi «compat qatlam» va «mahsulot bo‘yicha bosqichma-bosqich o‘tish (`uses_issue_flow`)» g‘oyalarini **bekor qiladi**: eski va yangi mexanizm parallel ishlamaydi.

### 8.1 Hozirgi parallel yozish yo‘llari (kod tahlili)
| Eski mexanizm | Kim yozadi | Cutoverdan keyin |
|---|---|---|
| `raw_materials.current_stock` | bot partiya BOM ayirishi, API `raw-materials`, `ombor`, `ai` yo‘llari | yozish o‘chiriladi; jadval faqat o‘qish (tarix) |
| `product_materials` (nom orqali BOM) | API `product-materials`, bot partiya | o‘chiriladi → `product_recipes` (ID) |
| `wip_movements` (bo‘lim ledgeri) | dashboard Material Flow (`ombor`), flowGraph/departmentDetail o‘qiydi | yozish o‘chiriladi; tarix read-only |
| `inventory` + `stock_movements` | bot kirim/chiqim/partiya, API ombor/inventory-v2/sales/topmart, C-03 tuzatish | **yagona ledger** sifatida qoladi |

### 8.2 Maqsadli yagona model
- **Katalog:** faqat `products`; har bir mahsulot bitta `product_id`. Xomashyo ham `products` qatori (`product_kind=RAW_MATERIAL`). Eski «ishlab chiqarishda» (`in_production`) belgisi faqat partiya/maosh ro‘yxati uchun qoladi; yangi tur va 3 ruxsat bilan aralashmaydi.
- **Joylar:** konteyner, ayvon, general + **bo‘lim joyi** (har bir `production_line` uchun bitta `warehouses` qatori, `kind='department'`). Shunda bo‘lim qoldig‘i ham shu ledgerda.
- **Ledger:** har bir operatsiya `stock_movements` da bitta harakat (`product_id` majburiy), `inventory` (joy × product_id) qoldig‘ini shu tranzaksiyada o‘zgartiradi:
  - Kirim: IN → konteyner
  - Chiqim ishlab chiqarishga: TRANSFER konteyner → bo‘lim joyi (`production_order_id`)
  - Partiya: komponent bo‘yicha CONSUME (bo‘lim joyidan, retsept × kiritilgan kg) + tayyor mahsulot IN → tanlangan konteyner; maosh avvalgidek
  - Sotuv: OUT (xomashyo, yarim tayyor, tayyor — `can_be_sold`)
  - Transfer: TRANSFER
- **Korxona umumiy qoldig‘i** = Σ `inventory` (bo‘lim joylari ham). Alohida «global stock» ustuni yo‘q → umumiy va konteyner qoldig‘i doim mos.
- **Takroriy so‘rov:** har bir yozuvchi endpoint/bot amali `idempotency_key` (UNIQUE) bilan; qayta yuborilsa avvalgi natija qaytadi.
- **Retsept:** `product_recipes(product_id, component_product_id, qty_per_unit, unit)`; `unit` ∈ {kg, dona, metr, …} CHECK; komponent sarfi komponentning ombor birligida hisoblanadi, birlik mos kelmasa retsept saqlanmaydi (aralash birlik yo‘q).
- **Profil maydonlari va ma’nosi:**
  - `standard_text` — mahsulot standarti (matn, hisobda ishlatilmaydi)
  - `technical_requirements` — texnik talablar (matn)
  - `unit_weight_kg` — 1 dona vazni; dona↔kg o‘tkazish uchun
  - `norm_output_per_input` — 1 birlik xomashyodan chiqadigan mahsulot (masalan Passport 1 kg → 1 kg)
  - `waste_pct` — kutilgan chiqindi %; ko‘rsatish va ogohlantirish uchun, ledgerdan avtomatik ayirmaydi
- **Audit:** profil, ruxsat, retsept o‘zgarishlari `audit_logs` ga eski/yangi qiymat bilan, o‘sha tranzaksiyada.

### 8.3 Bir martalik migratsiya
1. To‘liq backup (`pg_dump`, tekshirilgan restore).
2. `migration_runs` jadvali: har qadam kaliti bilan; qayta ishga tushirilsa bajarilgan qadam o‘tkazib yuboriladi (ikki marta ko‘chmaydi).
3. `raw_materials` → `products`: faqat **aniq** moslik (normallashtirilgan nom + birlik + material bir xil) avtomatik bog‘lanadi; o‘xshash/noaniq nomlar `migration_review` ro‘yxatiga tushadi va egasi qo‘lda belgilamaguncha cutover to‘xtaydi.
4. Barcha ledger jadvallari (`inventory`, `stock_movements`, `batches`, sotuv qatorlari) ga `product_id` to‘ldiriladi; to‘ldirilmagan qator qolsa — to‘xtash.
5. `product_materials` → `product_recipes` (o‘z-o‘zini sarflovchi 3 qator ko‘chirilmaydi).
6. Bo‘lim joylari yaratiladi. Ochilish qoldig‘i: **konteyner `inventory` (real sanoq) asosiy**; `raw_materials.current_stock` qoldiq sifatida ko‘chirilmaydi, farqi reconciliation hisobotida ko‘rsatiladi.
7. Tekshiruv: mahsulot soni, retseptlar, har joy × mahsulot qoldig‘i migratsiyadan oldin/keyin teng; tarixiy hisobotlar avvalgi raqamni beradi.

### 8.4 Cutover ketma-ketligi (faqat egasi GO bergandan keyin)
1. Oldindan: prod nusxasida (lokal klon) to‘liq repetitsiya + barcha testlar yashil.
2. Yozishni to‘xtatish: `system_mode='maintenance'` bayrog‘i — bot, API, dashboard yozuvchi amallarni rad etadi.
3. Oxirgi backup.
4. Migratsiya.
5. Reconciliation hisobot (eski vs yangi qoldiq, joy × mahsulot) — egasi ko‘radi.
6. Bot, API, dashboard **bir vaqtda** yangi relizga (bot release branch ham).
7. Smoke testlar o‘tgach `system_mode='active'`.
**Rollback:** yozish to‘xtatiladi → 3-qadamdagi backup restore → oldingi reliz teglariga qaytish (bot release branch, API, dashboard). Cutoverdan keyin yangi yozuvlar bo‘lsa, ular rollbackdan oldin eksport qilinadi.

### 8.5 Qabul shartlari → tekshiruv
1. Bir mahsulot = bitta product_id → SQL: nom/birlik dubllari yo‘q, `product_id IS NULL` qator yo‘q.
2. Bir operatsiya = bitta harakat → test: har amaldan keyin aniq harakatlar soni.
3. Umumiy = Σ joylar → yagona manba bo‘lgani uchun tuzilish bo‘yicha; reconciliation testi.
4. Eski mexanizmdan yozuv yo‘q → `raw_materials`, `product_materials`, `wip_movements` ga yozishni bloklovchi trigger + statik test (eski yozuvchi SQL kodda yo‘q).
5. Bot, API, dashboard bir xil → bir xil endpoint/SQL funksiyalar; uch tomonlama solishtirish testi.
6. Tarixiy hisobotlar → oldingi/keyingi raqamlar teng.
7. Takroriy so‘rov → idempotency testi.

### 8.6 Egasi qaror qilishi kerak
1. Ochilish qoldig‘i sifatida konteynerlardagi real sanoq olinadi, `raw_materials.current_stock` ko‘chirilmaydi — rozimisiz?
2. Cutover vaqtida bot va dashboard qancha vaqt yozuvsiz turishi mumkin (taxminan 30–60 daqiqa)? Qaysi kun/soat qulay?
3. Bo‘limga berilgan xomashyo partiyada ishlatilmay qolsa — bo‘limda qoladi (keyingi kunga o‘tadi). To‘g‘rimi?
