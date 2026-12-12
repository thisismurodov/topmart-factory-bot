import { Router, type IRouter } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireAuthOrInternalKey } from "../middleware/requireAuthOrInternalKey";
import { requireAuthOrWarehouseBotKey } from "../middleware/requireAuthOrWarehouseBotKey";
import healthRouter from "./health";
import storagePublicRouter, { storageUploadRouter } from "./storage";
import productImagesRouter from "./product-images";
import authRouter from "./auth";
import aiRouter from "./ai";
import dashboardRouter from "./dashboard";
import batchesRouter from "./batches";
import productionLabelsRouter from "./production-labels";
import labelBrandsRouter from "./label-brands";
import workersRouter from "./workers";
import productsRouter from "./products";
import salaryRouter from "./salary";
import payrollRouter from "./payroll";
import machineRouter from "./machines";
import yardRouter from "./yard";
import departmentStockRouter from "./department-stock";
import customersRouter from "./customers";
import salesRouter from "./sales";
import omborAppWritesRouter from "./ombor-app-writes";
import omborAppSalesRouter from "./ombor-app-sales";
import omborAppProductionRouter from "./ombor-app-production";
import topmartRouter, { topmartExternalPurchaseRouter } from "./topmart";
import topmartFinanceRouter from "./topmart-finance";
import inventoryRouter from "./inventory";
import inventoryV2Router from "./inventory-v2";
import warehousesRouter from "./warehouses";
import salesProductsRouter from "./sales-products";
import catalogRouter from "./catalog";
import productionOrdersRouter from "./production-orders";
import debtsRouter from "./debts";
import reportsRouter from "./reports";
import exchangeRateRouter from "./exchange-rate";
import rawMaterialsRouter from "./raw-materials";
import productMaterialsRouter from "./product-materials";
import packerProductAssignmentsRouter from "./packer-product-assignments";
import omborRouter, { warehouseAdjustmentRouter } from "./ombor";
import auditRouter from "./audit";
import distributionRouter, { distributionSuggestionsRouter } from "./distribution";
import distributionPricingRouter from "./distribution-pricing";
import fieldRouter from "./field";
import omborAppRouter from "./ombor-app";
import vehicleDistributionRouter from "./vehicle-distribution";
import vehicleHandoffRouter from "./vehicle-distribution/handoff-router";
import vehicleReplenishmentRouter from "./vehicle-distribution/replenishment-router";
import vehicleReturnRouter from "./vehicle-distribution/return-router";
import vehicleWeeklySummaryRouter from "./vehicle-distribution/weekly-summary-router";
import printAgentHealthRouter from "./vehicle-distribution/print-agent-health-router";

const router: IRouter = Router();

// ── Public routes (no auth required) ─────────────────────────────────────────
router.use(healthRouter);
router.use(storagePublicRouter);
router.use(authRouter);

// ── Field Assistant (delivery agent Mini App) — Telegram initData auth ────────
// O'z autentifikatsiyasi bor (X-Telegram-Init-Data), shuning uchun BARCHA auth
// wall'lardan (requireAuthOrInternalKey ham path'siz mount bo'lgani uchun hamma
// so'rovga qo'llanadi) OLDIN mount qilinadi. fieldAuth faqat /field/* yo'llariga
// qo'llanadi.
router.use(fieldRouter);

// ── Ombor Mini App (ombor boti Mini App) — Telegram initData auth (TELEGRAM_BOT_TOKEN)
// fieldRouter kabi barcha path'siz auth wall'lardan OLDIN; omborAppAuth faqat
// /ombor-app/* ga qo'llanadi.
// Yozuvlar (Mini App savat + bot record_movement → yagona ledgerMove). O'z auth'i bor
// (initData yoki WAREHOUSE_BOT_KEY); bot yo'li /ombor-bot/* omborAppAuth'ga tushmasligi
// uchun o'qish routeridan OLDIN mount qilinadi.
router.use(omborAppWritesRouter);
// Savdo/nasiya (Mini App admin + bot kaliti) — yagona savdo yozuvchisi lib/saleWriter.
router.use(omborAppSalesRouter);
router.use(omborAppProductionRouter);
router.use(omborAppRouter);

// ── Vehicle handoff (F3) — dedicated auth wall (admin Bearer OR bot key) ──────
// Each router applies its OWN fail-closed auth (makeHandoffAuth / botAuth /
// makeWeeklySummaryAdminAuth) to every route it registers. The warehouse bot
// sends ONLY x-vehicle-distribution-bot-key (no Bearer, no x-internal-key), so
// these MUST be mounted BEFORE the pathless requireAuthOrInternalKey walls
// below (ai/ombor/suggestions) and the global requireAuth wall — a pathless
// wall would otherwise 401 the bot request before it ever reaches these routers.
router.use(vehicleHandoffRouter);
router.use(vehicleReplenishmentRouter);
router.use(vehicleReturnRouter);
router.use(vehicleWeeklySummaryRouter);
router.use(printAgentHealthRouter);

// ── Top Mart external receipts — admin session OR dedicated warehouse bot key
// These exact paths MUST be mounted before every pathless auth wall below.
// The warehouse bot deliberately sends neither x-internal-key nor Bearer.
router.use("/topmart/external-products", requireAuthOrWarehouseBotKey);
router.use("/topmart/external-purchases", requireAuthOrWarehouseBotKey);
router.use(topmartExternalPurchaseRouter);
router.use(warehouseAdjustmentRouter);

// ── AI routes — Bearer session (dashboard) OR x-internal-key (bot) ────────────
router.use(requireAuthOrInternalKey, aiRouter);

// ── Ombor routes — Bearer session (dashboard) OR x-internal-key (bot) ─────────
// Bot needs container correction (POST /ombor/adjust); dashboard still uses session.
router.use(requireAuthOrInternalKey, omborRouter);

// ── Savdo tavsiyalari — Bearer session (dashboard) OR x-internal-key (savdo bot)
// Savdo bot agentlarga kun boshida AI tavsiyalarni ko'rsatadi (?ai=1&agentId=...).
router.use(requireAuthOrInternalKey, distributionSuggestionsRouter);

// ── Auth wall: everything below requires a valid session ──────────────────────
router.use(requireAuth);

router.use(storageUploadRouter);
router.use(productImagesRouter);
router.use(dashboardRouter);
router.use(batchesRouter);
router.use(productionLabelsRouter);
router.use(labelBrandsRouter);
router.use(workersRouter);
router.use(productsRouter);
router.use(salaryRouter);
router.use(payrollRouter);
router.use(yardRouter);
router.use(machineRouter);
router.use(departmentStockRouter);
router.use(customersRouter);
router.use(salesRouter);
router.use(topmartRouter);
router.use(topmartFinanceRouter);
router.use(inventoryRouter);
router.use(inventoryV2Router);
router.use(warehousesRouter);
router.use(salesProductsRouter);
router.use(catalogRouter);
router.use(productionOrdersRouter);
router.use(debtsRouter);
router.use(reportsRouter);
router.use(exchangeRateRouter);
router.use(rawMaterialsRouter);
router.use(productMaterialsRouter);
router.use(packerProductAssignmentsRouter);
router.use(auditRouter);
router.use(distributionRouter);
router.use(distributionPricingRouter);
router.use(vehicleDistributionRouter);

export default router;
