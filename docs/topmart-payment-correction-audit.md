# Top Mart — naqd/nasiya tasnifini tuzatish auditi

## 1. Holat va dalil

**Faqat audit va taklif. Tuzatish bajarilmadi; alohida tasdiq kutilmoqda.**

Foydalanuvchining ushbu topshiriqdagi tasdig‘i:

> Top Mart’ga berilgan barcha mahsulotlar nasiyaga berilgan. Naqd deb
> belgilangan hujjatlar noto‘g‘ri tasniflangan; bu hujjatlar bo‘yicha haqiqiy
> naqd to‘lov bo‘lmagan. #85 hujjat (1 434 576 so‘m) ham nasiyaga berilgan.

Bu tasdiq avvalgi texnik rejadagi #85 uchun “tashqi dalil kutilmoqda/noaniq”
audit xulosasini yangilaydi: endi egasining bevosita tasdig‘iga ko‘ra bu
**noto‘g‘ri naqd tasnifi**, tuzatish nomzodi. Bu bank hujjati deb talqin
qilinmaydi va productionga yozish ruxsati emas. Keyinchalik keladigan haqiqiy
to‘lovni inkor qilish yoki o‘chirib yuborish uchun asos ham emas.

## 2. Tekshiruv usuli va qamrov

Yakuniy to‘liq snapshot: **2026-10-19 11:54:04, Asia/Tashkent**.
Productionga faqat SELECT so‘rovlari yuborildi:
`default_transaction_read_only=on`, REPEATABLE READ, statement/lock timeoutlar.
`transaction_read_only=on` tekshirildi; yakunda rollback va ulanish yopildi.
API, bot yoki initializer import qilinmadi; server ishga tushirilmadi.

- Konfiguratsiya: `distribution.topmart_config` → mijoz **32 — Top Mart**,
  markaziy ombor **9**.
- Barcha `sales.customer_id=32` yozuvlari olindi: **sana, status, hujjat ID
  oralig‘i yoki ombor bo‘yicha cheklovsiz**.
- Natija: **27 ta, #61–#87**; barchasi UZS va ombor 9.
  Avvalgi 27 tadan tashqari shu mijozning boshqa savdo/xarid yozuvi topilmadi.
- Mijoz nomidagi lotin harflarini normalizatsiya qilib Top Martga mos nomlar
  qidirildi: faqat mijoz 32 chiqdi. Bu boshqa noma’lum taxallus ostidagi
  hujjatlar mutlaqo yo‘qligini isbotlamaydi.
- Har hujjatda `sales.total_amount` bilan `sale_items.line_total` yig‘indisi
  solishtirildi: **27/27 mos**.
- Har hujjatning payment yozuvlari, mavjud paid/debt/status/payment_type
  qiymatlari va correction/status hodisalari ko‘rildi.
- `sale_payments` parent bog‘lanishlari ham tekshirildi: jami 10 ta yozuvning
  barchasi boshqa mijozlarning sales yozuvlariga bog‘langan, yetim yozuv 0.
  Ularning summalari Top Mart hisobiga olinmadi.

Bu audit production ma’lumotini o‘zgartirmadi. Kod, schema, registr, startup,
deploy, restart va migratsiya amallari bajarilmadi. Testlar ishga tushirilmadi.

## 3. Joriy holat va kutilayotgan natija

| Ko‘rsatkich | Hozir bazada | Taklif bajarilgandan keyin kutiladi | Farq |
|---|---:|---:|---:|
| Jami xarid, UZS | 80 402 176 | 80 402 176 | 0 |
| To‘langan deb qayd etilgan, UZS | 1 434 576 | 0 | −1 434 576 |
| Jami nasiya, UZS | 78 967 600 | **80 402 176** | **+1 434 576** |
| Hujjatlar soni | 27 | 27 | 0 |
| Paid hujjatlar | 1 | 0 | −1 |
| Partial hujjatlar | 0 | 0 | 0 |
| Pending/nasiya hujjatlar | 26 | 27 | +1 |

Hisob:

```text
78 967 600 + 1 434 576 = 80 402 176 UZS
80 402 176 xarid − 0 tasdiqlangan to‘lov = 80 402 176 UZS kutilayotgan nasiya
```

Bu **tuzatishdan keyingi kutilayotgan natija**, hozirgi bazada o‘zgartirilgan
qiymat emas. Xarid summasi, mahsulot satrlari, ombor miqdori va tannarx
o‘zgarmaydi. Noto‘g‘ri naqd yozuvdan nasiya holatiga qaytarish yangi xarid ham,
pul refundi ham, yangi sotuv ham emas.

## 4. Hujjatma-hujjat tuzatish jadvali

Barcha qiymatlar UZS. `pending` — mavjud tizimdagi nasiya statusi.
Joriy to‘lov manbasi sifatida birorta `sale_payments` yozuvi topilmadi.

Dalillar:
- **A:** ushbu snapshotdagi sales, unga mos sale_items va payment yo‘qligi;
  foydalanuvchining mahsulotlar nasiyaga berilgani haqidagi tasdig‘i.
- **B:** A + oldingi `payment_type_corrected` hodisasi: allaqachon tuzatilgan.
- **C:** A + foydalanuvchining aynan #85 haqidagi aniq tasdig‘i; created
  hodisasidagi naqd belgisi noto‘g‘ri tasnifni ko‘rsatadi, pul tushumini emas.

| Hujjat | Xarid | Joriy paid | Joriy qarz | Joriy status/turi | Taklif | Nasiya o‘zgarishi | Dalil |
|---|---:|---:|---:|---|---|---:|---|
| #61 | 252 000 | 0 | 252 000 | pending/nasiya | O‘zgarishsiz | 0 | B, event #81 |
| #62 | 1 284 000 | 0 | 1 284 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #63 | 3 200 000 | 0 | 3 200 000 | pending/nasiya | O‘zgarishsiz | 0 | B, event #82 |
| #64 | 5 600 000 | 0 | 5 600 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #65 | 6 350 040 | 0 | 6 350 040 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #66 | 864 000 | 0 | 864 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #67 | 669 800 | 0 | 669 800 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #68 | 349 200 | 0 | 349 200 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #69 | 5 229 200 | 0 | 5 229 200 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #70 | 7 000 000 | 0 | 7 000 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #71 | 3 420 800 | 0 | 3 420 800 | pending/nasiya | O‘zgarishsiz | 0 | B, event #83 |
| #72 | 2 572 800 | 0 | 2 572 800 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #73 | 2 348 400 | 0 | 2 348 400 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #74 | 3 366 000 | 0 | 3 366 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #75 | 2 094 000 | 0 | 2 094 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #76 | 1 062 500 | 0 | 1 062 500 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #77 | 3 241 200 | 0 | 3 241 200 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #78 | 3 528 250 | 0 | 3 528 250 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #79 | 932 900 | 0 | 932 900 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #80 | 2 510 000 | 0 | 2 510 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #81 | 960 000 | 0 | 960 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #82 | 10 524 800 | 0 | 10 524 800 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #83 | 7 260 000 | 0 | 7 260 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #84 | 562 000 | 0 | 562 000 | pending/nasiya | O‘zgarishsiz | 0 | A |
| **#85** | **1 434 576** | **1 434 576** | **0** | **paid/naqd** | **pending/nasiya; paid=0; qarz=1 434 576** | **+1 434 576** | **C** |
| #86 | 2 571 426 | 0 | 2 571 426 | pending/nasiya | O‘zgarishsiz | 0 | A |
| #87 | 1 214 284 | 0 | 1 214 284 | pending/nasiya | O‘zgarishsiz | 0 | A |
| **Jami** | **80 402 176** | **1 434 576** | **78 967 600** | 1 paid, 26 pending | 0 paid, 27 pending | **+1 434 576** | |

Hujjat IDsi va event IDsi boshqa-boshqa: masalan, hujjat #81 jadvaldagi
960 000 so‘mlik kirim; **event #81** esa hujjat #61ning eski tuzatish dalili.

## 5. Oldingi tuzatishlarni ikki marta hisoblamaslik

2026-10-17 08:13:57 dagi hodisalar:

| Hujjat | Eski noto‘g‘ri paid | Hozirgi qarz | Dalil | Ushbu rejadagi qo‘shimcha |
|---|---:|---:|---|---:|
| #61 | 252 000 | 252 000 | event #81 | 0 |
| #63 | 3 200 000 | 3 200 000 | event #82 | 0 |
| #71 | 3 420 800 | 3 420 800 | event #83 | 0 |
| Jami | 6 872 800 | 6 872 800 | allaqachon nasiyada | **0** |

Ushbu 6 872 800 so‘m hozirgi 78 967 600 so‘mlik nasiyaning ichida.
Uni yana qo‘shish noto‘g‘ri. Eventdagi amount pul tushumi/refund emas.
Hujjat #61 va #63ga tegishli oldingi “→ partial” status hodisalari ham
to‘lov dalili emas; joriy nasiyani qayta o‘zgartirishga asos bo‘lmaydi.

## 6. Boshqa haqiqiy to‘lovlar bormi?

- Shu mijozning barcha 27 hujjatiga bog‘langan `sale_payments`: **0 ta**,
  mavjud to‘lov hujjatlari yig‘indisi **0 UZS**.
- Bog‘langan hodisalar: 27 created, 3 payment_type_corrected, 2 status_changed.
  `payment_added` hodisasi topilmadi.
- #85 uchun event #87: 2026-10-17 09:54:03, `created`, `naqd | UZS 1434576.00`.
  Foydalanuvchi aynan bu naqd belgisi noto‘g‘riligini tasdiqladi.
- Bazadagi 10 ta boshqa `sale_payments` boshqa mijozlarga tegishli; parenti
  yo‘q payment topilmadi. Top Martga aloqasi isbotlanmagan summalar qo‘shilmadi.
- `distribution.pul_olish`, `nasiya`, `mijoz_balans` Top Martning o‘z
  mijozlari bilan hisobidir; ular Diyorga to‘lov sifatida olinmadi.

**Xulosa:** tekshirilgan Top Mart hujjatlarida haqiqiy alohida to‘lov hujjati
topilmadi; egasi naqd pul to‘lanmaganini tasdiqladi. Tizimdan tashqaridagi,
taqdim etilmagan bank/kassa hujjatlarini ushbu audit tekshirmagan.
Agar keyinchalik boshqa real to‘lov dalili chiqsa, u alohida tekshirilib,
ushbu tuzatish avtomatik qo‘llanmaydi.

## 7. Sabab va tuzatish rejasi — bajarilmagan

Mavjud kod naqd tanlangan savdoda paid_amountni jami xaridga tenglashtiradi,
qarzni nol qiladi va paid status beradi. Naqd boshlang‘ich to‘lov uchun alohida
payment yozuvi yaratilmagani sabab #85ning qaydi va payment yo‘qligi texnik
jihatdan tushuntiriladi. Mijoz xulosasi esa paid statusini 100% to‘langan deb
oladi. Shuning uchun biznesdagi noto‘g‘ri tanlov xulosada to‘langan summa
sifatida ko‘ringan. Bu audit kod tuzatishini o‘z ichiga olmaydi.

**Alohida tasdiqdan keyin ko‘rib chiqiladigan, hozir bajarilmagan tartib:**

1. Faqat #85 bo‘yicha aniq ruxsat olish; “barcha pending/paid hujjatlarni
   tozalash” ko‘rinishidagi umumiy o‘zgarishga yo‘l qo‘ymaslik.
2. Amal oldidan yangi snapshotda mijoz 32, ombor 9, summa 1 434 576 UZS,
   paid/naqd, paid_amount 1 434 576, debt_amount 0 holatini tekshirish.
   Yangi payment yoki keyingi tuzatish paydo bo‘lsa — to‘xtash va hisobot.
3. Keyingi tasdiqlangan amalda tegishli satrni tranzaksiyada bloklab,
   faqat payment_type=nasiya, status=pending, paid_amount=0,
   debt_amount=1 434 576 ni o‘rnatish ko‘zda tutiladi.
   Bu yerda bajariladigan SQL yoki skript berilmaydi.
4. Mavjud audit tarixiga before/after, egasining tasdig‘i, sabab, ijrochi va
   vaqt yozilishi o‘sha tranzaksiyaga kirishi kerak. Bu payment emas,
   tasnif tuzatishi; yangi yoki manfiy `sale_payments`/refund yaratish yo‘q.
5. Qayta bajarishda holat allaqachon to‘g‘ri bo‘lsa — hech narsa qilmaslik.
   Nomuvofiq yangi holat bo‘lsa — ustidan yozmaslik. #61/#63/#71ga tegmaslik.
6. Keyin faqat o‘qib post-check: xarid 80 402 176, paid 0, nasiya 80 402 176,
   27 pending; hujjat/satr/ombor/payments sonlari o‘zgarmagan;
   faqat bitta tegishli correction audit hodisasi qo‘shilgan bo‘lishi kerak.
   Bu kutilmalar amal vaqtida boshqa qonuniy hujjat/to‘lov kelmagan shartda amal qiladi.
7. API endpointini ishlatishdan oldin uning yon ta’sirlarini tekshirish:
   hozirgi oddiy statusni pending qilish yo‘li barcha summa maydonlarini
   tuzatishga yetarli emas. Savdoni qayta yaratish, omborni qayta o‘tkazish,
   startup yoki migratsiyani ishga tushirish orqali tuzatish taqiqlanadi.

Production amali, uning usuli va vaqti alohida tasdiqlanmaguncha ushbu
qadamlar bajarilmaydi. Oldingi yozuvlar/audit tarixi o‘chirilmaydi.

## 8. Yakuniy xulosa

- Joriy noto‘g‘ri tasnif: **1 ta — #85**.
- Allaqachon tuzatilgan: **#61, #63, #71**, ularga qo‘shimcha ta’sir **0**.
- Boshqa shu mijoz hujjatlari: **qo‘shimcha topilmadi**.
- Shu mijozning bog‘langan haqiqiy to‘lov yozuvlari: **topilmadi**.
- Egasi tasdiqlagan qoida va snapshot bo‘yicha kutilayotgan nasiya:
  **80 402 176 UZS**.
- Hozir bazadagi nasiya o‘zgarishsiz: **78 967 600 UZS**.
- Ishonch: bazadagi holat va arifmetika tekshirilgan; naqd bo‘lmaganligi
  foydalanuvchi tasdig‘i bilan asoslangan. Foyda yoki ombor qiymati bo‘yicha
  yangi tasdiq chiqarilmagan.
- **Tuzatish bajarilmadi. Amalga oshirish uchun alohida tasdiq kutiladi.**
