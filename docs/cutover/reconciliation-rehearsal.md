# Reconciliation hisoboti — repetitsiya 20261128-041737

Manba: production bazaning read-only nusxasi (lokal klon). Prod bazaga hech narsa yozilmagan.

## Xulosa

- Ombor qatorlari (joy × mahsulot): **359**, oldin/keyin farq qilgan: **0**
- Jami kg: oldin 223118.6110481310136060 → keyin 223118.6110481310136060; jami dona/qop: 305441.000 → 305441.000
- Xomashyo katalogi: 24 ta; moslik: EXACT 12, REVIEW_UNIT_OR_DUP 1, REVIEW_NORMALIZED 0, REVIEW_SIMILAR 0, NEW_PRODUCT 11
- Qo'lda tekshirish ro'yxati: **1** ta nom
- Katalog ichidagi yozilishi farqli dublikatlar: **0**
- Ledgerda bor, lekin mahsulot katalogida yo'q nomlar: **153** nom, 3510 qator

## 1. Qo'lda tekshirish ro'yxati (avtomatik birlashtirilmaydi)

| Xomashyo nomi | Sabab | Nomzodlar |
|---|---|---|
| Qop ip 800 gramm | birlik mos emas yoki dublikat | #90 Qop ip 800 gramm (dona) |

Yangi mahsulot sifatida ochiladigan xomashyolar (katalogda o'xshashi yo'q):

- FDY Polyester (Raw)
- Polipropilen CF 1000D Ko'k
- Polipropilen CF 1000D Oq
- Polipropilen CF 1000D Qizil
- Polipropilen CF 1000D Qora
- Polipropilen CF 1000D Sariq
- Polipropilen CF 1000D Yashil
- Polipropilen CF 1500D Ko'k
- Polipropilen CF 1500D Qizil
- Polipropilen CF 1500D Qora
- Polipropilen CF 1500D Sariq

## 2. Konteyner qoldig'i va xomashyo ustuni farqi

`current_stock` — eski xomashyo ustuni; «konteyner kg» — omborlardagi real qoldiq. Rejaga ko'ra ochilish qoldig'i konteynerdan olinadi, eski ustun ko'chirilmaydi.

| Xomashyo | Eski ustun | Konteyner kg | Farq |
|---|---:|---:|---:|
| 0.4 mm Babin K/Qora | 1826.500 | 1826.50 | 0.000 |
| 0.4 mm Babin Sariq | 8827.100 | 8827.10 | 0.000 |
| 0.5 mm Babin Qora | 2334.300 | 3238.00 | -903.700 |
| 0.5 mm Babin Sariq | -345.700 | 1065.50 | -1411.200 |
| 0.6 mm Babin Sariq | 5139.600 | 5139.60 | 0.000 |
| 1-5 metr Sholcha Sariq | 44298.000 | 44298.00 | 0.000 |
| FDY Igna Strupa | 6104.400 | 6104.40 | 0.000 |
| FDY Polyester (Raw) | 7980.000 | 7980.00 | 0.000 |
| Passport Tola ip | 648.500 | 648.50 | 0.000 |
| Polipropilen CF 1000D Ko'k | 3840.000 | 3630.00 | 210.000 |
| Polipropilen CF 1000D Oq | 7200.000 | 6030.00 | 1170.000 |
| Polipropilen CF 1000D Qizil | 3720.000 | 3330.00 | 390.000 |
| Polipropilen CF 1000D Qora | 10461.000 | 10461.00 | 0.000 |
| Polipropilen CF 1000D Sariq | 5460.000 | 5460.00 | 0.000 |
| Polipropilen CF 1000D Yashil | 1020.000 | 1020.00 | 0.000 |
| Polipropilen CF 1500D Ko'k | 2970.000 | 2790.00 | 180.000 |
| Polipropilen CF 1500D Qizil | 3540.000 | 3300.00 | 240.000 |
| Polipropilen CF 1500D Qora | 7310.000 | 7310.00 | 0.000 |
| Polipropilen CF 1500D Sariq | 2880.000 | 2730.00 | 150.000 |
| Qop ip 1 kg | 14000.000 | 14000.00 | 0.000 |
| Qop ip 800 gramm | 2140.000 | 1890.00 | 250.000 |
| Qop ip Qizil 2 kg | 760.950 | 760.95 | 0.000 |
| Qop ip Yashil 2 kg | 2261.000 | 2261.00 | 0.000 |
| Sholcha Maloshni | 22127.000 | 22127.00 | 0.000 |

## 3. Katalogda yo'q nomlar (product_id bog'lashni to'xtatadi)

| Jadval | Nom | Qatorlar | Xomashyo katalogida | Yozilishi o'xshash mahsulot |
|---|---|---:|---|---|
| public.production_labels.product_name | Reja ip Sapojniy 30 gramm | 2000 | yo‘q |  |
| public.production_labels.product_name | Nuxta Rangli Katta | 415 | yo‘q |  |
| public.production_labels.product_name | Nuxta qizil kichik | 235 | yo‘q |  |
| public.production_labels.product_name | Sariq Arqon Ikki Qavat | 193 | yo‘q |  |
| public.production_labels.product_name | Nuxta qizil o’rta | 145 | yo‘q |  |
| public.stock_movements.product | Sariq Arqon Ikki Qavat | 43 | yo‘q |  |
| public.batches.product | Sariq Arqon Ikki Qavat | 42 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Oq | 11 | ha |  |
| public.sale_items.product_name | PP 2 x 1500 OQ | 10 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1500D Ko'k | 8 | ha |  |
| public.stock_movements.product | Polipropilen CF 1500D Qizil | 7 | ha |  |
| public.sale_items.product_name | Shlanka PP / Oq | 6 | yo‘q |  |
| public.stock_movements.product | PP 2 X 1500 / OQ | 6 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Qizil | 6 | ha |  |
| public.stock_movements.product | Polipropilen CF 1500D Sariq | 6 | ha |  |
| public.sale_items.product_name | PP 2 X 1500 / OQ | 5 | yo‘q |  |
| public.sale_items.product_name | Ikki Qavatli Arqon Oq Pp | 5 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Ko'k | 5 | ha |  |
| public.stock_movements.product | Ikki Qavat Arqon / 4 kg | 5 | yo‘q |  |
| public.stock_movements.product | Polyamide 144 | 5 | yo‘q |  |
| public.stock_movements.product | Ikki Qavat Arqon / 5 kg | 5 | yo‘q |  |
| public.sale_items.product_name | Dvaynoy 5 Kg | 4 | yo‘q |  |
| public.sale_items.product_name | Shlanka Polyamid | 4 | yo‘q |  |
| public.stock_movements.product | Alpinist 14 mm | 4 | yo‘q |  |
| public.stock_movements.product | Nuxta Rangli Katta | 4 | yo‘q |  |
| public.stock_movements.product | Passport Strupa 24 talik | 4 | yo‘q |  |
| public.stock_movements.product | Ikki Qavat Arqon / 6 kg | 4 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1500D Qora | 4 | ha |  |
| public.stock_movements.product | Alpinist 16 mm | 4 | yo‘q |  |
| public.stock_movements.product | Polyamide 144 oq TWS | 4 | yo‘q |  |
| public.stock_movements.product | Passport Strupa 16 talik | 4 | yo‘q |  |
| public.batches.product | Nuxta Rangli Katta | 3 | yo‘q |  |
| public.inventory.product | Sholcha Sariq | 3 | yo‘q |  |
| public.sale_items.product_name | Ikki Qavat Arqon / 4 kg | 3 | yo‘q |  |
| public.sale_items.product_name | Tortqi Polyamide | 3 | yo‘q |  |
| public.sale_items.product_name | Ikki Qavat Arqon / 5 kg | 3 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY / OQ | 3 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY | 3 | yo‘q |  |
| public.stock_movements.product | Qop ip Qizil | 3 | yo‘q |  |
| public.stock_movements.product | Qop ip Yashil | 3 | yo‘q |  |
| public.stock_movements.product | Nuxta qizil kichik | 3 | yo‘q |  |
| public.stock_movements.product | Passport Xom BCF | 3 | yo‘q |  |
| public.stock_movements.product | Polyamide Oq 187 TWS | 3 | yo‘q |  |
| public.stock_movements.product | Sholcha Sariq | 3 | yo‘q |  |
| public.stock_movements.product | Polyamide Cord 0.3mm | 3 | yo‘q |  |
| public.stock_movements.product | Shlanka PP / Oq | 3 | yo‘q |  |
| public.batches.product | Nuxta qizil kichik | 2 | yo‘q |  |
| public.inventory.product | Sariq Arqon Ikki Qavat | 2 | yo‘q |  |
| public.inventory.product | Ikki Qavat Arqon / 4 kg | 2 | yo‘q |  |
| public.inventory.product | Ikki Qavat Arqon / 6 kg | 2 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1500D Qora | 2 | ha |  |
| public.inventory.product | Ikki Qavat Arqon / 5 kg | 2 | yo‘q |  |
| public.inventory.product | Sholcha Oq | 2 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY/Yashil | 2 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY/ Ko'k | 2 | yo‘q |  |
| public.sale_items.product_name | PP 2 x 1500 / Sariq | 2 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY / QIzil | 2 | yo‘q |  |
| public.sale_items.product_name | Ikki Qavat Arqon / 6 kg | 2 | yo‘q |  |
| public.sale_items.product_name | Shakar 1.5 kg | 2 | yo‘q |  |
| public.sale_items.product_name | Shlanka PP / Rangli | 2 | yo‘q |  |
| public.sale_items.product_name | Polipropilen Oq 2 x 1500 | 2 | yo‘q |  |
| public.sale_items.product_name | 5 mm Gibrid Lenta | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka FDY/ Ko'k | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 10 mm Ko‘k | 2 | yo‘q |  |
| public.stock_movements.product | Neylon 210D / 45 | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 10 mm Yashil | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 14 mm Qora | 2 | yo‘q |  |
| public.stock_movements.product | Rossiya Tros | 2 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Sariq | 2 | ha |  |
| public.stock_movements.product | Toshkent Oq 16 mm Ichi Oq PP TWS — 50 metr | 2 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Qora | 2 | ha |  |
| public.stock_movements.product | FDY Polyester (Raw) | 2 | ha |  |
| public.stock_movements.product | Ustki 187 TWS Oq ichki Zubr 16 mm Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Ustki Gilam Ichki Sariq Polyamide | 2 | yo‘q |  |
| public.stock_movements.product | Nuxta qizil o’rta | 2 | yo‘q |  |
| public.stock_movements.product | Polyamide Ko‘k 187 TWS | 2 | yo‘q |  |
| public.stock_movements.product | Tortqi Polyamide | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka FDY / Qora | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka FDY / QIzil | 2 | yo‘q |  |
| public.stock_movements.product | Ustki Oq TWS ichki Polyamide Oq Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Strupa Sari | 2 | yo‘q |  |
| public.stock_movements.product | Polipropilen CF 1000D Yashil | 2 | ha |  |
| public.stock_movements.product | Toshkent Arqon 14 mm Oq — 100 metr | 2 | yo‘q |  |
| public.stock_movements.product | FDY Tros Aralash | 2 | yo‘q |  |
| public.stock_movements.product | Neylon 210D / 60 | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Qora 14 mm Ichi Oq PP TWS | 2 | yo‘q |  |
| public.stock_movements.product | Alpinist 20 mm | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka FDY / OQ | 2 | yo‘q |  |
| public.stock_movements.product | Sholcha Oq | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon Qora 16 mm Ichki Polyamide Sariq | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 12 mm Sariq | 2 | yo‘q |  |
| public.stock_movements.product | Alpinist 12 mm | 2 | yo‘q |  |
| public.stock_movements.product | 5 mm Gibrid Lenta | 2 | yo‘q |  |
| public.stock_movements.product | Qora Rang | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 14 mm Qizil | 2 | yo‘q |  |
| public.stock_movements.product | Neylon 210D / 90 | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka FDY/Yashil | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 16 mm Qora | 2 | yo‘q |  |
| public.stock_movements.product | Ikki Qavat Arqon Rangli | 2 | yo‘q |  |
| public.stock_movements.product | Usti gilam ichki Sariq Polyamide Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Qora 14 mm Ichki Sariq | 2 | yo‘q |  |
| public.stock_movements.product | Yashil PP TWS Strupa 24 talik | 2 | yo‘q |  |
| public.stock_movements.product | Polyamide Sariq 187 TWS | 2 | yo‘q |  |
| public.stock_movements.product | Kanob Aralash 20 metr | 2 | yo‘q |  |
| public.stock_movements.product | FDY Fil Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Ustki PP xom ichki Polyamide Oq Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Oq 14 mm — Bir qavat | 2 | yo‘q |  |
| public.stock_movements.product | PP 2 X 1500 / Qizil | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 12 mm Qora Ichki Polyamide Sariq | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 16 mm Oq | 2 | yo‘q |  |
| public.stock_movements.product | Shlanka PP / Rangli | 2 | yo‘q |  |
| public.stock_movements.product | Alpinist 25 mm | 2 | yo‘q |  |
| public.stock_movements.product | Ustki 187 TWS Oq ichki Strupa 14 mm Arqon | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 16 mm Ko‘k | 2 | yo‘q |  |
| public.stock_movements.product | Polyamide Qizil 187 TWS | 2 | yo‘q |  |
| public.stock_movements.product | Sariq Polyester Strupa 16 talik | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 12 mm Qizil | 2 | yo‘q |  |
| public.stock_movements.product | Alpinist 10 mm | 2 | yo‘q |  |
| public.stock_movements.product | Toshkent Arqon 16 mm Oq — 50 metr | 2 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta shakar kichik | 1 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta O’rta Pushti | 1 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta qizil kichik | 1 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta Rangli Katta | 1 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta Shakar Katta | 1 | yo‘q |  |
| distribution.vehicle_stock_targets.product_name | Nuxta qizil o’rta | 1 | yo‘q |  |
| public.batches.product | Nuxta qizil o’rta | 1 | yo‘q |  |
| public.batches.product | Reja ip Sapojniy 30 gramm | 1 | yo‘q |  |
| public.inventory.product | Shlanka FDY/Yashil | 1 | yo‘q |  |
| public.inventory.product | Shlanka FDY/ Ko'k | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1500D Qizil | 1 | ha |  |
| public.inventory.product | Qop ip - 120 talik | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1500D Ko'k | 1 | ha |  |
| public.inventory.product | Ikki Qavat Arqon Rangli | 1 | yo‘q |  |
| public.inventory.product | Nuxta Rangli Katta | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1500D Sariq | 1 | ha |  |
| public.inventory.product | Polipropilen CF 1000D Sariq | 1 | ha |  |
| public.inventory.product | Polipropilen CF 1000D Qora | 1 | ha |  |
| public.inventory.product | FDY Polyester (Raw) | 1 | ha |  |
| public.inventory.product | PP 2 X 1500 / OQ | 1 | yo‘q |  |
| public.inventory.product | Qop ip - 80 talik | 1 | yo‘q |  |
| public.inventory.product | Sholcha | 1 | yo‘q |  |
| public.inventory.product | Qop Ip - 100 talik | 1 | yo‘q |  |
| public.inventory.product | Nuxta qizil o’rta | 1 | yo‘q |  |
| public.inventory.product | Tortqi Polyamide | 1 | yo‘q |  |
| public.inventory.product | Reja ip Sapojniy 30 gramm | 1 | yo‘q |  |
| public.inventory.product | Shlanka FDY / Qora | 1 | yo‘q |  |
| public.inventory.product | Shlanka FDY / QIzil | 1 | yo‘q |  |
| public.inventory.product | PP 2 X 1500 / Qizil | 1 | yo‘q |  |
| public.inventory.product | Polyamide 144 | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1000D Oq | 1 | ha |  |
| public.inventory.product | Strupa Sari | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1000D Yashil | 1 | ha |  |
| public.inventory.product | Nuxta qizil kichik | 1 | yo‘q |  |
| public.inventory.product | Polyamide Cord 0.3mm | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1000D Qizil | 1 | ha |  |
| public.inventory.product | Shlanka FDY / OQ | 1 | yo‘q |  |
| public.inventory.product | Reja ip PP / 50 gr | 1 | yo‘q |  |
| public.inventory.product | Shlanka PP / Rangli | 1 | yo‘q |  |
| public.inventory.product | Kurtka Tros 4-5 kg | 1 | yo‘q |  |
| public.inventory.product | 5 mm Gibrid Lenta | 1 | yo‘q |  |
| public.inventory.product | Qora Rang | 1 | yo‘q |  |
| public.inventory.product | Polipropilen CF 1000D Ko'k | 1 | ha |  |
| public.inventory.product | Shlanka PP / Oq | 1 | yo‘q |  |
| public.sale_items.product_name | 0.5 Kg qazi ip | 1 | yo‘q |  |
| public.sale_items.product_name | QopIp/100 | 1 | yo‘q |  |
| public.sale_items.product_name | Strupa 16 talik / Oq | 1 | yo‘q |  |
| public.sale_items.product_name | Qop ip - 120 talik | 1 | yo‘q |  |
| public.sale_items.product_name | Ikki Qavat Arqon Rangli | 1 | yo‘q |  |
| public.sale_items.product_name | 5 mm -  Qalin Shakar | 1 | yo‘q |  |
| public.sale_items.product_name | Qop ip Yashil 100 talik | 1 | yo‘q |  |
| public.sale_items.product_name | Babin Qora 0.5 mm | 1 | yo‘q |  |
| public.sale_items.product_name | Shunur oq / Salafan | 1 | yo‘q |  |
| public.sale_items.product_name | Rossiya Tros | 1 | yo‘q |  |
| public.sale_items.product_name | Zubr Lenta | 1 | yo‘q |  |
| public.sale_items.product_name | Tulpor Lenta 2,5 sm | 1 | yo‘q |  |
| public.sale_items.product_name | Lomboz 50 metr | 1 | yo‘q |  |
| public.sale_items.product_name | Tros Rossiya Aralash | 1 | yo‘q |  |
| public.sale_items.product_name | Shakar Lenta 1.8 kg | 1 | yo‘q |  |
| public.sale_items.product_name | PoliPropilen Sariq Kurtka | 1 | yo‘q |  |
| public.sale_items.product_name | PP 2 x 1500 / Qora | 1 | yo‘q |  |
| public.sale_items.product_name | Qop ip - 80 talik | 1 | yo‘q |  |
| public.sale_items.product_name | 5 mm Tulpor | 1 | yo‘q |  |
| public.sale_items.product_name | Tros Kurtka 3-4 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Kanob Aralash | 1 | yo‘q |  |
| public.sale_items.product_name | Shakar 2.8 | 1 | yo‘q |  |
| public.sale_items.product_name | Qop Ip - 100 talik | 1 | yo‘q |  |
| public.sale_items.product_name | PP 2 x 1500 / Ko'k | 1 | yo‘q |  |
| public.sale_items.product_name | Shlanka FDY / Qora | 1 | yo‘q |  |
| public.sale_items.product_name | PP 2 x 1500 / Yashil | 1 | yo‘q |  |
| public.sale_items.product_name | PP 2 X 1500 / Qizil | 1 | yo‘q |  |
| public.sale_items.product_name | Shlanka Polyamide | 1 | yo‘q |  |
| public.sale_items.product_name | Kanob | 1 | yo‘q |  |
| public.sale_items.product_name | Polyamide 144 | 1 | yo‘q |  |
| public.sale_items.product_name | Tros Qora/sariq | 1 | yo‘q |  |
| public.sale_items.product_name | Strupa Sari | 1 | yo‘q |  |
| public.sale_items.product_name | Strupa 100 metr oq pp | 1 | yo‘q |  |
| public.sale_items.product_name | 20 METR RANGLI ingichka | 1 | yo‘q |  |
| public.sale_items.product_name | Polyamide Cord 0.3mm | 1 | yo‘q |  |
| public.sale_items.product_name | Salafan Strupa | 1 | yo‘q |  |
| public.sale_items.product_name | PP 2 x 1500 / Qizil | 1 | yo‘q |  |
| public.sale_items.product_name | Lenta Kaptiva | 1 | yo‘q |  |
| public.sale_items.product_name | Tulpor 80 metr | 1 | yo‘q |  |
| public.sale_items.product_name | Reja Ip 100 gramm | 1 | yo‘q |  |
| public.sale_items.product_name | Reja ip PP / 60 gr | 1 | yo‘q |  |
| public.sale_items.product_name | 3.5 sm lik pp oq lenta | 1 | yo‘q |  |
| public.sale_items.product_name | Lenta Rangli 2.5 sm | 1 | yo‘q |  |
| public.sale_items.product_name | Xb Arqon 50 metr | 1 | yo‘q |  |
| public.sale_items.product_name | Reja Ip 50 gramm | 1 | yo‘q |  |
| public.sale_items.product_name | Tros Kurtka 5-6 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Babin Sariq 0.5 mm | 1 | yo‘q |  |
| public.sale_items.product_name | Qop Ip 100 talik | 1 | yo‘q | Qop ip 100 talik |
| public.sale_items.product_name | 5 mm - Yupqa shakar | 1 | yo‘q |  |
| public.sale_items.product_name | Reja ip PP / 40 gr | 1 | yo‘q |  |
| public.sale_items.product_name | Kurtka Tros 4-5 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Tulpor Rangli 80 metr | 1 | yo‘q |  |
| public.sale_items.product_name | Reja Ip 30 gramm | 1 | yo‘q |  |
| public.sale_items.product_name | Sariq Dvaynoy 6 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Dvaynoy 4 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Shakar 100 metr 2.8 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Tros FIl | 1 | yo‘q |  |
| public.sale_items.product_name | Kurtka Tros 2-3 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Reja ip PP / 80 gr | 1 | yo‘q |  |
| public.sale_items.product_name | Qora Rang | 1 | yo‘q |  |
| public.sale_items.product_name | Dvaynoy 6 kg | 1 | yo‘q |  |
| public.sale_items.product_name | Cord Maloshni | 1 | yo‘q |  |
| public.sale_items.product_name | Sariq Babin 0.4 mm | 1 | yo‘q |  |
| public.stock_movements.product | Qop ip - 120 talik | 1 | yo‘q |  |
| public.stock_movements.product | Babin Qora 0.5 mm | 1 | yo‘q |  |
| public.stock_movements.product | Qop ip - 80 talik | 1 | yo‘q |  |
| public.stock_movements.product | Reja ip PP / 50 gr | 1 | yo‘q |  |
| public.stock_movements.product | Kurtka Tros 4-5 kg | 1 | yo‘q |  |
| public.stock_movements.product | Sholcha | 1 | yo‘q |  |
| public.stock_movements.product | Qop Ip - 100 talik | 1 | yo‘q |  |
| public.stock_movements.product | Reja ip Sapojniy 30 gramm | 1 | yo‘q |  |
| public.stock_movements.product | Babin Sariq 0.5 mm | 1 | yo‘q |  |

## 5. Joy × mahsulot: eski va yangi qoldiq

| Joy | Mahsulot | Eski dona/qop | Eski kg | Yangi dona/qop | Yangi kg | Mos | Katalogda |
|---|---|---:|---:|---:|---:|---|---|
| Ayvon 1 | Gilam tros kurtka tros | 308.000 | 1550.66 | 308.000 | 1550.66 | ✓ | ✓ |
| Ayvon 1 | Ikki Qavat Arqon | 4 kg | 415.000 | 1492.56 | 415.000 | 1492.56 | ✓ | ✓ |
| Ayvon 1 | Ikki Qavat Arqon | 5 kg | 204.000 | 902.35 | 204.000 | 902.35 | ✓ | ✓ |
| Ayvon 1 | Ikki Qavat Arqon | 6 kg | 110.000 | 589.30 | 110.000 | 589.30 | ✓ | ✓ |
| Ayvon 1 | Ikki Qavat Arqon 7 kg | 307.000 | 1909.10 | 307.000 | 1909.10 | ✓ | ✓ |
| Ayvon 1 | Nuxta Arqon Katta | 30.000 | -15.0 | 30.000 | -15.0 | ✓ | ✓ |
| Ayvon 1 | Nuxta Arqon Kick | 110.000 | 0.0 | 110.000 | 0.0 | ✓ | ✓ |
| Ayvon 1 | Nuxta Arqon O'rta | 106.000 | 0.0 | 106.000 | 0.0 | ✓ | ✓ |
| Ayvon 1 | Nuxta Lenta Kichik | 90.000 | -4.5 | 90.000 | -4.5 | ✓ | ✓ |
| Ayvon 1 | Nuxta Lenta O'rta | 260.000 | -3.0 | 260.000 | -3.0 | ✓ | ✓ |
| Ayvon 1 | Sariq Arqon Ikki Qavat | 193.000 | 617.26 | 193.000 | 617.26 | ✓ | ✗ |
| Ayvon 2 | 10x10 Strupa Rangli | 3650.000 | -1319.5 | 3650.000 | -1319.5 | ✓ | ✓ |
| Ayvon 2 | Nuxta Arqon Kick | 80.000 | -5.0 | 80.000 | -5.0 | ✓ | ✓ |
| Ayvon 2 | Zumrad 16 MM | 60.000 | 1069.80 | 60.000 | 1069.80 | ✓ | ✓ |
| Ayvon 2 | Zumrad 22 MM | 60.000 | 1866.4 | 60.000 | 1866.4 | ✓ | ✓ |
| Ayvon 2 | Zumrad White 20 mm | 140.000 | 3842.95 | 140.000 | 3842.95 | ✓ | ✓ |
| C-01 | Sholcha | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-01 | Sholcha Maloshni | 0.000 | 22127.00 | 0.000 | 22127.00 | ✓ | ✓ |
| C-01 | Sholcha Oq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-02 | Rangli 2.5 sm ikki qavat lenta | 0.000 | 863.45 | 0.000 | 863.45 | ✓ | ✓ |
| C-02 | Reels Lenta | 0.000 | 1380.85 | 0.000 | 1380.85 | ✓ | ✓ |
| C-02 | Shroki 3.5 Oq | 0.000 | 603.00 | 0.000 | 603.00 | ✓ | ✓ |
| C-02 | Shroki 3.5 sm lenta | 0.000 | 723.90 | 0.000 | 723.90 | ✓ | ✓ |
| C-02 | Tahoe Lenta | 0.000 | 197.80 | 0.000 | 197.80 | ✓ | ✓ |
| C-02 | Tulpor Lenta Aralash | 0.000 | 556.40 | 0.000 | 556.40 | ✓ | ✓ |
| C-02 | Tulpor Lenta Ko‘k | 0.000 | 227.05 | 0.000 | 227.05 | ✓ | ✓ |
| C-02 | Tulpor Lenta Oq | 0.000 | 424.20 | 0.000 | 424.20 | ✓ | ✓ |
| C-02 | Tulpor lenta qizil | 0.000 | 287.00 | 0.000 | 287.00 | ✓ | ✓ |
| C-02 | Tulpor Lenta Yashil | 0.000 | 1071.35 | 0.000 | 1071.35 | ✓ | ✓ |
| C-03 | 10x10 Strupa Rangli | 970.000 | 113.80 | 970.000 | 113.80 | ✓ | ✓ |
| C-03 | 20 x 5 strupa | 145.000 | 33.35 | 145.000 | 33.35 | ✓ | ✓ |
| C-03 | Arzon Lenta 85 metr | 0.000 | 8.25 | 0.000 | 8.25 | ✓ | ✓ |
| C-03 | Bo’yin Qimmat | 15.000 | 15 | 15.000 | 15 | ✓ | ✓ |
| C-03 | Ekran Kichik | 500.000 | 18.3 | 500.000 | 18.3 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon | 4 kg | 0.000 | 29.50 | 0.000 | 29.50 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon | 5 kg | 0.000 | 14.75 | 0.000 | 14.75 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon | 6 kg | 0.000 | 36.2 | 0.000 | 36.2 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon 7 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon Sariq | 3 kg | 0.000 | 42.25 | 0.000 | 42.25 | ✓ | ✓ |
| C-03 | Ikki Qavat Arqon Sariq | 5 kg | 0.000 | 18.55 | 0.000 | 18.55 | ✓ | ✓ |
| C-03 | Kaptiva | 0.000 | 127.20 | 0.000 | 127.20 | ✓ | ✓ |
| C-03 | Kurtka 2-3 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Kurtka 3-4 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Kurtka 5-6 kg | 0.000 | 94.65 | 0.000 | 94.65 | ✓ | ✓ |
| C-03 | Lebyotka 3 tonnalik | 1.000 | 1.85 | 1.000 | 1.85 | ✓ | ✓ |
| C-03 | Lebyotka 5 tonna | 5.000 | 15.25 | 5.000 | 15.25 | ✓ | ✓ |
| C-03 | Lebyotka ikkitalik qora | 11.000 | 9.90 | 11.000 | 9.90 | ✓ | ✓ |
| C-03 | Lebyotka ikkitalik yashil | 3.000 | 4.50 | 3.000 | 4.50 | ✓ | ✓ |
| C-03 | Lebyotka kichik 5 metrli | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Lebyotka Oddiy arqonli | 3.000 | 3.90 | 3.000 | 3.90 | ✓ | ✓ |
| C-03 | Lebyotka Qora O’zi Tortar Mexanizm | 1.000 | 0.70 | 1.000 | 0.70 | ✓ | ✓ |
| C-03 | Leska 100 gramm | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Leska 65 gramm | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Leska Qopli | 0.000 | 0.0000 | 0.000 | 0.0000 | ✓ | ✓ |
| C-03 | Novinka Kichik | 0.000 | 380.90 | 0.000 | 380.90 | ✓ | ✓ |
| C-03 | Nuxta Arqon Katta | 50.000 | 15.0 | 50.000 | 15.0 | ✓ | ✓ |
| C-03 | Nuxta Arqon Kick | 50.000 | 5 | 50.000 | 5 | ✓ | ✓ |
| C-03 | Nuxta Arqon O'rta | 15.000 | 4.50 | 15.000 | 4.50 | ✓ | ✓ |
| C-03 | Nuxta Lenta Katta | 50.000 | 20 | 50.000 | 20 | ✓ | ✓ |
| C-03 | Nuxta Lenta Kichik | 50.000 | 10.50 | 50.000 | 10.50 | ✓ | ✓ |
| C-03 | Nuxta Lenta O'rta | 15.000 | 3.0 | 15.000 | 3.0 | ✓ | ✓ |
| C-03 | Nuxta qizil kichik | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-03 | Nuxta qizil o’rta | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-03 | Nuxta Rangli Katta | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-03 | Nuxta Toza Katta | 10.000 | 10 | 10.000 | 10 | ✓ | ✓ |
| C-03 | Nuxta Toza Kichik | 50.000 | 50 | 50.000 | 50 | ✓ | ✓ |
| C-03 | Nuxta Toza O'rta | 30.000 | 30 | 30.000 | 30 | ✓ | ✓ |
| C-03 | Perchatka Aranrivi Rezinkali | 330.000 | 23.1 | 330.000 | 23.1 | ✓ | ✓ |
| C-03 | Perchatka Kofe | 380.000 | 18.24 | 380.000 | 18.24 | ✓ | ✓ |
| C-03 | Perchatka Qora Nuxta | 468.000 | 11.70 | 468.000 | 11.70 | ✓ | ✓ |
| C-03 | Perchatka Salat | 624.000 | 24.96 | 624.000 | 24.96 | ✓ | ✓ |
| C-03 | Perchatka Zebra | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Po’kak | 0.000 | 24.00 | 0.000 | 24.00 | ✓ | ✓ |
| C-03 | Po’kak Kiloli 5 kg | 0.000 | 38.50 | 0.000 | 38.50 | ✓ | ✓ |
| C-03 | Qop 50 x 90 | 500.000 | 18.9 | 500.000 | 18.9 | ✓ | ✓ |
| C-03 | Qop ekran Katta | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Qop ip 100 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Qop ip 800 gramm | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Qop ip 80 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Qop Katta Rangli | 50.000 | 7.3 | 50.000 | 7.3 | ✓ | ✓ |
| C-03 | Qop Ko'k Palasa | 0.000 | 0.0 | 0.000 | 0.0 | ✓ | ✓ |
| C-03 | Qop Sariq | 0.000 | 0.00 | 0.000 | 0.00 | ✓ | ✓ |
| C-03 | Rangli 50 metr ( Tulpor) | 0.000 | 0.00 | 0.000 | 0.00 | ✓ | ✓ |
| C-03 | Reels | 0.000 | 25.80 | 0.000 | 25.80 | ✓ | ✓ |
| C-03 | Reja ip 100 gr / Qora | 320.000 | 32.0000 | 320.000 | 32.0000 | ✓ | ✓ |
| C-03 | Reja ip 100 gr / Sariq | 320.000 | 32.0000 | 320.000 | 32.0000 | ✓ | ✓ |
| C-03 | Reja ip 30 gr / Qora | 800.000 | 24.00000 | 800.000 | 24.00000 | ✓ | ✓ |
| C-03 | Reja ip 30 gr / Sariq | 600.000 | 18 | 600.000 | 18 | ✓ | ✓ |
| C-03 | Reja ip 50 gr / Qora | 200.000 | 10 | 200.000 | 10 | ✓ | ✓ |
| C-03 | Reja ip 50 gr / Sariq | 50.000 | 2.50000 | 50.000 | 2.50000 | ✓ | ✓ |
| C-03 | Reja ip PP 115 gramm | 410.000 | 45.10 | 410.000 | 45.10 | ✓ | ✓ |
| C-03 | Reja Ip PP / 30 gr | 800.000 | 24 | 800.000 | 24 | ✓ | ✓ |
| C-03 | Reja ip PP 50 gramm | 150.000 | 7.5 | 150.000 | 7.5 | ✓ | ✓ |
| C-03 | Reja ip PP 80 gramm | 120.000 | 9.6 | 120.000 | 9.6 | ✓ | ✓ |
| C-03 | Shakar | 0.000 | 84.40 | 0.000 | 84.40 | ✓ | ✓ |
| C-03 | Shlanka Polipropilen CF Oq | 0.000 | 14.40 | 0.000 | 14.40 | ✓ | ✓ |
| C-03 | Sholcha Sariq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-03 | Shroki 3.5 | 0.000 | 97.35 | 0.000 | 97.35 | ✓ | ✓ |
| C-03 | Shroki 3.5 Oq | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Strupa Oq 100 metr | 0.000 | 14.80 | 0.000 | 14.80 | ✓ | ✓ |
| C-03 | Strupa Sariq | 0.000 | 59.50 | 0.000 | 59.50 | ✓ | ✓ |
| C-03 | Taroq Britva | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Taroq Panshaxa | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Taroq Perchatka | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Taroq Yumaloq 4 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Taroq Yumaloq 5 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Taroq Yumaloq 6 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-03 | Tulpor | 0.000 | 16.50 | 0.000 | 16.50 | ✓ | ✓ |
| C-03 | Vayenni Qop | 0.000 | 0.000 | 0.000 | 0.000 | ✓ | ✓ |
| C-04 | Eshma Xitoy Strupa PP Oq TWS | 0.000 | 230.85 | 0.000 | 230.85 | ✓ | ✓ |
| C-04 | Polipropilen CF 1000D Yashil | 0.000 | 1020.00 | 0.000 | 1020.00 | ✓ | ✗ |
| C-04 | Polipropilen CF 1500D Qora | 0.000 | 3250.00 | 0.000 | 3250.00 | ✓ | ✗ |
| C-04 | PP Oq TWS Strupa 12 talik | 0.000 | 766.55 | 0.000 | 766.55 | ✓ | ✓ |
| C-04 | Strupa Salafan | 0.000 | 375.80 | 0.000 | 375.80 | ✓ | ✓ |
| C-04 | XB Strupa | 0.000 | 349.90 | 0.000 | 349.90 | ✓ | ✓ |
| C-04 | Yashil PP TWS Strupa 16 talik | 0.000 | 160.20 | 0.000 | 160.20 | ✓ | ✓ |
| C-05 | 0.6 mm Babin Sariq | 0.000 | 4616.50 | 0.000 | 4616.50 | ✓ | ✓ |
| C-05 | Gilam tros kurtka tros | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-05 | Ikki Qavat Arqon / 4 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-05 | Ikki Qavat Arqon | 4 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-05 | Ikki Qavat Arqon / 5 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-05 | Ikki Qavat Arqon | 5 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| C-05 | Ikki Qavat Arqon / 6 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-05 | Kurtka Tros 4-5 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-05 | Qop ip 1 kg | 0.000 | 14000.00 | 0.000 | 14000.00 | ✓ | ✓ |
| C-05 | Sariq Arqon Ikki Qavat | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-06 | Shlanka Polipropilen CF Ko‘k | 0.000 | 612.500 | 0.000 | 612.500 | ✓ | ✓ |
| C-06 | Shlanka Polipropilen CF Oq | 0.000 | 570.200 | 0.000 | 570.200 | ✓ | ✓ |
| C-06 | Shlanka Polipropilen CF Qizil | 0.000 | 621.150 | 0.000 | 621.150 | ✓ | ✓ |
| C-06 | Shlanka Polipropilen CF Qora | 0.000 | 682.100 | 0.000 | 682.100 | ✓ | ✓ |
| C-06 | Shlanka Polipropilen CF Yashil | 0.000 | 812.750 | 0.000 | 812.750 | ✓ | ✓ |
| C-06 | Shlanka Polyamide Yumshoq | 0.000 | 86.30 | 0.000 | 86.30 | ✓ | ✓ |
| C-06 | Shlanka Polyester FDY Ko‘k | 20.000 | 847.35 | 20.000 | 847.35 | ✓ | ✓ |
| C-06 | Shlanka Polyester FDY Oq | 20.000 | 995.95 | 20.000 | 995.95 | ✓ | ✓ |
| C-06 | Shlanka Polyester FDY Qizil | 22.000 | 808.95 | 22.000 | 808.95 | ✓ | ✓ |
| C-06 | Shlanka Polyester FDY Qora | 18.000 | 496.60 | 18.000 | 496.60 | ✓ | ✓ |
| C-06 | Shlanka Polyester FDY Yashil | 21.000 | 876.65 | 21.000 | 876.65 | ✓ | ✓ |
| C-06 | Shlanka Tortqi PP Oq TWS — 50 metr | 0.000 | 224.90 | 0.000 | 224.90 | ✓ | ✓ |
| C-06 | Shlanka Tortqi PP Yashil TWS — 50 metr | 0.000 | 66.35 | 0.000 | 66.35 | ✓ | ✓ |
| C-07 | 0.5 mm Babin Sariq | 0.000 | 1065.50 | 0.000 | 1065.50 | ✓ | ✓ |
| C-07 | Polipropilen CF 1000D Oq | 0.000 | 6030.00 | 0.000 | 6030.00 | ✓ | ✗ |
| C-07 | Qop ip 800 gramm | 0.000 | 2140.00 | 0.000 | 2140.00 | ✓ | ✓ |
| C-08 | 1-5 metr Sholcha Sariq | 0.000 | 20620.00 | 0.000 | 20620.00 | ✓ | ✓ |
| C-08 | Sholcha Sariq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-09 | Sholcha Oq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-10 | 0.4 mm Babin K/Qora | 0.000 | 1826.50 | 0.000 | 1826.50 | ✓ | ✓ |
| C-10 | 0.4 mm Babin Sariq | 0.000 | 8827.10 | 0.000 | 8827.10 | ✓ | ✓ |
| C-10 | 0.5 mm Babin Qora | 0.000 | 3238.00 | 0.000 | 3238.00 | ✓ | ✓ |
| C-10 | 0.6 mm Babin Sariq | 0.000 | 523.10 | 0.000 | 523.10 | ✓ | ✓ |
| C-11 | Polipropilen CF 1500D Ko'k | 0.000 | 2790.00 | 0.000 | 2790.00 | ✓ | ✗ |
| C-11 | Polipropilen CF 1500D Qizil | 0.000 | 3300.00 | 0.000 | 3300.00 | ✓ | ✗ |
| C-11 | Polipropilen CF 1500D Sariq | 0.000 | 2730.00 | 0.000 | 2730.00 | ✓ | ✗ |
| C-12 | 70 metr Sariq Strupa 16 | 0.000 | 639.25 | 0.000 | 639.25 | ✓ | ✓ |
| C-12 | Polipropilen CF 1000D Qora | 0.000 | 10461.00 | 0.000 | 10461.00 | ✓ | ✗ |
| C-12 | Polipropilen CF 1500D Qora | 0.000 | 4060.00 | 0.000 | 4060.00 | ✓ | ✗ |
| C-13 | 1-5 metr Sholcha Sariq | 0.000 | 23678.00 | 0.000 | 23678.00 | ✓ | ✓ |
| C-13 | Sholcha Sariq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-14 | FDY Polyester (Raw) | 0.000 | 7980.00 | 0.000 | 7980.00 | ✓ | ✗ |
| C-14 | Kanob 10 mm | 0.000 | 145.40 | 0.000 | 145.40 | ✓ | ✓ |
| C-14 | Kanob 12 mm | 0.000 | 402.80 | 0.000 | 402.80 | ✓ | ✓ |
| C-14 | Kanob 14 mm | 0.000 | 264.55 | 0.000 | 264.55 | ✓ | ✓ |
| C-14 | Kanob 16 mm | 0.000 | 202.00 | 0.000 | 202.00 | ✓ | ✓ |
| C-14 | Reja ip 50 gr / OQ | 2600.000 | 0.0 | 2600.000 | 0.0 | ✓ | ✓ |
| C-14 | XB Lomboz Arqon | 0.000 | 933.40 | 0.000 | 933.40 | ✓ | ✓ |
| C-15 | Polipropilen CF 1000D Ko'k | 0.000 | 3630.00 | 0.000 | 3630.00 | ✓ | ✗ |
| C-15 | Polipropilen CF 1000D Qizil | 0.000 | 3330.00 | 0.000 | 3330.00 | ✓ | ✗ |
| C-15 | Polipropilen CF 1000D Sariq | 0.000 | 5460.00 | 0.000 | 5460.00 | ✓ | ✗ |
| C-16 | Qop ip 100 talik | 54100.000 | 6221.500 | 54100.000 | 6221.500 | ✓ | ✓ |
| C-16 | Qop Ip - 100 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-16 | Qop ip - 120 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-16 | Qop ip 120 talik | 10000.000 | 899.999999999999996 | 10000.000 | 899.999999999999996 | ✓ | ✓ |
| C-16 | Qop ip - 80 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| C-16 | Qop ip 80 talik | 8840.000 | 1237.60000000000005 | 8840.000 | 1237.60000000000005 | ✓ | ✓ |
| C-17 | Reja ip 100 gr / Oq | 12640.000 | 432.0000000000000000 | 12640.000 | 432.0000000000000000 | ✓ | ✓ |
| C-17 | Reja ip 100 gr / Qora | 18560.000 | 390.2439024390243900 | 18560.000 | 390.2439024390243900 | ✓ | ✓ |
| C-17 | Reja ip 100 gr / Sariq | 19040.000 | 451.6266666666666670 | 19040.000 | 451.6266666666666670 | ✓ | ✓ |
| C-17 | Reja ip 30 gr / OQ | 16400.000 | 252.0000000000000000 | 16400.000 | 252.0000000000000000 | ✓ | ✓ |
| C-17 | Reja ip 30 gr / Qora | 26000.000 | 136.6153846153846150 | 26000.000 | 136.6153846153846150 | ✓ | ✓ |
| C-17 | Reja ip 30 gr / Sariq | 24800.000 | 297.1428571428571420 | 24800.000 | 297.1428571428571420 | ✓ | ✓ |
| C-17 | Reja ip 50 gr / OQ | 19400.000 | 380.0000000000000000 | 19400.000 | 380.0000000000000000 | ✓ | ✓ |
| C-17 | Reja ip 50 gr / Qora | 38200.000 | 591.3043478260869570 | 38200.000 | 591.3043478260869570 | ✓ | ✓ |
| C-17 | Reja ip 50 gr / Sariq | 40600.000 | 632.0496894409937890 | 40600.000 | 632.0496894409937890 | ✓ | ✓ |
| C-17 | Reja ip PP / 50 gr | 0.000 | 0.0 | 0.000 | 0.0 | ✓ | ✗ |
| C-17 | Reja ip Sapojniy 30 gramm | 2000.000 | 0.0 | 2000.000 | 0.0 | ✓ | ✗ |
| C-18 | Alpinist 12mm | 17.000 | 110.75 | 17.000 | 110.75 | ✓ | ✓ |
| C-18 | Alpinist 14mm | 71.000 | 690.10 | 71.000 | 690.10 | ✓ | ✓ |
| C-18 | Alpinist 16mm | 12.000 | 162.30 | 12.000 | 162.30 | ✓ | ✓ |
| C-18 | FDY Tros 12mm | 40.000 | 214.10 | 40.000 | 214.10 | ✓ | ✓ |
| C-18 | FDY Yumaloq Fil 14mm | 38.000 | 320.00 | 38.000 | 320.00 | ✓ | ✓ |
| C-18 | Polyamide Arqon 1Q Oq | 32.000 | 166.80 | 32.000 | 166.80 | ✓ | ✓ |
| C-18 | Polyamide Arqon 1Q Oq 14mm | 75.000 | 790.80 | 75.000 | 790.80 | ✓ | ✓ |
| C-18 | Polyamide Arqon 1Q Oq 16mm (PA-Zubr) | 39.000 | 609.70 | 39.000 | 609.70 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 10mm Sariq | 27.000 | 152.90 | 27.000 | 152.90 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 12mm Chupor (PA-Sariq) | 59.000 | 315.00 | 59.000 | 315.00 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 12mm Oq | 131.000 | 933.05 | 131.000 | 933.05 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 12mm Qizil | 10.000 | 61.75 | 10.000 | 61.75 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 14mm Oq | 17.000 | 108.85 | 17.000 | 108.85 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 14mm Qizil | 40.000 | 402.25 | 40.000 | 402.25 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 14mm Qora | 44.000 | 449.80 | 44.000 | 449.80 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 14mm Qora (PA-Sariq) | 133.000 | 979.30 | 133.000 | 979.30 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 16mm Oq | 5.000 | 62.05 | 5.000 | 62.05 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 16mm Qora (PA-Sariq) | 102.000 | 1370.75 | 102.000 | 1370.75 | ✓ | ✓ |
| C-18 | PP Arqon 1Q 18mm Qora (PA-Sariq) | 27.000 | 273.40 | 27.000 | 273.40 | ✓ | ✓ |
| C-18 | PP Arqon 1Q Aralash Oq (PA-Oq) | 226.000 | 2770.70 | 226.000 | 2770.70 | ✓ | ✓ |
| C-18 | PP Arqon 1Q Ko‘k BSF (PA-Sariq) | 38.000 | 371.65 | 38.000 | 371.65 | ✓ | ✓ |
| C-18 | PP Arqon 1Q Oq 18mm | 43.000 | 327.35 | 43.000 | 327.35 | ✓ | ✓ |
| C-18 | PP Arqon 1Q Pushti (PA-Oq) | 16.000 | 105.35 | 16.000 | 105.35 | ✓ | ✓ |
| C-19 | Passport Tola ip | 13.000 | 648.50 | 13.000 | 648.50 | ✓ | ✓ |
| C-19 | Polyamide Ko‘k 187 | 11.000 | 96.15 | 11.000 | 96.15 | ✓ | ✓ |
| C-19 | Polyamide Oq 144 | 11.000 | 51.05 | 11.000 | 51.05 | ✓ | ✓ |
| C-19 | Polyamide Oq 187 | 3.000 | 23.25 | 3.000 | 23.25 | ✓ | ✓ |
| C-19 | Polyamide Qizil 187 | 9.000 | 75.35 | 9.000 | 75.35 | ✓ | ✓ |
| C-19 | Polyamide Sariq 187 | 5.000 | 45.50 | 5.000 | 45.50 | ✓ | ✓ |
| C-19 | Qop ip Qizil 2 kg | 31.000 | 760.95 | 31.000 | 760.95 | ✓ | ✓ |
| C-19 | Qop ip Yashil 2 kg | 92.000 | 2261.00 | 92.000 | 2261.00 | ✓ | ✓ |
| C-20 | FDY Igna Strupa | 361.000 | 6104.40 | 361.000 | 6104.40 | ✓ | ✓ |
| C-20 | Nylon 210/45 | 13.000 | 26.00 | 13.000 | 26.00 | ✓ | ✓ |
| C-20 | Nylon 210/60 | 604.000 | 1208.00 | 604.000 | 1208.00 | ✓ | ✓ |
| C-20 | Nylon 210/90 | 80.000 | 160.00 | 80.000 | 160.00 | ✓ | ✓ |
| C-20 | Passport Strupa / 16 talik | 7.000 | 70.00 | 7.000 | 70.00 | ✓ | ✓ |
| C-20 | Passport Strupa / 24 talik | 24.000 | 201.00 | 24.000 | 201.00 | ✓ | ✓ |
| C-20 | Strupa 12 talik Sariq PA | 110.000 | 2505.80 | 110.000 | 2505.80 | ✓ | ✓ |
| C-20 | Yashil Strupa 16 talik | 7.000 | 206.40 | 7.000 | 206.40 | ✓ | ✓ |
| C-20 | Yashil Strupa 24 talik | 45.000 | 600.00 | 45.000 | 600.00 | ✓ | ✓ |
| DM-001 mashina ombori | 10x10 Strupa Rangli | 40.000 | 5.2000 | 40.000 | 5.2000 | ✓ | ✓ |
| DM-001 mashina ombori | 20 x 5 strupa | 35.000 | 9.1 | 35.000 | 9.1 | ✓ | ✓ |
| DM-001 mashina ombori | Arzon Lenta 85 metr | 0.000 | 11.43 | 0.000 | 11.43 | ✓ | ✓ |
| DM-001 mashina ombori | Bo’yin Qimmat | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Ekran Kichik | 500.000 | 17.5 | 500.000 | 17.5 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon | 3 kg | 0.000 | 7.9 | 0.000 | 7.9 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon | 4 kg | 0.000 | 8.70 | 0.000 | 8.70 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon | 5 kg | 0.000 | 0.05 | 0.000 | 0.05 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon | 6 kg | 0.000 | 11.85 | 0.000 | 11.85 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon 7 kg | 0.000 | 20.75 | 0.000 | 20.75 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon Sariq | 3 kg | 0.000 | 3.35 | 0.000 | 3.35 | ✓ | ✓ |
| DM-001 mashina ombori | Ikki Qavat Arqon Sariq | 5 kg | 0.000 | 6.15 | 0.000 | 6.15 | ✓ | ✓ |
| DM-001 mashina ombori | Kaptiva | 0.000 | 7.9 | 0.000 | 7.9 | ✓ | ✓ |
| DM-001 mashina ombori | Kurtka 2-3 kg | 0.000 | 3.35 | 0.000 | 3.35 | ✓ | ✓ |
| DM-001 mashina ombori | Kurtka 3-4 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Kurtka 5-6 kg | 0.000 | 6.0 | 0.000 | 6.0 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka 3 tonnalik | 1.000 | 1 | 1.000 | 1 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka 5 tonna | 1.000 | 2 | 1.000 | 2 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka ikkitalik qora | 2.000 | 1 | 2.000 | 1 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka ikkitalik yashil | 1.000 | 1 | 1.000 | 1 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka kichik 5 metrli | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka Oddiy arqonli | 1.000 | 1 | 1.000 | 1 | ✓ | ✓ |
| DM-001 mashina ombori | Lebyotka Qora O’zi Tortar Mexanizm | 1.000 | 0.5 | 1.000 | 0.5 | ✓ | ✓ |
| DM-001 mashina ombori | Leska 100 gramm | 120.000 | 10 | 120.000 | 10 | ✓ | ✓ |
| DM-001 mashina ombori | Leska 65 gramm | 60.000 | 4.2857 | 60.000 | 4.2857 | ✓ | ✓ |
| DM-001 mashina ombori | Leska Qopli | 160.000 | 8 | 160.000 | 8 | ✓ | ✓ |
| DM-001 mashina ombori | Novinka Kichik | 0.000 | 19.1 | 0.000 | 19.1 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Arqon Katta | 10.000 | 4.0000 | 10.000 | 4.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Arqon Kick | 0.000 | 0.0000 | 0.000 | 0.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Arqon O'rta | 15.000 | 4.5000 | 15.000 | 4.5000 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Lenta Katta | 0.000 | 0.0000 | 0.000 | 0.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Lenta Kichik | 10.000 | 2.0000 | 10.000 | 2.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Nuxta Lenta O'rta | 10.000 | 3.0000 | 10.000 | 3.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Perchatka Aranrivi Rezinkali | 150.000 | 11 | 150.000 | 11 | ✓ | ✓ |
| DM-001 mashina ombori | Perchatka Kofe | 110.000 | 5.5000 | 110.000 | 5.5000 | ✓ | ✓ |
| DM-001 mashina ombori | Perchatka Qora Nuxta | 204.000 | 4.5 | 204.000 | 4.5 | ✓ | ✓ |
| DM-001 mashina ombori | Perchatka Salat | 132.000 | 5.9125 | 132.000 | 5.9125 | ✓ | ✓ |
| DM-001 mashina ombori | Perchatka Zebra | 168.000 | 8.4 | 168.000 | 8.4 | ✓ | ✓ |
| DM-001 mashina ombori | Po’kak | 0.000 | 1.2 | 0.000 | 1.2 | ✓ | ✓ |
| DM-001 mashina ombori | Qop 50 x 90 | 480.000 | 19.2 | 480.000 | 19.2 | ✓ | ✓ |
| DM-001 mashina ombori | Qop ekran Katta | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop ip 100 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop ip 800 gramm | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop ip 80 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop Katta Rangli | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop Ko'k Palasa | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Qop Sariq | 1.000 | 0.0500 | 1.000 | 0.0500 | ✓ | ✓ |
| DM-001 mashina ombori | Rangli 50 metr ( Tulpor) | 0.000 | 9.85 | 0.000 | 9.85 | ✓ | ✓ |
| DM-001 mashina ombori | Reels | 0.000 | 3.35 | 0.000 | 3.35 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip 30 gr / Sariq | 0.000 | 0.0000 | 0.000 | 0.0000 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip 50 gr / Qora | 100.000 | 5 | 100.000 | 5 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip 50 gr / Sariq | 50.000 | 2.5 | 50.000 | 2.5 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip PP 115 gramm | 60.000 | 6.6 | 60.000 | 6.6 | ✓ | ✓ |
| DM-001 mashina ombori | Reja Ip PP / 30 gr | 80.000 | 2.4 | 80.000 | 2.4 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip PP 50 gramm | 150.000 | 7.5000 | 150.000 | 7.5000 | ✓ | ✓ |
| DM-001 mashina ombori | Reja ip PP 80 gramm | 140.000 | 11.2 | 140.000 | 11.2 | ✓ | ✓ |
| DM-001 mashina ombori | Shakar | 0.000 | 8.35 | 0.000 | 8.35 | ✓ | ✓ |
| DM-001 mashina ombori | Shlanka Polipropilen CF Oq | 0.000 | 7.15 | 0.000 | 7.15 | ✓ | ✓ |
| DM-001 mashina ombori | Shroki 3.5 | 0.000 | 2.56 | 0.000 | 2.56 | ✓ | ✓ |
| DM-001 mashina ombori | Shroki 3.5 Oq | 0.000 | 18.51 | 0.000 | 18.51 | ✓ | ✓ |
| DM-001 mashina ombori | Strupa Oq 100 metr | 0.000 | 4.9 | 0.000 | 4.9 | ✓ | ✓ |
| DM-001 mashina ombori | Strupa Sariq | 0.000 | 4.9 | 0.000 | 4.9 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Britva | 4.000 | 1.2 | 4.000 | 1.2 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Panshaxa | 7.000 | 2.1 | 7.000 | 2.1 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Perchatka | 3.000 | 0.9 | 3.000 | 0.9 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Yumaloq 4 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Yumaloq 5 talik | 1.000 | 0.3 | 1.000 | 0.3 | ✓ | ✓ |
| DM-001 mashina ombori | Taroq Yumaloq 6 talik | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| DM-001 mashina ombori | Tulpor | 0.000 | 13.6 | 0.000 | 13.6 | ✓ | ✓ |
| DM-001 mashina ombori | Vayenni Qop | 0.000 | 0 | 0.000 | 0 | ✓ | ✓ |
| Namangan Markaziy Ombor | 20 x 5 strupa | -200.000 | -260 | -200.000 | -260 | ✓ | ✓ |
| Namangan Markaziy Ombor | 5 mm Gibrid Lenta | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Arzon Lenta 85 metr | 0.000 | -87.25 | 0.000 | -87.25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Bo’yin Qimmat | -20.000 | -20 | -20.000 | -20 | ✓ | ✓ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon / 4 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon / 5 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon / 6 kg | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon Rangli | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon Sariq | 3 kg | 0.000 | -52 | 0.000 | -52 | ✓ | ✓ |
| Namangan Markaziy Ombor | Ikki Qavat Arqon Sariq | 5 kg | 0.000 | -54.9 | 0.000 | -54.9 | ✓ | ✓ |
| Namangan Markaziy Ombor | Kaptiva | 0.000 | -140.25 | 0.000 | -140.25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Kurtka 2-3 kg | 0.000 | -30.55 | 0.000 | -30.55 | ✓ | ✓ |
| Namangan Markaziy Ombor | Kurtka 3-4 kg | 0.000 | -46.25 | 0.000 | -46.25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Kurtka 5-6 kg | 0.000 | -58.25 | 0.000 | -58.25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka 3 tonnalik | -5.000 | -5 | -5.000 | -5 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka 5 tonna | -6.000 | -6 | -6.000 | -6 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka ikkitalik qora | -14.000 | -14 | -14.000 | -14 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka ikkitalik yashil | -6.000 | -6 | -6.000 | -6 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka kichik 5 metrli | -1.000 | -1 | -1.000 | -1 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka Oddiy arqonli | -5.000 | -5 | -5.000 | -5 | ✓ | ✓ |
| Namangan Markaziy Ombor | Lebyotka Qora O’zi Tortar Mexanizm | -2.000 | -2 | -2.000 | -2 | ✓ | ✓ |
| Namangan Markaziy Ombor | Leska 100 gramm | -1200.000 | -1200 | -1200.000 | -1200 | ✓ | ✓ |
| Namangan Markaziy Ombor | Leska 65 gramm | -1200.000 | -1200 | -1200.000 | -1200 | ✓ | ✓ |
| Namangan Markaziy Ombor | Leska Qopli | -480.000 | -480 | -480.000 | -480 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Arqon Katta | -50.000 | -15 | -50.000 | -15 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Arqon Kick | -25.000 | -25 | -25.000 | -25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Arqon O'rta | -50.000 | -18.8 | -50.000 | -18.8 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Lenta Katta | -120.000 | -60 | -120.000 | -60 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Lenta Kichik | -100.000 | -54.5 | -100.000 | -54.5 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Lenta O'rta | -25.000 | -25 | -25.000 | -25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Toza Katta | -10.000 | -10 | -10.000 | -10 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Toza Kichik | -50.000 | -50 | -50.000 | -50 | ✓ | ✓ |
| Namangan Markaziy Ombor | Nuxta Toza O'rta | -30.000 | -30 | -30.000 | -30 | ✓ | ✓ |
| Namangan Markaziy Ombor | Polyamide 144 | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Polyamide Cord 0.3mm | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | PP 2 X 1500 / OQ | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | PP 2 X 1500 / Qizil | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Qop ip 800 gramm | -250.000 | -250 | -250.000 | -250 | ✓ | ✓ |
| Namangan Markaziy Ombor | Qora Rang | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Rangli 50 metr ( Tulpor) | 0.000 | -37.05 | 0.000 | -37.05 | ✓ | ✓ |
| Namangan Markaziy Ombor | Reels | 0.000 | -34.1 | 0.000 | -34.1 | ✓ | ✓ |
| Namangan Markaziy Ombor | Reja ip PP 115 gramm | -520.000 | -121.75 | -520.000 | -121.75 | ✓ | ✓ |
| Namangan Markaziy Ombor | Reja Ip PP / 30 gr | -600.000 | -18 | -600.000 | -18 | ✓ | ✓ |
| Namangan Markaziy Ombor | Reja ip PP 50 gramm | -1620.000 | -480 | -1620.000 | -480 | ✓ | ✓ |
| Namangan Markaziy Ombor | Reja ip PP 80 gramm | -920.000 | -184 | -920.000 | -184 | ✓ | ✓ |
| Namangan Markaziy Ombor | Shakar | 0.000 | -97.85 | 0.000 | -97.85 | ✓ | ✓ |
| Namangan Markaziy Ombor | Shlanka FDY/ Ko'k | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka FDY / OQ | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka FDY / QIzil | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka FDY / Qora | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka FDY/Yashil | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka PP / Oq | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shlanka PP / Rangli | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Shroki 3.5 | 0.000 | -107.2 | 0.000 | -107.2 | ✓ | ✓ |
| Namangan Markaziy Ombor | Strupa Oq 100 metr | 0.000 | -27.25 | 0.000 | -27.25 | ✓ | ✓ |
| Namangan Markaziy Ombor | Strupa Sari | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Strupa Sariq | 0.000 | -64.15 | 0.000 | -64.15 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Britva | -4.000 | -4 | -4.000 | -4 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Panshaxa | -5.000 | -5 | -5.000 | -5 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Perchatka | -1.000 | -1 | -1.000 | -1 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Yumaloq 4 talik | -4.000 | -4 | -4.000 | -4 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Yumaloq 5 talik | -9.000 | -9 | -9.000 | -9 | ✓ | ✓ |
| Namangan Markaziy Ombor | Taroq Yumaloq 6 talik | -2.000 | -2 | -2.000 | -2 | ✓ | ✓ |
| Namangan Markaziy Ombor | Tortqi Polyamide | 0.000 | 0 | 0.000 | 0 | ✓ | ✗ |
| Namangan Markaziy Ombor | Tulpor | 0.000 | -46.15 | 0.000 | -46.15 | ✓ | ✓ |
