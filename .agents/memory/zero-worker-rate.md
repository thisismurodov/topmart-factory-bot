---
name: Ishchi narxi 0 qoidasi
description: Qaysi mahsulotlar "ishchi narxi yo'q" hisoblanadi; bot va API qoidasi egizak
---
"Ishchi narxi yo'q" = faol + in_production + rate<=0 VA maosh products.rate'dan olinadi (PRODUCT_RATE; config'siz ROLE_BASED_KG; product_rate_pooled liniya). Liniya stavkasi bilan to'lanadigan ROLE_BASED_KG mahsulotlar kirmaydi.
**Why:** narxi 0 mahsulot partiyasi ishchiga jim 0 so'm yozardi (2026-12-03). Narxni faqat egasi kiritadi.
**How to apply:** SQL bot (database.py) va API (products.ts) da bir xil; parity testi bor — birini o'zgartirsang ikkinchisini ham. Bot hozir ogohlantirib tasdiq so'raydi (bloklamaydi).
