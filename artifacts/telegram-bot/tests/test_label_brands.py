"""Etiketka brendlari: Oddiy/Diyor/Nurg'az tanlovi va qayta chop etish nusxasi.

Tekshiradi:
  • brendli etiketka o'lchami o'zgarmaydi, lekin oddiydan farq qiladi;
  • qirg'izcha brend maydon nomlarini qirg'izchada chizadi (render xatosiz);
  • partiyaga brend nusxasi saqlanadi, brend keyin tahrirlansa ham reprint
    o'sha nom/telefon bilan chiqadi; Oddiy = yozuv yo'q;
  • nofaol brend botda taklif qilinmaydi.
"""

import os
import time
import unittest
from datetime import datetime

import psycopg2
import zxingcpp

from tests._db_isolation import point_db_to_schema, restore_db_url, schema_url
from bot import database as db
from bot.label_generator import LABEL_H, LABEL_W, _build_single, _CAPTIONS

SCHEMA = f"topmart_label_brand_test_{os.getpid()}_{int(time.time())}"

_ARGS = dict(
    batch_code="GU-261203-01", worker="Gullola", product="Ikki Qavat Arqon | 4 kg",
    unit_num=1, total_units=2, unit_weight=4.0, ts=datetime(2026, 12, 3, 10, 15),
    per_box=25, sku="IQA-00041", metr=80, in_box=25,
    barcode_value="TM6X4N7G2PKAR3WQ5B",
)


class LabelRenderTest(unittest.TestCase):
    def test_branded_label_keeps_size_and_differs(self):
        plain = _build_single(**_ARGS)
        diyor = _build_single(**_ARGS, brand={
            "name": "Diyor Mahsulotlari",
            "phones": "+998 90 119 00 10\n+998 90 964 40 99", "language": "uz",
        })
        nurgaz = _build_single(**_ARGS, brand={
            "name": "Nurg'az", "phones": "+996 776 464 000", "language": "ky",
        })
        for im in (plain, diyor, nurgaz):
            self.assertEqual(im.size, (LABEL_W, LABEL_H))
        self.assertNotEqual(plain.tobytes(), diyor.tobytes())
        self.assertNotEqual(diyor.tobytes(), nurgaz.tobytes())

    def test_unknown_language_falls_back_to_uzbek(self):
        a = _build_single(**_ARGS, brand={"name": "X Brend", "phones": "", "language": "uz"})
        b = _build_single(**_ARGS, brand={"name": "X Brend", "phones": "", "language": "zz"})
        self.assertEqual(a.tobytes(), b.tobytes())
        self.assertEqual(set(_CAPTIONS["uz"]), set(_CAPTIONS["ky"]))


_DIYOR = {"name": "Diyor Mahsulotlari",
          "phones": "+998 90 119 00 10\n+998 90 964 40 99", "language": "uz"}
_NURGAZ = {"name": "Nurg'az", "phones": "+996 776 464 000", "language": "ky"}


class BrandedBarcodeDecodeTest(unittest.TestCase):
    """Mustaqil ZXing decoder brendli etiketkadagi Code 128 ni aynan o'qiydi."""

    def _decode(self, img):
        res = zxingcpp.read_barcode(img)
        self.assertIsNotNone(res, "ZXing barcode'ni o'qimadi")
        self.assertEqual(res.format, zxingcpp.BarcodeFormat.Code128)
        return res.text

    def test_both_brands_decode_exact_passport(self):
        for brand in (_DIYOR, _NURGAZ):
            img = _build_single(**_ARGS, brand=brand)
            self.assertEqual(self._decode(img), _ARGS["barcode_value"])

    def test_hundred_labels_hundred_unique_decoded_ids(self):
        tokens = {db._new_label_token() for _ in range(100)}
        self.assertEqual(len(tokens), 100)
        decoded = set()
        for i, tok in enumerate(sorted(tokens), start=1):
            args = {**_ARGS, "unit_num": i, "total_units": 100, "barcode_value": tok}
            decoded.add(self._decode(_build_single(**args, brand=_DIYOR)))
        self.assertEqual(decoded, tokens)


class LabelBrandStorageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._old_url = point_db_to_schema(SCHEMA)
        conn = psycopg2.connect(schema_url(SCHEMA))
        conn.autocommit = True
        cur = conn.cursor()
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cur.execute(f"CREATE SCHEMA {SCHEMA}")
        cur.execute("""
            CREATE TABLE label_brands (
                id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE,
                phones TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'uz',
                sort_order INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE batch_label_brands (
                batch_code TEXT PRIMARY KEY,
                brand_id INTEGER REFERENCES label_brands(id) ON DELETE SET NULL,
                brand_name TEXT NOT NULL, phones TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL DEFAULT 'uz',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        """)
        for name, phones, lang, order in db.DEFAULT_LABEL_BRANDS:
            cur.execute("INSERT INTO label_brands (name, phones, language, sort_order) VALUES (%s,%s,%s,%s)",
                        (name, phones, lang, order))
        cur.execute("INSERT INTO label_brands (name, active, sort_order) VALUES ('Eski', FALSE, 1)")
        conn.close()

    @classmethod
    def tearDownClass(cls) -> None:
        restore_db_url(cls._old_url)
        conn = psycopg2.connect(schema_url(SCHEMA))
        conn.autocommit = True
        conn.cursor().execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        conn.close()

    def test_active_brands_in_order_without_inactive(self):
        names = [b["name"] for b in db.get_active_label_brands()]
        self.assertEqual(names, ["Diyor Mahsulotlari", "Nurg'az"])

    def test_snapshot_survives_brand_edit(self):
        brand = db.get_active_label_brands()[1]
        with db.get_conn() as (conn, cur):
            db._save_batch_label_brand(cur, "NU-261203-01", brand)
            db._save_batch_label_brand(cur, "NU-261203-02", None)
        with db.get_conn() as (conn, cur):
            cur.execute("UPDATE label_brands SET name='Nurgaz Yangi', phones='+996 1' WHERE id=%s",
                        (brand["id"],))
        saved = db.get_batch_label_brand("NU-261203-01")
        self.assertEqual(saved["name"], "Nurg'az")
        self.assertEqual(saved["phones"], "+996 776 464 000")
        self.assertEqual(saved["language"], "ky")
        self.assertIsNone(db.get_batch_label_brand("NU-261203-02"))

    def test_inactive_brand_cannot_be_picked(self):
        with db.get_conn() as (conn, cur):
            cur.execute("SELECT id FROM label_brands WHERE name='Eski'")
            eski = cur.fetchone()["id"]
        self.assertIsNone(db.get_label_brand(eski))


if __name__ == "__main__":
    unittest.main()
