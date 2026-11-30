"""Bot «💰 Maosh» hisoboti dashboard /salary/report bilan bir xil manbadan.

  • jami = partiya pullari + kunlik liniya pullari (daily_shared);
  • partiyasi yo'q, faqat liniya puli olgan xodim (qadoqchi) ham chiqadi;
  • oy Toshkent vaqti bo'yicha: 30-sentabr 20:00 UTC = 1-oktabr 01:00 Toshkent;
  • to'langan oy uchun paid_at matn ko'rinishida qaytadi.
"""

import os
import time
import unittest

import psycopg2

from tests._db_isolation import point_db_to_schema, restore_db_url, schema_url
from bot import database as db

SCHEMA = f"topmart_salary_report_test_{os.getpid()}_{int(time.time())}"


def _conn():
    return psycopg2.connect(schema_url(SCHEMA))


class MonthlySalaryReportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._old_url = point_db_to_schema(SCHEMA)
        conn = _conn()
        cur = conn.cursor()
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cur.execute(f"CREATE SCHEMA {SCHEMA}")
        cur.execute(
            """
            CREATE TABLE production_lines (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
            CREATE TABLE line_role_config (
                line_id INTEGER NOT NULL, role_key TEXT NOT NULL, label TEXT NOT NULL
            );
            CREATE TABLE batches (
                id SERIAL PRIMARY KEY, worker TEXT NOT NULL, product TEXT NOT NULL,
                quantity INTEGER NOT NULL, weight_kg NUMERIC NOT NULL,
                earnings NUMERIC NOT NULL, created_at TIMESTAMPTZ NOT NULL
            );
            CREATE TABLE salary_entries (
                id SERIAL PRIMARY KEY, worker TEXT NOT NULL, role TEXT NOT NULL,
                source_type TEXT NOT NULL, work_date DATE NOT NULL,
                amount NUMERIC NOT NULL, line_id INTEGER
            );
            CREATE TABLE salary_payments (
                worker TEXT NOT NULL, year INTEGER NOT NULL, month INTEGER NOT NULL,
                amount NUMERIC NOT NULL, paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (worker, year, month)
            );
            INSERT INTO production_lines (id, name) VALUES (6, 'Arqon Bo''lim 3');
            INSERT INTO line_role_config VALUES (6, 'pock', 'Pochkalash');
            INSERT INTO batches (worker, product, quantity, weight_kg, earnings, created_at) VALUES
              ('Risolat', 'Reja ip 50 gr', 1000, 0, 175000, '2026-09-15 10:00+00'),
              ('Risolat', 'Reja ip 50 gr', 1000, 0, 175000, '2026-09-30 20:00+00'),
              ('Aziza',   'Arqon',          1, 10, 0,      '2026-09-15 10:00+00');
            INSERT INTO salary_entries (worker, role, source_type, work_date, amount, line_id) VALUES
              ('Aziza',   'IShlabchiqaruvchi', 'daily_shared', '2026-09-15', 11250, 6),
              ('Dilnoza', 'pock',              'daily_shared', '2026-09-15', 3750, 6),
              ('Dilnoza', 'pock',              'daily_shared', '2026-09-16', 3750, 6),
              ('Dilnoza', 'pock',              'daily_shared', '2026-10-01', 9999, 6);
            INSERT INTO salary_payments (worker, year, month, amount)
              VALUES ('Risolat', 2026, 9, 175000);
            """
        )
        conn.commit()
        cur.close()
        conn.close()

    @classmethod
    def tearDownClass(cls) -> None:
        try:
            conn = _conn()
            cur = conn.cursor()
            cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
            conn.commit()
            cur.close()
            conn.close()
        finally:
            restore_db_url(cls._old_url)

    def test_september_matches_dashboard_source(self) -> None:
        rep = {r["worker"]: r for r in db.get_monthly_salary_report(2026, 9)}
        self.assertEqual(set(rep), {"Aziza", "Dilnoza", "Risolat"})
        # Risolat: faqat 15-sentabr partiyasi; 30-sentabr 20:00 UTC oktabrga tushadi.
        self.assertAlmostEqual(rep["Risolat"]["total_earnings"], 175000)
        # Aziza: partiya 0 + liniya 11 250.
        self.assertAlmostEqual(rep["Aziza"]["total_earnings"], 11250)
        # Dilnoza: partiyasi yo'q, faqat liniya — baribir ro'yxatda.
        self.assertAlmostEqual(rep["Dilnoza"]["total_earnings"], 7500)
        self.assertEqual(rep["Dilnoza"]["products"], [])
        self.assertEqual(
            rep["Dilnoza"]["lines"],
            [{"role": "Pochkalash", "line": "Arqon Bo'lim 3", "days": 2, "earnings": 7500.0}],
        )
        self.assertTrue(rep["Risolat"]["is_paid"])
        self.assertIsInstance(rep["Risolat"]["paid_at"], str)
        self.assertFalse(rep["Aziza"]["is_paid"])

    def test_tashkent_month_boundary(self) -> None:
        rep = {r["worker"]: r for r in db.get_monthly_salary_report(2026, 10)}
        self.assertAlmostEqual(rep["Risolat"]["total_earnings"], 175000)
        self.assertAlmostEqual(rep["Dilnoza"]["total_earnings"], 9999)


if __name__ == "__main__":
    unittest.main()
