import { isCatalogReady } from "./catalog-schema";

/**
 * Mahsulotning xomashyo (material) xarajati — UZS'da, 1 birlik mahsulot uchun (mutlaq,
 * og'irlikka ko'paytirilmaydi; eski BOM bilan bir xil ma'no).
 *
 * Cutoverdan keyin (yagona katalog): ID-retsept (product_recipes) × komponentning
 * TAN NARXI (products.cost_price, komponent valyutasida; USD → jonli kurs).
 * Retseptda birlik komponent birligiga teng bo'lishi API'da majburiy, shuning uchun
 * miqdor × 1 birlik narx to'g'ridan-to'g'ri ko'paytiriladi.
 * Dona sotilib, kg bilan kiritiladigan mahsulotda (unit_type≠kg, rate_type=kg — Shlanka CF)
 * retsept 1 kg ga yoziladi; 1 dona narxi = 1 kg narxi × profil og'irligi (products.weight, kg/dona).
 *
 * Ustki/ichki retsept (part outer/inner) 1 DONA uchun yoziladi; kg mahsulotda 1 kg narxi =
 * 1 dona narxi ÷ nominal dona vazni (ustki+ichki miqdorlar yig'indisi).
 *
 * Cutovergacha (test sxemalari): eski BOM (product_materials × raw_materials.default_cost).
 *
 * @param rateParam  USD→UZS kursi parametri, masalan "$1"
 * @param alias      products jadvali aliasi
 */
export async function materialCostSql(rateParam: string, alias = "p"): Promise<string> {
  if (await isCatalogReady()) {
    return `COALESCE((
      SELECT SUM(r.qty_per_unit * c.cost_price
                 * CASE WHEN UPPER(c.currency_type)='USD' THEN ${rateParam}::numeric ELSE 1 END)
             / CASE WHEN LOWER(COALESCE(${alias}.unit_type,'')) = 'kg'
                         AND bool_or(to_jsonb(r)->>'part' IN ('outer','inner'))
                    THEN NULLIF(SUM(r.qty_per_unit), 0) ELSE 1 END
        FROM product_recipes r JOIN products c ON c.id = r.component_product_id
       WHERE r.product_id = ${alias}.id), 0)
      * CASE WHEN LOWER(COALESCE(${alias}.unit_type,'')) <> 'kg' AND LOWER(COALESCE(${alias}.rate_type,'')) = 'kg'
             THEN COALESCE(NULLIF(${alias}.weight, 0), 1) ELSE 1 END`;
  }
  return `COALESCE((
      SELECT SUM(rm.default_cost * pm.quantity_required
                 * CASE WHEN UPPER(rm.currency)='USD' THEN ${rateParam}::numeric ELSE 1 END)
        FROM product_materials pm JOIN raw_materials rm ON rm.id = pm.raw_material_id
       WHERE pm.product_name = ${alias}.name), 0)`;
}

/** Retseptdagi tan narxi kiritilmagan (0) komponentlar soni — cutovergacha har doim 0. */
export async function recipeMissingCostSql(alias = "p"): Promise<string> {
  if (await isCatalogReady()) {
    return `(SELECT COUNT(*)::int FROM product_recipes r JOIN products c ON c.id = r.component_product_id
              WHERE r.product_id = ${alias}.id AND COALESCE(c.cost_price,0) <= 0)`;
  }
  return "0";
}
