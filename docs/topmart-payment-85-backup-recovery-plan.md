# Top Mart #85 — yangi backup va tiklashni tekshirish rejasi

Sana: 2026-10-19. **Faqat reja. Bajarish ruxsati berilmagan.**
Backup yaratish, export, yangi xizmat, tiklash, production yozuvi,
deploy/restart/migratsiya ushbu hujjat bilan boshlanmaydi.

## 1. Mavjud dalil

Foydalanuvchi yuborgan 17:43 va 17:45 skrinshotlarda:
- `sunny-expression` / `production` / `Postgres`;
- `postgres-volume`;
- `Pre-Security-Patch Backup`, `1 month ago`, `3.86 GB`;
- `No backup schedule`;
- `Point-in-time recovery is off`;
- backup qatorida Restore va Delete backup, alohida details sahifasi ko‘rinmaydi.

Bu kamida bitta eski backup UI’da borligini tasdiqlaydi. Aniq sana, ID,
backupning to‘liqligi va tiklanishi tasdiqlanmagan. “1 month ago” vaqtini
aniq kalendar sanaga aylantirmaymiz. Ko‘rsatilgan yoshiga ko‘ra u 17-oktabrda
yaratilgan #85ning hozirgi holatini qamrash uchun yetarli emas.

Manba: `docs/topmart-payment-85-production-preflight.md` va o‘sha hujjatdagi
Railway service/environment/volume identifikatorlari.

## 2. Ruxsatlar bir-biridan alohida

| Bosqich | Keyin talab qilinadigan ruxsat | Avtomatik ruxsat bermaydigan amal |
|---|---|---|
| A | Aynan tegishli production volume uchun yangi backup yaratish | Restore, deploy, PITR, #85ga yozish |
| B | Kelishilgan recovery usulini ajratilgan muhitda tekshirish; zarur bo‘lsa aniq chegaralangan ma’lumot exporti | Production volume almashtirish, boshqa mijozlar ma’lumotlarini ko‘chirish |
| C | Dalillar qabul qilingach, #85ning to‘rtta maydonini va auditini bitta tranzaksiyada tuzatish | Boshqa hujjat, schema, startup yoki umumiy payment accounting o‘zgarishi |

Hozir faqat ushbu rejani tayyorlashga ruxsat bor.

## 3. A bosqich — yangi Railway backup

**Faqat A uchun aniq tasdiqdan keyin:**

1. Loyiha/environment/service va volume avvalgi identifikatorlarga mosligini
   qayta tekshirish. Boshqa PostgreSQL servisiga o‘tib ketmaslik.
2. Hozirgi pending/staged changesni tekshirish; begona o‘zgarishlar bo‘lsa
   ularni qo‘llamaslik. Production tuzatish hali boshlanmaydi.
3. Tegishli Postgres → Backups → **New backup** orqali faqat backup yaratish.
   Bu infra/storage amali: vaqtinchalik yuk va qo‘shimcha xarajat bo‘lishi
   mumkin. “Mutlaqo ta’sirsiz” deb va’da berilmaydi.
4. Dialog boshqa konfiguratsiya, volume almashtirish, Deploy yoki restart
   talab qilsa — tasdiqlamasdan to‘xtash. `Enable PITR`, `Restore`, `Delete`
   ishlatilmaydi; avtomatik jadval ham hozirgi scopega kirmaydi.
5. Backup jarayoni tugaganini tekshirish. Faqat yangi qator paydo bo‘lishini
   muvaffaqiyatli, usable backup deb qabul qilmaslik. Mavjud UI/API imkoniyati
   doirasida completion holati, aniq vaqt, ID, expiration va volume-instance
   bog‘lanishini olish; ochilmasa bu maydonlarni “tasdiqlanmagan” deb qoldirish.
6. Dalillarni hisobotga qo‘shish. Backup uchun tanlangan service, volume,
   yaratilish vaqti va tekshiruvchi ko‘rsatiladi; credential saqlanmaydi.

**A natijasi:** joriy backup mavjudligiga dalil. Bu hali tiklanishi
isbotlangan yoki #85ga yozishga ruxsat berilgan degani emas.

## 4. B bosqich — qaysi tiklash tekshiriladi?

### B1. Railway volume backupining o‘zini tiklash

Rasmiy hujjat: <https://docs.railway.com/volumes/backups>.
Unga ko‘ra restore faqat o‘sha project/environment ichida; yangi volume
mounti staged change bo‘ladi, yakuniy Deploy xizmatni redeploy qiladi.

Shuning uchun “yangi test environmentga shu snapshotni restore qilamiz”
degan yo‘l hozir tasdiqlanmagan. Restore tugmasini sinab ko‘rish ham mumkin
emas — u allaqachon infratuzilma o‘zgarishini boshlaydi.

**B1 boshlanish sharti:** aynan shu backupni original production mount,
service va trafikni o‘zgartirmaydigan ajratilgan nishonga tiklash uchun
rasmiy qo‘llab-quvvatlanadigan yo‘l tasdiqlanishi kerak. Bir project ichida
ikkinchi service yaratishning o‘zi bunday kafolat emas.

Agar bu yo‘l tasdiqlanmasa, **B1 BLOCKED** qoladi. Yangi backup borligi bilan
uning real tiklash sinovi o‘rnini bosmaymiz; productionda restore qilmaymiz.

### B2. #85 uchun chegaralangan mantiqiy tiklash paketi — alohida taklif

Maqsad bitta hujjatni xavfsiz tuzatish bo‘lgani uchun, B1dan alohida,
kamroq ma’lumot ko‘chiradigan usul ko‘rib chiqilishi mumkin:

1. Alohida ruxsat bilan read-only, izchil snapshotdan **faqat #85ning**
   to‘liq sales qatori, itemlari, paymentlari, eventlari va zarur
   mijoz/ombor/config identifikatorlarini olish. Bo‘sh payments holati ham
   manifestda aniq yoziladi. Butun DB yoki boshqa mijozlarni export qilmaslik.
2. Paketga DB/service identifikatori, vaqt, row version, schema mosligi,
   qator sonlari va checksumlar qo‘shish. Nusxani Git, Library, public
   katalog yoki deploy tarkibiga kiritmaslik. Saqlash joyi, kirish huquqi,
   shifrlash va saqlash muddati ruxsatdan oldin kelishiladi.
3. Production credentiallarisiz ajratilgan lokal PostgreSQLda mos test
   schema tayyorlash. API/bot/workerlarni productionga ulab ochmaslik.
   PG18 manbasi bilan versiya mosligini tekshirish; PG16 vositasi bilan
   PG18 bazasini to‘liq dump qilishga tayanmaslik.
4. Paketni shu test bazasiga tiklash; ID, numeric aniqlik, sana, NULL,
   FK bog‘lanishlari va barcha qatorlarni original paket bilan solishtirish.
   Ishlamasa “restore tasdiqlangan” deb belgilanmaydi.
5. Faqat lokal nusxada tuzatish, rollback va kompensatsion qaytarishni
   tekshirish. Paketdagi eski eventlarni o‘zgartirmaslik; haqiqiy keyingi
   production operatsiyalarini eski holat bilan bosib yubormaslik qoidasini
   qaytarish rejasida saqlash.

**B2 isbotlaydigan narsa:** aynan #85 paketini tiklash mumkinligi.
**B2 isbotlamaydigan narsa:** Railway snapshotining yoki butun bazaning
tiklanishi. B2ni B1 o‘rniga qabul qilish — foydalanuvchining alohida,
ongli qarori. Hozir mavjud xavfsizlik mezoni avtomatik yengillashtirilmaydi.
Oldingi sun’iy 27 hujjatli test real #85 recovery paketi sinovi emas.

## 5. #85ga yozishga tayyorlik mezoni

Quyidagilar bajarilmaguncha C bosqichiga o‘tilmaydi:

- A bo‘yicha aniq backup dalili olingan;
- B1 muvaffaqiyatli isbotlangan **yoki** foydalanuvchi B2ning chegarasini
  tushunib aynan shu bir hujjat uchun recovery mezoni sifatida qabul qilgan
  va B2 testi muvaffaqiyatli tugagan;
- #85ning to‘rtta maydoni, customer/warehouse va payment dalillari
  yangi read-only tekshiruvda kutilgan holatga mos;
- backup/export va yozuv oralig‘idagi yangi operatsiyalar/race xavfi
  nazorat qilinishi aniq; eski snapshotni ko‘r-ko‘rona qaytarish yo‘q;
- haqiqiy ijrochi, audit sababi va rollback tartibi belgilangan;
- foydalanuvchining **production yozuvi uchun alohida yakuniy tasdig‘i** bor.

Qolgan 26 hujjatni qayta o‘qish va 27 hujjat jami summasini tekshirish
ham kelgusi ruxsat doirasida aniq ko‘rsatiladi; B2 exportiga ular avtomatik
qo‘shilmaydi. Kutilgan 80 402 176 UZS yangi qonuniy operatsiyalarni e’tiborsiz
qoldirib majburan hosil qilinmaydi.

## 6. Tavsiya va hozirgi yakun

Avval faqat **A — yangi backup yaratish** uchun alohida ruxsat olish.
Keyin uning dalilini ko‘rsatib to‘xtash; B1ning haqiqiy izolyatsiya yo‘li
tasdiqlanmasa, B2ni alohida muhokama qilish. A, B va Cni bir ruxsat bilan
avtomatik davom ettirish tavsiya etilmaydi.

Hozir faqat ushbu reja va preflightdagi skrinshot dalili yangilandi.
Railwayga yangi so‘rov yoki production SQL ulanishi, backup/export,
service start, test, tiklash, deploy, restart, migratsiya yoki #85ga yozuv
bajarilmadi.
