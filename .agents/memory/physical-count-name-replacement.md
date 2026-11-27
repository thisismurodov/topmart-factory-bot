---
name: Real sanoqda nomlarni almashtirish usuli
description: Egasi tanlagan konteyner sanog'i usuli — eski nomlarni o'chirish, sanoqdagi nomni kg + qop soni bilan qo'yish
---
Egasi (2026-11-27): sanalgan konteynerdagi BARCHA eski nomlar o'chiriladi, sanoqdagi nomlar qo'yiladi; eski→yangi moslik so'ralmaydi, nomlar aralashtirilmaydi. Narx/profilni egasi dashboardda o'zi to'ldiradi. Boshqa konteynerlardagi nomlar va kglar tegilmaydi — ularga navbat kelganda xuddi shu usul.
**Why:** egasi aytdi: «edit» deganda mahsulot profilini tahrirlashni nazarda tutgan, nomlarni moslashtirishni emas.
**How to apply:** bitta txn: eski inventar qatori → OUT physical_count_adjustment + audit DELETE; eski products/raw_materials faqat boshqa joyda qoldig'i bo'lmasa o'chiriladi; yangi products (in_sales/in_production=false, narx 0), inventory.quantity = qop/o'ram soni, weight_kg = kg. Aynan bir xil nom bo'lsa profili saqlanadi. Namuna: scripts/sql/physical-count-c18-c19-c20-2026-11-27.py.
Egasi talabi: kirim/chiqimda kg so'ralsa qop soni ham so'ralsin (bot hali buni qilmaydi — kg rejimi quantity'ni yangilamaydi).
