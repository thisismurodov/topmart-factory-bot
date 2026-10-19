# Top Mart General Finance — 3-bosqich: real ma’lumotlarni solishtirish

## 1. Holat va qat’iy chegara

2026-10-19. 2-bosqich qabul qilingan. Ushbu hujjat — tekshiruv rejasi va
kod/hujjat tahlili natijasi; real biznes raqamlari tasdiqlangan hisobot emas.

O‘rganilgan manbalar:
- `docs/topmart-finance-phase2-results.md`;
- `docs/topmart-finance-startup-audit.md`;
- `artifacts/api-server/src/lib/topmartFinance.ts`;
- `artifacts/api-server/src/lib/topmartFinanceDocuments.ts`;
- mavjud savdo yozish yo‘llari va ombor/distribution schema ta’riflari.

Bu bosqichda kod, schema, registr, FIFO, qarz/balans tizimi o‘zgartirilmadi.
Production API yoki Railway bazasiga ulanilmadi. Deploy, restart, migratsiya,
test-server ishga tushirish, haqiqiy hujjatlarni import qilish yoki ularga
yozish bajarilmadi. Startup xavflarini tuzatish ushbu rejaning vazifasi emas.

**Real solishtirish holati: Ma’lumot yetarli emas.** Bir davr uchun tasdiqlangan
birlamchi hujjatlar, boshlang‘ich/yakuniy qoldiqlar va ular bilan bir vaqtdagi
tizim eksporti hali ushbu tekshiruvga bog‘lanmagan. Oldingi suratlar hamda
kelib chiqishi/davri tekshirilmagan eski zaxira fayllari to‘liq joriy dalil
sifatida olinmaydi. Ular asosida yo‘qolgan summa yoki qoldiq taxmin qilinmaydi.

## 2. Manbalar, formulalar va qamrov

T = tanlangan davr; S = eksport/qoldiqning aniq holat vaqti.
Timestamp hujjatlar uchun T: Toshkent vaqti bilan boshlanish kuni 00:00 dan
yakuniy kundan keyingi kun 00:00 gacha, yuqori chegara kiritilmaydi.
Distribution eski matn sanalari saqlangan kalendar sanasi bo‘yicha olinadi:
timezone kelib chiqishi tekshirilmaguncha qo‘shimcha soat siljitilmaydi.

| Ko‘rsatkich | Amaldagi manba va hujjat zanjiri | Formula va davr | Valyuta/birlik | To‘liqlik / tekshirish chegarasi |
|---|---|---|---|---|
| Diyor xaridlari | `sales`, `sale_items`; `distribution.topmart_config` dagi mijoz VA markaziy ombor bilan bog‘lash; Diyor kirim hujjati | T dagi tegishli `sales.total_amount` yig‘indisi; har valyuta alohida | `sales.currency` | Qisman: hujjat statusi, qaytarish/tuzatish va to‘liq tarixni tashqi dalil bilan tekshirish kerak |
| Tashqi xaridlar | `distribution.topmart_external_purchase_receipts`; `reference`, mahsulot, yetkazib beruvchi, `stock_movement_id` → `stock_movements` | T dagi `received_at`, faqat tegishli C-03; Σ `total_cost` | Manba modeli UZS | Qayd etilgan hujjatlar; to‘lov yoki yetkazib beruvchi qarzi emas. Barcha real xaridlar kiritilgani isbotlanmagan |
| Diyorga to‘lovlar | `sale_payments.sale_id` → Top Martga tegishli `sales`; `sale_events` yordamchi tarix; bank/kassa tasdig‘i mustaqil dalil | T dagi Σ `sale_payments.amount`, valyuta kesimida | `sale_payments.currency` | Qisman: dastlabki `paid_amount` uchun alohida to‘lov yozuvi bo‘lmasligi mumkin; event pul o‘tganini mustaqil isbotlamaydi |
| Diyor oldidagi qarz | Shu konfiguratsiyaga bog‘langan `sales` | S da har satr: `max(0, debt_amount > 0 ? debt_amount : total_amount − coalesce(paid_amount,0))`; valyuta kesimida yig‘ish | `sales.currency` | Amaldagi qoida, mustaqil tasdiq emas; hujjatlashtirilgan to‘lov bilan tekshiriladi |
| Top Mart savdolari | `distribution.savdolar` → `savdo_tafsilot`, `dokonlar`; mijoz savdo hujjati | T dagi `active/posted` sarlavhalar Σ `jami_summa`; null status hozir active sifatida olinadi | Model UZS | Qayd etilgan savdo; hujjat satrlari bilan jami, bekor qilish va qaytarish ta’siri alohida tekshiriladi |
| Mijoz qarzi | `distribution.nasiya` → `savdo_id`/`dokon_id`; mijoz bilan tasdiqlangan solishtirma | S dagi musbat `qoldiq` yig‘indisi | Model UZS | Joriy qoldiq; T oxiridagi qarz emas. Manfiy/nol istisnolar alohida ko‘riladi |
| Mijoz avansi | `distribution.mijoz_balans` → do‘kon | S dagi musbat `balans` yig‘indisi | Model UZS | Alohida majburiyat; savdo daromadi yoki avtomatik qarz chegirmasi emas |
| Pul yig‘imi | `distribution.pul_olish` → do‘kon; to‘lov tasdig‘i | T dagi Σ `summa` | Model UZS | Qisman; naqd savdo, avans sarfi va qarz to‘lovi bilan to‘liq bog‘lanishi isbotlanmagan |
| Ombor harakati | `stock_movements`: IN/OUT/TRANSFER/BASELINE, `from_warehouse_id`, `to_warehouse_id`, `reference`, `reason`; `inventory`; xarid kirimi; `topmart_label_receipts`, `vehicle_handoffs`, `vehicle_sale_allocations` | Ombor/SKU bo‘yicha tasdiqlangan boshlang‘ich miqdor + haqiqiy kirim − haqiqiy chiqim; transfer yo‘nalishiga ko‘ra hisoblanadi. `inventory` bilan ayni S da solishtiriladi | Dona VA kg alohida, pul emas | `inventory` joriy snapshot. BASELINE qayta sanash bo‘lsa, oddiy kirim sifatida ikkinchi marta qo‘shilmaydi. To‘liq harakat/sanoq tarixi kerak |
| Hujjatga bog‘langan tashqi tannarx | `topmart_external_cost_allocations` → kirim ID/mahsulot va aniq `savdo_tafsilot`/`savdolar` | T dagi active/posted sotuvlarga mavjud Σ `allocated_cost` | UZS, manbadagi aniqlik saqlanadi | Qisman; yangi FIFO hisoblanmaydi. Diyor tovarlari, qaytarishlar va yetishmayotgan taqsimotlar umumiy tannarxni tasdiqlashga yo‘l bermaydi |
| Ombor qiymati / foyda | Yuqoridagi to‘liq kirim–sotuv–qoldiq–tannarx dalillari | Nazorat formulasi: mos davr/valyutadagi sof savdo − to‘liq tasdiqlangan tannarx; sof foyda uchun tegishli xarajatlar ham kerak | Valyutalar alohida | **Ma’lumot yetarli emas**; joriy narx, 12% ustama yoki miqdor asosida tarixiy tannarx/foyda taxmin qilinmaydi |

Muhim: dashboarddagi “Bazada qayd etilgan” holati auditorlik tasdig‘i emas.
Hujjat IDsi topilishi uning to‘g‘ri yoki davrdagi barcha hujjatlar mavjudligini
isbotlamaydi. Joriy snapshot va davr ko‘rsatkichlari bir xil S/Tsiz solishtirilmaydi.

## 3. Nazorat paketi: bajarishdan oldin kerak bo‘ladigan dalillar

Birinchi to‘plam uchun bitta yopilgan ish kuni tanlanadi, lekin uning boshlang‘ich
qarz/avans/ombor qoldig‘ini ham tasdiqlash kerak. Hozir davr tanlanmagan.

1. Diyor va tashqi yetkazib beruvchilarning kirim hujjatlari: raqam, sana,
   mahsulot/SKU, dona/kg, birlik narx, jami, valyuta, qabul qilingan ombor.
2. Diyorga to‘lovlar: bank yoki kassa tasdig‘i, sana/valyuta, qaysi hujjatga
   ajratilgani; bir to‘lov bir nechta kirimni yopsa, ajratish dalili.
3. Top Mart savdo cheklari/nakladnoylari va mijoz to‘lovlari; alohida avans
   kelishi va sarflanishi; qarzning boshlang‘ich/yakuniy tasdig‘i.
4. Kirim, chiqim, transfer, qaytarish, bekor qilish va tuzatish hujjatlari;
   bog‘langan asl hujjat; C-03/mashina sanog‘i va sanoqning aniq vaqti.
5. Xuddi shu davr/holatdagi tizim eksporti: konfiguratsiya, hujjat IDlari,
   satrlar, statuslar, vaqtlar, valyutalar va yuqoridagi bog‘lanishlar.
   Export faqat oddiy dashboard jami emas, tekshiriladigan tafsilotlarni ham berishi kerak.
6. Mas’ul shaxs tasdiqlagan ro‘yxat: to‘plam to‘liqmi, qaysi hujjatlar yo‘q,
   qaysi qoldiq hali tasdiqlanmagan? Yetishmagan hujjat nol deb olinmaydi.

Manifestda fayl nomi, checksum, kelib chiqishi, eksport vaqti/timezone, davr,
qatorlar soni va to‘liqlik bayonoti saqlanadi. Bank hisob raqamlari va shaxsiy
ma’lumotlar hisobotga ko‘chirilmaydi; zarur bo‘lsa anonimlashtirilgan doimiy
belgilar bilan bog‘lanishlar saqlanadi. Maxfiy hujjatlar/DB nusxalari Gitga
qo‘shilmaydi. Ushbu markdown fayl moliyaviy registr emas.

## 4. Ajratilgan muhitdagi nazorat tartibi — hozir ishga tushirilmagan

- Productionga ulanmasdan, vakolatli shaxs taqdim etgan o‘zgarmas eksport va
  hujjat nusxalaridan foydalanish. Avval asl hujjat bo‘yicha kutilgan miqdor/summa,
  undan keyin tizim qiymatini aniqlash; dashboard formulasini ikki marta bajarish
  mustaqil solishtirish hisoblanmaydi.
- Tekshiruvning boshlang‘ich usuli: eksport fayllarini offline, faqat o‘qib
  solishtirish. Asl fayl o‘zgarmaydi. Alohida oldindan tayyorlangan test DB mavjud
  bo‘lsa, manzil faqat loopback ekanini tekshirish va READ ONLY tranzaksiya ishlatish.
- **Oldingi API rigini haqiqiy hujjatlar nusxasi bilan shunchaki ishga tushirmaslik:**
  initDb, importdagi migratsiya, paid_amount tuzatishi, FIFO qayta taqsimoti yoki
  backfill dalilning o‘zini o‘zgartirishi mumkin. INSERT paytida trigger ham
  avtomatik hisoblashni ishga tushirishi mumkin.
- Hozir hech qanday server, initializer, restore/import, trigger sozlamasi yoki
  migratsiya bajarilmaydi. Baza tayyorlash/import yoki API orqali yangi tekshiruv
  uchun bunday amallar talab qilinsa, oldin alohida usul va ruxsat olinadi.
- T/S, valyuta, SKU, ombor, hujjat statusi va birliklar mos kelgach taqqoslash.
  Nom o‘xshashligidan avtomatik birlashtirish yo‘q. Qadoq va dona almashtirilmaydi.
- Pulni decimal aniqlikda solishtirish; UI yumaloqlash farqi alohida yoziladi.
  Manbadagi 3.123456 va ekrandagi 3.12 ni yashirin buxgalteriya tafovuti deb
  qabul qilmaslik; ikkala ko‘rinishni saqlash. Kelishilmagan tolerans qo‘llanmaydi.
- Natija faqat kuzatilgan to‘plamga taalluqli bo‘ladi. To‘plamning 100% mosligi
  productiondagi barcha tarixning 100% to‘liqligini anglatmaydi.

## 5. Solishtirish ssenariylari

Barcha ssenariylar holati: **tayyorlangan, haqiqiy dalillar bilan bajarilmagan**.
Raqamlar hujjatlardan olinadi, bu rejada taxminiy biznes summalari belgilanmaydi.

| ID | Nazorat | Kerakli dalil va kutilgan munosabat |
|---|---|---|
| R01 | Xarid ≠ to‘lov | Bitta Diyor kirimi va boshqa sanada qisman to‘lov. Xarid kirim sanasida, to‘lov o‘z sanasida, valyutalar alohida. `paid_amount` va to‘lov hujjatlari o‘rtasidagi farq izohlanadi, yig‘ib qo‘shilmaydi |
| R02 | Tashqi xarid va ombor | Yetkazib beruvchi hujjati → kirim reference → stock_movement_id. Summa, dona, kg, C-03 mos. Shu xaridni Diyor xaridiga yoki Top Mart savdosiga qo‘shmaslik |
| R03 | Qarz va avans ikki marta hisoblanmasligi | Boshlang‘ich tasdiq, nasiya savdosi, to‘lov, avans kelishi/sarfi, yakuniy tasdiq. To‘lovni qoldiqdan ikkinchi marta ayirmaslik; avans sarfini yangi pul/daromad deb olmaslik |
| R04 | Bekor qilish va qaytarish | Asl hujjat + bekor/tuzatish yoki qaytarish dalili; tovar va pul ta’siri alohida. Diyor kirimi, tashqi kirim va distribution savdosi uchun alohida tekshiruv; bir xil status mexanizmi bor deb taxmin qilmaslik |
| R05 | Hisoblarning ajratilishi | Top Martga tegishli Diyor hujjati va boshqa Diyor mijozining hujjati. Faqat konfiguratsiyadagi mijoz VA omborga mos kirimni xaridga olish. Diyor maoshi/ishlab chiqarish xarajatini Top Martga qo‘shmaslik |
| R06 | Kirim → transfer → sotuv → tannarx | Asl kirim, etiketka/kirim tasdig‘i, final mashina topshirishi, sotuv satri, mavjud taqsimot. Har bog‘lanish ID/SKU/dona/kg bilan tekshiriladi; yetishmagan bog‘lanish “Ma’lumot yetarli emas” |
| R07 | Ombor qaytarishi ≠ mijoz qaytarishi | Mashinadan C-03ga qaytarish ichki joylashuv o‘zgarishi; mijoz qaytarishi yoki yetkazib beruvchiga qaytarish boshqa voqea. Har birining tasdiqlangan fizik va moliyaviy ta’sirini alohida ko‘rish |
| R08 | UZS va USD | Ikki valyutadagi kirim/to‘lovlar; valyuta jami alohida. Valyuta yo‘q/notanish yoki hujjatlar o‘zaro turli valyutada bo‘lsa tekshiruv to‘xtaydi; avtomatik kurs yoki jami yo‘q |
| R09 | Tarix uzilishi | Yetishmagan boshlang‘ich saldo, taqsimot yoki kirim/to‘lov hujjati. Faqat mavjud hujjatlar subtotalini qisman deb belgilash; to‘liq qarz, ombor qiymati, pul yoki foyda tasdiqlanmaydi |
| R10 | Sana chegaralari | Davr boshidan oldin/keyin va oxirgi kun chegarasidagi hujjatlar. Offsetli vaqtni bir marta Tashkentga o‘girish; eski mahalliy vaqtni qayta +5 qilmaslik. S snapshotni T oxiri bilan tenglashtirmaslik |
| R11 | Takror, yetim yozuv, birlik | Bir hujjatning nusxasi, takror reference, topilmagan parent, o‘xshash nomli ikki SKU, kg/dona/qadoq. Bir xil hujjatning satrlari va alohida haqiqiy operatsiyalarni ajratish; avtomatik o‘chirish/birlashtirish yo‘q |
| R12 | Sarlavha, satrlar va qamrov | Savdo hujjati jami bilan tafsilotlar yig‘indisini solishtirish; mavjud chegirma/tuzatish dalilisiz tenglashtirmaslik. Qisman taqsimlangan tannarxni barcha savdodan ayirib foyda chiqarmaslik |

## 6. Hozirgi solishtirish natijalari va ochiq tafovutlar

Quyidagilar — kod/hujjat tahlili natijasida topilgan tekshiruv nuqtalari.
**Tasdiqlangan real moliyaviy tafovutlar soni aniqlanmagan**, “0 ta” deb
hisobot berilmaydi. Jadvaldagi chiziq nol emas — hisoblash uchun dalil yo‘q.

| ID | Kutilgan qiymat / qoida | Mavjud qiymat / kuzatuv | Farq | Sabab / ehtimol | Ishonchlilik holati |
|---|---|---|---|---|---|
| D01 | Haqiqiy Diyor kirimlari, status/tuzatish dalillari hisobga olingan summa | Summa olinmagan; query mijoz+ombor+sanani filtrlaydi, kirim statusini filtrlamaydi | Aniqlanmagan | Statuslarning biznes ma’nosi va qaytarish tarixi tekshirilishi kerak; bu o‘z-o‘zidan noto‘g‘ri summa isboti emas | Kod kuzatuvi tasdiqlangan; biznes qiymati yetarli emas |
| D02 | Tasdiqlangan to‘lov hujjatlari va saldo o‘zgarishi mos | Summa olinmagan; `paid_amount` va `sale_payments` alohida manba; startup eski paid yozuvlarni to‘ldirishi mumkin | Aniqlanmagan | Boshlang‘ich to‘lov uchun hujjat bo‘lmasligi mumkin | Qisman manba; pul o‘tishi tasdiqlanmagan |
| D03 | Bekor/qaytarilgan operatsiyaning tasdiqlangan ta’siri bir marta | Savdo cancelled statusi querydan chiqariladi; barcha turdagi qaytarishlarning to‘liq moliyaviy ta’siri isbotlanmagan | Aniqlanmagan | Savdo bekori va fizik qaytarish bir xil hodisa emas | Biznes dalili yetarli emas |
| D04 | Aynan bir S vaqtdagi mijoz qarzi/avansi va mustaqil saldo | API joriy nasiya/balansni, yig‘imni esa T davr bo‘yicha beradi | Hisoblanmaydi | Turli vaqt asoslari va yetishmagan boshlang‘ich/link tarixi | Avtomatik solishtirish natijasi mavjud emas |
| D05 | To‘liq kirim–chiqim–sanoq va tarixiy tannarx mosligi | Joriy inventory va qisman tashqi cost allocations mavjud; real summalar olinmagan | Aniqlanmagan | BASELINE, transfer, qaytarish, Diyor tannarxi va yo‘qolgan taqsimotlar qamrovi noma’lum | Umumiy qiymat/foyda: Ma’lumot yetarli emas |
| D06 | Har valyuta bo‘yicha to‘g‘ri hujjat jami | Diyor/to‘lovlar currency bo‘yicha guruhlanadi; distribution/tashqi xarid modeli UZS | Aniqlanmagan | Real USD hujjati UZS modeliga qanday kiritilganini hujjatsiz bilib bo‘lmaydi | Texnik ajratish bor, real valyuta mosligi tekshirilmagan |
| D07 | Barcha davr hujjatlari qamrovi tasdiqlangan jami | Eksport, nazorat davri va to‘liqlik tasdig‘i hali yo‘q | Hisoblanmaydi | Dalil to‘plami yetishmaydi | Ma’lumot yetarli emas |

Oldingi 20 moliyaviy tekshiruv, 171 regressiya va 2 sana testi — faqat sun’iy
test ma’lumotlaridagi texnik dalil. Ular bu bosqichda qayta bajarilmadi.
Oldingi 1000 / 60.25 / 200 / 100 UZS raqamlari haqiqiy biznes summalari emas
va yuqoridagi “mavjud qiymat” kataklariga ko‘chirilmaydi.

## 7. Har bir real tafovut uchun qayd shakli

`ID | ko‘rsatkich | tashkilot | T/S | hujjat/fayl/satr | tizim IDsi |
SKU/ombor | birlik/valyuta | kutilgan qiymat | mavjud qiymat |
farq | sabab | sabab dalili | ishonchlilik | tekshiruvchi izohi`

- Farq = mavjud − kutilgan; faqat bir xil davr/holat, birlik va valyutada.
- Biri yo‘q yoki qamrov boshqacha bo‘lsa, farq = **hisoblanmagan**, nol emas.
- Sabab: tasdiqlangan yoki ehtimoliy deb alohida belgilanadi; taxmin dalil emas.
- Holatlar: **mos — faqat ko‘rilgan to‘plam**, **tafovut tasdiqlangan**,
  **tekshiruv talab qiladi**, **Ma’lumot yetarli emas**.
- Texnik qoida, hujjatlar to‘plami qamrovi va biznes summasiga ishonch alohida
  baholanadi. Yetim/takror hujjatlar yashirilmaydi, avtomatik tuzatilmaydi.

## 8. Yakunlash mezoni va keyingi ruxsat chegarasi

Real tekshiruv faqat hujjatlar va bir xil vaqtdagi eksport taqdim etilgach
bajarilishi mumkin. Har bir summa hujjatgacha kuzatiladi, qamrov va ochiq
tafovutlar rahbarga alohida ko‘rsatiladi. Tasdiq faqat ko‘rilgan davr/valyuta/
ombor/hujjatlar to‘plamiga beriladi; butun tizim tarixiga umumlashtirilmaydi.

To‘liq tannarx, xarajat yoki saldo dalili yo‘q bo‘lsa, foyda/qoldiq
**Ma’lumot yetarli emas** holatida qoladi. Keyingi kod, startup, migratsiya,
ma’lumot tuzatish yoki production amali bu hujjat bilan ruxsat etilmaydi:
avval real solishtirish hisoboti, keyin alohida reja va tasdiq kerak.
