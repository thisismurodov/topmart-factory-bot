---
name: Real sanoqda nomlarni almashtirish usuli
description: Egasi tanlagan konteyner sanog'i usuli — eski nomlarni o'chirish, sanoqdagi nomni kg + qop soni bilan qo'yish
---
Egasi (2026-11-27): sanalgan konteynerdagi BARCHA eski nomlar o'chiriladi, sanoqdagi nomlar qo'yiladi; eski→yangi moslik so'ralmaydi, nomlar aralashtirilmaydi. Narx/profilni egasi dashboardda o'zi to'ldiradi. Boshqa konteynerlardagi nomlar va kglar tegilmaydi — ularga navbat kelganda xuddi shu usul.
**Why:** egasi aytdi: «edit» deganda mahsulot profilini tahrirlashni nazarda tutgan, nomlarni moslashtirishni emas.
**How to apply:** bitta txn: eski inventar qatori → OUT physical_count_adjustment + audit DELETE; eski products/raw_materials faqat boshqa joyda qoldig'i bo'lmasa o'chiriladi; yangi products (in_sales/in_production=false, narx 0), inventory.quantity = qop/o'ram soni, weight_kg = kg. Aynan bir xil nom bo'lsa profili saqlanadi. Namuna: scripts/sql/physical-count-c18-c19-c20-2026-11-27.py.
Egasi (2026-11-28) kengaytirdi: to'liq qayta boshlash — sanalMAGAN konteynerlardagi eski nomlar/qoldiqlar ham hozir o'chiriladi (ular noma'lum); katalogda faqat real sanalgan joylar nomlari. Har kuni bitta konteyner sanaladi, egasi kechqurun profilini to'g'rilaydi; yangi sanoqda avval sanalgan mahsulot bilan bir xil nom → o'sha ID/SKU (dublikat nom bo'lmasin). Bo'limlar ham real qoldiq bilan boshlanadi. Cutover: yakshanba kechqurun, chiqim dushanbadan.
Egasi talabi: kirim/chiqimda kg so'ralsa qop soni ham so'ralsin (bot hali buni qilmaydi — kg rejimi quantity'ni yangilamaydi).
Egasi (2026-11-28, cutoverdan keyin): sanoq nomlari qoladi, qoldig'i 0 bo'lgan eski katalog nomlari (masalan Yashil PP TWS Strupa 16 talik ↔ Yashil Strupa 16 talik) hozircha birlashtirilMAYDI — agentlar/Top Mart sotuvi uzilmasin. Faqat C-03 yoki DM-001 da QOLDIG'I bor mahsulot sanalgan mahsulot bilan bir xil bo'lsa → sanalgan nomga birlashtiriladi; o'xshash nomni egasi tasdiqlashi shart, prod yozuvdan oldin reja + GO.
