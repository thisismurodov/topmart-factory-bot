"""Liniya maoshining individual va pooled kun-yopish formulasi.

Arqon Bo'lim 3 live konfiguratsiyasiga teng ssenariy:
  • uch chiqaruvchi o'z KG'i × 1125 bo'yicha alohida;
  • ikki Pochkalash xodimi jami KG × 750 poolini teng bo'lib oladi;
  • bitta Ip O'rovchi jami KG × 375 oladi;
  • qayta yopish muzlatilgan snapshotni qaytaradi va yangi yozuv yaratmaydi.
"""

import os
import time
import unittest

import psycopg2
import psycopg2.extras

from tests._db_isolation import point_db_to_schema, restore_db_url, schema_url
from bot import database as db

SCHEMA = f"topmart_line_payroll_test_{os.getpid()}_{int(time.time())}"


def _conn():
    return psycopg2.connect(schema_url(SCHEMA))


class LinePayrollCloseDayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._old_url = point_db_to_schema(SCHEMA)
        conn = _conn()
        cur = conn.cursor()
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cur.execute(f"CREATE SCHEMA {SCHEMA}")
        cur.execute(
            """
            CREATE TABLE payroll_role_rates (
                scope TEXT NOT NULL,
                role TEXT NOT NULL,
                rate NUMERIC NOT NULL
            );
            CREATE TABLE workers(name TEXT PRIMARY KEY);
            CREATE TABLE warehouses(production_line_id INT, location_type TEXT, active BOOLEAN);
            CREATE TABLE salary_payments(worker TEXT, paid_at TIMESTAMPTZ, year INT, month INT);
            CREATE TABLE production_lines (
                id SERIAL PRIMARY KEY,
                name TEXT NOT NULL
            );
            CREATE TABLE line_role_config (
                id SERIAL PRIMARY KEY,
                line_id INTEGER NOT NULL,
                role_key TEXT NOT NULL,
                label TEXT NOT NULL,
                rate NUMERIC NOT NULL,
                max_workers INTEGER NOT NULL,
                pay_mode TEXT NOT NULL DEFAULT 'pooled'
            );
            CREATE TABLE production_line_workers (
                id SERIAL PRIMARY KEY,
                line_id INTEGER NOT NULL,
                worker_name TEXT NOT NULL,
                role TEXT NOT NULL
            );
            CREATE TABLE user_roles (
                chat_id BIGINT PRIMARY KEY,
                worker_name TEXT NOT NULL,
                role TEXT NOT NULL
            );
            CREATE TABLE packer_assignments (
                id SERIAL PRIMARY KEY,
                packer_chat_id BIGINT NOT NULL,
                worker_name TEXT NOT NULL,
                UNIQUE (packer_chat_id, worker_name)
            );
            CREATE TABLE products (
                name TEXT PRIMARY KEY,
                rate_type TEXT NOT NULL,
                line_id INTEGER,
                rate NUMERIC
            );
            CREATE TABLE batches (
                id SERIAL PRIMARY KEY,
                worker TEXT NOT NULL,
                product TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                weight_kg NUMERIC NOT NULL,
                earnings NUMERIC DEFAULT 0,
                payroll_method TEXT NOT NULL,
                production_line_id INTEGER,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE TABLE salary_entries (
                id SERIAL PRIMARY KEY,
                scope TEXT NOT NULL,
                line_id INTEGER,
                worker TEXT NOT NULL,
                role TEXT NOT NULL,
                source_type TEXT NOT NULL,
                work_date DATE NOT NULL,
                kg NUMERIC NOT NULL,
                rate NUMERIC NOT NULL,
                amount NUMERIC NOT NULL
            );
            CREATE UNIQUE INDEX salary_entries_daily_shared_uniq
              ON salary_entries (scope, worker, role, work_date)
              WHERE source_type='daily_shared';
            CREATE TABLE daily_payroll_runs (
                id SERIAL PRIMARY KEY,
                scope TEXT NOT NULL,
                line_id INTEGER NOT NULL,
                work_date DATE NOT NULL,
                total_kg NUMERIC NOT NULL,
                status TEXT NOT NULL,
                closed_by TEXT NOT NULL,
                closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (scope, work_date, line_id)
            );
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

    def setUp(self) -> None:
        self.conn = _conn()
        self.cur = self.conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        self.cur.execute(
            """TRUNCATE salary_entries, daily_payroll_runs, batches,
                        production_line_workers, line_role_config, products,
                        production_lines, payroll_role_rates, packer_assignments,
                        user_roles
               RESTART IDENTITY"""
        )
        self.cur.execute(
            "INSERT INTO production_lines (name) VALUES ('Arqon Bo''lim 3') RETURNING id"
        )
        self.line = int(self.cur.fetchone()["id"])
        self.cur.executemany(
            """INSERT INTO line_role_config
                 (line_id, role_key, label, rate, max_workers, pay_mode)
               VALUES (%s, %s, %s, %s, %s, %s)""",
            [
                (self.line, "IShlabchiqaruvchi", "Chiqaruvchi", 1125, 5, "individual"),
                (self.line, "pock", "Pochkalash", 750, 2, "pooled"),
                (self.line, "Uvopchi", "Ip O'rovchi", 375, 5, "pooled"),
            ],
        )
        self.cur.executemany(
            """INSERT INTO production_line_workers (line_id, worker_name, role)
               VALUES (%s, %s, %s)""",
            [
                (self.line, "Aziza", "IShlabchiqaruvchi"),
                (self.line, "Gullola", "IShlabchiqaruvchi"),
                (self.line, "Xusnida", "IShlabchiqaruvchi"),
                (self.line, "Dilnoza", "pock"),
                (self.line, "Madina M", "pock"),
                (self.line, "Zulxumor", "Uvopchi"),
            ],
        )
        self.cur.execute(
            """INSERT INTO products (name, rate_type, line_id)
               VALUES ('Ikki Qavat Arqon | 4 kg', 'kg', %s)""",
            (self.line,),
        )
        self.cur.executemany(
            """INSERT INTO batches
                 (worker, product, quantity, weight_kg, payroll_method,
                  production_line_id, created_at)
               VALUES (%s, 'Ikki Qavat Arqon | 4 kg', 1, %s,
                       'ROLE_BASED_KG', %s, NOW())""",
            [
                ("Aziza", 55.60, self.line),
                ("Gullola", 46.60, self.line),
                ("Xusnida", 5.95, self.line),
            ],
        )
        self.conn.commit()

    def tearDown(self) -> None:
        self.cur.close()
        self.conn.close()

    def _add_second_line(self) -> int:
        self.cur.execute(
            "INSERT INTO production_lines (name) VALUES ('Qop Ip') RETURNING id"
        )
        line_id = int(self.cur.fetchone()["id"])
        self.cur.execute(
            """INSERT INTO line_role_config
                 (line_id, role_key, label, rate, max_workers, pay_mode)
               VALUES (%s, 'qop_producer', 'Qop ishlab chiqaruvchi',
                       900, 1, 'individual')""",
            (line_id,),
        )
        self.cur.execute(
            """INSERT INTO production_line_workers (line_id, worker_name, role)
               VALUES (%s, 'Other Worker', 'qop_producer')""",
            (line_id,),
        )
        self.cur.execute(
            """INSERT INTO products (name, rate_type, line_id)
               VALUES ('Qop mahsulot', 'kg', %s)""",
            (line_id,),
        )
        self.cur.execute(
            """INSERT INTO batches
                 (worker, product, quantity, weight_kg, payroll_method,
                  production_line_id, created_at)
               VALUES ('Other Worker', 'Qop mahsulot', 1, 12,
                       'ROLE_BASED_KG', %s, NOW())""",
            (line_id,),
        )
        self.conn.commit()
        return line_id

    def test_packer_lines_use_exact_valid_memberships_and_support_multiple_lines(self):
        second_line = self._add_second_line()
        self.cur.executemany(
            "INSERT INTO user_roles (chat_id, worker_name, role) VALUES (%s,%s,%s)",
            [
                (101, "Madina M", "packer"),
                (102, "Assigned Packer", "packer"),
                (103, "Multi Packer", "packer"),
                (104, "Aziza", "worker"),
                (105, "Lowercase Packer", "packer"),
            ],
        )
        self.cur.executemany(
            """INSERT INTO packer_assignments (packer_chat_id, worker_name)
               VALUES (%s,%s)""",
            [
                (102, "Aziza"),
                (102, "/start/"),
                (102, "📋 Bugungi partiyalar"),
                (103, "Aziza"),
                (103, "Other Worker"),
                (104, "Aziza"),
                (105, "aziza"),
            ],
        )
        self.conn.commit()

        direct = db.get_packer_lines(101)
        self.assertEqual(
            [(int(line["id"]), line["name"]) for line in direct],
            [(self.line, "Arqon Bo'lim 3")],
        )
        assigned = db.get_packer_lines(102)
        self.assertEqual([int(line["id"]) for line in assigned], [self.line])
        multiple = db.get_packer_lines(103)
        self.assertEqual(
            {int(line["id"]) for line in multiple},
            {self.line, second_line},
        )
        self.assertEqual(db.get_packer_lines(104), [])
        self.assertEqual(db.get_packer_lines(105), [])

    def test_packer_closes_only_authorized_line_and_rerun_is_frozen(self):
        second_line = self._add_second_line()
        self.cur.executemany(
            "INSERT INTO user_roles (chat_id, worker_name, role) VALUES (%s,%s,%s)",
            [
                (201, "Arqon Packer", "packer"),
                (202, "Qop Packer", "packer"),
                (203, "Fake Packer", "worker"),
            ],
        )
        self.cur.executemany(
            """INSERT INTO packer_assignments (packer_chat_id, worker_name)
               VALUES (%s,%s)""",
            [
                (201, "Aziza"),
                (202, "Other Worker"),
                (203, "Other Worker"),
            ],
        )
        self.conn.commit()

        first = db.close_day(
            "telegram-packer:201:Arqon Packer",
            line_id=self.line,
            authorized_packer_chat_id=201,
        )
        self.assertFalse(first["already_closed"])
        self.assertEqual(len(first["lines"]), 1)
        self.assertEqual(first["lines"][0]["line_id"], self.line)
        self.assertEqual(len(first["new_entries"]), 6)

        self.cur.execute(
            "SELECT line_id FROM daily_payroll_runs ORDER BY line_id"
        )
        self.assertEqual(
            [int(row["line_id"]) for row in self.cur.fetchall()],
            [self.line],
        )

        repeated = db.close_day(
            "telegram-packer:201:Arqon Packer",
            line_id=self.line,
            authorized_packer_chat_id=201,
        )
        self.assertTrue(repeated["already_closed"])
        self.assertEqual(repeated["new_entries"], [])

        with self.assertRaises(db.PackerLineAccessError):
            db.close_day(
                "telegram-packer:201:Arqon Packer",
                line_id=second_line,
                authorized_packer_chat_id=201,
            )
        with self.assertRaises(db.PackerLineAccessError):
            db.close_day(
                "telegram-worker:203",
                line_id=second_line,
                authorized_packer_chat_id=203,
            )

        self.cur.execute("SELECT COUNT(*) AS c FROM daily_payroll_runs")
        self.assertEqual(int(self.cur.fetchone()["c"]), 1)

    def test_personal_product_pay_and_late_batch(self):
        self.cur.execute("INSERT INTO production_lines(name) VALUES ('Kanob') RETURNING id")
        line = self.cur.fetchone()['id']
        self.cur.execute("""INSERT INTO line_role_config(line_id,role_key,label,rate,max_workers,pay_mode)
                            VALUES (%s,'eshish','Eshish',0,2,'product_rate_individual')""", (line,))
        self.cur.execute("INSERT INTO production_line_workers(line_id,role,worker_name) VALUES (%s,'eshish','A')", (line,))
        self.cur.executemany("INSERT INTO products(name,rate_type,rate,line_id) VALUES (%s,%s,%s,%s)",
                             [('4mm','kg',5000,line), ('8mm','kg',4000,line), ('12mm','kg',2000,line),
                              ('piece','dona',200,line), ('zero','kg',0,line)])
        insert = """INSERT INTO batches(worker,product,quantity,weight_kg,payroll_method,production_line_id)
                    VALUES (%s,%s,%s,%s,'ROLE_BASED_KG',%s)"""
        self.cur.executemany(insert, [('A','4mm',1,10,line), ('A','8mm',1,5,line)])
        self.conn.commit()
        with self.assertRaises(ValueError):
            db._check_personal_worker(self.cur, line, 'A')  # stale assignment
        self.cur.execute("INSERT INTO workers VALUES ('A'), ('B')")
        self.cur.execute("INSERT INTO warehouses VALUES (%s, 'department', TRUE)", (line,))
        self.conn.commit()
        self.assertEqual(db._producer_line_id(self.cur, 'A'), line)
        self.assertEqual(db.get_line_role_rate_strict('A', '4mm'), ('eshish', 5000))
        db._check_personal_worker(self.cur, line, 'A')
        with self.assertRaises(ValueError):
            db._check_personal_worker(self.cur, line, 'B')
        def amounts(result):
            return {e['worker']: e['amount'] for e in result['entries']}
        self.assertEqual(amounts(db.get_line_day_preview(line)), {'A': 70000})
        self.cur.execute("INSERT INTO production_line_workers(line_id,role,worker_name) VALUES (%s,'eshish','B')", (line,))
        self.conn.commit()
        self.assertEqual(db.get_departments_with_members(), [
            {'id':line, 'name':'Kanob', 'members':['A','B'], 'shared':False}])
        self.assertEqual(db.get_line_day_preview(line)['missing'], ['B'])
        self.cur.execute(insert, ('B','12mm',1,10,line))
        self.conn.commit()
        self.assertTrue(db.get_line_day_preview(line)['all_entered'])
        def close():
            return db.close_day('test', line_id=line, recompute=True)['lines'][0]
        self.assertEqual(amounts(close()), {'A':70000, 'B':20000})
        day = db.get_line_day_preview(line)['work_date']
        report = {r['worker']: r['total_earnings'] for r in db.get_monthly_salary_report(day.year, day.month)}
        self.assertEqual((report['A'], report['B']), (70000, 20000))
        self.cur.executemany(insert, [('B','piece',3,99,line), ('A','zero',1,9,line)])
        self.conn.commit()
        self.assertEqual(amounts(close()), {'A':70000, 'B':20600})
        self.cur.execute('UPDATE products SET rate=1 WHERE line_id=%s', (line,))
        self.conn.commit()
        self.assertEqual(amounts(close()), {'A':70000, 'B':20600})
        self.assertEqual(amounts(db.get_line_day_preview(line)), {'A':70000, 'B':20600})
        self.cur.execute('SELECT count(*) AS n FROM salary_entries WHERE line_id=%s', (line,))
        self.assertEqual(self.cur.fetchone()['n'], 2)

    def test_reja_ip_product_rate_pool_is_split_equally(self):
        """Reja ip: Σ(dona × mahsulot stavkasi) ÷ 3; kirituvchi (Risolat) olmaydi;
        Arqon liniyasi to'lovi o'zgarmaydi."""
        self.cur.execute(
            "INSERT INTO production_lines (name) VALUES ('Reja ip') RETURNING id"
        )
        reja = int(self.cur.fetchone()["id"])
        self.cur.execute(
            """INSERT INTO line_role_config
                 (line_id, role_key, label, rate, max_workers, pay_mode)
               VALUES (%s, 'reja_ip', 'Reja ip', 0, 3, 'product_rate_pooled')""",
            (reja,),
        )
        self.cur.executemany(
            "INSERT INTO production_line_workers (line_id, worker_name, role) VALUES (%s,%s,'reja_ip')",
            [(reja, "Dilnoza R"), (reja, "Gulhumor"), (reja, "Zuhraxon")],
        )
        self.cur.executemany(
            "INSERT INTO products (name, rate_type, line_id, rate) VALUES (%s,'dona',%s,%s)",
            [("Reja ip 50 gr", reja, 175), ("Reja ip 100 gr", reja, 187.5),
             ("Reja ip 30 gr", reja, 150)],
        )
        self.cur.executemany(
            """INSERT INTO batches
                 (worker, product, quantity, weight_kg, payroll_method,
                  production_line_id, created_at)
               VALUES ('Risolat', %s, %s, 0, 'ROLE_BASED_KG', %s, NOW())""",
            [("Reja ip 50 gr", 1200, reja), ("Reja ip 100 gr", 400, reja)],
        )
        self.conn.commit()

        result = db.close_day(closed_by="test", line_id=reja)
        line = result["lines"][0]
        self.assertFalse(line["already_closed"])
        self.assertAlmostEqual(line["total_kg"], 1600)
        by_worker = {e["worker"]: e for e in line["entries"]}
        self.assertEqual(sorted(by_worker), ["Dilnoza R", "Gulhumor", "Zuhraxon"])
        for e in by_worker.values():
            self.assertAlmostEqual(e["amount"], 95000, places=6)
        self.cur.execute(
            "SELECT SUM(amount) AS s, MIN(kg) AS kg FROM salary_entries WHERE line_id=%s",
            (reja,),
        )
        row = self.cur.fetchone()
        self.assertAlmostEqual(float(row["s"]), 285000, places=6)
        self.assertAlmostEqual(float(row["kg"]), 1600)
        self.cur.execute("SELECT COUNT(*) AS c FROM salary_entries WHERE worker='Risolat'")
        self.assertEqual(self.cur.fetchone()["c"], 0)

        # Rerun → frozen
        self.cur.execute("UPDATE products SET rate = 9999")
        self.conn.commit()
        again = db.close_day(closed_by="test", line_id=reja)
        self.assertTrue(again["lines"][0]["already_closed"])
        for e in again["lines"][0]["entries"]:
            self.assertAlmostEqual(e["amount"], 95000, places=6)

        # Display total for a batch entered by a non-member = units × product rate
        self.cur.execute("UPDATE products SET rate = 175 WHERE name='Reja ip 50 gr'")
        self.conn.commit()
        self.assertAlmostEqual(db.get_line_staffed_role_rate_sum("Reja ip 50 gr"), 175)


    def test_kurtka_kg_rate_pooled_by_enterer_department(self):
        """Kurtka: mahsulot ikkala bo'limda — line_id yo'q; partiya kiritgan ishchining
        product_rate_pooled bo'limiga tushadi; kg × mahsulot stavkasi ÷ a'zolar."""
        ids = {}
        for name in ("Kurtka 1 T", "Kurtka 2 T"):
            self.cur.execute("INSERT INTO production_lines (name) VALUES (%s) RETURNING id", (name,))
            ids[name] = int(self.cur.fetchone()["id"])
            self.cur.execute(
                """INSERT INTO line_role_config (line_id, role_key, label, rate, max_workers, pay_mode)
                   VALUES (%s,'eshish','Eshish',0,2,'product_rate_pooled')""", (ids[name],))
        k1, k2 = ids["Kurtka 1 T"], ids["Kurtka 2 T"]
        self.cur.executemany(
            "INSERT INTO production_line_workers (line_id, worker_name, role) VALUES (%s,%s,'eshish')",
            [(k1, "Aziza T"), (k1, "Mohidil T"), (k2, "Munira T"), (k2, "Shohida T")])
        self.cur.executemany(
            "INSERT INTO products (name, rate_type, line_id, rate) VALUES (%s,'kg',NULL,%s)",
            [("PP Oq 3 x 1200 T", 1500), ("PP Oq 2 x 1500 T", 900)])
        self.conn.commit()

        self.assertEqual(db._producer_line_id(self.cur, "Aziza T"), k1)
        self.assertEqual(db._producer_line_id(self.cur, "Shohida T"), k2)
        self.assertIsNone(db._producer_line_id(self.cur, "Begona T"))

        # Kurtka 1 ikkala mahsulotni chiqardi (Aziza kiritdi)
        self.cur.executemany(
            """INSERT INTO batches (worker, product, quantity, weight_kg, payroll_method,
                                    production_line_id, created_at)
               VALUES ('Aziza T', %s, 1, %s, 'ROLE_BASED_KG', %s, NOW())""",
            [("PP Oq 3 x 1200 T", 100, k1), ("PP Oq 2 x 1500 T", 50, k1)])
        self.conn.commit()
        line = db.close_day(closed_by="test", line_id=k1)["lines"][0]
        amounts = {e["worker"]: e["amount"] for e in line["entries"]}
        # (100×1500 + 50×900) ÷ 2 = 97 500
        self.assertEqual(sorted(amounts), ["Aziza T", "Mohidil T"])
        for a in amounts.values():
            self.assertAlmostEqual(a, 97500, places=6)
        self.cur.execute("SELECT COUNT(*) AS c FROM salary_entries WHERE line_id=%s", (k2,))
        self.assertEqual(self.cur.fetchone()["c"], 0)
    def test_individual_producers_and_equal_pooled_helpers_are_frozen(self):
        first = db.close_day("test-admin")

        self.assertFalse(first["already_closed"])
        self.assertAlmostEqual(first["total_kg"], 108.15, places=3)
        self.assertEqual(len(first["new_entries"]), 6)
        line = first["lines"][0]
        self.assertEqual(line["line_name"], "Arqon Bo'lim 3")
        self.assertAlmostEqual(line["total_kg"], 108.15, places=3)

        entries = {
            (e["role"], e["worker"]): e
            for e in line["entries"]
        }
        expected_amounts = {
            ("IShlabchiqaruvchi", "Aziza"): 55.60 * 1125,
            ("IShlabchiqaruvchi", "Gullola"): 46.60 * 1125,
            ("IShlabchiqaruvchi", "Xusnida"): 5.95 * 1125,
            ("pock", "Dilnoza"): 108.15 * 750 / 2,
            ("pock", "Madina M"): 108.15 * 750 / 2,
            ("Uvopchi", "Zulxumor"): 108.15 * 375,
        }
        self.assertEqual(set(entries), set(expected_amounts))
        for key, amount in expected_amounts.items():
            self.assertAlmostEqual(entries[key]["amount"], amount, places=3)

        self.cur.execute(
            """SELECT worker, role, kg, rate, amount
               FROM salary_entries ORDER BY role, worker"""
        )
        stored = {(r["role"], r["worker"]): r for r in self.cur.fetchall()}
        self.assertEqual(len(stored), 6)
        self.assertAlmostEqual(float(stored[("IShlabchiqaruvchi", "Aziza")]["kg"]), 55.60, places=3)
        self.assertAlmostEqual(float(stored[("IShlabchiqaruvchi", "Gullola")]["kg"]), 46.60, places=3)
        self.assertAlmostEqual(float(stored[("IShlabchiqaruvchi", "Xusnida")]["kg"]), 5.95, places=3)
        self.assertAlmostEqual(float(stored[("pock", "Dilnoza")]["kg"]), 108.15, places=3)
        self.assertAlmostEqual(float(stored[("pock", "Madina M")]["kg"]), 108.15, places=3)
        self.assertAlmostEqual(float(stored[("Uvopchi", "Zulxumor")]["kg"]), 108.15, places=3)

        # Yopilgandan keyingi stavka/batch o'zgarishi tarixiy snapshotga tegmaydi.
        self.cur.execute("UPDATE line_role_config SET rate=9999")
        self.cur.execute(
            """INSERT INTO batches
                 (worker, product, quantity, weight_kg, payroll_method,
                  production_line_id, created_at)
               VALUES ('Aziza', 'Ikki Qavat Arqon | 4 kg', 1, 10,
                       'ROLE_BASED_KG', %s, NOW())""",
            (self.line,),
        )
        self.conn.commit()

        second = db.close_day("test-admin-again")
        self.assertTrue(second["already_closed"])
        self.assertEqual(second["new_entries"], [])
        self.assertAlmostEqual(second["total_kg"], 108.15, places=3)

        self.cur.execute("SELECT COUNT(*) AS c FROM salary_entries")
        self.assertEqual(int(self.cur.fetchone()["c"]), 6)
        self.cur.execute("SELECT COUNT(*) AS c FROM daily_payroll_runs")
        self.assertEqual(int(self.cur.fetchone()["c"]), 1)
        self.cur.execute(
            "SELECT amount FROM salary_entries WHERE worker='Aziza' AND role='IShlabchiqaruvchi'"
        )
        self.assertAlmostEqual(float(self.cur.fetchone()["amount"]), 55.60 * 1125, places=3)

        # Partial/legacy holat: salary row bor, daily run yo'q. Conflict bo'lgan
        # satr yangi deb qaytmasligi va xabarga tushmasligi kerak.
        self.cur.execute(
            "INSERT INTO production_lines (name) VALUES ('Conflict liniya') RETURNING id"
        )
        conflict_line = int(self.cur.fetchone()["id"])
        self.cur.execute(
            """INSERT INTO line_role_config
                 (line_id, role_key, label, rate, max_workers, pay_mode)
               VALUES (%s, 'producer', 'Chiqaruvchi', 1000, 1, 'individual')""",
            (conflict_line,),
        )
        self.cur.execute(
            """INSERT INTO production_line_workers (line_id, worker_name, role)
               VALUES (%s, 'Conflict Worker', 'producer')""",
            (conflict_line,),
        )
        self.cur.execute(
            """INSERT INTO products (name, rate_type, line_id)
               VALUES ('Conflict mahsulot', 'kg', %s)""",
            (conflict_line,),
        )
        self.cur.execute(
            """INSERT INTO batches
                 (worker, product, quantity, weight_kg, payroll_method,
                  production_line_id, created_at)
               VALUES ('Conflict Worker', 'Conflict mahsulot', 1, 7,
                       'ROLE_BASED_KG', %s, NOW())""",
            (conflict_line,),
        )
        self.cur.execute(
            """INSERT INTO salary_entries
                 (scope, line_id, worker, role, source_type, work_date, kg, rate, amount)
               VALUES ('arqon', %s, 'Conflict Worker', 'producer',
                       'daily_shared', %s, 7, 1000, 7000)""",
            (conflict_line, first["work_date"]),
        )
        self.conn.commit()

        conflict = db.close_day("test-conflict")
        self.assertFalse(conflict["already_closed"])
        self.assertEqual(conflict["new_entries"], [])
        conflict_result = next(
            line for line in conflict["lines"] if line["line_id"] == conflict_line
        )
        self.assertEqual(conflict_result["entries"], [])
        self.cur.execute("SELECT COUNT(*) AS c FROM salary_entries")
        self.assertEqual(int(self.cur.fetchone()["c"]), 7)
        self.cur.execute("SELECT COUNT(*) AS c FROM daily_payroll_runs")
        self.assertEqual(int(self.cur.fetchone()["c"]), 2)

    # ── Kun yopishsiz avtomatik tasdiq ─────────────────────────────────────

    def _today(self):
        self.cur.execute("SELECT (NOW() AT TIME ZONE 'Asia/Tashkent')::date AS d")
        return self.cur.fetchone()["d"]

    def _amounts(self):
        self.cur.execute(
            """SELECT worker, role, amount FROM salary_entries
               WHERE source_type='daily_shared' ORDER BY worker, role"""
        )
        return {(r["worker"], r["role"]): float(r["amount"]) for r in self.cur.fetchall()}

    def test_preview_waits_for_every_producer_and_writes_nothing(self):
        today = self._today()
        preview = db.get_line_day_preview(self.line, today)
        self.assertTrue(preview["all_entered"])
        self.assertEqual(preview["missing"], [])
        self.assertFalse(preview["closed"])
        self.assertAlmostEqual(preview["total_kg"], 108.15, places=2)
        self.assertEqual(self._amounts(), {})

        self.cur.execute("DELETE FROM batches WHERE worker='Xusnida'")
        self.conn.commit()
        preview = db.get_line_day_preview(self.line, today)
        self.assertFalse(preview["all_entered"])
        self.assertEqual(preview["missing"], ["Xusnida"])

    def test_auto_confirm_pays_arqon_formula_once(self):
        today = self._today()
        results = db.auto_confirm_day(today)
        self.assertEqual(len(results), 1)
        a = self._amounts()
        self.assertAlmostEqual(a[("Aziza", "IShlabchiqaruvchi")], 55.60 * 1125, places=2)
        self.assertAlmostEqual(a[("Gullola", "IShlabchiqaruvchi")], 46.60 * 1125, places=2)
        self.assertAlmostEqual(a[("Xusnida", "IShlabchiqaruvchi")], 5.95 * 1125, places=2)
        self.assertAlmostEqual(a[("Zulxumor", "Uvopchi")], 108.15 * 375, places=2)
        self.assertAlmostEqual(a[("Dilnoza", "pock")], 108.15 * 750 / 2, places=2)
        self.assertAlmostEqual(a[("Madina M", "pock")], 108.15 * 750 / 2, places=2)
        self.cur.execute("SELECT closed_by FROM daily_payroll_runs")
        self.assertEqual(self.cur.fetchone()["closed_by"], db.AUTO_PAYROLL_CLOSED_BY)

        again = db.auto_confirm_day(today)
        self.assertEqual(again[0]["new_entries"], [])
        self.assertEqual(again[0]["changed_entries"], [])
        self.assertEqual(self._amounts(), a)
        self.cur.execute("SELECT COUNT(*) AS c FROM salary_entries")
        self.assertEqual(int(self.cur.fetchone()["c"]), 6)

    def test_late_batch_after_confirm_is_added_not_double_paid(self):
        today = self._today()
        db.close_day("telegram-confirm:1", line_id=self.line, work_date=today, recompute=True)
        before = self._amounts()
        self.cur.execute(
            """INSERT INTO batches (worker, product, quantity, weight_kg, payroll_method,
                                    production_line_id, created_at)
               VALUES ('Aziza', 'Ikki Qavat Arqon | 4 kg', 1, 10, 'ROLE_BASED_KG', %s, NOW())""",
            (self.line,),
        )
        self.conn.commit()

        res = db.close_day("late-batch", line_id=self.line, work_date=today, recompute=True)
        self.assertTrue(res["lines"][0]["updated"])
        after = self._amounts()
        self.assertEqual(len(after), 6)
        self.assertAlmostEqual(after[("Aziza", "IShlabchiqaruvchi")], 65.60 * 1125, places=2)
        self.assertEqual(after[("Gullola", "IShlabchiqaruvchi")], before[("Gullola", "IShlabchiqaruvchi")])
        self.assertAlmostEqual(after[("Dilnoza", "pock")], 118.15 * 750 / 2, places=2)
        changed = {(e["worker"], e["role"]) for e in res["changed_entries"]}
        self.assertEqual(changed, {
            ("Aziza", "IShlabchiqaruvchi"), ("Dilnoza", "pock"),
            ("Madina M", "pock"), ("Zulxumor", "Uvopchi"),
        })
        self.cur.execute("SELECT total_kg FROM daily_payroll_runs")
        self.assertAlmostEqual(float(self.cur.fetchone()["total_kg"]), 118.15, places=2)

        # Partiya o'zgarmasa qayta hisob hech narsani o'zgartirmaydi
        quiet = db.auto_confirm_day(today)
        self.assertEqual(quiet[0]["changed_entries"], [])
        self.assertEqual(self._amounts(), after)

    def test_roster_change_does_not_rewrite_confirmed_day(self):
        today = self._today()
        db.auto_confirm_day(today)
        before = self._amounts()
        self.cur.execute("DELETE FROM production_line_workers WHERE worker_name='Madina M'")
        self.conn.commit()
        db.auto_confirm_day(today)
        self.assertEqual(self._amounts(), before)

    def test_auto_confirm_skips_days_without_batches(self):
        import datetime as _dt
        self.assertEqual(db.auto_confirm_day(self._today() - _dt.timedelta(days=5)), [])
        self.cur.execute("SELECT COUNT(*) AS c FROM daily_payroll_runs")
        self.assertEqual(int(self.cur.fetchone()["c"]), 0)

    def test_confirmers_are_line_packers_else_admins(self):
        self.cur.executemany(
            "INSERT INTO user_roles (chat_id, worker_name, role) VALUES (%s,%s,%s)",
            [(901, "Boss", "admin"), (902, "Madina M", "packer"), (903, "Other", "packer")],
        )
        self.conn.commit()
        self.assertEqual(db.get_line_confirmer_chat_ids(self.line), [902])
        self.assertTrue(db.can_confirm_line(902, self.line))
        self.assertTrue(db.can_confirm_line(901, self.line))
        self.assertFalse(db.can_confirm_line(903, self.line))
        self.cur.execute("DELETE FROM user_roles WHERE chat_id=902")
        self.conn.commit()
        self.assertEqual(db.get_line_confirmer_chat_ids(self.line), [901])


if __name__ == "__main__":
    unittest.main()