# Top Mart — to‘lovlar hisobi uchun texnik reja

**Holat: taklif, amalga oshirishga ruxsat emas.**
Ushbu topshiriqda faqat reja yozildi. Productionga ulanish, kod/registr/schema
o‘zgarishi, startup, migratsiya, deploy yoki restart bajarilmadi.
Oldingi audit kuzatuvlari ishlatildi; real baza bu safar qayta tekshirilmadi.

## 1. Maqsad va chegaralar

Mavjud `sale_payments`ni kengaytirish orqali bir to‘lovning bir marta hisoblanishini
ta’minlash. Yangi parallel to‘lov registri, qarz balansi yoki kassa/bank moduli
yaratilmaydi. Diyor savdosi Top Mart uchun xarid; Top Martning o‘z mijozlaridan
yig‘gan puli Diyorga to‘lov emas.

Reja kelajakdagi kod, schema va tarixiy ma’lumot o‘tishini alohida bosqichlarga
ajratadi. Har biri faqat tegishli tasdiqdan keyin bajariladi. Tarixiy hujjatlar
avtomatik `paid`, `partial` yoki `pending`ga o‘tkazilmaydi.

## 2. Hozirgi holat va muammo

Kod manbalari: `routes/sales.ts`, `routes/customers.ts`,
`lib/topmartFinance.ts`, `lib/topmartFinanceDocuments.ts`,
omborchi botidagi `add_debt_payment`, distribution to‘lov yozish yo‘llari.

- Naqd yangi savdo `paid_amount=total_amount`, `debt_amount=0`, `status=paid`
  oladi. Boshlang‘ich `sale_payments` yozuvi hozir faqat aralash to‘lovga yaratiladi.
- Keyingi API to‘lovi `sales` va `sale_payments`ni tranzaksiyada o‘zgartiradi,
  lekin moliyaviy amal uchun mustaqil takroriy so‘rov kaliti yo‘q.
- `sale_events`da yaratilish, status, tuzatish va to‘lov hodisalari aralash;
  ularni pul yozuvlari kabi yig‘ish noto‘g‘ri.
- Mijoz xulosasi `paid`ni 100%, `pending`ni 0%, `partial`ni to‘langan ulush
  orqali hisoblaydi. Bu status va summalar nomuvofiqligini yashirishi mumkin.
- Oddiy status almashishi ham to‘lov hujjatisiz `paid_amount`ni o‘zgartira oladi.
- API, bot, mijoz xulosasi, qarz ko‘rinishi va moliya ko‘rinishining qoidalari
  bir-biriga moslashtirilishi kerak; bitta UI tuzatish yetarli emas.

## 3. Yagona hisoblash qoidasi

Quyidagi qoida faqat dalillari tekshirilgan va yangi hisobga o‘tishi alohida
tasdiqlangan hujjatga qo‘llanadi:

```text
P = tasdiqlangan, hujjatga ajratilgan to‘lovlar
    − ularga bog‘langan tasdiqlangan bekor qilish/refund yozuvlari
A = tasdiqlangan xarid majburiyati (qaytarish/tuzatish dalillari bilan)
D = A − P
```

- Naqd boshlang‘ich to‘lov ham, aralash boshlang‘ich to‘lov ham, keyingi to‘lov
  ham bir xil `sale_payments` manbasida hisoblanadi.
- Nasiya yaratilganda soxta “0 so‘mlik to‘lov” yaratilmaydi.
- `sales.paid_amount + SUM(sale_payments)` **hech qachon** hisoblanmaydi.
- Avans foydalanilishi yangi pul kelishi emas. Ushbu reja yangi avans
  hisoblash mexanizmini yaratmaydi; isbotlanmagan avans ajratilishi bloklanadi.
- Pul decimal aniqlikda hisoblanadi; valyuta majburiy va hujjat valyutasiga mos.
  UZS/USD yig‘ilmaydi, joriy kurs bilan yashirin konvertatsiya bo‘lmaydi.
- Ortiqcha to‘lov jim kesilmaydi: qoldiqdan katta yangi so‘rov aniq xato bilan
  rad etiladi. Xarid qaytarilishi sabab P>A chiqsa, ortiqcha summa yashirin
  `max(0,...)` bilan yo‘qotilmaydi — alohida tekshiruvga chiqariladi.
- Saldo dalili to‘liq bo‘lganda status summadan kelib chiqadi:
  P=0 va A>0 → pending; 0<P<A → partial; P=A → paid.
  Nol majburiyatli yoki qaytarilgan hujjatni “naqd to‘langan” deb talqin qilish
  mumkin emas; bunday istisno alohida biznes qoidasi tasdiqlanmaguncha avtomatik yopilmaydi.
- Tarix to‘liq bo‘lmasa, P hamda Dning yakuniy qiymati **noaniq**.
  Mavjud tasdiqlangan subtotalni ko‘rsatish mumkin, lekin uni jami deb atash yo‘q.
  To‘lov jadvali bo‘shligi “to‘lanmagan” yoki “to‘liq nasiya” isboti emas.

## 4. To‘rtta manbaning munosabati

| Manba | Kelajakdagi vazifa | Nima bo‘lmasligi kerak |
|---|---|---|
| `sale_payments` | Tasdiqlangan to‘lov va uning bog‘langan reversallari uchun yagona miqdoriy manba | Sarlavhadagi to‘langan summaga qo‘shimcha ikkinchi pul emas |
| `sales.paid_amount` | Tekshirilgan hujjat uchun to‘lovlardan hosil qilingan yig‘indi/proyeksiya | Erkin tahrirlanadigan mustaqil balans emas |
| `sales.debt_amount` | Shu hujjatning tasdiqlangan majburiyati va to‘lovidan hosil qilingan qarz | Boshqa moduldagi mijoz qarzi bilan aralashtirilmaydi |
| `sales.status` | Tekshirilgan hisob holatining natijasi | Pul o‘tganiga dalil yoki to‘lov yaratadigan buyruq emas |
| `sale_events` | Kim, qachon, nimani va nima sababdan o‘zgartirgani; oldingi/yangi holat va bog‘langan to‘lov IDsi | `amount` maydoni umumiy pul yig‘indisiga kirmaydi |

Tarixiy hujjatning eski qayd etilgan holati va uning dalil bilan tasdiqlanganligi
ikki alohida tushuncha. “Noaniq” biznes holati uchun mavjud `sales.status`
qiymatini hozir o‘zgartirish taklif qilinmaydi.

Kelajakdagi minimal schema taklifi, **hozir yaratilmaydi**:
- Mavjud `sale_payments`da operation key, request fingerprint, manba kanali,
  dalil reference, pulning haqiqiy sanasi va qayd etilgan sana farqi,
  verification holati, yozuv turi va reversal bog‘lanishi.
- Mavjud `sales`da hisoblash versiyasi/tasdiqlash holati: legacy-unverified
  hujjatni to‘liq tekshirilgan yangi hisobga jim qo‘shmaslik uchun.
- Mavjud `sale_events`da to‘lov bilan bog‘lanish va tuzatish asosini saqlash.
- Eski yozuvlar default holatda “tasdiqlangan” bo‘lib qolmasligi kerak.
  Aniq maydonlar/constraintlar schema loyihasi bosqichida tasdiqlanadi.

## 5. Takroriy to‘lovdan himoya va atomiklik

### So‘rov identifikatori

- Har bir yangi moliyaviy amal uchun barqaror, tasodifiy operation key.
  Brauzer qayta urinish, bot callback takrori va timeoutda aynan o‘sha kalit ishlatiladi.
- Kalit `sale_payments`da DB darajasida UNIQUE bo‘ladi; faqat tugmani o‘chirish yetarli emas.
- Fingerprint: hujjat IDsi, decimal summa, standart valyuta, amal turi va
  dalil identifikatori kabi semantik maydonlar. Serverning o‘zgaruvchan vaqti
  fingerprintga kiritilmaydi.
- Bir kalit + bir xil mazmun → oldingi to‘lov IDsi/natijasi qaytariladi, yangi yozuv yo‘q.
- Bir kalit + boshqa summa/hujjat/valyuta → konflikt, hech narsa yozilmaydi.
- Replay tekshiruvi ham foydalanuvchi ruxsatini tekshiradi; boshqa foydalanuvchiga
  hujjat ma’lumoti kalit orqali ochilmaydi.
- Bir xil bank/kassa hujjati boshqa kalit bilan yuborilishini alohida manba
  identifikatori to‘sadi. Ishonchli manba raqami bo‘lmasa, sana+summa o‘xshashligi
  faqat shubha belgisi; ikkita haqiqiy teng to‘lov avtomatik birlashtirilmaydi.

### Bir tranzaksiyadagi tartib

Ruxsat va format → tegishli `sales` satrini bloklash → oldingi operation keyni
tekshirish → qoldiq/valyuta/dalilni tekshirish → payment yozuvi →
hosila summalar/status → audit event → commit.

Payment, proyeksiya yoki majburiy audit yozuvi xatosi butun tranzaksiyani
bekor qiladi; “yozilmadi, lekin qarz kamaydi” holatiga yo‘l qo‘yilmaydi.
Tashqi xabar yuborish commitdan keyin; xabar xatosi pul amalini takrorlamaydi.

Naqd/aralash xarid yaratishda savdo hujjati va boshlang‘ich payment bitta
tranzaksiyada yaratiladi. Savdo operation keyidan boshlang‘ich to‘lovning
barqaror kaliti hosil qilinadi; savdoni qayta yuborish ikkita to‘lov yaratmaydi.

API va bot bir xil qoidaga amal qiladi. Botdagi xatoni yutish yoki boshqa
valyutada to‘lovni qabul qilish yo‘llari alohida regressiya bilan tekshiriladi.
Eski kalitsiz mijozlar yangi yozish rejimiga kelganda tushunarli xato oladi;
ularni jim eski yo‘lga qaytarish mumkin emas. Bot/API/UI moslashtirilishi
productionga chiqishdan oldingi shart, hozirgi amal emas.

## 6. Tarixiy tuzatish pul harakati emas

Quyidagi hodisalar ajratiladi:
1. **Pul to‘lovi:** haqiqatda berilgan pul; dalili va sanasi bor.
2. **Pul qaytarilishi:** avvalgi to‘lovga bog‘langan haqiqiy refund; o‘z dalili bor.
3. **Noto‘g‘ri qaydning bekor qilinishi:** pul qaytganini emas, noto‘g‘ri hisobni
   bekor qilganini bildiradi. Original yozuv o‘chirilmaydi.
4. **Naqd/nasiya yoki status tasnifi tuzatishi:** audit hodisasi; yangi pul emas.
5. **Tarixiy to‘lov dalilini tiklash:** eski real pul o‘tishining dalilli qaydi;
   bugungi pul kirimi sifatida ko‘rsatilmaydi va hech qanday qayta undirish yubormaydi.

Oldingi auditdagi #61/#63/#71 tuzatishlari 4-tur sifatida tekshiriladi.
Eventdagi summa avtomatik `sale_payments`ga ko‘chirilmaydi.
Tarixiy duplikat tasdiqlansa, yozuv o‘chirish yoki jim minuslash emas,
dalilli va originalga bog‘langan correction/reversal taklif qilinadi.
Bularning har biri alohida tasdiq talab qiladi.

## 7. #85 bo‘yicha qat’iy noaniqlik

Oldingi auditda: 1 434 576 UZS, naqd/paid, `paid_amount` shu miqdorda,
qarz 0; alohida payment yo‘q, yaratilish hodisasi bor.

**Audit holati: noaniq — tashqi dalil kutilmoqda.**
- Yaratilish hodisasi yoki paid status pul o‘tganini mustaqil tasdiqlamaydi.
- Payment yo‘qligi ham pul to‘lanmaganini isbotlamaydi.
- Kassa kvitansiyasi, bank hujjati yoki vakolatli qabul qiluvchining hujjatli
  tasdig‘i kerak; summa, sana, tomonlar va aynan shu xaridga tegishliligi tekshiriladi.
- Tasdiqlanmaguncha payment yaratish, paid/pendingga o‘tkazish, qarzni
  1 434 576 ga oshirish/kamaytirish yoki tarixni qayta yozish yo‘q.
- Keyingi tasdiqlangan raqam hisobotida bu hujjatning eski qaydi alohida
  ko‘rsatiladi; noaniq to‘lovni avtomatik 0 deb hisoblash ham mumkin emas.
- Dalil topilsa ham shu reja productionga yozish ruxsati bo‘lib xizmat qilmaydi.

## 8. Amalga oshirish bosqichlari va ruxsat chegaralari

| Bosqich | Ish | Chiqish / to‘xtash mezoni |
|---|---|---|
| 0 — hozir | Texnik reja va audit ssenariylari | Faqat ushbu hujjat; kod/DB amali yo‘q |
| 1 — qoida va manbalar | Barcha payment writer/readerlarni inventarizatsiya qilish, status o‘zgarishi va startup ta’sirini xaritalash | Tasdiqlangan invariantlar, API/schema loyihasi; startup o‘zgartirish alohida ruxsatda |
| 2 — ajratilgan amalga oshirish | Mavjud payment jadvalini kengaytirish, atomik writer, replay himoyasi, boshlang‘ich payment, umumiy reader | Faqat tasdiqlanganidan so‘ng lokal test bazasi; productionga ulanish yo‘q |
| 3 — tarixiy dry-run | Berilgan o‘zgarmas eksport bilan ID/dalil moslashtirish; complete/partial/unknown/shubhali-duplikat tasnifi | Har hujjat uchun oldingi holat, taklif, manba, farq va ishonch; hech qanday avtomatik tuzatish yo‘q |
| 4 — tasdiqlangan namunaviy o‘tish | Faqat dalili tasdiqlangan hujjatlarning nusxasida ko‘chirishni sinash | Qayta bajarish xavfsizligi, rollback va eski/yangi natijalar tekshiruvi |
| 5 — yakuniy tekshiruv | Barcha o‘qish/yozish yo‘llari, API/UI/bot va regressiyalar | Tafovutlar hisoboti; noaniq hujjatlar alohida qoladi |
| 6 — alohida qaror | Productionga o‘tish yoki tarixiy tuzatish bo‘yicha mustaqil taklif | Alohida ruxsatsiz deploy, migration, restart yoki data-fix yo‘q |

Eski va yangi hisobga o‘tgan hujjatlar aralash davrda:
tasdiqlangan subtotal + legacy qayd etilgan subtotal + noaniq hujjatlar soni
alohida ko‘rsatiladi. Ular bitta “tasdiqlangan jami to‘lov”ga yig‘ilmaydi.
Bir hujjat ikki usulda bir vaqtning o‘zida hisoblanmaydi.

## 9. Ma’lumotlarni ko‘chirish xavflari

| Xavf | Himoya |
|---|---|
| Eski paid_amount va eski paymentni ikki marta ko‘chirish | Hujjat–dalil–payment moslashtirish; asl ID uchun barqaror migration key, qatorlar ro‘yxati; dalilsiz “yetishmagan farq” yaratmaslik |
| Naqd deb yozilgan, aslida nasiya bo‘lgan hujjat | Tashqi dalil va correction tarixini tekshirish; default tasdiq yo‘q |
| Eski eventni pul deb import qilish | Event turi va asl hujjatni tekshirish; created/status/correction pul manbasi emas |
| Bugungi sana bilan tarixiy pulni kiritish | Haqiqiy occurrence va qayd sanasini ajratish; vaqt noma’lum bo‘lsa taxmin qilmaslik |
| Currency/rounding buzilishi | Decimal, valyuta kesimi, kelishilgan aniqlik; tolerans ostida jim tuzatish yo‘q |
| Ko‘chirish vaqtida yangi real to‘lov kelishi | Faqat keyinchalik ruxsat berilgan cutoverda snapshot/cutoff, versiya va concurrency tekshiruvi; audit snapshotidan keyingi yozuvlarni yo‘qotmaslik |
| Eski writer yangi invariantni buzishi | Barcha API/bot/status yo‘llari muvofiqlashmaguncha chiqarishni bloklash |
| Startup eski paid yozuvni normalizatsiya qilishi | Dalil nusxasida initializer ishlatmaslik; moslik hal bo‘lmaguncha rollout bloklanadi. Startupni tuzatish ushbu topshiriqda bajarilmaydi |
| Rollback yangi haqiqiy to‘lovlarni yo‘qotishi | Additiv schema va saqlangan mapping; eski snapshotni butun bazaga qaytarmaslik; yangi to‘lovlarni saqlaydigan forward recovery rejasini oldindan sinash |

Yangi kengaytmalarni olib tashlash yoki eski kodga qaytish avtomatik xavfsiz deb
qaralmaydi. Reversal/tasdiqlash maydonlarini bilmaydigan eski reader ortiqcha summa
chiqarishi mumkin; rollback ham alohida tekshirilgan moslik rejasi bo‘lishi kerak.

## 10. Audit va test ssenariylari

Hozir hech biri ishga tushirilmadi. Keyinchalik faqat ajratilgan muhitda:

| ID | Ssenariy | Kutilgan natija |
|---|---|---|
| T01 | Naqd yangi xarid | Bitta boshlang‘ich payment; paid_amount unga teng; status/qarz hosila |
| T02 | Nasiya yangi xarid | Soxta 0-payment yo‘q; tegishli qarz; yaratish qayta yuborilganda duplikat yo‘q |
| T03 | Aralash + keyingi to‘lov | Boshlang‘ich va keyingi to‘lov bir martadan; oxirgi qoldiq bilan status mos |
| T04 | Bir xil key/payload, timeoutdan keyin retry | Bitta payment va bir xil original natija |
| T05 | Bir key bilan boshqa summa/valyuta/sale | Konflikt, barcha summalar o‘zgarishsiz |
| T06 | Parallel bir xil key | Faqat bitta commit |
| T07 | Parallel boshqa keylar bilan qoldiqdan ortiq to‘lov | Satrlik lock, aniq rad javobi; manfiy qarz yoki yashirin kesish yo‘q |
| T08 | Boshqa kanaldan bir dalil, boshqa key | Ishonchli dalil raqami duplikatni to‘sadi; haqiqiy ikkita teng summa faqat o‘xshashligi uchun rad etilmaydi |
| T09 | Payment/proyeksiya/audit yozishda majburiy xato | Barchasi rollback; yarim to‘lov yo‘q |
| T10 | Ruxsatsiz yozish/replay yoki boshqa sale keyi | Ruxsat xatosi; hujjat ma’lumoti ochilmaydi |
| T11 | UZS hujjatga USD, noto‘g‘ri aniqlik yoki manfiy summa | Rad; avtomatik FX yoki jim normalizatsiya yo‘q |
| T12 | API, bot va UI orqali bir xil to‘lov jarayoni | Bir xil qoida/natija; kalitsiz eski yo‘lga yashirin qaytish yo‘q |
| T13 | Statusni to‘lovsiz paid qilish urinishlari | Yangi tasdiqlangan rejimda pul qoidalarini chetlab o‘tish bloklanadi |
| T14 | #85 kabi paid, ammo payment yo‘q | Unknown; 0 deb yoki hujjatning to‘liq summasi deb avtomatik tasdiqlanmaydi |
| T15 | #61/#63/#71 kabi tarixiy correction | Pul hisobiga kirmaydi; oldingi/keyingi holat kuzatiladi |
| T16 | paid_amount bilan payment jami farqi | Farq ko‘rsatiladi; avtomatik backfill, paid yoki pendingga o‘tkazish yo‘q |
| T17 | Haqiqiy refund va noto‘g‘ri qayd reversal | Originalga bog‘lanadi, ikkisi turlicha izohlanadi; ikki marta reversal bloklanadi |
| T18 | Orphan, duplicate, legacy mixed currency, noma’lum sana | Alohida istisno; yo‘qotish, nomdan taxminiy birlashtirish yoki to‘liq jami yo‘q |
| T19 | Bir dalil bilan historical importni qayta bajarish | Qator/payment ko‘paymaydi; ayni audit mapping saqlanadi |
| T20 | Ko‘chirishdan keyingi yangi to‘lov bilan rollback mashqi | Yangi to‘lov yo‘qolmaydi, ikki martalanmaydi |
| T21 | Sana chegarasi va eski mahalliy vaqt | +5 ikki marta qo‘llanmaydi; haqiqiy to‘lov davri va qayd davri ajratiladi |
| T22 | Mijoz xulosasi, qarz, moliya, savdo tarixi | Bir manbaga tayanadi; eventlar to‘lovga qo‘shilmaydi; unknown to‘liq jami ko‘rinishini bloklaydi |
| T23 | Savdo, ombor, maosh, mashina regressiyasi | To‘lov amali tovarni qayta ko‘chirmaydi; mavjud operatsion natijalar buzilmaydi |

Har tafovut uchun: hujjat va dalil IDsi, davr/holat vaqti, valyuta, kutilgan
qiymat, qayd etilgan qiymat, farq, tasdiqlangan/ehtimoliy sabab, ishonch,
taklif etilayotgan amal va uni tasdiqlash holati qayd etiladi.
Yetarli dalil bo‘lmasa farq “hisoblanmagan”; nol emas.

## 11. Qabul mezoni

Bir xil pul hodisasi bitta hisob manbasida bir marta; naqd/aralash/keyingi
to‘lovlar bir xil qoida bilan; ruxsat va atomiklik barcha kanallarda bir xil;
tarixiy noaniqliklar yashirilmagan; #85 tashqi dalilsiz o‘zgarmagan;
noaniq jami/foyda/qoldiq tasdiqlanmagan. Testlar va tarixiy dry-run natijasi
hisobot qilingandan keyingina keyingi amal uchun alohida ruxsat so‘raladi.
