import { isCatalogReady } from "./catalog-schema";

// Yagona qoldiq manbasi (#290). Cutovergacha (migration_runs '99_complete' yo'q)
// o'quvchilar eski `inventory` jadvalidan o'qiydi — xulq o'zgarmaydi. Cutoverdan
// keyin HAMMA qoldiq o'quvchilari `stock_by_location` (joy × katalog ID) dan o'qiydi:
// bir joyda bir mahsulot bir necha nom/alias qatorida tursa ham bitta qator, nomi
// katalogdagi asosiy nom. Subso'rov `inventory` bilan bir xil ustunlarni beradi,
// shuning uchun o'quvchilar faqat `FROM ${src} i` ni almashtiradi.
export const STOCK_BY_LOCATION_SOURCE = `(SELECT sbl.id, sbl.warehouse_id, sbl.product_name AS product, sbl.product_id,
         sbl.quantity, sbl.weight_kg, sbl.product_type, sbl.updated_at
    FROM stock_by_location sbl)`;

/** `inventory` (cutovergacha) yoki `stock_by_location` asosidagi subso'rov. */
export async function inventorySource(): Promise<string> {
  return (await isCatalogReady()) ? STOCK_BY_LOCATION_SOURCE : "inventory";
}

/**
 * Xomashyo zahirasi ifodasi. Cutovergacha `raw_materials.current_stock`; keyin
 * u muzlatilgan (trigger), shuning uchun xomashyoga bog'langan katalog mahsulotining
 * barcha joylardagi (mashinadan tashqari) qoldig'i: kg mahsulot — kg, dona — dona.
 */
export async function rawStockExpr(alias = "rm"): Promise<string> {
  if (!(await isCatalogReady())) return `${alias}.current_stock`;
  return liveRawStockSql(alias);
}

type Queryable = { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> };

/**
 * Berilgan ulanish orqali (o'z pool/tranzaksiyasiga ega lib funksiyalari uchun)
 * cutover holatini tekshiradi — global pool keshiga tayanmaydi.
 */
export async function catalogReadyVia(db: Queryable): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT to_regclass('migration_runs') IS NOT NULL AND to_regclass('product_recipes') IS NOT NULL AS ok`,
  );
  if (!rows[0]?.ok) return false;
  const r = await db.query(`SELECT 1 FROM migration_runs WHERE step = '99_complete'`);
  return r.rows.length > 0;
}

export async function inventorySourceVia(db: Queryable): Promise<{ inv: string; rawStock: (alias: string) => string }> {
  const ready = await catalogReadyVia(db);
  return {
    inv: ready ? STOCK_BY_LOCATION_SOURCE : "inventory",
    rawStock: (alias: string) => ready ? liveRawStockSql(alias) : `${alias}.current_stock`,
  };
}

function liveRawStockSql(alias: string): string {
  return `(SELECT COALESCE(SUM(CASE WHEN sbl.unit_type = 'kg' THEN sbl.weight_kg ELSE sbl.quantity END), 0)
             FROM raw_material_product_map rmm
             JOIN stock_by_location sbl ON sbl.product_id = rmm.product_id
            WHERE rmm.raw_material_id = ${alias}.id
              AND COALESCE(sbl.location_type, '') <> 'vehicle')`;
}
