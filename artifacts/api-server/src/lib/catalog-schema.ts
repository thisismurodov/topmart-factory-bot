import { pool } from "@workspace/db";

// Yagona katalog sxemasi (#282) faqat cutover migratsiyasi tomonidan yaratiladi
// (scripts/cutover/migrate_catalog.py). Ilova uni FAQAT migratsiya to'liq
// tugagandan keyin (migration_runs.step = '99_complete') ishlatadi — shungacha
// barcha yo'llar eski xulq bilan ishlaydi (production o'zgarmaydi).
const TTL_MS = 30_000;
let cached: { ready: boolean; at: number } | null = null;

export async function isCatalogReady(): Promise<boolean> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.ready;
  const { rows } = await pool.query(
    `SELECT to_regclass('migration_runs') IS NOT NULL AS journal,
            to_regclass('product_recipes') IS NOT NULL AS recipes`,
  );
  let ready = false;
  if (rows[0]?.journal && rows[0]?.recipes) {
    const r = await pool.query(`SELECT 1 FROM migration_runs WHERE step = '99_complete'`);
    ready = r.rows.length > 0;
  }
  cached = { ready, at: Date.now() };
  return ready;
}

/** Testlar uchun: migratsiyadan keyin keshni darhol yangilash. */
export function resetCatalogReadyCache(): void {
  cached = null;
}

/** Savdoga ruxsat ustuni: cutoverdan oldin eski `in_sales`, keyin `can_be_sold`. */
export async function sellableColumn(): Promise<"in_sales" | "can_be_sold"> {
  return (await isCatalogReady()) ? "can_be_sold" : "in_sales";
}

/**
 * Yagona ledger (#283): cutoverdan keyin eski mexanizmlarga (raw_materials zahirasi,
 * product_materials, wip_movements) yozuvchi API yo'llari 409 qaytaradi. Bazadagi
 * trigger baribir rad etadi — bu aniq xabar beruvchi birinchi himoya qatlami.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const legacyLedgerGuard: import("express").RequestHandler<any> = async (_req, res, next): Promise<void> => {
  try {
    if (await isCatalogReady()) {
      res.status(409).json({
        error: "LEGACY_LEDGER_WRITE_BLOCKED",
        message:
          "Bu eski yozish yo‘li yopilgan: xomashyo va retsept endi yagona katalog (mahsulot profili, ID-retsept) va yagona ledger (joy × mahsulot) orqali yuritiladi.",
      });
      return;
    }
    next();
  } catch (e) {
    next(e);
  }
};

export const TELEGRAM_ONLY_MESSAGE = "ombor harakatlari Telegram botda";

/**
 * #290: cutoverdan keyin dashboarddagi umumiy ombor yozish yo'llari (harakat,
 * o'tkazish, tayyor mahsulot kirimi, tuzatish) yopiladi — ombor harakatlari
 * hozircha faqat Telegram botda, yagona ledger yozuvchisi orqali bajariladi.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const telegramOnlyWarehouseGuard: import("express").RequestHandler<any> = async (_req, res, next): Promise<void> => {
  try {
    if (await isCatalogReady()) {
      res.status(409).json({ error: "WAREHOUSE_WRITES_TELEGRAM_ONLY", message: TELEGRAM_ONLY_MESSAGE });
      return;
    }
    next();
  } catch (e) {
    next(e);
  }
};
