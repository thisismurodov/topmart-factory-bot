import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { isCatalogReady } from "../lib/catalog-schema";
import { STOCK_BY_LOCATION_SOURCE } from "../lib/stockSource";
import { GetInventoryResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/inventory", async (_req, res): Promise<void> => {
  // #290: cutoverdan keyin qoldiq yagona manbadan (joy × katalog ID) olinadi.
  const ledgerReady = await isCatalogReady();
  const [productsResult, producedResult, soldResult, stockResult] = await Promise.all([
    pool.query("SELECT name FROM products WHERE in_production = TRUE ORDER BY name"),
    pool.query(
      `SELECT product, COALESCE(SUM(quantity), 0) AS qty, COALESCE(SUM(weight_kg), 0) AS kg
       FROM batches GROUP BY product`
    ),
    pool.query(
      `SELECT product, COALESCE(SUM(quantity), 0) AS qty, COALESCE(SUM(weight_kg), 0) AS kg
       FROM sales GROUP BY product`
    ),
    ledgerReady
      ? pool.query(
          `SELECT product, COALESCE(SUM(quantity),0)::float8 AS qty, COALESCE(SUM(weight_kg),0)::float8 AS kg
             FROM ${STOCK_BY_LOCATION_SOURCE} x GROUP BY product`,
        )
      : null,
  ]);
  const stockMap = stockResult
    ? new Map(stockResult.rows.map((r) => [r.product, { qty: Number(r.qty), kg: Number(r.kg) }]))
    : null;

  const producedMap = new Map(
    producedResult.rows.map((r) => [r.product, { qty: Number(r.qty), kg: Number(r.kg) }])
  );
  const soldMap = new Map(
    soldResult.rows.map((r) => [r.product, { qty: Number(r.qty), kg: Number(r.kg) }])
  );

  const items = productsResult.rows.map((p) => {
    const pr = producedMap.get(p.name) ?? { qty: 0, kg: 0 };
    const sl = soldMap.get(p.name) ?? { qty: 0, kg: 0 };
    return {
      product: p.name,
      producedQty: pr.qty,
      producedKg: pr.kg,
      soldQty: sl.qty,
      soldKg: sl.kg,
      stockQty: stockMap ? (stockMap.get(p.name)?.qty ?? 0) : pr.qty - sl.qty,
      stockKg: stockMap ? (stockMap.get(p.name)?.kg ?? 0) : Math.max(0, pr.kg - sl.kg),
    };
  });

  res.json(GetInventoryResponse.parse(items));
});

export default router;
