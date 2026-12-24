import base64
import json
import math
import os
import secrets
import time
import logging
from datetime import date
from decimal import Decimal
from contextlib import contextmanager

import psycopg2
import psycopg2.extras

from .topmart_relocation import protected_names, factory_released
from .config import DATABASE_URL, SEED_WORKERS, SEED_PRODUCTS

_log = logging.getLogger(__name__)
_MAX_RETRIES = 5


class RawStockError(Exception):
    """Xom ashyo zahirasi (current_stock) BOM talabidan kam.

    shortages: [{"name", "unit", "required", "available"}] — yetishmayotgan
    xom ashyolar. Operator tasdiqlasa create_batch_session
    allow_negative_stock=True bilan qayta chaqiriladi.
    """

    def __init__(self, shortages: list[dict]):
        self.shortages = shortages
        lines = "\n".join(
            f"• {s['name']}: kerak {s['required']:g} {s['unit']}, "
            f"mavjud {s['available']:g} {s['unit']}"
            for s in shortages
        )
        super().__init__(f"Xom ashyo zahirasi yetarli emas:\n{lines}")


class PackerLineAccessError(PermissionError):
    """Packer tanlangan ishlab chiqarish liniyasini yopishga haqli emas."""


class ClosedPayrollDayError(RuntimeError):
    """ROLE_BASED_KG partiyasi allaqachon yopilgan liniya/kun uchun kiritildi."""

    def __init__(self, line_names: list[str], work_date):
        self.line_names = line_names
        self.work_date = work_date
        joined = ", ".join(line_names)
        super().__init__(
            f"{joined}: {work_date} kuni yopilgan, yangi partiya kiritib bo'lmaydi."
        )


def _connect_with_retry(options: str | None = None) -> psycopg2.extensions.connection:
    """psycopg2.connect + exponential backoff (1 2 4 8 16 s)."""
    delay = 1
    for attempt in range(1, _MAX_RETRIES + 1):
        try:
            if options:
                return psycopg2.connect(DATABASE_URL, options=options)
            return psycopg2.connect(DATABASE_URL)
        except psycopg2.OperationalError as exc:
            if attempt == _MAX_RETRIES:
                raise
            _log.warning("DB ulanish xatosi (urinish %d/%d): %s — %ds dan so'ng qayta uriniladi",
                         attempt, _MAX_RETRIES, exc, delay)
            time.sleep(delay)
            delay = min(delay * 2, 16)


# Cutover: init sessiyasi bazadagi `system_mode` guard'idan o'tadi (yangi reliz
# maintenance paytida ishga tushadi). Har get_conn yangi ulanish ochadi, belgi
# faqat init ulanishida turadi.
_INIT_WRITER_OPTIONS = "-c topmart.cutover_writer=on"


@contextmanager
def get_conn(_init_writer: bool = False):
    conn = _connect_with_retry(_INIT_WRITER_OPTIONS if _init_writer else None)
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    try:
        yield conn, cur
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()
        conn.close()


def init_db() -> None:
    with get_conn(_init_writer=True) as (conn, cur):
        cur.execute("""
            CREATE TABLE IF NOT EXISTS workers (
                name   TEXT PRIMARY KEY,
                prefix TEXT NOT NULL DEFAULT '',
                phone  TEXT NOT NULL DEFAULT '',
                role   TEXT NOT NULL DEFAULT 'worker'
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS products (
                name      TEXT PRIMARY KEY,
                rate_type TEXT NOT NULL DEFAULT 'dona',
                rate      NUMERIC(12,2) NOT NULL DEFAULT 100
            )
        """)
        # V3: add new cost/pricing columns idempotently
        cur.execute("""
            ALTER TABLE products
              ADD COLUMN IF NOT EXISTS id               SERIAL UNIQUE,
              ADD COLUMN IF NOT EXISTS sku              TEXT NOT NULL DEFAULT '',
              ADD COLUMN IF NOT EXISTS unit_type        TEXT NOT NULL DEFAULT 'dona',
              ADD COLUMN IF NOT EXISTS currency_type    TEXT NOT NULL DEFAULT 'UZS',
              ADD COLUMN IF NOT EXISTS default_sale_price NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS salary_cost      NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS electricity_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS other_cost       NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS minimum_stock    INTEGER NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS active           BOOLEAN NOT NULL DEFAULT TRUE,
              ADD COLUMN IF NOT EXISTS weight           NUMERIC(17,8) NOT NULL DEFAULT 1,
              ADD COLUMN IF NOT EXISTS created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
              ADD COLUMN IF NOT EXISTS pieces_per_box   INTEGER NOT NULL DEFAULT 1,
              ADD COLUMN IF NOT EXISTS roll_length_m    NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS in_sales         BOOLEAN NOT NULL DEFAULT FALSE,
              ADD COLUMN IF NOT EXISTS topmart_bot_visible BOOLEAN NOT NULL DEFAULT TRUE,
              ADD COLUMN IF NOT EXISTS in_production    BOOLEAN NOT NULL DEFAULT TRUE,
              ADD COLUMN IF NOT EXISTS topmart_supply_price NUMERIC(12,2),
              ADD COLUMN IF NOT EXISTS topmart_markup_percent NUMERIC(12,4),
              ADD COLUMN IF NOT EXISTS cost_price       NUMERIC(12,2) NOT NULL DEFAULT 0
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS batches (
                id         SERIAL PRIMARY KEY,
                batch_code TEXT NOT NULL,
                worker     TEXT NOT NULL,
                product    TEXT NOT NULL,
                quantity   INTEGER NOT NULL,
                weight_kg  NUMERIC(10,3) NOT NULL DEFAULT 0,
                earnings   NUMERIC(12,2) NOT NULL DEFAULT 0,
                payroll_method TEXT NOT NULL DEFAULT 'PRODUCT_RATE',
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        # Batch Session: bitta batch_code ostida bir nechta mahsulot (batch items)
        # bo'lishi uchun batch_code ustidagi UNIQUE cheklovini olib tashlaymiz.
        # Eski DB'larda u avtomatik nom bilan yaratilgan — faqat public.batches dagi
        # va batch_code ustunini o'z ichiga olgan UNIQUE cheklovlarni drop qilamiz.
        cur.execute("""
            DO $$
            DECLARE c text;
            BEGIN
              FOR c IN
                SELECT con.conname
                FROM pg_constraint con
                JOIN pg_class rel ON rel.oid = con.conrelid
                JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                WHERE rel.relname = 'batches'
                  AND nsp.nspname = 'public'
                  AND con.contype = 'u'
                  AND EXISTS (
                    SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = con.conrelid
                      AND a.attnum = ANY(con.conkey)
                      AND a.attname = 'batch_code'
                  )
              LOOP
                EXECUTE format('ALTER TABLE public.batches DROP CONSTRAINT %I', c);
              END LOOP;
            END $$;
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_batches_batch_code ON batches (batch_code)")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS user_roles (
                chat_id     BIGINT PRIMARY KEY,
                worker_name TEXT NOT NULL,
                role        TEXT NOT NULL DEFAULT 'worker'
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS packer_assignments (
                packer_chat_id BIGINT NOT NULL,
                worker_name    TEXT   NOT NULL,
                PRIMARY KEY (packer_chat_id, worker_name)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS pending_users (
                chat_id    BIGINT PRIMARY KEY,
                name       TEXT NOT NULL,
                phone      TEXT NOT NULL,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS salary_payments (
                id      SERIAL PRIMARY KEY,
                worker  TEXT NOT NULL,
                year    INTEGER NOT NULL,
                month   INTEGER NOT NULL,
                amount  NUMERIC(12,2) NOT NULL,
                paid_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                UNIQUE (worker, year, month)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS customers (
                id         SERIAL PRIMARY KEY,
                name       TEXT NOT NULL,
                phone      TEXT NOT NULL DEFAULT '',
                company    TEXT NOT NULL DEFAULT '',
                address    TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS sales (
                id            SERIAL PRIMARY KEY,
                customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
                customer_name TEXT NOT NULL DEFAULT '',
                product       TEXT NOT NULL,
                quantity      INTEGER NOT NULL DEFAULT 0,
                weight_kg     NUMERIC(10,3) NOT NULL DEFAULT 0,
                unit_price    NUMERIC(12,2) NOT NULL DEFAULT 0,
                total_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
                status        TEXT NOT NULL DEFAULT 'pending',
                note          TEXT NOT NULL DEFAULT '',
                created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS sale_products (
                id       SERIAL PRIMARY KEY,
                name     TEXT NOT NULL UNIQUE,
                code     TEXT NOT NULL DEFAULT '',
                unit     TEXT NOT NULL DEFAULT 'dona',
                currency TEXT NOT NULL DEFAULT 'uzs',
                active   BOOLEAN NOT NULL DEFAULT true,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        # sale_items — sotuvning qatorlari. create_sale() shu jadvalga yozadi,
        # lekin ilgari uni faqat API initDb yaratardi; bot toza bazada sotuv
        # qilsa "relation sale_items does not exist" bilan yiqilardi. API'dagi
        # ta'rif bilan bir xil (idempotent, IF NOT EXISTS).
        cur.execute("""
            CREATE TABLE IF NOT EXISTS sale_items (
                id           SERIAL PRIMARY KEY,
                sale_id      INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
                product_name TEXT NOT NULL,
                sale_type    TEXT NOT NULL DEFAULT 'dona',
                quantity     NUMERIC(12,3) NOT NULL DEFAULT 0,
                unit_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
                currency     TEXT NOT NULL DEFAULT 'UZS',
                line_total   NUMERIC(14,2) NOT NULL DEFAULT 0
            )
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)
        """)
        # Sotuv sxemasi kengaytmalari — create_sale() currency ustuniga yozadi,
        # add_sale_payment() paid_amount/debt_amount'ni yangilaydi va
        # sale_payments jadvaliga yozadi. Bular ilgari hech qaysi init'da
        # yaratilmagan (faqat jonli DB'da bor edi) — toza bazada bot yiqilardi.
        cur.execute("""
            ALTER TABLE sales
              ADD COLUMN IF NOT EXISTS currency     TEXT NOT NULL DEFAULT 'uzs',
              ADD COLUMN IF NOT EXISTS payment_type TEXT NOT NULL DEFAULT 'naqd',
              ADD COLUMN IF NOT EXISTS paid_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS debt_amount  NUMERIC(12,2) NOT NULL DEFAULT 0
        """)
        # API POST /sales product'siz INSERT qiladi — NOT NULL bo'lsa 500 bo'ladi.
        cur.execute("ALTER TABLE sales ALTER COLUMN product DROP NOT NULL")
        cur.execute("""
            ALTER TABLE customers
              ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS sale_payments (
                id         SERIAL PRIMARY KEY,
                sale_id    INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
                amount     NUMERIC(12,2) NOT NULL,
                currency   TEXT NOT NULL DEFAULT 'USD',
                note       TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_sale_payments_sale ON sale_payments(sale_id)
        """)
        # Nasiya to'lovi idempotentligi (API yagona savdo yozuvchisi bilan bir xil).
        cur.execute("ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS operation_key TEXT")
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_payments_operation_key
              ON sale_payments(operation_key) WHERE operation_key IS NOT NULL
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS raw_materials (
                id            SERIAL PRIMARY KEY,
                name          TEXT NOT NULL UNIQUE,
                unit          TEXT NOT NULL DEFAULT 'kg',
                unit_type     TEXT NOT NULL DEFAULT 'kg',
                default_cost  NUMERIC(12,2) NOT NULL DEFAULT 0,
                currency      TEXT NOT NULL DEFAULT 'UZS',
                current_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
                minimum_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
                active        BOOLEAN NOT NULL DEFAULT true,
                created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        # V3: idempotent migration — add new columns if pre-V3 table exists
        cur.execute("""
            ALTER TABLE raw_materials
              ADD COLUMN IF NOT EXISTS unit_type     TEXT NOT NULL DEFAULT 'kg',
              ADD COLUMN IF NOT EXISTS default_cost  NUMERIC(12,2) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS currency      TEXT NOT NULL DEFAULT 'UZS',
              ADD COLUMN IF NOT EXISTS current_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS minimum_stock NUMERIC(12,3) NOT NULL DEFAULT 0
        """)
        cur.execute("""
            DO $$ BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'raw_materials_currency_check') THEN
                ALTER TABLE raw_materials ADD CONSTRAINT raw_materials_currency_check CHECK (currency IN ('UZS','USD'));
              END IF;
            END $$;
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS product_materials (
                id                SERIAL PRIMARY KEY,
                product_name      TEXT NOT NULL REFERENCES products(name) ON DELETE CASCADE,
                raw_material_id   INTEGER NOT NULL REFERENCES raw_materials(id) ON DELETE CASCADE,
                quantity_required NUMERIC(12,3) NOT NULL,
                UNIQUE (product_name, raw_material_id)
            )
        """)
        # Tier (hajm bo'yicha) narxlash — product_price_tiers
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_products_id ON products(id)
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS product_price_tiers (
                id           SERIAL PRIMARY KEY,
                product_id   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                min_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
                max_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (max_quantity >= min_quantity),
                price        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
                currency     TEXT NOT NULL DEFAULT 'UZS' CHECK (currency IN ('UZS','USD')),
                created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_ppt_product ON product_price_tiers(product_id)
        """)
        # production_lines — products.line_id FK shu jadvalga ishora qiladi, shuning
        # uchun ALTER'dan OLDIN yaratilishi shart. To'liq ta'rif quyiroqda (per-line
        # payroll bo'limida) IF NOT EXISTS bilan takrorlanadi — bo'sh DB'da tartib
        # muhim (aks holda "relation production_lines does not exist" bilan yiqiladi).
        cur.execute("""
            CREATE TABLE IF NOT EXISTS production_lines (
                id         SERIAL PRIMARY KEY,
                name       TEXT NOT NULL UNIQUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""CREATE TABLE IF NOT EXISTS yard_zone_bindings (
          zone TEXT PRIMARY KEY, line_id INTEGER NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS production_machines (
          id SERIAL PRIMARY KEY, line_id INTEGER NOT NULL REFERENCES production_lines(id),
          zone TEXT, kind TEXT NOT NULL, number INTEGER NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
          token TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 1, UNIQUE(line_id,number)
        );
        ALTER TABLE batches ADD COLUMN IF NOT EXISTS machine_zone TEXT, ADD COLUMN IF NOT EXISTS machine_id INTEGER REFERENCES production_machines(id),
          ADD COLUMN IF NOT EXISTS machine_kind TEXT, ADD COLUMN IF NOT EXISTS machine_number INTEGER,
          ADD COLUMN IF NOT EXISTS machine_operator TEXT, ADD COLUMN IF NOT EXISTS machine_operator_id TEXT;
        """)
        # line_id — mahsulotni ishlab chiqarish liniyasiga bog'lash (ROLE_BASED_KG uchun)
        cur.execute("""
            ALTER TABLE products
              ADD COLUMN IF NOT EXISTS line_id INTEGER REFERENCES production_lines(id) ON DELETE SET NULL
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS packer_product_assignments (
                id           SERIAL PRIMARY KEY,
                packer_name  TEXT NOT NULL REFERENCES workers(name) ON DELETE CASCADE,
                product_name TEXT NOT NULL REFERENCES products(name) ON DELETE CASCADE,
                UNIQUE (packer_name, product_name)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS db_meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)
        # ── Ombor (zaxira) jadvallari ────────────────────────────────────
        # Bu jadvallar avval faqat ishlab chiqarish DB'sida mavjud edi va hech
        # qaysi sxemada ta'riflanmagan edi. Yangi/bo'sh DB'da Ombor sahifasi
        # ishlashi uchun ularni idempotent yaratamiz.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS warehouses (
                id            SERIAL PRIMARY KEY,
                name          TEXT NOT NULL UNIQUE,
                active        BOOLEAN NOT NULL DEFAULT TRUE,
                location_type TEXT NOT NULL DEFAULT 'general',
                capacity_kg   NUMERIC DEFAULT 20000,
                purpose       TEXT NOT NULL DEFAULT 'finished',
                created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS inventory (
                id           SERIAL PRIMARY KEY,
                warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
                product      TEXT NOT NULL,
                quantity     NUMERIC NOT NULL DEFAULT 0,
                weight_kg    NUMERIC NOT NULL DEFAULT 0,
                product_type TEXT NOT NULL DEFAULT 'finished',
                updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                UNIQUE (warehouse_id, product)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_movements (
                id                SERIAL PRIMARY KEY,
                product           TEXT NOT NULL,
                quantity          NUMERIC NOT NULL DEFAULT 0,
                movement_type     TEXT NOT NULL CHECK (movement_type IN ('IN', 'OUT', 'TRANSFER', 'BASELINE')),
                from_warehouse_id INTEGER REFERENCES warehouses(id),
                to_warehouse_id   INTEGER REFERENCES warehouses(id),
                note              TEXT NOT NULL DEFAULT '',
                created_by        TEXT NOT NULL DEFAULT '',
                product_type      TEXT NOT NULL DEFAULT 'finished',
                created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                -- R-C (2026-08-17): inventar-reset baseline harakatlari uchun
                weight_kg         NUMERIC,
                reference         TEXT,
                reason            TEXT
            )
        """)
        cur.execute("CREATE SCHEMA IF NOT EXISTS distribution")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS distribution.topmart_external_purchase_receipts (
                id                  SERIAL PRIMARY KEY,
                reference           TEXT NOT NULL,
                reference_key       TEXT NOT NULL,
                request_fingerprint TEXT NOT NULL,
                product_id          INTEGER NOT NULL REFERENCES products(id),
                product_name        TEXT NOT NULL,
                supplier            TEXT NOT NULL,
                quantity            INTEGER NOT NULL,
                total_weight_kg     NUMERIC(13,4) NOT NULL,
                total_cost          NUMERIC(14,2) NOT NULL,
                c03_warehouse_id    INTEGER NOT NULL REFERENCES warehouses(id),
                stock_movement_id   INTEGER NOT NULL REFERENCES stock_movements(id),
                received_by         TEXT NOT NULL,
                received_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                CONSTRAINT topmart_external_purchase_quantity_check CHECK (quantity > 0),
                CONSTRAINT topmart_external_purchase_weight_check CHECK (total_weight_kg > 0),
                CONSTRAINT topmart_external_purchase_cost_check CHECK (total_cost >= 0)
            )
        """)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_topmart_external_purchase_reference
              ON distribution.topmart_external_purchase_receipts(reference_key)
        """)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_topmart_external_purchase_movement
              ON distribution.topmart_external_purchase_receipts(stock_movement_id)
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_topmart_external_purchase_product
              ON distribution.topmart_external_purchase_receipts(product_id, received_at)
        """)
        # product_type ustunini mavjud jadvallarga qo'shamiz (jadval bo'lmasa xato emas)
        cur.execute("""
            DO $$ BEGIN
              IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='stock_movements') THEN
                ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS product_type TEXT NOT NULL DEFAULT 'finished';
                -- R-C (2026-08-17): baseline ustunlari (nullable, default'siz)
                ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS weight_kg NUMERIC;
                ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS reference TEXT;
                ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS reason TEXT;
              END IF;
              IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='warehouses') THEN
                ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS location_type TEXT NOT NULL DEFAULT 'general';
                ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS capacity_kg NUMERIC DEFAULT 20000;
                ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'finished';
                ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();
              END IF;
              IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='inventory') THEN
                ALTER TABLE inventory ADD COLUMN IF NOT EXISTS product_type TEXT NOT NULL DEFAULT 'finished';
                ALTER TABLE inventory ADD COLUMN IF NOT EXISTS weight_kg NUMERIC NOT NULL DEFAULT 0;
              END IF;
            END $$;
        """)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_topmart_external_reference
              ON stock_movements(reference) WHERE reference LIKE 'topmart-external:%'
        """)
        # Drift-tuzatish (2026-08-15, egasi buyrug'i): movement_type CHECK jonli
        # bazada azaldan bor, lekin initializer'lar uni yaratmasdi — yangi baza
        # himoyasiz qolardi. Yangi baza inline CHECK oladi (yuqoridagi CREATE),
        # eski CHECK'siz baza shu yerda konvergensiya qiladi; jonli bazada blok
        # hech narsa qilmaydi (faqat pg_constraint katalogini o'qiydi). Agar
        # bazada IN/OUT/TRANSFER'dan boshqa qiymatli satr bo'lsa, ADD CONSTRAINT
        # ATAYLAB baland ovozda yiqiladi — buzuq satr jim yashirilmaydi.
        cur.execute("""
            DO $$ BEGIN
              IF to_regclass('public.stock_movements') IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.stock_movements'::regclass
                   AND conname  = 'stock_movements_movement_type_check'
              ) THEN
                BEGIN
                  -- R-C (2026-08-17): BASELINE qo'shildi (inventar-reset boshlang'ich qoldiqlari)
                  ALTER TABLE stock_movements
                    ADD CONSTRAINT stock_movements_movement_type_check
                    CHECK (movement_type IN ('IN', 'OUT', 'TRANSFER', 'BASELINE'));
                EXCEPTION WHEN duplicate_object THEN
                  -- Parallel boot poygasi (bot + API bir vaqtda): yutqazgan
                  -- tomon jim davom etadi. check_violation ATAYIN tutilmaydi:
                  -- buzuq satr baland ovozda yiqilishi shart.
                  NULL;
                END;
              END IF;
            END $$;
        """)
        # Production schema o'zgarishi oddiy restartda tasodifan qo'llanmaydi.
        # Faqat tasdiqlangan migration yoki throwaway schema testlari gate'ni yoqadi.
        if os.environ.get("PRODUCTION_LABELS_SCHEMA_APPROVED") == "1":
            # Har bir fizik etiketka uchun o'zgarmas passport. Batch/ombor qatori
            # keyin o'chirilsa ham snapshot va barcode saqlanadi (FK SET NULL).
            cur.execute("""
                CREATE TABLE IF NOT EXISTS production_labels (
                    id               SERIAL PRIMARY KEY,
                    barcode_value    TEXT NOT NULL,
                    batch_id         INTEGER REFERENCES batches(id) ON DELETE SET NULL,
                    batch_code       TEXT NOT NULL,
                    label_type       TEXT NOT NULL DEFAULT 'unit',
                    label_number     INTEGER NOT NULL,
                    total_labels     INTEGER NOT NULL,
                    pieces_in_label  INTEGER NOT NULL DEFAULT 1,
                    pieces_per_box   INTEGER NOT NULL DEFAULT 1,
                    quantity_total   INTEGER NOT NULL,
                    weight_kg        NUMERIC(13,4) NOT NULL DEFAULT 0,
                    length_m         NUMERIC(12,2),
                    product_name     TEXT NOT NULL,
                    product_sku      TEXT NOT NULL DEFAULT '',
                    worker_name      TEXT NOT NULL,
                    produced_at      TIMESTAMP WITH TIME ZONE NOT NULL,
                    warehouse_id     INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
                    warehouse_name   TEXT NOT NULL DEFAULT '',
                    status           TEXT NOT NULL DEFAULT 'created',
                    print_count      INTEGER NOT NULL DEFAULT 0,
                    last_printed_at  TIMESTAMP WITH TIME ZONE,
                    created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                    CONSTRAINT production_labels_barcode_check
                      CHECK (barcode_value ~ '^TM[A-Z2-7]{16}$'),
                    CONSTRAINT production_labels_number_check
                      CHECK (label_number > 0 AND total_labels >= label_number),
                    CONSTRAINT production_labels_pieces_check
                      CHECK (pieces_in_label > 0 AND pieces_in_label <= pieces_per_box),
                    CONSTRAINT production_labels_box_capacity_check
                      CHECK (pieces_per_box > 0),
                    CONSTRAINT production_labels_quantity_check
                      CHECK (quantity_total > 0),
                    CONSTRAINT production_labels_weight_check
                      CHECK (weight_kg >= 0),
                    CONSTRAINT production_labels_length_check
                      CHECK (length_m IS NULL OR length_m >= 0),
                    CONSTRAINT production_labels_type_check
                      CHECK (label_type IN ('unit','box')),
                    CONSTRAINT production_labels_status_check
                      CHECK (status IN ('created','printed','void')),
                    CONSTRAINT production_labels_print_count_check
                      CHECK (print_count >= 0)
                )
            """)
            # Converge existing passport schemas as well as fresh databases.
            # Both values are identity snapshots and are protected by the
            # immutable trigger below once present.
            cur.execute("""
                ALTER TABLE production_labels
                  ADD COLUMN IF NOT EXISTS pieces_in_label INTEGER NOT NULL DEFAULT 1,
                  ADD COLUMN IF NOT EXISTS pieces_per_box INTEGER NOT NULL DEFAULT 1
            """)
            cur.execute("""
                ALTER TABLE production_labels
                  DROP CONSTRAINT IF EXISTS production_labels_pieces_check,
                  DROP CONSTRAINT IF EXISTS production_labels_box_capacity_check
            """)
            cur.execute("""
                ALTER TABLE production_labels
                  ADD CONSTRAINT production_labels_pieces_check
                    CHECK (pieces_in_label > 0 AND pieces_in_label <= pieces_per_box),
                  ADD CONSTRAINT production_labels_box_capacity_check
                    CHECK (pieces_per_box > 0)
            """)
            cur.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_barcode
                  ON production_labels(barcode_value)
            """)
            cur.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_batch_number
                  ON production_labels(batch_id, label_number)
            """)
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_production_labels_batch_code
                  ON production_labels(batch_code)
            """)
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_production_labels_product
                  ON production_labels(product_name)
            """)
            # F4: vehicle-handoff passports carry batch_id NULL + batch_code
            # 'VH-<handoffId>'. The (batch_id, label_number) unique index does
            # not constrain NULL batch_id rows, so this partial unique index
            # enforces one label_number per VH batch.
            cur.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_vh_batch_number
                  ON production_labels(batch_code, label_number)
                  WHERE batch_id IS NULL AND batch_code LIKE 'VH-%'
            """)
            cur.execute("""
                CREATE OR REPLACE FUNCTION enforce_production_label_immutable()
                RETURNS TRIGGER
                LANGUAGE plpgsql
                AS $$
                BEGIN
                  IF ROW(
                    NEW.id, NEW.barcode_value, NEW.batch_code, NEW.label_type,
                    NEW.label_number, NEW.total_labels, NEW.pieces_in_label,
                    NEW.pieces_per_box, NEW.quantity_total, NEW.weight_kg, NEW.length_m,
                    NEW.product_name, NEW.product_sku, NEW.worker_name, NEW.produced_at,
                    NEW.warehouse_name, NEW.created_at
                  ) IS DISTINCT FROM ROW(
                    OLD.id, OLD.barcode_value, OLD.batch_code, OLD.label_type,
                    OLD.label_number, OLD.total_labels, OLD.pieces_in_label,
                    OLD.pieces_per_box, OLD.quantity_total, OLD.weight_kg, OLD.length_m,
                    OLD.product_name, OLD.product_sku, OLD.worker_name, OLD.produced_at,
                    OLD.warehouse_name, OLD.created_at
                  ) OR (
                    NEW.batch_id IS DISTINCT FROM OLD.batch_id
                    AND NOT (OLD.batch_id IS NOT NULL AND NEW.batch_id IS NULL)
                  ) OR (
                    NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
                    AND NOT (OLD.warehouse_id IS NOT NULL AND NEW.warehouse_id IS NULL)
                  ) THEN
                    RAISE EXCEPTION 'production label identity and snapshots are immutable'
                      USING ERRCODE = '55000';
                  END IF;
                  RETURN NEW;
                END;
                $$
            """)
            cur.execute("""
                DROP TRIGGER IF EXISTS production_labels_immutable_trigger
                  ON production_labels
            """)
            cur.execute("""
                CREATE TRIGGER production_labels_immutable_trigger
                BEFORE UPDATE ON production_labels
                FOR EACH ROW EXECUTE FUNCTION enforce_production_label_immutable()
            """)
        # Mavjud inventory satrlari uchun og'irlikni partiya nisbati bo'yicha bir marta
        # to'ldiramiz (kg-mahsulotlar). Bundan keyin har bir harakat og'irlikni o'zi
        # olib yuradi; shu sabab faqat bir marta (db_meta bayrog'i bilan) bajariladi.
        cur.execute("SELECT to_regclass('public.inventory') AS t")
        _inv_exists = cur.fetchone()["t"] is not None
        cur.execute("SELECT value FROM db_meta WHERE key = 'inventory_weight_backfilled'")
        if _inv_exists and cur.fetchone() is None:
            cur.execute("""
                WITH wr AS (
                  SELECT product,
                         CASE WHEN SUM(quantity) > 0
                              THEN SUM(weight_kg)::numeric / SUM(quantity)
                              ELSE 0 END AS kg_per_unit
                  FROM batches GROUP BY product
                )
                UPDATE inventory i
                   SET weight_kg = i.quantity * wr.kg_per_unit
                  FROM wr
                  JOIN products p ON p.name = wr.product
                 WHERE wr.product = i.product
                   AND LOWER(p.unit_type) = 'kg'
                   AND wr.kg_per_unit > 0
            """)
            cur.execute(
                "INSERT INTO db_meta (key, value) VALUES ('inventory_weight_backfilled', '1') ON CONFLICT DO NOTHING"
            )
        # ── Rolga asoslangan kg maosh (Arqon bo'limi) ────────────────────
        cur.execute("""
            ALTER TABLE products
              ADD COLUMN IF NOT EXISTS payroll_method TEXT NOT NULL DEFAULT 'PRODUCT_RATE'
        """)
        # Partiya yaratilgan paytdagi maosh usulini snapshot qilib saqlaymiz, shunda
        # kun yopilganda umumiy kg ishlab chiqaruvchiga to'langan asos bilan mos keladi
        # (mahsulot usuli keyin o'zgartirilsa ham eski partiyalarga ta'sir qilmaydi).
        cur.execute("""
            ALTER TABLE batches
              ADD COLUMN IF NOT EXISTS payroll_method TEXT NOT NULL DEFAULT 'PRODUCT_RATE'
        """)
        # Eski ROLE_BASED_KG→kg cheklovini olib tashlaymiz (dona mahsulotlar ham liniya ishlatishi mumkin)
        cur.execute("""
            ALTER TABLE products DROP CONSTRAINT IF EXISTS products_role_kg_requires_kg
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS payroll_role_rates (
                id         SERIAL PRIMARY KEY,
                scope      TEXT NOT NULL DEFAULT 'arqon',
                role       TEXT NOT NULL,
                rate       NUMERIC(12,2) NOT NULL DEFAULT 0,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                UNIQUE (scope, role)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS kg_payroll_workers (
                id          SERIAL PRIMARY KEY,
                scope       TEXT NOT NULL DEFAULT 'arqon',
                worker_name TEXT NOT NULL,
                role        TEXT NOT NULL,
                active      BOOLEAN NOT NULL DEFAULT TRUE,
                created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                UNIQUE (scope, worker_name, role)
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS salary_entries (
                id          SERIAL PRIMARY KEY,
                scope       TEXT NOT NULL DEFAULT 'arqon',
                worker      TEXT NOT NULL,
                role        TEXT NOT NULL,
                source_type TEXT NOT NULL,
                batch_id    INTEGER,
                work_date   DATE NOT NULL,
                kg          NUMERIC(12,3) NOT NULL DEFAULT 0,
                rate        NUMERIC(12,2) NOT NULL DEFAULT 0,
                amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
                created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS salary_entries_daily_shared_uniq
              ON salary_entries (scope, worker, role, work_date)
              WHERE source_type = 'daily_shared'
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS daily_payroll_runs (
                id        SERIAL PRIMARY KEY,
                scope     TEXT NOT NULL DEFAULT 'arqon',
                line_id   INTEGER,
                work_date DATE NOT NULL,
                total_kg  NUMERIC(12,3) NOT NULL DEFAULT 0,
                status    TEXT NOT NULL DEFAULT 'closed',
                closed_by TEXT,
                closed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        # ── Ishlab chiqarish liniyalari (per-line payroll) ───────────────────
        cur.execute("""
            CREATE TABLE IF NOT EXISTS production_lines (
                id         SERIAL PRIMARY KEY,
                name       TEXT NOT NULL UNIQUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS production_line_workers (
                id          SERIAL PRIMARY KEY,
                line_id     INTEGER NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE,
                worker_name TEXT NOT NULL,
                role        TEXT NOT NULL,
                created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                UNIQUE (line_id, worker_name, role)
            )
        """)
        # Bir ishlab chiqaruvchi faqat bitta liniyada (partiya->liniya bir ma'noli bo'lsin)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS production_line_workers_one_producer_line_uniq
              ON production_line_workers (worker_name)
              WHERE role = 'producer'
        """)
        # Har bir (ishchi, rol) faqat bitta liniyada — kunlik ulush (scope, worker, role,
        # work_date) bo'yicha yagona bo'lib qolishi uchun (ikkita liniyada bir xil rol bo'lmasin)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS production_line_workers_worker_role_uniq
              ON production_line_workers (worker_name, role)
        """)
        # Har bir liniya uchun alohida rol konfiguratsiyasi
        cur.execute("""
            CREATE TABLE IF NOT EXISTS line_role_config (
                id          SERIAL PRIMARY KEY,
                line_id     INTEGER NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE,
                role_key    TEXT NOT NULL,
                label       TEXT NOT NULL DEFAULT '',
                rate        NUMERIC(12,2) NOT NULL DEFAULT 0,
                max_workers INTEGER NOT NULL DEFAULT 5,
                UNIQUE (line_id, role_key)
            )
        """)
        cur.execute("""
            ALTER TABLE line_role_config
              ADD COLUMN IF NOT EXISTS pay_mode TEXT NOT NULL DEFAULT 'pooled'
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_line_role_config_line
              ON line_role_config(line_id)
        """)
        # ── Ish jarayoni (Material Flow / WIP) ───────────────────────────────
        # Bo'lim (liniya) WIP zahirasi: RECEIVE (+kg) xom ashyo bo'limga berildi,
        # PRODUCE (-kg) tayyor mahsulot chiqdi (partiya yaratilganda). WIP =
        # SUM(RECEIVE) − SUM(PRODUCE). line_id — oddiy int (FK emas, snapshot).
        cur.execute("""
            CREATE TABLE IF NOT EXISTS wip_movements (
                id                SERIAL PRIMARY KEY,
                line_id           INTEGER NOT NULL,
                movement_type     TEXT NOT NULL,
                raw_material      TEXT,
                product           TEXT,
                weight_kg         NUMERIC(12,3) NOT NULL DEFAULT 0,
                from_warehouse_id INTEGER,
                batch_id          INTEGER,
                note              TEXT NOT NULL DEFAULT '',
                created_by        TEXT NOT NULL DEFAULT 'admin',
                created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_wip_line_created ON wip_movements (line_id, created_at DESC)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_wip_type ON wip_movements (movement_type)")
        # Manfiy WIP Telegram ogohlantirishlari dedupe jadvali (API initDb bilan
        # sinxron — dual-init qoidasi): har bir bo'lim uchun kuniga ko'pi bilan
        # bitta xabar. API lib/wipAlerts.ts va bot/wip_alerts.py yozadi.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS wip_negative_alerts (
                line_id    INTEGER NOT NULL,
                alert_date DATE NOT NULL,
                wip_kg     NUMERIC(12,3) NOT NULL DEFAULT 0,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                PRIMARY KEY (line_id, alert_date)
            )
        """)
        # Windows label printer agent heartbeat holati. API initDb va Drizzle
        # schema bilan sinxron; bu jadval label/handoff lifecycle'ga bog'lanmaydi.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS print_agent_health (
                agent_id TEXT PRIMARY KEY,
                printer_name TEXT NOT NULL,
                printer_available BOOLEAN NOT NULL,
                media_valid BOOLEAN NOT NULL,
                printable_area_valid BOOLEAN NOT NULL,
                physical_width_mm NUMERIC(8,2),
                physical_height_mm NUMERIC(8,2),
                printable_width_mm NUMERIC(8,2),
                printable_height_mm NUMERIC(8,2),
                healthy BOOLEAN NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL,
                last_transition_at TIMESTAMP WITH TIME ZONE NOT NULL,
                last_notified_status TEXT,
                notified_chat_ids TEXT[] NOT NULL DEFAULT '{}',
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                CONSTRAINT print_agent_health_notified_status_check
                  CHECK (last_notified_status IS NULL OR last_notified_status IN ('healthy','unhealthy'))
            )
        """)
        cur.execute("""
            ALTER TABLE print_agent_health
              ADD COLUMN IF NOT EXISTS notified_chat_ids TEXT[] NOT NULL DEFAULT '{}'
        """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_print_agent_health_last_seen
              ON print_agent_health (last_seen_at)
        """)
        # Ishlab chiqaruvchi (producer) rollarini 'individual' deb belgilaymiz:
        # config roli a'zolari standart 'producer' rolini ham tutsa — bu producer roli.
        # Idempotent: producer = individual o'zgarmas qoida (qayta ishga tushishda xavfsiz).
        cur.execute("""
            UPDATE line_role_config lrc SET pay_mode = 'individual'
            WHERE lrc.pay_mode = 'pooled'
              AND EXISTS (
                SELECT 1 FROM production_line_workers w
                WHERE w.line_id = lrc.line_id AND w.role = lrc.role_key
                  AND EXISTS (
                    SELECT 1 FROM production_line_workers w2
                    WHERE w2.line_id = w.line_id
                      AND w2.worker_name = w.worker_name
                      AND w2.role = 'producer'
                  )
              )
        """)
        # Partiya yaratilganda liniya snapshot — kun yopilganda liniya bo'yicha jami kg
        cur.execute("ALTER TABLE batches ADD COLUMN IF NOT EXISTS production_line_id INTEGER")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_batches_line_created ON batches (production_line_id, created_at)")
        cur.execute("ALTER TABLE salary_entries ADD COLUMN IF NOT EXISTS line_id INTEGER")
        cur.execute("ALTER TABLE daily_payroll_runs ADD COLUMN IF NOT EXISTS line_id INTEGER")
        # Eski (scope, work_date) UNIQUE cheklovini olib tashlaymiz — endi (scope, work_date, line_id)
        cur.execute("""
            DO $$
            DECLARE c text;
            BEGIN
              FOR c IN
                SELECT con.conname
                FROM pg_constraint con
                JOIN pg_class rel ON rel.oid = con.conrelid
                JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                WHERE rel.relname = 'daily_payroll_runs'
                  AND nsp.nspname = 'public'
                  AND con.contype = 'u'
                  AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
                       FROM pg_attribute a
                       WHERE a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey))
                      = ARRAY['scope','work_date']
              LOOP
                EXECUTE format('ALTER TABLE public.daily_payroll_runs DROP CONSTRAINT %I', c);
              END LOOP;
            END $$;
        """)
        cur.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS daily_payroll_runs_scope_date_line_uniq
              ON daily_payroll_runs (scope, work_date, line_id)
        """)
        # Standart rol stavkalari (Arqon) — seeded bayrog'idan qat'i nazar idempotent
        for _role, _rate in (("producer", 1125), ("preparation", 375), ("packaging", 750), ("packer", 375)):
            cur.execute(
                "INSERT INTO payroll_role_rates (scope, role, rate) VALUES ('arqon', %s, %s) "
                "ON CONFLICT (scope, role) DO NOTHING",
                (_role, _rate),
            )
        # Eski mahsulot-ruxsat tizimi olib tashlandi — qolgan jadvalni tozalaymiz
        cur.execute("DROP TABLE IF EXISTS worker_product_permissions")
        # Bo‘limlar va ishchilar faqat admin tomonidan biriktiriladi. Eski
        # Arqon migratsiyasini takrorlash o‘chirilgan bo‘limni qayta yaratardi.
        # ── Etiketka brendlari (Oddiy = brendsiz; ro'yxatda yo'q) ─────────────
        # Kanonik DDL API init-db.ts + Drizzle label_brands.ts bilan bir xil.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS label_brands (
                id         SERIAL PRIMARY KEY,
                name       TEXT NOT NULL,
                phones     TEXT NOT NULL DEFAULT '',
                language   TEXT NOT NULL DEFAULT 'uz',
                sort_order INTEGER NOT NULL DEFAULT 0,
                active     BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                CONSTRAINT label_brands_name_key UNIQUE (name),
                CONSTRAINT label_brands_language_check CHECK (language IN ('uz','ky'))
            )
        """)
        # Partiyaga tanlangan brendning nusxasi: brend keyin tahrirlansa ham
        # qayta chop etish aynan o'sha matn bilan chiqadi.
        cur.execute("""
            CREATE TABLE IF NOT EXISTS batch_label_brands (
                batch_code TEXT PRIMARY KEY,
                brand_id   INTEGER REFERENCES label_brands(id) ON DELETE SET NULL,
                brand_name TEXT NOT NULL,
                phones     TEXT NOT NULL DEFAULT '',
                language   TEXT NOT NULL DEFAULT 'uz',
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                CONSTRAINT batch_label_brands_language_check CHECK (language IN ('uz','ky'))
            )
        """)
        for _name, _phones, _lang, _order in DEFAULT_LABEL_BRANDS:
            cur.execute(
                """INSERT INTO label_brands (name, phones, language, sort_order)
                   VALUES (%s, %s, %s, %s) ON CONFLICT (name) DO NOTHING""",
                (_name, _phones, _lang, _order),
            )
        _seed(cur)


def _seed(cur) -> None:
    cur.execute("SELECT value FROM db_meta WHERE key = 'seeded'")
    already = cur.fetchone()
    if already:
        return
    for w in SEED_WORKERS:
        cur.execute(
            "INSERT INTO workers (name, prefix, phone, role) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
            (w["name"], w["prefix"], w.get("phone", ""), w.get("role", "worker")),
        )
    for p in SEED_PRODUCTS:
        cur.execute(
            "INSERT INTO products (name, rate_type, rate) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
            (p["name"], p["rate_type"], p["rate"]),
        )
    cur.execute("INSERT INTO db_meta (key, value) VALUES ('seeded', '1') ON CONFLICT DO NOTHING")


# ── Workers & Products ────────────────────────────────────────────────────────

def get_workers() -> dict[str, str]:
    with get_conn() as (conn, cur):
        cur.execute("SELECT name, prefix FROM workers WHERE role = 'worker' ORDER BY name")
        rows = cur.fetchall()
    return {r["name"]: r["prefix"] for r in rows}


def get_departments_with_members() -> list[dict]:
    """Partiya kiritishda tanlanadigan bo'limlar: bo'lim joyi bor va kamida bitta a'zosi
    bor liniyalar. Har biri: {id, name, members:[ism,...], shared:bool} (a'zolar workers jadvalida bor).
    shared=True — liniyada kamida bitta rol bor va hech biri 'individual' emas: maosh a'zolarga
    bo'linadi, shuning uchun partiyada ishchi tanlash shart emas."""
    with get_conn() as (conn, cur):
        # Bo'lim joylari faqat cutover migratsiyasidan keyin bor.
        cur.execute("""SELECT 1 FROM information_schema.columns
                        WHERE table_schema = current_schema() AND table_name = 'warehouses'
                          AND column_name = 'production_line_id'""")
        if not cur.fetchone():
            return []
        cur.execute(
            """SELECT l.id, l.name,
                      ARRAY(SELECT DISTINCT lw.worker_name FROM production_line_workers lw
                              JOIN workers wk ON wk.name = lw.worker_name
                             WHERE lw.line_id = l.id AND (
                               NOT EXISTS (SELECT 1 FROM line_role_config c WHERE c.line_id=l.id
                                           AND c.pay_mode='product_rate_individual')
                               OR EXISTS (SELECT 1 FROM line_role_config c WHERE c.line_id=l.id
                                          AND c.role_key=lw.role AND c.pay_mode='product_rate_individual'))
                             ORDER BY lw.worker_name) AS members,
                      (EXISTS (SELECT 1 FROM line_role_config c WHERE c.line_id = l.id)
                       AND NOT EXISTS (SELECT 1 FROM line_role_config c
                                        WHERE c.line_id = l.id AND c.pay_mode IN ('individual', 'product_rate_individual'))) AS shared
                 FROM production_lines l
                WHERE EXISTS (SELECT 1 FROM warehouses w
                               WHERE w.production_line_id = l.id AND w.location_type = 'department'
                                 AND w.active = TRUE)
                ORDER BY l.name"""
        )
        rows = cur.fetchall()
    return [{"id": int(r["id"]), "name": str(r["name"]), "members": list(r["members"] or []),
             "shared": bool(r["shared"])}
            for r in rows if r["members"]]


def get_all_workers_config() -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute("SELECT * FROM workers ORDER BY role, name")
        return cur.fetchall()


def get_products() -> list[tuple[str, str, float]]:
    with get_conn() as (conn, cur):
        cur.execute("SELECT name, rate_type, rate FROM products WHERE active=TRUE AND in_production=TRUE ORDER BY name")
        rows = cur.fetchall()
    return [(r["name"], r["rate_type"], float(r["rate"])) for r in rows]


def get_product_names(line_id: int | None = None) -> list[str]:
    """Ishlab chiqariladigan faol mahsulotlar. line_id berilsa — faqat shu bo'limga
    biriktirilganlari (products.line_id)."""
    with get_conn() as (conn, cur):
        if line_id is None:
            cur.execute("SELECT name FROM products WHERE active=TRUE AND in_production=TRUE ORDER BY name")
        else:
            cur.execute("SELECT name FROM products WHERE active=TRUE AND in_production=TRUE AND line_id=%s "
                        "ORDER BY name", (line_id,))
        return [r["name"] for r in cur.fetchall()]


def get_product_weight(name: str) -> float:
    """Mahsulotning profilda ko'rsatilgan 1 dona og'irligi (kg). Topilmasa 1.0."""
    with get_conn() as (conn, cur):
        cur.execute("SELECT weight FROM products WHERE name=%s", (name,))
        row = cur.fetchone()
    if row and row["weight"] is not None:
        return float(row["weight"])
    return 1.0


def get_product_pieces_per_box(name: str) -> int:
    """Mahsulotning qutisidagi dona soni. Topilmasa 1."""
    with get_conn() as (conn, cur):
        cur.execute("SELECT pieces_per_box FROM products WHERE name=%s", (name,))
        row = cur.fetchone()
    if row and row["pieces_per_box"] and int(row["pieces_per_box"]) > 1:
        return int(row["pieces_per_box"])
    return 1

def get_product_label_info(name: str) -> dict:
    """Etiketka uchun profil ma'lumotlari: SKU, og'irlik (kg), o'ramdagi metr.

    Topilmasa bo'sh/nol qiymatlar — etiketka baribir chiqishi shart.
    profile_kg=1.0 "to'ldirilmagan" hisoblanadi (QC'dagi qoida bilan bir xil).
    """
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT sku, weight, roll_length_m FROM products WHERE name=%s",
            (name,),
        )
        row = cur.fetchone()
    if not row:
        return {"sku": "", "profile_kg": 0.0, "roll_length_m": 0.0}
    return {
        "sku": (row["sku"] or "").strip(),
        "profile_kg": float(row["weight"] or 0.0),
        "roll_length_m": float(row["roll_length_m"] or 0.0),
    }

def get_line_wip_balance(product: str):
    """Mahsulot liniyasining joriy WIP balansi (RECEIVE − PRODUCE, kg).

    Mahsulot liniyaga (products.line_id) bog'lanmagan bo'lsa None qaytaradi.
    Aks holda {"line_name": str, "wip_kg": float}. Bu faqat informatsion
    ko'rsatkich — qat'iy himoya create_batch_session ichida (FOR UPDATE bilan).
    """
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT pl.name,
                      COALESCE((
                        SELECT SUM(
                          CASE WHEN movement_type='RECEIVE' THEN weight_kg
                               WHEN movement_type='PRODUCE' THEN -weight_kg
                               ELSE 0 END
                        )
                        FROM wip_movements WHERE line_id = pl.id
                      ), 0)::numeric AS wip_kg
               FROM products p
               JOIN production_lines pl ON pl.id = p.line_id
               WHERE p.name = %s""",
            (product,),
        )
        row = cur.fetchone()
    if not row:
        return None
    return {"line_name": row["name"], "wip_kg": float(row["wip_kg"] or 0)}
def get_product_method(name: str) -> str:
    with get_conn() as (conn, cur):
        cur.execute("SELECT payroll_method FROM products WHERE name=%s", (name,))
        row = cur.fetchone()
    return row["payroll_method"] if row and row["payroll_method"] else "PRODUCT_RATE"


def get_role_rate(role: str, scope: str = "arqon") -> float:
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT rate FROM payroll_role_rates WHERE scope=%s AND role=%s",
            (scope, role),
        )
        row = cur.fetchone()
    return float(row["rate"]) if row else 0.0


def get_worker_line_role_rate(worker_name: str, product_name: str) -> tuple:
    """Ishchining liniya roli va stavkasini line_role_config'dan qaytaradi.
    Topilmasa payroll_role_rates global stavkasiga fallback."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT plw.role,
                      COALESCE(lrc.rate, prr.rate, 0) AS rate
               FROM products p
               JOIN production_line_workers plw
                 ON plw.line_id = p.line_id AND plw.worker_name = %s
               LEFT JOIN line_role_config lrc
                 ON lrc.line_id = p.line_id AND lrc.role_key = plw.role
               LEFT JOIN payroll_role_rates prr
                 ON prr.scope = 'arqon' AND prr.role = plw.role
               WHERE p.name = %s
               LIMIT 1""",
            (worker_name, product_name),
        )
        row = cur.fetchone()
    if row:
        return row["role"], float(row["rate"])
    return None, 0.0


# Ishchi narxi yo'q qoidasi — API twin: api-server routes/products.ts
# WORKER_RATE_MISSING_SQL (dashboard «Ishchi narxi yo'q» filtri). Ikkalasi bir
# xil bo'lishi shart. Maosh products.rate'dan olinadigan holatlar: PRODUCT_RATE;
# config'siz ROLE_BASED_KG (legacy); product_rate_pooled rolli liniya.
WORKER_RATE_MISSING_SQL = """(
  p.active AND p.in_production AND COALESCE(p.rate, 0) <= 0 AND (
    COALESCE(p.payroll_method, 'PRODUCT_RATE') <> 'ROLE_BASED_KG'
    OR NOT EXISTS (SELECT 1 FROM line_role_config c WHERE c.line_id = p.line_id)
    OR EXISTS (SELECT 1 FROM line_role_config c
                WHERE c.line_id = p.line_id AND c.pay_mode IN ('product_rate_pooled', 'product_rate_individual'))
  )
)"""


def product_worker_rate_missing(product_name: str) -> bool:
    """Mahsulot ishchi narxi 0 va maosh aynan shu narxga bog'liqmi?
    True bo'lsa partiya ishchiga jim 0 so'm yozadi — bot ogohlantiradi."""
    with get_conn() as (conn, cur):
        cur.execute(
            f"SELECT {WORKER_RATE_MISSING_SQL} AS missing FROM products p WHERE p.name = %s",
            (product_name,),
        )
        row = cur.fetchone()
    return bool(row and row["missing"])


def product_line_is_config(product_name: str) -> bool:
    """Mahsulot liniyasida line_role_config bormi (config liniyami)? Legacy
    (config'siz) liniyalardan ajratish uchun — ROLE_BASED_KG ko'rsatuv summasi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT 1 FROM products p
               JOIN line_role_config lrc ON lrc.line_id = p.line_id
               WHERE p.name = %s LIMIT 1""",
            (product_name,),
        )
        return cur.fetchone() is not None


def get_line_staffed_role_rate_sum(product_name: str) -> float:
    """Config liniyada ≥1 ishchisi bor rollar stavkalari yig'indisi.

    Kun yopilganda har bir birlik (dona/kg) uchun jami shu summa to'lanadi:
    har rol uchun birlik×stavka hisoblanadi va rol ishchilariga teng bo'linadi
    (yig'indida ÷ishchilar soni qisqaradi). Ishchisiz rol to'lanmaydi, shu bois
    yig'indiga kirmaydi. Partiya tasdig'idagi "Jami haq" shu funksiyaga tayanadi
    va kun yopilishi natijasiga mos keladi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT COALESCE(SUM(CASE WHEN lrc.pay_mode IN ('product_rate_pooled', 'product_rate_individual')
                                        THEN COALESCE(p.rate, 0) ELSE lrc.rate END), 0) AS s
               FROM products p
               JOIN line_role_config lrc ON lrc.line_id = p.line_id
               WHERE p.name = %s
                 AND EXISTS (
                     SELECT 1 FROM production_line_workers w
                     WHERE w.line_id = lrc.line_id AND w.role = lrc.role_key
                 )""",
            (product_name,),
        )
        row = cur.fetchone()
    return float(row["s"]) if row else 0.0


def get_worker_production_role(worker_name: str, product_name: str) -> str | None:
    """Ishchining mahsulot liniyasidagi rolini qaytaradi (producer/packaging/preparation).
    Topilmasa None qaytaradi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT plw.role FROM production_line_workers plw
               JOIN products p ON p.line_id = plw.line_id
               WHERE plw.worker_name = %s AND p.name = %s
               LIMIT 1""",
            (worker_name, product_name),
        )
        row = cur.fetchone()
    return row["role"] if row else None


def get_line_role_rate_strict(worker_name: str, product_name: str) -> tuple:
    """Ishchining roli + stavkasini FAQAT line_role_config'dan qaytaradi (global
    fallback YO'Q). Mahsulot liniyasida (products.line_id) shu rol uchun config
    bo'lmasa (None, 0.0). Config liniyalarni legacy'dan ajratish uchun."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT plw.role,
                      CASE WHEN lrc.pay_mode IN ('product_rate_pooled', 'product_rate_individual')
                           THEN COALESCE(p.rate, 0) ELSE lrc.rate END AS rate
               FROM products p
               JOIN production_line_workers plw
                 ON plw.line_id = p.line_id AND plw.worker_name = %s
               JOIN line_role_config lrc
                 ON lrc.line_id = p.line_id AND lrc.role_key = plw.role
               WHERE p.name = %s
               ORDER BY (lrc.pay_mode = 'product_rate_individual') DESC, 2 DESC
               LIMIT 1""",
            (worker_name, product_name),
        )
        row = cur.fetchone()
    if row:
        return row["role"], float(row["rate"])
    return None, 0.0


def _fetch_packer_lines(cur, packer_chat_id: int) -> list[dict]:
    """Faqat haqiqiy liniya a'zolariga mos packer liniyalarini qaytaradi."""
    cur.execute(
        """
        WITH packer AS (
            SELECT chat_id, worker_name
            FROM user_roles
            WHERE chat_id = %s AND role = 'packer'
        ),
        eligible_lines AS (
            SELECT plw.line_id
            FROM packer
            JOIN production_line_workers plw
              ON plw.worker_name = packer.worker_name
            UNION
            SELECT plw.line_id
            FROM packer
            JOIN packer_assignments pa
              ON pa.packer_chat_id = packer.chat_id
            JOIN production_line_workers plw
              ON plw.worker_name = pa.worker_name
        )
        SELECT DISTINCT pl.id, pl.name
        FROM eligible_lines eligible
        JOIN production_lines pl ON pl.id = eligible.line_id
        ORDER BY pl.name, pl.id
        """,
        (packer_chat_id,),
    )
    return cur.fetchall()


def get_packer_lines(packer_chat_id: int) -> list[dict]:
    """Packer bevosita yoki biriktirilgan ishchilari orqali tegishli liniyalar."""
    with get_conn() as (conn, cur):
        return _fetch_packer_lines(cur, packer_chat_id)


def get_packer_line_preview(
    packer_chat_id: int,
    line_id: int,
    scope: str = "arqon",
) -> dict:
    """Packerga ruxsatli liniyaning bugungi yopilish holatini ko'rsatadi."""
    with get_conn() as (conn, cur):
        lines = _fetch_packer_lines(cur, packer_chat_id)
        line = next((ln for ln in lines if int(ln["id"]) == int(line_id)), None)
        if line is None:
            raise PackerLineAccessError("Bu liniyani yopishga ruxsat yo'q.")

        cur.execute("SELECT (NOW() AT TIME ZONE 'Asia/Tashkent')::date AS d")
        work_date = cur.fetchone()["d"]
        cur.execute(
            """SELECT COALESCE(
                        SUM(CASE WHEN p.rate_type='kg' THEN b.weight_kg ELSE b.quantity END), 0
                      ) AS total_units
               FROM batches b
               JOIN products p ON p.name = b.product
               WHERE b.payroll_method = 'ROLE_BASED_KG'
                 AND COALESCE(b.production_line_id, p.line_id) = %s
                 AND (b.created_at AT TIME ZONE 'Asia/Tashkent')::date = %s""",
            (line_id, work_date),
        )
        live_total = float(cur.fetchone()["total_units"])
        cur.execute(
            """SELECT total_kg
               FROM daily_payroll_runs
               WHERE scope=%s AND line_id=%s AND work_date=%s""",
            (scope, line_id, work_date),
        )
        existing = cur.fetchone()
        entries: list[dict] = []
        if existing is not None:
            cur.execute(
                """SELECT worker, role, rate, amount
                   FROM salary_entries
                   WHERE scope=%s AND line_id=%s AND work_date=%s
                     AND source_type='daily_shared'
                   ORDER BY role, worker""",
                (scope, line_id, work_date),
            )
            entries = [
                {
                    "worker": row["worker"],
                    "role": row["role"],
                    "rate": float(row["rate"]),
                    "amount": float(row["amount"]),
                }
                for row in cur.fetchall()
            ]

        return {
            "line_id": int(line["id"]),
            "line_name": line["name"],
            "work_date": work_date,
            "total_kg": (
                float(existing["total_kg"])
                if existing is not None
                else live_total
            ),
            "already_closed": existing is not None,
            "entries": entries,
        }


def _check_personal_worker(cur, line_id, worker, selected_line=None):
    cur.execute("""SELECT c.role_key, w.worker_name FROM line_role_config c
                   LEFT JOIN production_line_workers w ON w.line_id=c.line_id
                      AND w.role=c.role_key AND w.worker_name=%s
                   WHERE c.line_id=%s AND c.pay_mode='product_rate_individual'""",
                (worker, line_id))
    roles = cur.fetchall()
    if not roles:
        return
    cur.execute("SELECT 1 FROM workers WHERE name=%s", (worker,))
    if (not worker or not cur.fetchone() or sum(bool(r["worker_name"]) for r in roles) != 1
            or (selected_line is not None and int(selected_line) != line_id)):
        raise ValueError("Shaxsiy maosh uchun mahsulot bo‘limidagi bitta mos rolga biriktirilgan ishchini tanlang.")


def _producer_line_id(cur, worker: str) -> int | None:
    """Partiyani kiritgan ishchining bo'limi.

    Avval standart 'producer' roli. Bo'lmasa — mahsulot stavkasi bo'yicha umumiy
    (product_rate_pooled) rolining liniyasi: Kurtka 1/2 kabi bo'limlarda bir xil
    mahsulotni ikkala bo'lim ham chiqaradi, shuning uchun mahsulotga line_id
    qo'yilmaydi va partiya (maosh + xomashyo yechish) ishchining bo'limiga tushadi.
    'producer' rolini bunday a'zolarga berib bo'lmaydi: init_db ularning rolini
    'individual' ga o'giradi.
    """
    cur.execute(
        "SELECT line_id FROM production_line_workers WHERE worker_name=%s AND role='producer' LIMIT 1",
        (worker,),
    )
    row = cur.fetchone()
    if row:
        return row["line_id"]
    cur.execute("SELECT to_regclass('line_role_config') IS NOT NULL AS ok")
    if not cur.fetchone()["ok"]:
        return None
    cur.execute(
        """SELECT lw.line_id FROM production_line_workers lw
             JOIN line_role_config c ON c.line_id = lw.line_id AND c.role_key = lw.role
            WHERE lw.worker_name=%s AND c.pay_mode IN ('product_rate_pooled', 'product_rate_individual')
            ORDER BY lw.line_id LIMIT 1""",
        (worker,),
    )
    row = cur.fetchone()
    return row["line_id"] if row else None


_UNITS_SQL = "CASE WHEN p.rate_type='kg' THEN b.weight_kg ELSE b.quantity END"


def _compute_line_day(cur, scope: str, line_id: int, work_date, rates: dict) -> tuple:
    """Liniya-kun taqsimotini HISOBLAYDI (yozmaydi). Bot tasdiq oldi ko'rinishi,
    birinchi yopish va qayta hisob — hammasi shu bitta formuladan.

    Config liniya: individual rol → o'z birligi × stavka; pooled → jami × stavka
    ÷ rol a'zolari; product_rate_pooled → Σ(birlik × mahsulot stavkasi) ÷ a'zolar.
    Legacy (config'siz) liniya: tayyorlash/upakovka global stavkada pooled.
    Returns: (total_units, [{worker, role, kg, rate, amount}])
    """
    cur.execute(
        f"""SELECT b.worker AS worker,
                  COALESCE(SUM({_UNITS_SQL}), 0) AS units,
                  COALESCE(SUM(({_UNITS_SQL}) * COALESCE(p.rate, 0)), 0) AS product_pool
           FROM batches b
           JOIN products p ON p.name = b.product
           WHERE b.payroll_method = 'ROLE_BASED_KG'
             AND COALESCE(b.production_line_id, p.line_id) = %s
             AND (b.created_at AT TIME ZONE 'Asia/Tashkent')::date = %s
           GROUP BY b.worker""",
        (line_id, work_date),
    )
    own_pay: dict[str, float] = {}
    own_kg_by_worker: dict[str, float] = {}
    total_kg = 0.0
    product_rate_pool = 0.0
    for r in cur.fetchall():
        total_kg += float(r["units"])
        product_rate_pool += float(r["product_pool"])
        if r["worker"]:
            own_pay[r["worker"]] = float(r["product_pool"])
            own_kg_by_worker[r["worker"]] = (
                own_kg_by_worker.get(r["worker"], 0.0) + float(r["units"])
            )

    cur.execute(
        "SELECT role_key, rate, pay_mode FROM line_role_config WHERE line_id=%s",
        (line_id,),
    )
    cfg_rows = cur.fetchall()
    if cfg_rows:
        pay_roles = {r["role_key"]: float(r["rate"]) for r in cfg_rows}
        pay_modes = {r["role_key"]: (r["pay_mode"] or "pooled") for r in cfg_rows}
    else:
        pay_roles = {
            "preparation": rates.get("preparation", 0.0),
            "packaging":   rates.get("packaging", 0.0),
        }
        pay_modes = {"preparation": "pooled", "packaging": "pooled"}

    cur.execute(
        """SELECT worker_name, role FROM production_line_workers
           WHERE line_id=%s AND role = ANY(%s)
           ORDER BY role, worker_name""",
        (line_id, list(pay_roles.keys())),
    )
    members = cur.fetchall()
    counts: dict[str, int] = {}
    for m in members:
        counts[m["role"]] = counts.get(m["role"], 0) + 1

    entries: list[dict] = []
    for m in members:
        role = m["role"]
        rate = pay_roles.get(role, rates.get(role, 0.0))
        mode = pay_modes.get(role)
        n = counts.get(role, 0)
        if mode == "individual":
            kg = own_kg_by_worker.get(m["worker_name"], 0.0)
            amount = kg * rate
        elif mode == "product_rate_individual":
            kg = own_kg_by_worker.get(m["worker_name"], 0.0)
            amount = own_pay.get(m["worker_name"], 0.0)
            rate = amount / kg if kg > 0 else 0.0
        elif mode == "product_rate_pooled":
            kg = total_kg
            # o'rtacha stavka (fond ÷ birlik) — yozuvda kg × rate ≈ fond bo'lsin
            rate = (product_rate_pool / total_kg) if total_kg > 0 else 0.0
            amount = product_rate_pool / n if n > 0 else 0.0
        else:
            kg = total_kg
            amount = (total_kg * rate) / n if n > 0 else 0.0
        entries.append({
            "worker": m["worker_name"], "role": role,
            "kg": kg, "rate": rate, "amount": amount,
        })
    return total_kg, entries


def _today_tashkent(cur):
    cur.execute("SELECT (NOW() AT TIME ZONE 'Asia/Tashkent')::date AS d")
    return cur.fetchone()["d"]


def _frozen_entries(cur, scope: str, line_id: int, work_date) -> list[dict]:
    cur.execute(
        """SELECT worker, role, kg, rate, amount FROM salary_entries
           WHERE scope=%s AND line_id=%s AND work_date=%s AND source_type='daily_shared'
           ORDER BY role, worker""",
        (scope, line_id, work_date),
    )
    return [
        {"worker": r["worker"], "role": r["role"], "kg": float(r["kg"]),
         "rate": float(r["rate"]), "amount": float(r["amount"])}
        for r in cur.fetchall()
    ]


def close_day(
    closed_by: str,
    scope: str = "arqon",
    line_id: int | None = None,
    authorized_packer_chat_id: int | None = None,
    work_date=None,
    recompute: bool = False,
) -> dict:
    """Liniya-kun maoshini tasdiqlaydi (yozadi) — idempotent.

    work_date: None → bugun (Asia/Tashkent). 00:00 avtomatik tasdiq kechagi
    sanani beradi.
    Birinchi tasdiqda salary_entries + daily_payroll_runs yoziladi.
    Qayta chaqirilsa: recompute=False → muzlatilgan snapshot qaytadi;
    recompute=True → kun jami birligi o'zgargan bo'lsa (kech partiya) yozuvlar
    yangi summaga yangilanadi va o'zgargan summalar "changed_entries"da qaytadi.
    Jami o'zgarmagan bo'lsa snapshot tegilmaydi (ro'yxat o'zgarishi eski kunni
    qayta yozmaydi).

    Returns: {
        "work_date", "total_kg", "already_closed",
        "lines": [{"line_id","line_name","total_kg","already_closed","updated",
                   "entries":[{worker,role,rate,amount}]}],
        "new_entries": [{line_id,line_name,worker,role,rate,amount}],
        "changed_entries": [{line_id,line_name,worker,role,rate,amount,previous_amount}],
    }
    """
    with get_conn() as (conn, cur):
        if authorized_packer_chat_id is not None:
            if line_id is None:
                raise PackerLineAccessError("Packer faqat bitta liniyani yopishi mumkin.")
            eligible_ids = {
                int(line["id"])
                for line in _fetch_packer_lines(cur, authorized_packer_chat_id)
            }
            if int(line_id) not in eligible_ids:
                raise PackerLineAccessError("Bu liniyani yopishga ruxsat yo'q.")

        if work_date is None:
            work_date = _today_tashkent(cur)

        cur.execute("SELECT role, rate FROM payroll_role_rates WHERE scope=%s", (scope,))
        rates = {r["role"]: float(r["rate"]) for r in cur.fetchall()}

        if line_id is None:
            cur.execute("SELECT id, name FROM production_lines ORDER BY id")
        else:
            cur.execute(
                "SELECT id, name FROM production_lines WHERE id=%s",
                (line_id,),
            )
        lines = cur.fetchall()
        if line_id is not None and not lines:
            raise ValueError("Ishlab chiqarish liniyasi topilmadi.")

        result_lines: list[dict] = []
        new_entries: list[dict] = []
        changed_entries: list[dict] = []
        grand_total = 0.0

        for ln in lines:
            line_id = ln["id"]
            line_name = ln["name"]

            # Liniya-kun bo'yicha tasdiq va partiya yozish ketma-ket bo'ladi
            cur.execute(
                "SELECT pg_advisory_xact_lock(hashtext(%s))",
                (f"close_day:{scope}:{line_id}:{work_date}",),
            )
            cur.execute(
                "SELECT total_kg FROM daily_payroll_runs WHERE scope=%s AND line_id=%s AND work_date=%s",
                (scope, line_id, work_date),
            )
            existing = cur.fetchone()

            if existing is not None:
                frozen_total = float(existing["total_kg"])
                live_total, computed = (
                    _compute_line_day(cur, scope, line_id, work_date, rates)
                    if recompute else (frozen_total, [])
                )
                if not recompute or abs(live_total - frozen_total) < 1e-9:
                    result_lines.append({
                        "line_id": line_id, "line_name": line_name,
                        "total_kg": frozen_total, "already_closed": True,
                        "updated": False,
                        "entries": _frozen_entries(cur, scope, line_id, work_date),
                    })
                    grand_total += frozen_total
                    continue

                # ── Kech partiya: kun jami o'zgargan — summalarni yangilaymiz ──
                old = {
                    (e["worker"], e["role"]): e["amount"]
                    for e in _frozen_entries(cur, scope, line_id, work_date)
                }
                for e in computed:
                    cur.execute(
                        """INSERT INTO salary_entries
                               (scope, line_id, worker, role, source_type, work_date, kg, rate, amount)
                           VALUES (%s,%s,%s,%s,'daily_shared',%s,%s,%s,%s)
                           ON CONFLICT (scope, worker, role, work_date) WHERE source_type='daily_shared'
                           DO UPDATE SET kg=EXCLUDED.kg, rate=EXCLUDED.rate,
                                         amount=EXCLUDED.amount, line_id=EXCLUDED.line_id""",
                        (scope, line_id, e["worker"], e["role"], work_date,
                         e["kg"], e["rate"], e["amount"]),
                    )
                    prev = old.get((e["worker"], e["role"]))
                    if prev is None or abs(prev - e["amount"]) >= 0.5:
                        changed_entries.append({
                            "line_id": line_id, "line_name": line_name,
                            "worker": e["worker"], "role": e["role"],
                            "rate": e["rate"], "amount": e["amount"],
                            "previous_amount": prev or 0.0,
                        })
                cur.execute(
                    """UPDATE daily_payroll_runs SET total_kg=%s
                       WHERE scope=%s AND line_id=%s AND work_date=%s""",
                    (live_total, scope, line_id, work_date),
                )
                grand_total += live_total
                result_lines.append({
                    "line_id": line_id, "line_name": line_name,
                    "total_kg": live_total, "already_closed": True, "updated": True,
                    "entries": _frozen_entries(cur, scope, line_id, work_date),
                })
                continue

            # ── Birinchi tasdiq ──
            total_kg, computed = _compute_line_day(cur, scope, line_id, work_date, rates)
            grand_total += total_kg
            entries = []
            for e in computed:
                cur.execute(
                    """INSERT INTO salary_entries
                           (scope, line_id, worker, role, source_type, work_date, kg, rate, amount)
                       VALUES (%s,%s,%s,%s,'daily_shared',%s,%s,%s,%s)
                       ON CONFLICT (scope, worker, role, work_date) WHERE source_type='daily_shared'
                       DO NOTHING
                       RETURNING id""",
                    (scope, line_id, e["worker"], e["role"], work_date,
                     e["kg"], e["rate"], e["amount"]),
                )
                if cur.fetchone() is None:
                    continue
                entries.append({"worker": e["worker"], "role": e["role"],
                                "rate": e["rate"], "amount": e["amount"]})
                new_entries.append({
                    "line_id": line_id, "line_name": line_name,
                    "worker": e["worker"], "role": e["role"],
                    "rate": e["rate"], "amount": e["amount"],
                })

            cur.execute(
                """INSERT INTO daily_payroll_runs (scope, line_id, work_date, total_kg, status, closed_by)
                   VALUES (%s,%s,%s,%s,'closed',%s)
                   ON CONFLICT (scope, work_date, line_id) DO NOTHING""",
                (scope, line_id, work_date, total_kg, closed_by),
            )

            result_lines.append({
                "line_id": line_id, "line_name": line_name,
                "total_kg": total_kg, "already_closed": False, "updated": False,
                "entries": entries,
            })

    already_closed = all(l["already_closed"] for l in result_lines) if result_lines else True
    return {
        "work_date": work_date,
        "total_kg": grand_total,
        "already_closed": already_closed,
        "lines": result_lines,
        "new_entries": new_entries,
        "changed_entries": changed_entries,
    }


# ── Avtomatik kunlik tasdiq (kun yopish tugmasisiz) ──────────────────────────

AUTO_PAYROLL_CLOSED_BY = "auto-midnight"


def get_line_day_preview(line_id: int, work_date=None, scope: str = "arqon") -> dict:
    """Liniya-kun taqsimotini yozmasdan hisoblaydi + ishlab chiqaruvchilar holati.

    producers — liniyaning 'individual' rolidagi a'zolari (o'z kg'ini kiritadi);
    all_entered — ularning hammasi shu kuni kamida bitta partiya kiritgan.
    Individual roli yo'q liniyada all_entered=False (faqat 00:00 avtomatik).
    """
    with get_conn() as (conn, cur):
        if work_date is None:
            work_date = _today_tashkent(cur)
        cur.execute("SELECT name FROM production_lines WHERE id=%s", (line_id,))
        ln = cur.fetchone()
        if ln is None:
            raise ValueError("Ishlab chiqarish liniyasi topilmadi.")
        cur.execute("SELECT role, rate FROM payroll_role_rates WHERE scope=%s", (scope,))
        rates = {r["role"]: float(r["rate"]) for r in cur.fetchall()}
        total_kg, entries = _compute_line_day(cur, scope, line_id, work_date, rates)
        cur.execute(
            """SELECT DISTINCT w.worker_name
               FROM production_line_workers w
               JOIN line_role_config c ON c.line_id = w.line_id AND c.role_key = w.role
               WHERE w.line_id = %s AND c.pay_mode IN ('individual', 'product_rate_individual')
               ORDER BY w.worker_name""",
            (line_id,),
        )
        producers = [r["worker_name"] for r in cur.fetchall()]
        cur.execute(
            """SELECT DISTINCT b.worker
               FROM batches b JOIN products p ON p.name = b.product
               WHERE b.payroll_method = 'ROLE_BASED_KG'
                 AND COALESCE(b.production_line_id, p.line_id) = %s
                 AND (b.created_at AT TIME ZONE 'Asia/Tashkent')::date = %s""",
            (line_id, work_date),
        )
        entered = {r["worker"] for r in cur.fetchall()}
        cur.execute(
            """SELECT closed_by, total_kg FROM daily_payroll_runs
               WHERE scope=%s AND line_id=%s AND work_date=%s""",
            (scope, line_id, work_date),
        )
        run = cur.fetchone()
        if run:
            total_kg = float(run["total_kg"])
            entries = _frozen_entries(cur, scope, line_id, work_date)
    return {
        "line_id": int(line_id),
        "line_name": ln["name"],
        "work_date": work_date,
        "total_kg": total_kg,
        "entries": entries,
        "producers": producers,
        "missing": [w for w in producers if w not in entered],
        "all_entered": bool(producers) and all(w in entered for w in producers),
        "closed": run is not None,
        "closed_by": run["closed_by"] if run else None,
    }


def get_line_confirmer_chat_ids(line_id: int) -> list[int]:
    """Liniya-kun taqsimotini tasdiqlovchilar: liniyaga tegishli packerlar,
    ular bo'lmasa adminlar."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT DISTINCT ur.chat_id
               FROM user_roles ur
               WHERE ur.role = 'packer' AND (
                   EXISTS (SELECT 1 FROM production_line_workers w
                           WHERE w.line_id = %s AND w.worker_name = ur.worker_name)
                OR EXISTS (SELECT 1 FROM packer_assignments pa
                           JOIN production_line_workers w ON w.worker_name = pa.worker_name
                           WHERE pa.packer_chat_id = ur.chat_id AND w.line_id = %s)
               )""",
            (line_id, line_id),
        )
        ids = [int(r["chat_id"]) for r in cur.fetchall()]
        if not ids:
            cur.execute("SELECT chat_id FROM user_roles WHERE role = 'admin'")
            ids = [int(r["chat_id"]) for r in cur.fetchall()]
    return ids


def can_confirm_line(chat_id: int, line_id: int) -> bool:
    """Tasdiq tugmasini bosgan kishi shu liniyaning packeri yoki admin."""
    with get_conn() as (conn, cur):
        cur.execute("SELECT role FROM user_roles WHERE chat_id=%s", (chat_id,))
        row = cur.fetchone()
        if row is None:
            return False
        if row["role"] == "admin":
            return True
        if row["role"] != "packer":
            return False
        return any(int(l["id"]) == int(line_id) for l in _fetch_packer_lines(cur, chat_id))


def get_role_based_line_ids_for_date(work_date) -> list[int]:
    """Shu kuni ROLE_BASED_KG partiyasi bo'lgan liniyalar."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT DISTINCT COALESCE(b.production_line_id, p.line_id) AS line_id
               FROM batches b JOIN products p ON p.name = b.product
               WHERE b.payroll_method = 'ROLE_BASED_KG'
                 AND COALESCE(b.production_line_id, p.line_id) IS NOT NULL
                 AND (b.created_at AT TIME ZONE 'Asia/Tashkent')::date = %s
               ORDER BY 1""",
            (work_date,),
        )
        return [int(r["line_id"]) for r in cur.fetchall()]


def auto_confirm_day(work_date) -> list[dict]:
    """00:00 avtomatik tasdiq: shu kuni partiyasi bor har bir liniyani tasdiqlaydi
    (tasdiqlangan bo'lsa — kech partiya bo'lsa qayta hisoblaydi). Idempotent:
    qayta ishga tushganda ikki marta to'lamaydi."""
    results = []
    for lid in get_role_based_line_ids_for_date(work_date):
        results.append(close_day(
            closed_by=AUTO_PAYROLL_CLOSED_BY, line_id=lid,
            work_date=work_date, recompute=True,
        ))
    return results


def add_worker(name: str, prefix: str, phone: str, role: str = "worker") -> bool:
    try:
        with get_conn() as (conn, cur):
            cur.execute(
                "INSERT INTO workers (name, prefix, phone, role) VALUES (%s,%s,%s,%s)",
                (name, prefix, phone, role),
            )
            return cur.rowcount > 0
    except psycopg2.IntegrityError:
        return False


def add_product(name: str, rate_type: str, rate: float) -> bool:
    try:
        with get_conn() as (conn, cur):
            cur.execute(
                "INSERT INTO products (name, rate_type, rate) VALUES (%s,%s,%s)",
                (name, rate_type, rate),
            )
            return cur.rowcount > 0
    except psycopg2.IntegrityError:
        return False


def delete_worker(name: str) -> None:
    with get_conn() as (conn, cur):
        cur.execute("DELETE FROM workers WHERE name = %s", (name,))


def delete_product(name: str) -> None:
    with get_conn() as (conn, cur):
        cur.execute("DELETE FROM products WHERE name = %s", (name,))


# ── User roles ────────────────────────────────────────────────────────────────

def get_user_role(chat_id: int) -> dict | None:
    with get_conn() as (conn, cur):
        cur.execute("SELECT * FROM user_roles WHERE chat_id = %s", (chat_id,))
        return cur.fetchone()


def set_user_role(chat_id: int, worker_name: str, role: str) -> None:
    with get_conn() as (conn, cur):
        cur.execute(
            """INSERT INTO user_roles (chat_id, worker_name, role) VALUES (%s,%s,%s)
               ON CONFLICT (chat_id) DO UPDATE SET worker_name = EXCLUDED.worker_name, role = EXCLUDED.role""",
            (chat_id, worker_name, role),
        )


def get_admin_count() -> int:
    with get_conn() as (conn, cur):
        cur.execute("SELECT COUNT(*) AS cnt FROM user_roles WHERE role = 'admin'")
        return cur.fetchone()["cnt"]


def find_user_by_phone(phone: str) -> dict | None:
    with get_conn() as (conn, cur):
        cur.execute("SELECT * FROM workers WHERE phone = %s", (phone,))
        return cur.fetchone()


# ── Packer assignments ────────────────────────────────────────────────────────

def assign_packer_workers(packer_chat_id: int, worker_names: list[str]) -> None:
    with get_conn() as (conn, cur):
        cur.execute("DELETE FROM packer_assignments WHERE packer_chat_id = %s", (packer_chat_id,))
        for w in worker_names:
            cur.execute(
                "INSERT INTO packer_assignments (packer_chat_id, worker_name) VALUES (%s,%s)",
                (packer_chat_id, w),
            )


def get_packer_workers(packer_chat_id: int) -> list[str]:
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT worker_name FROM packer_assignments WHERE packer_chat_id = %s",
            (packer_chat_id,),
        )
        return [r["worker_name"] for r in cur.fetchall()]


def get_registered_packers() -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute("SELECT * FROM user_roles WHERE role = 'packer'")
        return cur.fetchall()


# ── Batches ───────────────────────────────────────────────────────────────────

def _new_label_token() -> str:
    """Code 128 uchun qisqa 80-bit identity: TM + 16 ta Base32 belgi."""
    encoded = base64.b32encode(secrets.token_bytes(10)).decode("ascii")
    return f"TM{encoded.rstrip('=')}"


def next_batch_code(worker_prefix: str) -> str:
    today = date.today().strftime("%y%m%d")
    prefix = f"{worker_prefix}-{today}-"
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT COUNT(DISTINCT batch_code) AS cnt FROM batches WHERE batch_code LIKE %s",
            (f"{prefix}%",),
        )
        seq = (cur.fetchone()["cnt"] or 0) + 1
    return f"{prefix}{seq:02d}"


# Boshlang'ich brendlar (egasi bergan, 2026-12-03). Telefonlar qatorma-qator.
DEFAULT_LABEL_BRANDS = (
    ("Diyor Mahsulotlari", "+998 90 119 00 10\n+998 90 964 40 99", "uz", 10),
    ("Nurg'az", "+996 776 464 000", "ky", 20),
)


def get_active_label_brands() -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name, phones, language FROM label_brands
               WHERE active = TRUE ORDER BY sort_order, id"""
        )
        return [dict(r) for r in cur.fetchall()]


def get_label_brand(brand_id: int) -> dict | None:
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name, phones, language FROM label_brands
               WHERE id = %s AND active = TRUE""",
            (brand_id,),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def get_batch_label_brand(batch_code: str) -> dict | None:
    """Partiyaga saqlangan brend nusxasi; None = Oddiy etiketka."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT brand_id AS id, brand_name AS name, phones, language
               FROM batch_label_brands WHERE batch_code = %s""",
            (batch_code,),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def _save_batch_label_brand(cur, batch_code: str, brand: dict | None) -> None:
    if not brand:
        return
    cur.execute(
        """INSERT INTO batch_label_brands (batch_code, brand_id, brand_name, phones, language)
           VALUES (%s, %s, %s, %s, %s) ON CONFLICT (batch_code) DO NOTHING""",
        (batch_code, brand.get("id"), brand["name"], brand.get("phones") or "",
         brand.get("language") or "uz"),
    )


def create_batch_session(
    worker: str, prefix: str, items: list[dict], warehouse_id: int | None = None,
    allow_negative_stock: bool = False,
    credit_quote: dict | None = None, credit_operation_key: str | None = None,
    operation_key: str | None = None,
    label_brand: dict | None = None,
    line_id: int | None = None,
    scan: dict | None = None, operator_id: int | None = None,
) -> dict:
    """Bitta sessiya = bitta batch_code ostida bir nechta mahsulot (batch items).

    Hammasi BITTA tranzaksiyada bajariladi: bitta kod generatsiya qilinadi, har bir
    mahsulot uchun alohida qator (batch item) yoziladi, tayyor mahsulot omborga
    kiritiladi va BOM bo'yicha xom ashyo zahirasi kamaytiriladi. Biror item xatosi
    bo'lsa, butun sessiya bekor qilinadi (yarim partiya qolmaydi).

    items: [{"product", "quantity", "weight_kg", "earnings"}]
    warehouse_id: tayyor mahsulot qaysi konteynerga tushishini belgilaydi.
                  None bo'lsa birinchi faol ombor tanlanadi (orqaga mos).
    Returns: {"batch_code", "total_earnings", "low_materials",
              "created_at", "label_items"}
      low_materials — minimal zahiradan kam qolgan xom ashyolar (nom bo'yicha dedup).
    """
    from .label_generator import box_contents, extract_metr, kg_profile_meaningful

    today = date.today().strftime("%y%m%d")
    code_prefix = f"{prefix}-{today}-"
    low_by_name: dict[str, dict] = {}
    total_earnings = 0.0
    label_items: list[dict] = []
    session_created_at = None

    from .production_ledger import (
        LedgerError, is_catalog_ready, batch_consumption_plan, apply_batch_consumption,
    )
    ledger_ready = is_catalog_ready()
    if ledger_ready and not operation_key:
        raise LedgerError("IDEMPOTENCY_KEY", "Partiya uchun operation_key majburiy")

    with get_conn() as (conn, cur):
        if scan is not None:
            from .machines import validate_scan
            if not ledger_ready:
                raise ValueError("Stanok uchun yagona ombor hisobi talab qilinadi.")
            machine = validate_scan(cur, operator_id, scan, line_id, worker, items)
        # Yagona ledger (#283): bitta operation_key — bitta partiya. Qayta yuborilsa
        # (Telegram qayta urinish, ikki marta bosish) avval saqlangan natija qaytadi.
        if ledger_ready:
            cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"batchop:{operation_key}",))
            cur.execute("""SELECT record_id FROM audit_logs
                            WHERE action='BATCH_SESSION' AND new_data->>'operation_key' = %s""",
                        (operation_key,))
            prev = cur.fetchone()
            if prev:
                return _batch_session_replay(cur, prev["record_id"], items)
        # Bir vaqtning o'zida ikki sessiya bir xil kod olmasligi uchun tranzaksiya-lock
        # (kod generatsiyasini ketma-ket qiladi; tranzaksiya tugashi bilan ozod bo'ladi).
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (code_prefix,))
        # Sessiya kodini tranzaksiya ichida generatsiya qilamiz (atomar)
        cur.execute(
            "SELECT COUNT(DISTINCT batch_code) AS cnt FROM batches WHERE batch_code LIKE %s",
            (f"{code_prefix}%",),
        )
        seq = (cur.fetchone()["cnt"] or 0) + 1
        batch_code = f"{code_prefix}{seq:02d}"

        # Tayyor mahsulot uchun ombor: berilgan konteyner yoki birinchi faol ombor
        if warehouse_id:
            cur.execute("SELECT id, name FROM warehouses WHERE id=%s AND active=TRUE FOR UPDATE", (warehouse_id,))
            wh = cur.fetchone()
            wh_id = wh["id"] if wh else None
        else:
            cur.execute("SELECT id, name FROM warehouses WHERE active=TRUE ORDER BY id LIMIT 1")
            wh = cur.fetchone()
            wh_id = wh["id"] if wh else None
        if wh_id is None:
            raise ValueError("Faol tayyor mahsulot ombori topilmadi")
        wh_name = str(wh["name"]) if wh and wh.get("name") else ""
        from .production_credit import quote_credit, save_credit, credit_movements
        current_credit = quote_credit(cur, wh_id, items)
        if current_credit is not None:
            if not credit_quote or not credit_operation_key:
                raise ValueError("C-08 kirimi uchun Top Mart nasiya savdosini tasdiqlang.")
            if current_credit != credit_quote:
                raise ValueError("Narx yoki kirim o‘zgardi. C-08 ni qayta tanlab tasdiqlang.")
        elif credit_quote is not None:
            raise ValueError("Tasdiqlangan nasiya ombori o‘zgardi.")
        credit_sale_id = None

        # Ishlab chiqaruvchining liniyasi — mahsulotda line_id bo'lmasa fallback.
        # Operator bo'limni o'zi tanlagan bo'lsa (line_id) — o'sha bo'lim; ishchi uning a'zosi bo'lishi shart.
        if line_id is not None:
            cur.execute("SELECT 1 FROM production_line_workers WHERE line_id=%s AND worker_name=%s LIMIT 1",
                        (line_id, worker))
            if not cur.fetchone():
                raise ValueError(f"{worker} tanlangan bo‘limning a’zosi emas.")
            producer_line_id = int(line_id)
        else:
            producer_line_id = _producer_line_id(cur, worker)

        # ROLE_BASED_KG batch va kun-yopish BITTA liniya/sana lockini ishlatadi.
        # Batch lockni birinchi olsa close_day uni kutadi va yangi batchni snapshotga
        # qo'shadi. close_day birinchi bo'lsa batch kutadi, so'ng yopilgan kun uchun
        # yozishni rad etadi — hech bir partiya maoshsiz qolmaydi.
        resolved_payroll: list[tuple[str, int | None]] = []
        role_line_ids: set[int] = set()
        reopened_line_ids: list[int] = []
        role_work_date = None
        for it in items:
            if ledger_ready:
                # #290: alias nom ham asosiy katalog mahsulotining sozlamalari bilan.
                from .production_ledger import resolve_product_id as _rpid
                _pid = _rpid(cur, it["product"])
                cur.execute("SELECT payroll_method, line_id FROM products WHERE id=%s", (_pid,))
            else:
                cur.execute(
                    "SELECT payroll_method, line_id FROM products WHERE name=%s",
                    (it["product"],),
                )
            product_row = cur.fetchone()
            method = (
                it.get("payroll_method")
                or (
                    product_row["payroll_method"]
                    if product_row and product_row["payroll_method"]
                    else "PRODUCT_RATE"
                )
            )
            prod_line_id = (
                product_row["line_id"]
                if product_row and product_row["line_id"]
                else None
            ) or producer_line_id
            resolved_payroll.append((method, prod_line_id))
            if method == "ROLE_BASED_KG" and prod_line_id is not None:
                role_line_ids.add(int(prod_line_id))

        if scan is not None and any(lid != machine['line_id'] for _, lid in resolved_payroll):
            raise ValueError('Uskuna bo‘limi o‘zgardi. Partiyani qayta kiriting.')
        if role_line_ids:
            cur.execute("SELECT (NOW() AT TIME ZONE 'Asia/Tashkent')::date AS d")
            work_date = cur.fetchone()["d"]
            role_work_date = work_date
            for role_line_id in sorted(role_line_ids):
                cur.execute(
                    "SELECT pg_advisory_xact_lock(hashtext(%s))",
                    (f"close_day:arqon:{role_line_id}:{work_date}",),
                )
                _check_personal_worker(cur, role_line_id, worker, line_id)
            cur.execute(
                """SELECT run.line_id
                   FROM daily_payroll_runs run
                   JOIN production_lines pl ON pl.id = run.line_id
                   WHERE run.scope='arqon'
                     AND run.work_date=%s
                     AND run.line_id = ANY(%s)
                   ORDER BY pl.name""",
                (work_date, list(role_line_ids)),
            )
            # Kech partiya bloklanmaydi: tasdiqlangan kun qayta hisoblanadi
            # (close_day recompute=True) — partiya ham, maosh ham yo'qolmaydi.
            reopened_line_ids = [
                int(row["line_id"]) for row in cur.fetchall()
            ]

        # ── Yagona ledger (#283, cutoverdan keyin): komponentlar ishlab chiqaruvchi
        # bo'lim joyidan retsept (product_recipes) × kiritilgan kg/dona bo'yicha
        # ayriladi. Yetmasa DepartmentStockError — hech narsa yozilmaydi, minus yo'q.
        consumption_plan: list[dict] = []
        if ledger_ready:
            consumption_plan = batch_consumption_plan(
                cur, items,
                [producer_line_id if producer_line_id is not None else line_id
                 for (_m, line_id) in resolved_payroll],
            )

        # ── Xom ashyo zahirasi tekshiruvi (ayirishdan OLDIN) — cutovergacha ──
        # Sessiya bo'yicha jami BOM talabini xom ashyo kesimida yig'amiz va
        # current_stock bilan solishtiramiz. Yetmasa RawStockError — hech narsa
        # yozilmaydi (tranzaksiya bekor). Operator tasdiqlasa
        # allow_negative_stock=True bilan qayta chaqiriladi.
        required_by_id: dict[int, float] = {}
        for it in (items if not ledger_ready else []):
            cur.execute(
                "SELECT raw_material_id, quantity_required FROM product_materials WHERE product_name=%s",
                (it["product"],),
            )
            for req in cur.fetchall():
                rid = int(req["raw_material_id"])
                required_by_id[rid] = required_by_id.get(rid, 0.0) + \
                    float(req["quantity_required"]) * int(it["quantity"])
        if required_by_id:
            # Qatorlarni qulflaymiz — parallel sessiya bir vaqtda ayirib,
            # tekshiruvdan keyin baribir minusga tushirishining oldini oladi.
            cur.execute(
                """SELECT id, name, unit, COALESCE(current_stock, 0) AS current_stock
                   FROM raw_materials WHERE id = ANY(%s)
                   ORDER BY id FOR UPDATE""",
                (list(required_by_id.keys()),),
            )
            shortages = []
            for rm in cur.fetchall():
                need = required_by_id.get(int(rm["id"]), 0.0)
                have = float(rm["current_stock"] or 0)
                if need > have + 1e-9:
                    shortages.append({
                        "name":      rm["name"],
                        "unit":      rm["unit"] or "",
                        "required":  need,
                        "available": have,
                    })
            if shortages and not allow_negative_stock:
                raise RawStockError(shortages)

        if current_credit is not None:
            credit_sale_id = save_credit(cur, current_credit, credit_operation_key, batch_code)
        line_entries: list[dict] = []  # Xabarnoma uchun: [{worker, role, amount}]

        for item_index, it in enumerate(items):
            product   = it["product"]
            quantity  = int(it["quantity"])
            weight_kg = float(it.get("weight_kg") or 0.0)
            earnings  = float(it.get("earnings") or 0.0)
            total_earnings += earnings

            # Maosh usuli va liniya lockdan oldin snapshot qilingan.
            method, prod_line_id = resolved_payroll[item_index]

            # Config liniyami? (line_role_config mavjud). Bunday liniyada ROLE_BASED_KG
            # maoshi kun yopilganda rol bo'yicha hisoblanadi — shu bois partiya
            # earnings = 0 (ikki marta to'lovning oldini olamiz).
            is_config_line = False
            if prod_line_id:
                cur.execute("SELECT 1 FROM line_role_config WHERE line_id=%s LIMIT 1", (prod_line_id,))
                is_config_line = cur.fetchone() is not None
            batch_earnings = 0.0 if (method == "ROLE_BASED_KG" and is_config_line) else earnings

            cur.execute(
                """INSERT INTO batches (batch_code, worker, product, quantity, weight_kg, earnings, payroll_method, production_line_id)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                   RETURNING id, created_at""",
                (batch_code, worker, product, quantity, weight_kg, batch_earnings, method, prod_line_id),
            )
            batch_row = cur.fetchone()
            batch_id = int(batch_row["id"])
            if scan is not None:
                cur.execute("""UPDATE batches SET machine_id=%s, machine_kind=%s, machine_number=%s,
                               machine_operator=%s, machine_operator_id=%s, machine_zone=%s WHERE id=%s""",
                            (machine['id'], machine['kind'], machine['number'], machine['operator'], str(operator_id), machine['zone'], batch_id))
            produced_at = batch_row["created_at"]
            if session_created_at is None:
                session_created_at = produced_at

            # Har bir fizik dona/quti uchun alohida, o'zgarmas label passport.
            # Profil snapshotlari keyin mahsulot sozlamasi o'zgarsa ham reprintni
            # aynan bir xil saqlaydi.
            per_box = max(1, int(it.get("pieces_per_box") or 1))
            total_labels = math.ceil(quantity / per_box)
            profile_kg = float(it.get("profile_kg") or 0.0)
            actual_unit_kg = (weight_kg / quantity) if quantity > 0 else 0.0
            length_raw = it.get("metr")
            length_m = float(length_raw) if length_raw and float(length_raw) > 0 else extract_metr(product)
            sku = str(it.get("sku") or "").strip()
            passport_rows: list[dict] = []

            for label_number in range(1, total_labels + 1):
                pieces = box_contents(quantity, per_box, label_number)
                unit_kg = profile_kg if kg_profile_meaningful(profile_kg) else actual_unit_kg
                label_weight = unit_kg * pieces
                token = _new_label_token()
                cur.execute(
                    """INSERT INTO production_labels
                         (barcode_value, batch_id, batch_code, label_type,
                          label_number, total_labels, pieces_in_label, pieces_per_box,
                          quantity_total,
                          weight_kg, length_m, product_name, product_sku, worker_name,
                          produced_at, warehouse_id, warehouse_name)
                       VALUES
                         (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                       RETURNING id, barcode_value, batch_id, batch_code, label_type,
                                 label_number, total_labels, pieces_in_label, pieces_per_box,
                                 quantity_total, weight_kg, length_m, product_name,
                                 product_sku, worker_name, produced_at, warehouse_id,
                                 warehouse_name, status, print_count, last_printed_at""",
                    (
                        token, batch_id, batch_code,
                        "box" if per_box > 1 else "unit",
                        label_number, total_labels, pieces, per_box, quantity,
                        label_weight, length_m, product, sku, worker,
                        produced_at, wh_id, wh_name,
                    ),
                )
                passport_rows.append(cur.fetchone())

            label_items.append({
                **it,
                "batch_id": batch_id,
                "labels": passport_rows,
            })

            # Tayyor mahsulotni faol omborga "Kirim" qilib yozamiz
            if wh_id:
                if credit_sale_id is not None:
                    credit_movements(cur, credit_sale_id, item_index, it, wh_id, worker)
                elif ledger_ready:
                    # #290: tayyor mahsulot katalog ID bo'yicha yagona yozuvchi orqali —
                    # alias nom ikkinchi qator ochmaydi, boshqa mahsulotga yozilmaydi.
                    from .production_ledger import ledger_move, resolve_product_id
                    out_pid = resolve_product_id(cur, product)
                    if out_pid is None:
                        raise LedgerError("PRODUCT", f"{product} katalogda yo‘q — partiya saqlanmadi")
                    ledger_move(
                        cur, product_id=out_pid, movement_type="IN", from_wh=None, to_wh=wh_id,
                        quantity=quantity, weight_kg=(weight_kg if weight_kg and weight_kg > 0 else None),
                        idempotency_key=f"batch:{batch_code}:{item_index}:in", created_by=worker,
                        note=f"Partiya: {batch_code}", reason="production_output",
                        # Eski xulq kabi faol omborga yoziladi (joy cheklovi partiyaga tegmaydi).
                        allow_restricted=True,
                    )
                else:
                    cur.execute(
                    """INSERT INTO stock_movements
                         (product, quantity, movement_type, from_warehouse_id, to_warehouse_id,
                          note, created_by, product_type)
                       VALUES (%s,%s,'IN',NULL,%s,%s,%s,'finished')""",
                    (product, quantity, wh_id, f"Partiya: {batch_code}", worker),
                )
                if credit_sale_id is not None or not ledger_ready:
                    cur.execute(
                    """INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type, updated_at)
                       VALUES (%s,%s,%s,%s,'finished',NOW())
                       ON CONFLICT (warehouse_id, product)
                       DO UPDATE SET quantity=inventory.quantity+%s,
                                     weight_kg=inventory.weight_kg+%s,
                                     updated_at=NOW()""",
                    (wh_id, product, quantity, weight_kg, quantity, weight_kg),
                )

            # Xom ashyo zahirasini BOM (product_materials) bo'yicha kamaytirish —
            # faqat cutovergacha (keyin: bo'lim joyidan, sikldan keyin).
            if ledger_ready:
                continue
            cur.execute(
                """SELECT pm.raw_material_id, pm.quantity_required,
                          rm.name, rm.unit, rm.minimum_stock
                   FROM product_materials pm
                   JOIN raw_materials rm ON rm.id = pm.raw_material_id
                   WHERE pm.product_name = %s""",
                (product,),
            )
            for req in cur.fetchall():
                consumed = float(req["quantity_required"]) * quantity
                cur.execute(
                    """UPDATE raw_materials
                       SET current_stock = current_stock - %s
                       WHERE id = %s
                       RETURNING current_stock""",
                    (consumed, req["raw_material_id"]),
                )
                updated = cur.fetchone()
                new_stock = float(updated["current_stock"]) if updated else 0.0
                # Sarflangan xom ashyoni harakatlar tarixiga yozamiz (OUT, raw) —
                # shu tranzaksiya ichida, current_stock kamayishi bilan birga.
                if consumed > 0:
                    cur.execute(
                        """INSERT INTO stock_movements
                             (product, quantity, movement_type, from_warehouse_id,
                              to_warehouse_id, note, created_by, product_type)
                           VALUES (%s,%s,'OUT',NULL,NULL,%s,%s,'raw')""",
                        (req["name"], consumed,
                         f"Ishlab chiqarish: {batch_code} ({product} × {quantity})",
                         worker),
                    )
                min_stock = float(req["minimum_stock"] or 0)
                if min_stock > 0 and new_stock <= min_stock:
                    low_by_name[req["name"]] = {
                        "name":          req["name"],
                        "current_stock": new_stock,
                        "minimum_stock": min_stock,
                        "unit":          req["unit"] or "",
                    }

        if ledger_ready and consumption_plan:
            apply_batch_consumption(cur, consumption_plan, batch_code, worker)
        # Etiketka brendi partiya bilan bitta tranzaksiyada (Oddiy = yozuv yo'q).
        _save_batch_label_brand(cur, batch_code, label_brand)
        if ledger_ready:
            cur.execute("""INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
                           VALUES ('batches','BATCH_SESSION',%s,%s,%s::jsonb)""",
                        (batch_code, worker, json.dumps({"operation_key": operation_key,
                                                         "credit_sale_id": credit_sale_id})))

    return {
        "batch_code":    batch_code,
        "total_earnings": total_earnings,
        "low_materials": list(low_by_name.values()),
        "line_entries":  line_entries,
        "created_at":    session_created_at,
        "label_items":   label_items,
        "credit_sale_id": credit_sale_id,
        "label_brand":   label_brand,
        "replayed":      False,
        # Avtomatik maosh tasdig'i uchun: partiya tushgan liniyalar, sana va
        # allaqachon tasdiqlangan (qayta hisoblanadigan) liniyalar.
        "role_line_ids": sorted(role_line_ids),
        "work_date":     role_work_date,
        "reopened_line_ids": reopened_line_ids,
    }


def _batch_session_replay(cur, batch_code: str, items: list[dict]) -> dict:
    """Avval saqlangan partiya sessiyasining natijasi (yangi yozuvsiz)."""
    cur.execute("""SELECT id, earnings, created_at FROM batches WHERE batch_code=%s ORDER BY id""",
                (batch_code,))
    rows = cur.fetchall()
    cur.execute("""SELECT new_data->>'credit_sale_id' AS c FROM audit_logs
                    WHERE action='BATCH_SESSION' AND record_id=%s""", (batch_code,))
    credit = (cur.fetchone() or {}).get("c")
    label_items = []
    for idx, b in enumerate(rows):
        cur.execute("""SELECT id, barcode_value, batch_id, batch_code, label_type,
                              label_number, total_labels, pieces_in_label, pieces_per_box,
                              quantity_total, weight_kg, length_m, product_name,
                              product_sku, worker_name, produced_at, warehouse_id,
                              warehouse_name, status, print_count, last_printed_at
                         FROM production_labels WHERE batch_id=%s ORDER BY label_number""", (b["id"],))
        it = items[idx] if idx < len(items) else {}
        label_items.append({**it, "batch_id": int(b["id"]), "labels": cur.fetchall()})
    return {
        "batch_code": batch_code,
        "total_earnings": sum(float(i.get("earnings") or 0) for i in items),
        "low_materials": [],
        "line_entries": [],
        "created_at": rows[0]["created_at"] if rows else None,
        "label_items": label_items,
        "credit_sale_id": int(credit) if credit else None,
        "replayed": True,
    }


def get_today_batches(worker_filter: list[str] | None = None) -> list[dict]:
    with get_conn() as (conn, cur):
        if worker_filter:
            placeholders = ",".join(["%s"] * len(worker_filter))
            cur.execute(
                f"""SELECT b.id, b.batch_code, b.worker, b.product, b.quantity,
                           b.weight_kg, b.earnings, b.payroll_method, b.created_at,
                           COALESCE(b.production_line_id, p.line_id) AS production_line_id,
                           COALESCE(p.pieces_per_box, 1) AS pieces_per_box,
                           COALESCE(p.sku, '') AS sku,
                   COALESCE(p.weight, 1) AS profile_kg,
                   COALESCE(p.roll_length_m, 0) AS roll_length_m
                    FROM batches b
                    LEFT JOIN products p ON p.name = b.product
                     WHERE (b.created_at AT TIME ZONE 'Asia/Tashkent')::date =
                           (NOW() AT TIME ZONE 'Asia/Tashkent')::date
                      AND b.worker IN ({placeholders})
                    ORDER BY b.id""",
                worker_filter,
            )
        else:
            cur.execute(
                """SELECT b.id, b.batch_code, b.worker, b.product, b.quantity,
                           b.weight_kg, b.earnings, b.payroll_method, b.created_at,
                           COALESCE(b.production_line_id, p.line_id) AS production_line_id,
                          COALESCE(p.pieces_per_box, 1) AS pieces_per_box,
                          COALESCE(p.sku, '') AS sku,
                   COALESCE(p.weight, 1) AS profile_kg,
                   COALESCE(p.roll_length_m, 0) AS roll_length_m
                   FROM batches b
                   LEFT JOIN products p ON p.name = b.product
                    WHERE (b.created_at AT TIME ZONE 'Asia/Tashkent')::date =
                          (NOW() AT TIME ZONE 'Asia/Tashkent')::date
                   ORDER BY b.id"""
            )
        return cur.fetchall()


def get_production_labels(batch_code: str) -> list[dict]:
    """Partiyadagi barcha label passportlar (reprint uchun o'zgarmas tartibda)."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, barcode_value, batch_id, batch_code, label_type,
                      label_number, total_labels, pieces_in_label, quantity_total,
                      pieces_per_box,
                      weight_kg, length_m, product_name, product_sku, worker_name,
                      produced_at, warehouse_id, warehouse_name, status,
                      print_count, last_printed_at
               FROM production_labels
               WHERE batch_code=%s AND status <> 'void'
               ORDER BY batch_id, label_number""",
            (batch_code,),
        )
        return cur.fetchall()


def mark_batch_labels_printed(batch_code: str) -> int:
    """PDF muvaffaqiyatli yuborilgach print metadata'ni atomar yangilaydi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """UPDATE production_labels
               SET status='printed',
                   print_count=print_count+1,
                   last_printed_at=NOW()
               WHERE batch_code=%s AND status <> 'void'""",
            (batch_code,),
        )
        return cur.rowcount or 0


def set_product_pieces_per_box(name: str, pieces_per_box: int) -> bool:
    """Mahsulot uchun qutidagi dona sonini o'rnatadi."""
    if pieces_per_box < 1:
        pieces_per_box = 1
    with get_conn() as (conn, cur):
        cur.execute(
            "UPDATE products SET pieces_per_box=%s WHERE name=%s",
            (pieces_per_box, name),
        )
        return (cur.rowcount or 0) > 0


def get_monthly_kpi(year: int, month: int) -> list[dict]:
    period = f"{year}-{month:02d}"
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT worker, SUM(quantity) AS total_qty, SUM(weight_kg) AS total_kg,
                      SUM(earnings) AS total_earnings, COUNT(DISTINCT batch_code) AS batch_count
               FROM batches WHERE TO_CHAR(created_at, 'YYYY-MM') = %s
               GROUP BY worker ORDER BY total_earnings DESC""",
            (period,),
        )
        return cur.fetchall()


def get_worker_monthly(worker: str, year: int, month: int) -> list[dict]:
    period = f"{year}-{month:02d}"
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT product, SUM(quantity) AS total_qty, SUM(weight_kg) AS total_kg,
                      SUM(earnings) AS total_earnings
               FROM batches WHERE worker = %s AND TO_CHAR(created_at, 'YYYY-MM') = %s
               GROUP BY product ORDER BY total_earnings DESC""",
            (worker, period),
        )
        return cur.fetchall()


# ── Pending users ─────────────────────────────────────────────────────────────

def save_pending_user(chat_id: int, name: str, phone: str) -> None:
    with get_conn() as (conn, cur):
        cur.execute(
            """INSERT INTO pending_users (chat_id, name, phone) VALUES (%s,%s,%s)
               ON CONFLICT (chat_id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone""",
            (chat_id, name, phone),
        )


def get_pending_user(chat_id: int) -> dict | None:
    with get_conn() as (conn, cur):
        cur.execute("SELECT * FROM pending_users WHERE chat_id = %s", (chat_id,))
        return cur.fetchone()


def delete_pending_user(chat_id: int) -> None:
    with get_conn() as (conn, cur):
        cur.execute("DELETE FROM pending_users WHERE chat_id = %s", (chat_id,))


# ── Salary payments ───────────────────────────────────────────────────────────

def get_monthly_salary_report(year: int, month: int) -> list[dict]:
    """Oylik maosh hisoboti — dashboard /salary/report bilan AYNAN bir xil manba.

    Jami = partiya pullari (batches.earnings) + kunlik liniya pullari
    (salary_entries.source_type='daily_shared'). Oy Toshkent vaqti bo'yicha.
    Rol filtri yo'q: pul yozilgan har bir kishi (ishchi, qadoqchi) chiqadi.
    """
    period = f"{year}-{month:02d}"
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT worker, product AS name, SUM(quantity) AS qty,
                      SUM(weight_kg) AS kg, SUM(earnings) AS earnings
               FROM batches
               WHERE TO_CHAR(created_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM') = %s
               GROUP BY worker, product""",
            (period,),
        )
        batch_rows = cur.fetchall()
        cur.execute(
            """SELECT se.worker,
                      COALESCE(lrc.label, se.role) AS role_label,
                      pl.name AS line_name,
                      COUNT(DISTINCT se.work_date) AS days,
                      SUM(se.amount) AS earnings
               FROM salary_entries se
               LEFT JOIN production_lines pl ON pl.id = se.line_id
               LEFT JOIN line_role_config lrc
                      ON lrc.line_id = se.line_id AND lrc.role_key = se.role
               WHERE se.source_type = 'daily_shared'
                 AND TO_CHAR(se.work_date, 'YYYY-MM') = %s
               GROUP BY se.worker, COALESCE(lrc.label, se.role), pl.name""",
            (period,),
        )
        line_rows = cur.fetchall()
        cur.execute(
            "SELECT worker, paid_at FROM salary_payments WHERE year = %s AND month = %s",
            (year, month),
        )
        paid = {r["worker"]: r["paid_at"] for r in cur.fetchall()}

    by_worker: dict[str, dict] = {}

    def _row(name: str) -> dict:
        return by_worker.setdefault(name, {
            "worker": name, "total_earnings": 0.0, "products": [], "lines": [],
        })

    for r in batch_rows:
        w = _row(r["worker"])
        amt = float(r["earnings"] or 0)
        w["total_earnings"] += amt
        w["products"].append({
            "name": r["name"], "qty": int(r["qty"] or 0),
            "kg": float(r["kg"] or 0), "earnings": amt,
        })
    for r in line_rows:
        w = _row(r["worker"])
        amt = float(r["earnings"] or 0)
        w["total_earnings"] += amt
        w["lines"].append({
            "role": r["role_label"], "line": r["line_name"] or "—",
            "days": int(r["days"] or 0), "earnings": amt,
        })

    result = []
    for name in sorted(by_worker):
        w = by_worker[name]
        w["products"].sort(key=lambda p: p["name"])
        w["lines"].sort(key=lambda l: (l["line"], l["role"]))
        pa = paid.get(name)
        w["is_paid"] = name in paid
        w["paid_at"] = str(pa) if pa is not None else None
        result.append(w)
    return result


def mark_salary_paid(worker_name: str, year: int, month: int, amount: float) -> None:
    with get_conn() as (conn, cur):
        cur.execute(
            """INSERT INTO salary_payments (worker, year, month, amount) VALUES (%s,%s,%s,%s)
               ON CONFLICT (worker, year, month) DO UPDATE SET amount = EXCLUDED.amount, paid_at = NOW()""",
            (worker_name, year, month, amount),
        )


def get_worker_payment_history(worker_name: str, limit: int = 6) -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT year, month, amount, paid_at FROM salary_payments
               WHERE worker = %s
               ORDER BY year DESC, month DESC
               LIMIT %s""",
            (worker_name, limit),
        )
        return cur.fetchall()


def clear_test_data() -> dict:
    with get_conn() as (conn, cur):
        cur.execute("SELECT COUNT(*) AS cnt FROM batches")
        batches = cur.fetchone()["cnt"]
        cur.execute("SELECT COUNT(*) AS cnt FROM pending_users")
        pending = cur.fetchone()["cnt"]
        cur.execute("DELETE FROM batches")
        cur.execute("DELETE FROM pending_users")
        cur.execute("DELETE FROM salary_payments")
    return {"batches": batches, "pending": pending}


# Legacy compat
def register_worker_chat(worker_name: str, chat_id: int) -> None:
    with get_conn() as (conn, cur):
        cur.execute("SELECT role FROM workers WHERE name = %s", (worker_name,))
        wc = cur.fetchone()
        role = wc["role"] if wc else "worker"
    set_user_role(chat_id, worker_name, role)


def get_worker_chat_id(worker_name: str) -> int | None:
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT chat_id FROM user_roles WHERE worker_name = %s", (worker_name,)
        )
        row = cur.fetchone()
    return row["chat_id"] if row else None


# ── Customers ─────────────────────────────────────────────────────────────────

def get_customers() -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute("SELECT id, name, phone, company FROM customers ORDER BY name")
        return cur.fetchall()


def add_customer(name: str, phone: str = "", company: str = "") -> int:
    with get_conn() as (conn, cur):
        cur.execute(
            "INSERT INTO customers (name, phone, company) VALUES (%s,%s,%s) RETURNING id",
            (name, phone, company),
        )
        return cur.fetchone()["id"]


# ── Sales ─────────────────────────────────────────────────────────────────────

# Savdo yozish (sales/sale_items/sale_payments) cutoverdan keyin FAQAT API yagona
# savdo yozuvchisi orqali: api_client.create_sale / add_sale_payment (Mini App bilan bir xil).

def get_recent_sales(limit: int = 10) -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT s.id, s.customer_name, s.product, s.quantity, s.weight_kg,
                      s.unit_price, s.total_amount, s.currency, s.status, s.created_at
               FROM sales s
               ORDER BY s.id DESC
               LIMIT %s""",
            (limit,),
        )
        return cur.fetchall()


def get_product_rate_type(product_name: str) -> str:
    with get_conn() as (conn, cur):
        cur.execute("SELECT rate_type FROM products WHERE name = %s", (product_name,))
        row = cur.fetchone()
    return row["rate_type"] if row else "dona"


# ── Sale products (sotuv uchun alohida tovar ro'yxati) ────────────────────────

def get_sale_products() -> list[dict]:
    """V3: unified products jadvalidan o'qiydi (default_sale_price, currency_type, unit_type)."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name,
                      unit_type        AS unit,
                      default_sale_price AS default_price,
                      currency_type    AS currency
               FROM products WHERE active = TRUE AND in_sales = TRUE ORDER BY name"""
        )
        return cur.fetchall()


def get_store_product_names() -> list[str]:
    """Ombor mahsulotlari — katalogda bor, lekin sotuvda ham, ishlab chiqarishda ham
    yo'q (in_sales=FALSE, in_production=FALSE). Bot kirim oqimidagi
    «🏬 Ombor mahsuloti» toifasi shu ro'yxatdan oladi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT name FROM products
               WHERE active = TRUE AND in_sales = FALSE AND in_production = FALSE
               ORDER BY name"""
        )
        return [r[0] if not isinstance(r, dict) else r["name"] for r in cur.fetchall()]


def get_sale_product_by_id(prod_id: int) -> dict | None:
    """V3: unified products jadvalidan id bo'yicha."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name,
                      unit_type        AS unit,
                      default_sale_price AS default_price,
                      currency_type    AS currency
               FROM products WHERE id = %s AND active = TRUE AND in_sales = TRUE""",
            (prod_id,),
        )
        return cur.fetchone()


def get_sellable_bags(product_id: int) -> int:
    """kg mahsulotning sotsa bo'ladigan joylardagi qop/tara soni (API saleWriter ELIGIBLE_WH_SQL bilan bir xil
    chegaralar: C-08, mashina va bo'lim joylari emas). 0 bo'lsa savdoda tara so'ralmaydi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT COALESCE(SUM(i.quantity), 0) AS q
                 FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id
                WHERE i.product_id = %s AND i.weight_kg > 0
                  AND w.active IS NOT FALSE
                  AND COALESCE(w.location_type, 'general') NOT IN ('vehicle', 'department')
                  AND COALESCE(w.kind, 'storage') <> 'department'
                  AND UPPER(BTRIM(w.name)) NOT IN %s""",
            (product_id, protected_names(cur)),
        )
        row = cur.fetchone()
        return int(float((row or {}).get("q") or 0))


def get_price_for_qty(product_id: int, qty: float) -> tuple[float, str]:
    """V3: hajm bo'yicha mos bosqichni (product_price_tiers, min<=qty<=max) tanlaydi;
    mos bosqich bo'lmasa products.default_sale_price / currency_type qaytaradi."""
    with get_conn() as (conn, cur):
        if qty and qty > 0:
            cur.execute(
                """SELECT price, currency FROM product_price_tiers
                   WHERE product_id = %s AND min_quantity <= %s AND max_quantity >= %s
                   ORDER BY min_quantity LIMIT 1""",
                (product_id, qty, qty),
            )
            tier = cur.fetchone()
            if tier:
                return float(tier["price"] or 0), tier["currency"] or "UZS"
        cur.execute(
            """SELECT default_sale_price AS price, currency_type AS currency
               FROM products WHERE id = %s AND active = TRUE AND in_sales = TRUE""",
            (product_id,),
        )
        prod = cur.fetchone()
        if prod:
            return float(prod["price"] or 0), prod["currency"] or "UZS"
        return 0.0, "UZS"


def get_sale_product_unit(name: str) -> str:
    """V3: unified products jadvalidan unit_type qaytaradi."""
    with get_conn() as (conn, cur):
        cur.execute("SELECT unit_type FROM products WHERE name = %s", (name,))
        row = cur.fetchone()
    return row["unit_type"] if row else "dona"



def add_sale_product(name: str, code: str = "", unit: str = "dona", currency: str = "uzs") -> bool:
    """V3: unified products jadvaliga yozadi (sotuv tovari = mahsulot)."""
    cur_norm = currency.upper() if currency.upper() in ("UZS", "USD") else "UZS"
    unit_norm = unit if unit in ("kg", "dona") else "dona"
    try:
        with get_conn() as (conn, cur):
            cur.execute(
                """INSERT INTO products (name, sku, unit_type, currency_type, rate_type)
                   VALUES (%s, %s, %s, %s, %s)
                   ON CONFLICT (name) DO UPDATE
                   SET active=TRUE,
                       unit_type=EXCLUDED.unit_type,
                       currency_type=EXCLUDED.currency_type""",
                (name, code, unit_norm, cur_norm, unit_norm),
            )
            return True
    except Exception:
        return False


def delete_sale_product(name: str) -> bool:
    """V3: unified products jadvalida active=false qiladi.

    Mahsulot FAOL holatdan nofaolga o'tsa, biriktirilgan packer'lardan
    birortasi bo'sh faol ro'yxat bilan qolgan-qolmaganini tekshirib,
    adminlarga Telegram xabar yuboradi (best-effort, commit'dan keyin)."""
    with get_conn() as (conn, cur):
        cur.execute("SELECT active FROM products WHERE name = %s", (name,))
        row = cur.fetchone()
        was_active = bool(row and row["active"])
        cur.execute(
            "UPDATE products SET active = false WHERE name = %s",
            (name,),
        )
        changed = cur.rowcount > 0
    if changed and was_active:
        from bot.packer_alerts import notify_packers_left_without_products
        notify_packers_left_without_products(name)
    return changed


def get_packers_left_without_products(product_name: str) -> list[str]:
    """Shu mahsulot biriktirilgan va endi BITTA ham faol biriktirilgan
    mahsuloti qolmagan packer nomlari (deaktivatsiyadan KEYIN chaqiriladi)."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT DISTINCT pa.packer_name
               FROM packer_product_assignments pa
               WHERE pa.product_name = %s
                 AND NOT EXISTS (
                   SELECT 1
                   FROM packer_product_assignments pa2
                   JOIN products p ON p.name = pa2.product_name
                   WHERE pa2.packer_name = pa.packer_name
                     AND p.active = TRUE
                 )
               ORDER BY pa.packer_name""",
            (product_name,),
        )
        return [r["packer_name"] for r in cur.fetchall()]


# ── Debt / nasiya funksiyalari ─────────────────────────────────────────────

def get_debt_totals() -> dict:
    """Jami nasiya summalarini (USD va UZS) va qarzdor mijozlar sonini qaytaradi."""
    with get_conn() as (conn, cur):
        cur.execute("""
            SELECT
                COUNT(DISTINCT customer_id)::int AS customer_count,
                COALESCE(SUM(debt_amount) FILTER (
                    WHERE UPPER(COALESCE(currency,'USD')) = 'USD'
                ), 0) AS total_usd,
                COALESCE(SUM(debt_amount) FILTER (
                    WHERE UPPER(COALESCE(currency,'USD')) = 'UZS'
                ), 0) AS total_uzs
            FROM sales
            WHERE status IN ('pending', 'partial')
              AND COALESCE(debt_amount, 0) > 0
        """)
        row = cur.fetchone()
        return {
            "customer_count": int(row["customer_count"] or 0),
            "total_usd":      float(row["total_usd"] or 0),
            "total_uzs":      float(row["total_uzs"] or 0),
        }


def get_debt_customers() -> list[dict]:
    """Nasiyasi bor mijozlar ro'yxatini qaytaradi.

    Har bir satrda: customer_id, customer_name, phone,
    debt_usd, debt_uzs, sale_count, oldest_sale.
    """
    with get_conn() as (conn, cur):
        cur.execute("""
            SELECT
                s.customer_id,
                s.customer_name,
                COALESCE(c.phone, '') AS phone,
                COALESCE(SUM(s.debt_amount) FILTER (
                    WHERE UPPER(COALESCE(s.currency,'USD')) = 'USD'
                ), 0) AS debt_usd,
                COALESCE(SUM(s.debt_amount) FILTER (
                    WHERE UPPER(COALESCE(s.currency,'USD')) = 'UZS'
                ), 0) AS debt_uzs,
                COUNT(*)::int     AS sale_count,
                MIN(s.created_at) AS oldest_sale
            FROM sales s
            LEFT JOIN customers c ON c.id = s.customer_id
            WHERE s.status IN ('pending', 'partial')
              AND COALESCE(s.debt_amount, 0) > 0
            GROUP BY s.customer_id, s.customer_name, c.phone
            ORDER BY MIN(s.created_at) ASC
        """)
        return cur.fetchall()


def get_customer_debt_sales(customer_id: int) -> list[dict]:
    """Bitta mijozning barcha nasiyali savdolarini qaytaradi."""
    with get_conn() as (conn, cur):
        cur.execute("""
            SELECT
                id,
                customer_name,
                total_amount,
                COALESCE(paid_amount, 0)  AS paid_amount,
                COALESCE(debt_amount, 0)  AS debt_amount,
                UPPER(COALESCE(currency, 'USD')) AS currency,
                status,
                note,
                created_at
            FROM sales
            WHERE customer_id = %s
              AND status IN ('pending', 'partial')
              AND COALESCE(debt_amount, 0) > 0
            ORDER BY created_at DESC
        """, (customer_id,))
        return cur.fetchall()


# ══════════════════════════════════════════════════════════════════════════════
# OMBOR (INVENTORY) FUNCTIONS
# ══════════════════════════════════════════════════════════════════════════════

def get_warehouses() -> list[dict]:
    """Kirim/chiqim/o'tkazish uchun joylar. Bo'lim joylari (location_type='department')
    faqat ishlab chiqarish chiqimi va partiya orqali o'zgaradi — ro'yxatga kirmaydi."""
    with get_conn() as (conn, cur):
        cur.execute("""SELECT id, name FROM warehouses WHERE active=TRUE
                       AND location_type NOT IN ('department','vehicle') AND upper(trim(name)) NOT IN %s
                       ORDER BY id""", (protected_names(cur),))
        return cur.fetchall()


def get_vehicle_handoff_source_warehouses() -> list[dict]:
    """The canonical C-08 warehouse, flagged for handoff eligibility.

    Eligible = purpose 'finished' AND at least one piece-stock product whose
    SKU maps 1:1 to an active savdo-bot mahsulot (the exact acceptance rule of
    the handoff API). Other warehouses are intentionally excluded because new
    Top Mart vehicle handoffs can only originate from C-08.
    Returns [{id, name, eligible, reason}] ordered by name."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT w.id, w.name, COALESCE(w.purpose, '') AS purpose,
                      EXISTS (
                        SELECT 1 FROM inventory i
                         WHERE i.warehouse_id=w.id AND (i.quantity>0 OR i.weight_kg>0)
                      ) AS has_piece_stock,
                      EXISTS (
                        SELECT 1
                          FROM inventory i
                          JOIN products p ON p.name=i.product AND p.active=TRUE
                         WHERE i.warehouse_id=w.id AND (i.quantity>0 OR (p.unit_type='kg' AND i.weight_kg>0))
                           AND COALESCE(p.sku, '') <> ''
                           AND (SELECT COUNT(*) FROM distribution.mahsulotlar d
                                 WHERE d.sku=p.sku AND d.faol=1
                                   AND COALESCE(d.sku, '') <> '')=1
                           AND (SELECT COUNT(*) FROM products px
                                 WHERE px.sku=p.sku AND px.active=TRUE)=1
                      ) AS has_eligible
                 FROM warehouses w
                WHERE w.active=TRUE
                  AND COALESCE(w.location_type, 'general') <> 'vehicle'
                  AND UPPER(TRIM(w.name))='C-08'
                ORDER BY w.name"""
        )
        rows = cur.fetchall()
    out = []
    for r in rows:
        if r["purpose"] != "finished":
            reason = "tayyor mahsulot ombori emas"
        elif not r["has_piece_stock"]:
            reason = "qoldiq yo‘q"
        elif not r["has_eligible"]:
            reason = "savdo bot SKU mosligi yo‘q"
        else:
            reason = None
        out.append({"id": r["id"], "name": r["name"],
                    "eligible": reason is None, "reason": reason})
    return out


def get_vehicle_handoff_products(warehouse_id: int) -> list[dict]:
    """Unique active SKU mappings with piece stock or kg-product weight stock."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT d.id AS mahsulot_id, p.name, p.sku,
                      i.quantity AS available_quantity,
                      COALESCE(i.weight_kg, 0) AS available_weight_kg,
                       p.weight AS unit_weight_kg,
                       p.pieces_per_box, p.unit_type
                 FROM inventory i
                 JOIN products p ON p.name=i.product AND p.active=TRUE
                 JOIN distribution.mahsulotlar d ON d.sku=p.sku
                WHERE i.warehouse_id=%s AND (i.quantity>0 OR (p.unit_type='kg' AND i.weight_kg>0))
                  AND d.faol=1 AND COALESCE(d.sku, '') <> ''
                  AND (SELECT COUNT(*) FROM distribution.mahsulotlar dx
                        WHERE dx.sku=p.sku AND dx.faol=1
                          AND COALESCE(dx.sku, '') <> '')=1
                  AND (SELECT COUNT(*) FROM products px
                        WHERE px.sku=p.sku AND px.active=TRUE)=1
                ORDER BY p.name""",
            (warehouse_id,),
        )
        return cur.fetchall()


def get_vehicle_handoff_hidden_products(warehouse_id: int) -> list[dict]:
    """Piece-stock rows at the source that the product selector will NOT offer,
    each with an operator-readable reason (SKU mapping diagnostics).
    Returns [{name, reason}] ordered by product name."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT i.product AS name,
                      (p.id IS NULL) AS inactive_product,
                      COALESCE(p.sku, '') AS sku,
                      COALESCE((SELECT COUNT(*) FROM distribution.mahsulotlar d
                                 WHERE d.sku=p.sku AND d.faol=1
                                   AND COALESCE(d.sku, '') <> ''), 0) AS dist_matches,
                      COALESCE((SELECT COUNT(*) FROM products px
                                 WHERE px.sku=p.sku AND px.active=TRUE), 0) AS erp_matches
                 FROM inventory i
                 LEFT JOIN products p ON p.name=i.product AND p.active=TRUE
                WHERE i.warehouse_id=%s AND (i.quantity>0 OR (p.unit_type='kg' AND i.weight_kg>0))
                ORDER BY i.product""",
            (warehouse_id,),
        )
        rows = cur.fetchall()
    hidden = []
    for r in rows:
        if r["inactive_product"]:
            reason = "ERP mahsuloti faol emas yoki topilmadi"
        elif not r["sku"]:
            reason = "SKU belgilanmagan"
        elif int(r["dist_matches"]) == 0:
            reason = "savdo botda bunday faol SKU yo‘q"
        elif int(r["dist_matches"]) > 1:
            reason = "savdo botda SKU dublikat"
        elif int(r["erp_matches"]) > 1:
            reason = "ERPda SKU dublikat"
        else:
            continue  # eligible — selector already shows it
        hidden.append({"name": r["name"], "reason": reason})
    return hidden


def get_mahsulot_prices(mahsulot_ids: list[int]) -> dict[int, Decimal | None]:
    """Savdo bot narxlari (distribution.mahsulotlar.narx, UZS) by mahsulot id.
    Missing ids are simply absent from the dict; NULL narx maps to None.
    NUMERIC stays Decimal end-to-end — pul hech qachon binary float'dan o'tmaydi."""
    ids = [int(x) for x in mahsulot_ids]
    if not ids:
        return {}
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT id, narx FROM distribution.mahsulotlar WHERE id = ANY(%s)",
            (ids,),
        )
        rows = cur.fetchall()
    return {
        int(r["id"]): (Decimal(str(r["narx"])) if r["narx"] is not None else None)
        for r in rows
    }


def get_containers() -> list[dict]:
    """Konteyner va ayvon turidagi omborlarni qaytaradi (C-01…C-27, Ayvon 1…3)."""
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT id, name FROM warehouses WHERE active=TRUE AND location_type IN ('container','ayvon') "
            "AND (upper(trim(name)) <> 'C-03' OR %s) ORDER BY (location_type='ayvon'), name",
            (factory_released(cur),)
        )
        return cur.fetchall()


def get_warehouse_by_name(name: str) -> dict | None:
    with get_conn() as (conn, cur):
        cur.execute("SELECT id, name FROM warehouses WHERE name=%s AND active=TRUE", (name,))
        return cur.fetchone()


# #290: cutoverdan keyin barcha qoldiq o'quvchilari yagona manbadan (joy × katalog ID).
_LEDGER_INV_SRC = """(SELECT sbl.warehouse_id, sbl.product_name AS product, sbl.product_id,
                         sbl.quantity, sbl.weight_kg, sbl.product_type
                    FROM stock_by_location sbl)"""


def _inv_src() -> str:
    from .production_ledger import is_catalog_ready
    return _LEDGER_INV_SRC if is_catalog_ready() else "inventory"


def get_stock_by_warehouse() -> list[dict]:
    """Returns list of {warehouse_name, product, quantity}"""
    src = _inv_src()
    with get_conn() as (conn, cur):
        cur.execute(
            f"""SELECT w.name AS warehouse_name, i.product, i.quantity
               FROM {src} i
               JOIN warehouses w ON w.id = i.warehouse_id
               WHERE i.quantity > 0
               ORDER BY w.id, i.product"""
        )
        return cur.fetchall()


def get_stock_for_warehouse(warehouse_id: int) -> list[dict]:
    """Skladdagi mavjud pozitsiyalar. Mavjudlik = dona (quantity>0) YOKI
    og'irlik (weight_kg>0) — kg-qatorlar (qty=0, faqat og'irlik) ham ko'rinadi."""
    src = _inv_src()
    with get_conn() as (conn, cur):
        cur.execute(
            f"""SELECT product, quantity, COALESCE(weight_kg, 0) AS weight_kg, product_type
               FROM {src} i
               WHERE warehouse_id=%s AND (quantity>0 OR COALESCE(weight_kg,0)>0)
               ORDER BY product""",
            (warehouse_id,),
        )
        return cur.fetchall()


def get_stock_locations(product: str) -> list[dict]:
    """Tovar qaysi skladlarda va qancha borligi (kirimda ko'rsatish uchun)."""
    from .production_ledger import is_catalog_ready, resolve_product_id
    if is_catalog_ready():
        with get_conn() as (conn, cur):
            pid = resolve_product_id(cur, product)
            if pid is None:
                return []
            cur.execute(
                """SELECT warehouse_name AS warehouse, quantity, COALESCE(weight_kg,0) AS weight_kg
                   FROM stock_by_location
                   WHERE product_id=%s AND (quantity>0 OR COALESCE(weight_kg,0)>0)
                   ORDER BY warehouse_name""",
                (pid,),
            )
            return cur.fetchall()
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT w.name AS warehouse, i.quantity, COALESCE(i.weight_kg,0) AS weight_kg
               FROM inventory i
               JOIN warehouses w ON w.id = i.warehouse_id
               WHERE i.product=%s AND (i.quantity>0 OR COALESCE(i.weight_kg,0)>0)
               ORDER BY w.name""",
            (product,),
        )
        return cur.fetchall()


def get_unit_for_item(name: str, category: str) -> str:
    """'kg' yoki 'dona' — kirim/chiqim rejimini aniqlash uchun.
    category='raw' → raw_materials.unit_type, aks holda products.unit_type."""
    from .production_ledger import is_catalog_ready, resolve_product_id
    if is_catalog_ready():
        # Cutoverdan keyin birlik faqat katalogdan (raw_materials eskirgan).
        with get_conn() as (conn, cur):
            pid = resolve_product_id(cur, name)
            if pid is None:
                raise ValueError(f"{name} katalogda yo‘q")
            cur.execute("SELECT lower(COALESCE(unit_type,'dona')) AS u FROM products WHERE id=%s", (pid,))
            u = cur.fetchone()["u"]
        return "kg" if u.startswith("kg") else "dona"
    with get_conn() as (conn, cur):
        if category == "raw":
            cur.execute(
                "SELECT COALESCE(unit_type, unit, 'kg') AS u FROM raw_materials WHERE name=%s",
                (name,),
            )
        else:
            cur.execute("SELECT unit_type AS u FROM products WHERE name=%s", (name,))
        row = cur.fetchone()
    if not row:
        return "kg" if category == "raw" else "dona"
    u = str(row.get("u") or "").strip().lower()
    return "kg" if u.startswith("kg") else "dona"


def get_inventory_line(warehouse_id: int, product: str) -> dict | None:
    """Bitta konteyner liniyasi: joriy miqdor, og'irlik va mahsulot birligi (kg/dona)."""
    with get_conn() as (conn, cur):
        from .production_ledger import is_catalog_ready, resolve_product_id
        if is_catalog_ready():
            # Yagona manba: joy × product_id (alias nomli qatorlar ham shu ID ga).
            pid = resolve_product_id(cur, product)
            cur.execute(
                """SELECT quantity, weight_kg, unit_type FROM stock_by_location
                   WHERE warehouse_id=%s AND product_id=%s""",
                (warehouse_id, pid),
            )
            return cur.fetchone()
        cur.execute(
            """SELECT i.quantity,
                      COALESCE(i.weight_kg, 0)            AS weight_kg,
                      LOWER(COALESCE(p.unit_type, rm.unit_type, 'dona')) AS unit_type
               FROM inventory i
               LEFT JOIN products p ON p.name = i.product
               LEFT JOIN raw_materials rm ON rm.name = i.product
               WHERE i.warehouse_id = %s AND i.product = %s""",
            (warehouse_id, product),
        )
        return cur.fetchone()


def record_movement(
    product: str,
    quantity: float,
    movement_type: str,
    from_warehouse_id: int | None,
    to_warehouse_id: int | None,
    note: str = "",
    created_by: str = "",
    product_type: str = "finished",
    weight_kg: float = 0.0,
    bags: int = 0,
    idempotency_key: str | None = None,
    chat_id: int | None = None,
) -> bool:
    """movement_type: IN | OUT | TRANSFER; product_type: finished | raw | pre-finished

    Cutoverdan keyin (#283, migration 99_complete) yagona ledger yozuvchisiga o'tadi:
    product_id bo'yicha, idempotency_key bilan, kg rejimida `bags` qop soni quantity'ga
    yoziladi; raw_materials.current_stock ga TEGILMAYDI (eski mexanizm bloklangan).

    Ikki rejim:
      • DONA rejimi (weight_kg=0): quantity dona sifatida yoziladi; og'irlik
        evristikasi eskicha — kirimda partiya nisbati, chiqimda proporsional.
      • KG rejimi (weight_kg>0, quantity=0): inventarda FAQAT weight_kg o'zgaradi,
        dona ustuni tegilmaydi. Harakat yozuvi:
          - raw uchun quantity=weight_kg (global xom ashyo ledgeri quantity'ni
            sanaydi — dashboard bilan bir xil konventsiya) va weight_kg ham to'ladi;
          - finished/pre-finished uchun quantity=0, weight_kg to'ladi.

    Xom ashyo globali (raw_materials.current_stock) ledger semantikasiga mos
    sinxronlanadi: IN → +miqdor; OUT skladdan (bo'limga berish) → global
    o'zgarmaydi; OUT skladsiz → −miqdor; TRANSFER → o'zgarmaydi.
    """
    kg_mode = float(weight_kg or 0) > 0
    amount = float(weight_kg) if kg_mode else float(quantity)
    from .production_ledger import is_catalog_ready
    if is_catalog_ready():
        # O'lchov rejimi kiritilgan raqamdan emas, KATALOG birligidan: kg mahsulot —
        # kg + qop; dona mahsulot — dona soni (kg faqat qo'shimcha og'irlik).
        try:
            catalog_kg = get_unit_for_item(product, "raw") == "kg"
        except ValueError:
            return False
        if catalog_kg:
            l_qty, l_kg = int(bags or 0), (float(weight_kg or 0) if (kg_mode or movement_type == "IN") else None)
        else:
            l_qty, l_kg = quantity, (float(weight_kg) if kg_mode else (0 if movement_type == "IN" else None))
        # Yagona yozuvchi API'da (Mini App bilan bir xil ledgerMove) — bot bazaga
        # o'zi yozmaydi. kg 0.1 g (4 kasr) aniqlikda yuboriladi.
        from .api_client import record_warehouse_movement
        ok, res = record_warehouse_movement({
            "product": product,
            "movementType": movement_type,
            "fromWarehouseId": from_warehouse_id,
            "toWarehouseId": to_warehouse_id,
            "quantity": str(Decimal(str(l_qty or 0))),
            "weightKg": None if l_kg is None else str(Decimal(str(l_kg)).quantize(Decimal("0.0001"))),
            "idempotencyKey": idempotency_key or f"bot-legacy:{secrets.token_hex(12)}",
            "createdBy": created_by,
            "note": note,
        }, chat_id=chat_id)
        if not ok:
            logging.getLogger(__name__).info("record_movement rad etildi: %s", res)
        return ok
    try:
        with get_conn() as (conn, cur):
            # Generic movements must never bypass Top Mart sales/handoff ledgers.
            warehouse_ids = sorted({
                int(value) for value in (from_warehouse_id, to_warehouse_id)
                if value is not None
            })
            if warehouse_ids:
                cur.execute(
                    """SELECT id, name, location_type FROM warehouses
                       WHERE id = ANY(%s) ORDER BY id FOR UPDATE""",
                    (warehouse_ids,),
                )
                warehouses = cur.fetchall()
                if len(warehouses) != len(warehouse_ids) or any(
                    str(w["name"]).strip().upper() in ("C-03", "C-08")
                    or w["location_type"] == "vehicle"
                    for w in warehouses
                ):
                    conn.rollback()
                    return False

            def _incoming_weight() -> float:
                """Kirim uchun og'irlik — kg-mahsulot bo'lsa partiya nisbati bo'yicha."""
                cur.execute("SELECT unit_type FROM products WHERE name=%s", (product,))
                prow = cur.fetchone()
                if not prow or str(prow.get("unit_type") or "").lower() != "kg":
                    return 0.0
                cur.execute(
                    """SELECT CASE WHEN SUM(quantity) > 0
                                   THEN SUM(weight_kg)::numeric / SUM(quantity)
                                   ELSE 0 END AS kg_per_unit
                       FROM batches WHERE product=%s""",
                    (product,),
                )
                rr = cur.fetchone()
                kg_per_unit = float(rr["kg_per_unit"] or 0) if rr else 0.0
                return quantity * kg_per_unit

            def _outgoing_weight(wh_id: int) -> float:
                """Chiqim uchun og'irlik — joriy saqlangan nisbatdan proporsional.
                FOR UPDATE: nisbat hisoblanayotgan qator tranzaksiya oxirigacha
                qulflanadi (parallel chiqimlar nisbatni buzmasin)."""
                cur.execute(
                    "SELECT quantity, weight_kg FROM inventory WHERE warehouse_id=%s AND product=%s FOR UPDATE",
                    (wh_id, product),
                )
                row = cur.fetchone()
                if not row:
                    return 0.0
                cur_qty = float(row["quantity"] or 0)
                cur_w   = float(row["weight_kg"] or 0)
                if cur_qty <= 0 or cur_w <= 0:
                    return 0.0
                return min(cur_w, cur_w * quantity / cur_qty)

            # KG rejimida dona ustuni tegilmaydi; DONA rejimida eski evristika.
            in_qty = 0.0 if kg_mode else quantity

            # 1) MANBA (chiqim/o'tkazish skladdan) — yetarlilik SHARTI bilan
            #    atomar ayirish. Tanlash va tasdiqlash orasida boshqa foydalanuvchi
            #    qoldiqni kamaytirgan bo'lsa, shart bajarilmaydi va HECH NARSA
            #    yozilmaydi (harakat yozuvi ham) — yolg'on harakat qolmaydi.
            deduct_src = (
                (movement_type == "OUT" and from_warehouse_id)
                or (movement_type == "TRANSFER" and from_warehouse_id and to_warehouse_id)
            )
            src_w = 0.0
            if deduct_src:
                if kg_mode:
                    src_w = amount
                    cur.execute(
                        """UPDATE inventory
                              SET weight_kg = GREATEST(0, weight_kg - %s), updated_at = NOW()
                            WHERE warehouse_id=%s AND product=%s
                              AND COALESCE(weight_kg, 0) >= %s - 0.005""",
                        (amount, from_warehouse_id, product, amount),
                    )
                else:
                    src_w = _outgoing_weight(from_warehouse_id)
                    cur.execute(
                        """UPDATE inventory
                              SET quantity = GREATEST(0, quantity - %s),
                                  weight_kg = GREATEST(0, weight_kg - %s),
                                  updated_at = NOW()
                            WHERE warehouse_id=%s AND product=%s
                              AND quantity >= %s - 0.005""",
                        (quantity, src_w, from_warehouse_id, product, quantity),
                    )
                if cur.rowcount == 0:
                    conn.rollback()
                    return False

            # 2) Harakat yozuvi — manba tekshiruvidan KEYIN.
            move_qty = (
                amount if (kg_mode and product_type == "raw")
                else (0.0 if kg_mode else quantity)
            )
            cur.execute(
                """INSERT INTO stock_movements
                     (product, quantity, movement_type, from_warehouse_id, to_warehouse_id,
                      note, created_by, product_type, weight_kg)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (product, move_qty, movement_type, from_warehouse_id,
                 to_warehouse_id, note, created_by, product_type,
                 amount if kg_mode else None),
            )

            # 3) QABUL tomoni (kirim / o'tkazish qabul).
            if movement_type == "IN" and to_warehouse_id:
                w_in = amount if kg_mode else _incoming_weight()
                cur.execute(
                    """INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type, updated_at)
                       VALUES (%s,%s,%s,%s,%s,NOW())
                       ON CONFLICT (warehouse_id, product)
                       DO UPDATE SET quantity=inventory.quantity+%s,
                                     weight_kg=inventory.weight_kg+%s, updated_at=NOW()""",
                    (to_warehouse_id, product, in_qty, w_in, product_type, in_qty, w_in),
                )
            elif movement_type == "TRANSFER" and from_warehouse_id and to_warehouse_id:
                w_move = amount if kg_mode else src_w
                cur.execute(
                    """INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type, updated_at)
                       VALUES (%s,%s,%s,%s,%s,NOW())
                       ON CONFLICT (warehouse_id, product)
                       DO UPDATE SET quantity=inventory.quantity+%s,
                                     weight_kg=inventory.weight_kg+%s, updated_at=NOW()""",
                    (to_warehouse_id, product, in_qty, w_move, product_type, in_qty, w_move),
                )

            # 4) Xom ashyo globalini ledger semantikasiga mos sinxronlash:
            # IN → +miqdor; OUT skladdan → 0; OUT skladsiz → −miqdor; TRANSFER → 0.
            if product_type == "raw":
                if movement_type == "IN":
                    cur.execute(
                        "UPDATE raw_materials SET current_stock = current_stock + %s WHERE name = %s",
                        (amount, product),
                    )
                elif movement_type == "OUT" and from_warehouse_id is None:
                    cur.execute(
                        "UPDATE raw_materials SET current_stock = current_stock - %s WHERE name = %s",
                        (amount, product),
                    )
        return True
    except Exception as e:
        return False


def get_recent_movements(limit: int = 10) -> list[dict]:
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT m.product, m.quantity, m.movement_type, m.product_type,
                      COALESCE(m.weight_kg, 0) AS weight_kg,
                      fw.name AS from_wh, tw.name AS to_wh,
                      m.created_by, m.created_at
               FROM stock_movements m
               LEFT JOIN warehouses fw ON fw.id=m.from_warehouse_id
               LEFT JOIN warehouses tw ON tw.id=m.to_warehouse_id
               ORDER BY m.id DESC LIMIT %s""",
            (limit,),
        )
        return cur.fetchall()


# ══════════════════════════════════════════════════════════════════════════════
# PACKER PRODUCT ASSIGNMENTS
# ══════════════════════════════════════════════════════════════════════════════

def get_packer_assigned_products(packer_name: str) -> list[str]:
    """V3: Returns products assigned to a packer via packer_product_assignments.
    Returns [] if no assignments (caller should fallback to all active products)."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT pa.product_name
               FROM packer_product_assignments pa
               JOIN products p ON p.name = pa.product_name
               WHERE pa.packer_name = %s AND p.active = TRUE
               ORDER BY pa.product_name""",
            (packer_name,),
        )
        return [r["product_name"] for r in cur.fetchall()]


def has_packer_assignments(packer_name: str) -> bool:
    """Packer uchun packer_product_assignments'da yozuv bormi (faol/nofaol farqsiz)."""
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT 1 FROM packer_product_assignments WHERE packer_name = %s LIMIT 1",
            (packer_name,),
        )
        return cur.fetchone() is not None


def get_packer_product_rows(packer_name: str) -> list[str]:
    """Packer'ga biriktirilgan BARCHA mahsulot nomlari (faol/nofaol farqsiz) —
    admin boshqaruv UI'si mavjud yozuvlarni to'liq ko'rishi uchun."""
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT product_name FROM packer_product_assignments WHERE packer_name = %s ORDER BY product_name",
            (packer_name,),
        )
        return [r["product_name"] for r in cur.fetchall()]


def set_packer_products(packer_name: str, product_names: list[str]) -> None:
    """Packer mahsulot biriktirmalarini to'liq almashtiradi.
    Bo'sh ro'yxat = barcha yozuvlar o'chiriladi (fallback: hamma faol mahsulot)."""
    with get_conn() as (conn, cur):
        cur.execute(
            "DELETE FROM packer_product_assignments WHERE packer_name = %s",
            (packer_name,),
        )
        for p in product_names:
            cur.execute(
                """INSERT INTO packer_product_assignments (packer_name, product_name)
                   VALUES (%s, %s) ON CONFLICT DO NOTHING""",
                (packer_name, p),
            )


def get_products_for_packer(packer_name: str) -> list[str]:
    """V3: Packer uchun ko'rsatiladigan mahsulotlar ro'yxati.

    - Biriktirilgan faol mahsulotlar bo'lsa — faqat shular.
    - Umuman biriktirilmagan bo'lsa — barcha faol mahsulotlar (fallback).
    - Biriktirilgan, LEKIN hammasi nofaol bo'lsa — BO'SH ro'yxat. Fallback
      butun katalogni ochib yubormasligi kerak: admin ataylab cheklagan
      packer nofaol mahsulot tufayli hamma narsani ko'rmasin (keyboard
      "Mahsulotlar biriktirilmagan" tugmasini ko'rsatadi)."""
    assigned = get_packer_assigned_products(packer_name)
    if assigned:
        return assigned
    if has_packer_assignments(packer_name):
        return []
    return get_product_names()


# ══════════════════════════════════════════════════════════════════════════════
# XOM ASHYO (RAW MATERIALS)
# ══════════════════════════════════════════════════════════════════════════════

def get_raw_materials() -> list[dict]:
    """Barcha faol xom ashyolar ro'yxati."""
    with get_conn() as (conn, cur):
        cur.execute(
            "SELECT id, name, unit FROM raw_materials WHERE active=TRUE ORDER BY name"
        )
        return cur.fetchall()


def get_raw_material_names() -> list[str]:
    from .production_ledger import is_catalog_ready
    with get_conn() as (conn, cur):
        if is_catalog_ready():
            # Yagona katalog: xomashyo ham products qatori (product_kind=RAW_MATERIAL).
            cur.execute("SELECT name FROM products WHERE active=TRUE AND product_kind='RAW_MATERIAL' ORDER BY name")
            return [r["name"] for r in cur.fetchall()]
        cur.execute("SELECT name FROM raw_materials WHERE active=TRUE ORDER BY name")
        return [r["name"] for r in cur.fetchall()]


def get_raw_materials_full() -> list[dict]:
    """id, name, unit va joriy zahira bilan faol xom ashyolar (to'g'rilash uchun)."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name, unit, COALESCE(current_stock, 0) AS current_stock
               FROM raw_materials WHERE active=TRUE ORDER BY name"""
        )
        return cur.fetchall()


def get_raw_material_by_id(material_id: int) -> dict | None:
    """Bitta xom ashyoning joriy zahirasi va birligi."""
    with get_conn() as (conn, cur):
        cur.execute(
            """SELECT id, name, unit, COALESCE(current_stock, 0) AS current_stock
               FROM raw_materials WHERE id=%s AND active=TRUE""",
            (material_id,),
        )
        return cur.fetchone()


def add_raw_material(name: str, unit: str = "kg") -> bool:
    from .production_ledger import is_catalog_ready
    if is_catalog_ready():
        return False  # cutoverdan keyin xomashyo faqat products katalogida (dashboard profili)
    try:
        with get_conn() as (conn, cur):
            cur.execute(
                "INSERT INTO raw_materials (name, unit) VALUES (%s,%s) ON CONFLICT (name) DO UPDATE SET active=TRUE, unit=%s",
                (name, unit, unit),
            )
        return True
    except Exception:
        return False


def delete_raw_material(name: str) -> bool:
    from .production_ledger import is_catalog_ready
    if is_catalog_ready():
        return False
    try:
        with get_conn() as (conn, cur):
            cur.execute("UPDATE raw_materials SET active=FALSE WHERE name=%s", (name,))
        return True
    except Exception:
        return False


def get_stock_by_warehouse_typed() -> dict:
    """Returns {'finished': [...], 'raw': [...]} grouped by product_type."""
    src = _inv_src()
    with get_conn() as (conn, cur):
        cur.execute(
            f"""SELECT w.name AS warehouse_name, i.product, i.quantity,
                      COALESCE(i.weight_kg, 0) AS weight_kg, i.product_type
               FROM {src} i
               JOIN warehouses w ON w.id = i.warehouse_id
               WHERE i.quantity > 0 OR COALESCE(i.weight_kg, 0) > 0
               ORDER BY i.product_type, w.id, i.product"""
        )
        rows = cur.fetchall()
    result: dict = {"finished": [], "raw": []}
    for r in rows:
        pt = r["product_type"] if r["product_type"] in ("finished", "raw") else "finished"
        result[pt].append(r)
    return result


# ── Sales report ──────────────────────────────────────────────────────────────

def get_sales_report_summary(from_date: str, to_date: str) -> dict:
    """Savdo hisoboti uchun umumiy statistika (from_date/to_date: 'YYYY-MM-DD')."""
    with get_conn() as (conn, cur):
        cur.execute("""
            SELECT
              COUNT(DISTINCT s.id)::int AS sale_count,
              COUNT(DISTINCT s.id) FILTER (WHERE s.status='paid')::int AS paid_count,
              COUNT(DISTINCT s.id) FILTER (WHERE s.status IN ('pending','partial'))::int AS pending_count,
              COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='usd'), 0) AS total_usd,
              COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='uzs'), 0) AS total_uzs
            FROM sales s
            LEFT JOIN sale_items si ON si.sale_id = s.id
            WHERE s.created_at::date BETWEEN %s AND %s
        """, (from_date, to_date))
        stats = dict(cur.fetchone() or {})

        cur.execute("""
            SELECT si.product_name,
                   ROUND(SUM(si.quantity)::numeric, 2) AS total_qty,
                   COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='usd'), 0) AS rev_usd,
                   COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='uzs'), 0) AS rev_uzs
            FROM sales s
            JOIN sale_items si ON si.sale_id = s.id
            WHERE s.created_at::date BETWEEN %s AND %s
            GROUP BY si.product_name
            ORDER BY rev_usd DESC, rev_uzs DESC
            LIMIT 10
        """, (from_date, to_date))
        products = cur.fetchall()

        cur.execute("""
            SELECT s.customer_name,
                   COUNT(DISTINCT s.id)::int AS sale_count,
                   COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='usd'), 0) AS total_usd,
                   COALESCE(SUM(si.line_total) FILTER (WHERE LOWER(si.currency)='uzs'), 0) AS total_uzs
            FROM sales s
            LEFT JOIN sale_items si ON si.sale_id = s.id
            WHERE s.created_at::date BETWEEN %s AND %s
            GROUP BY s.customer_name
            ORDER BY total_usd DESC, total_uzs DESC
            LIMIT 10
        """, (from_date, to_date))
        customers = cur.fetchall()

        cur.execute("""
            SELECT s.id, s.created_at::date AS date, s.customer_name,
                   s.status, s.payment_type,
                   si.product_name, si.quantity, si.sale_type,
                   si.unit_price, si.currency, si.line_total
            FROM sales s
            JOIN sale_items si ON si.sale_id = s.id
            WHERE s.created_at::date BETWEEN %s AND %s
            ORDER BY s.created_at DESC, s.id, si.id
            LIMIT 200
        """, (from_date, to_date))
        items = cur.fetchall()

    return {
        "stats": stats,
        "products": [dict(r) for r in products],
        "customers": [dict(r) for r in customers],
        "items": [dict(r) for r in items],
    }
