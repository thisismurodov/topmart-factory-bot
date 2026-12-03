---
name: Kurtka eshish bo'limlari — mahsulot bo'yicha stavka
description: Egasi bergan Kurtka 1/2 mahsulotlari, ranglari va kg stavkalari (2026-12-03)
---
Eshish stavkasi bo'limga emas, MAHSULOTGA bog'liq (egasi, 2026-12-03):
- PP 3 x 1200 D (xomashyo Polipropilen 1200 D) — 1500 so'm/kg. Ranglar: Oq, Qora, Sariq, Qizil, Yashil, Ko'k.
- PP 2 x 1500 D (xomashyo Polipropilen 1500 D) — 900 so'm/kg.
Ikkala bo'lim (Kurtka 1: 2 ishchi, Kurtka 2: 2 ishchi) ikkala mahsulotni ham ishlab chiqarishi mumkin; summa bo'limdagi ishchilarga teng bo'linadi. Hozir Kurtka 1 — 3 x 1200, Kurtka 2 — 2 x 1500; keyin xomashyo almashsa, o'zgaradi.
**Why:** egasi qoidasi; bo'lim stavkasi qo'yilsa, bo'lim boshqa mahsulotga o'tganda maosh noto'g'ri bo'ladi.
**How to apply:** Kurtka rollari product_rate_pooled (Reja ip kabi), stavka products.rate da (rate_type kg). Eski PP 2 x 1500 nomlari dona birlikda va arxivda — birlikni aralashtirmasdan hal qilish.

**Live since 2026-12-03:** Kurtka 1/2 lines, role `eshish` (product_rate_pooled), products `PP <Rang> 3 x 1200` + `PP Oq 2 x 1500` (kg, line_id NULL), recipes 1 kg ← 1 kg raw; dept start stock via daily_count.
- Never give pooled members the `producer` role: init_db (bot + API) flips any config role whose members also hold `producer` to 'individual' → pay breaks. Batch line comes from the enterer's product_rate_pooled membership instead.
- These are the only recipes since the 2026-12-01 pause (owner asked for Kurtka deduction).
