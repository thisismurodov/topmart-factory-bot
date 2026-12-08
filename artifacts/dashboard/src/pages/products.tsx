import { ProductImageField } from "@/components/ProductImageField";
import { authFetch } from "@/App";
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { Plus, Trash2, Pencil, Package, Scale, Wand2, Check, ChevronsUpDown, AlertTriangle } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { SalesBotProductsSection } from "@/components/distribution/SalesBotProductsSection";
import { LabelBrandsSection } from "@/components/LabelBrandsSection";
import { CatalogProfileTab } from "@/components/catalog/CatalogProfileTab";
import { useGetCatalogStatus } from "@workspace/api-client-react";

// ── Types ─────────────────────────────────────────────────────────────────────
type ProductionLine = { id: number; name: string };

type Product = {
  id: number;
  name: string;
  sku: string;
  unitType: string;
  currencyType: string;
  defaultSalePrice: number;
  weight: number;
  rollLengthM: number;
  effectiveSalePrice: number;
  rate: number;
  rateType: string;
  payrollMethod?: string;
  lineId?: number | null;
  lineName?: string | null;
  lineSalaryRate?: number;
  // Faol, ishlab chiqariladigan, maoshi products.rate ga bog'liq, lekin rate = 0
  // (API hisoblaydi; botdagi ogohlantirish bilan bir xil qoida).
  workerRateMissing?: boolean;
  electricityCost: number;
  otherCost: number;
  costPrice: number;
  rawMaterialCost: number;
  totalCost: number;
  profit: number;
  marginPct: number;
  minimumStock: number;
  piecesPerBox: number;
  inSales: boolean;
  inProduction: boolean;
  active: boolean;
  createdAt: string;
};

type RawMaterial = {
  id: number;
  name: string;
  unitType: string;
  defaultCost: number;
  active: boolean;
};

type BomItem = {
  id: number;
  productName: string;
  rawMaterialId: number;
  rawMaterialName: string;
  unitType: string;
  defaultCost: number;
  currency: string;
  quantityRequired: number;
  lineCost: number;
  calculatedUzsLineCost: number;
};

type Tier = {
  id: number;
  minQty: number;
  maxQty: number;
  price: number;
  currency: string;
};

// ── Schemas ───────────────────────────────────────────────────────────────────
const productSchema = z.object({
  name: z.string().min(1, "Mahsulot nomi kiritilishi shart"),
  sku: z.string().default(""),
  unitType: z.enum(["dona", "kg"]),
  currencyType: z.enum(["UZS", "USD"]),
  defaultSalePrice: z.coerce.number().min(0),
  weight: z.coerce.number().min(0).default(1),
  rollLengthM: z.coerce.number().min(0).default(0),
  rate: z.coerce.number().min(0),
  // Maosh birligi sotuv birligidan alohida: Shlanka CF dona sotiladi, lekin maosh kg dan.
  rateType: z.enum(["dona", "kg"]),
  electricityCost: z.coerce.number().min(0),
  otherCost: z.coerce.number().min(0),
  costPrice: z.coerce.number().min(0).default(0),
  minimumStock: z.coerce.number().min(0).int(),
  piecesPerBox: z.coerce.number().int().min(1).default(1),
  active: z.boolean().default(true),
  inSales: z.boolean().default(true),
  inProduction: z.boolean().default(true),
  payrollMethod: z.enum(["PRODUCT_RATE", "ROLE_BASED_KG"]).default("PRODUCT_RATE"),
  lineId: z.coerce.number().nullable().optional(),
});
type ProductForm = z.infer<typeof productSchema>;

// ── Query keys ────────────────────────────────────────────────────────────────
const PRODUCTS_KEY = ["v3-products"];
const RAW_MATERIALS_KEY = ["raw-materials"];
const bomKey = (name: string) => ["bom", name];
const tierKey = (productId: number) => ["product-tiers", productId];

// ── Hooks ─────────────────────────────────────────────────────────────────────
function useProducts() {
  return useQuery<Product[]>({
    queryKey: PRODUCTS_KEY,
    queryFn: async () => {
      const res = await authFetch("/api/products");
      if (!res.ok) throw new Error("Yuklashda xato");
      return res.json();
    },
  });
}

function useExchangeRate() {
  return useQuery<{ rate: number }>({
    queryKey: ["exchange-rate"],
    queryFn: async () => {
      const res = await authFetch("/api/exchange-rate");
      if (!res.ok) throw new Error("Kursni olishda xato");
      return res.json();
    },
    staleTime: 5 * 60 * 1000,
  });
}

function useRoleRates() {
  return useQuery<Array<{ scope: string; role: string; rate: number }>>({
    queryKey: ["payroll-role-rates"],
    queryFn: async () => {
      const res = await authFetch("/api/payroll/role-rates");
      if (!res.ok) throw new Error("Stavkalarni olishda xato");
      return res.json();
    },
    staleTime: 60 * 1000,
  });
}

function useLineRoleConfig(lineId: number | null | undefined) {
  return useQuery<Array<{ roleKey: string; label: string; rate: number; maxWorkers: number; payMode?: string }>>({
    queryKey: ["line-role-config", lineId],
    queryFn: async () => {
      if (!lineId) return [];
      const res = await authFetch(`/api/payroll/line-role-config/${lineId}`);
      if (!res.ok) throw new Error("Liniya stavkalarini olishda xato");
      return res.json();
    },
    enabled: !!lineId,
    staleTime: 30 * 1000,
  });
}

function useRawMaterials() {
  return useQuery<RawMaterial[]>({
    queryKey: RAW_MATERIALS_KEY,
    queryFn: async () => {
      const res = await authFetch("/api/raw-materials");
      if (!res.ok) throw new Error("Yuklashda xato");
      return res.json();
    },
  });
}

function useBom(productName: string | null) {
  return useQuery<BomItem[]>({
    queryKey: bomKey(productName ?? ""),
    queryFn: async () => {
      if (!productName) return [];
      const res = await authFetch(
        `/api/product-materials?productName=${encodeURIComponent(productName)}`,
      );
      if (!res.ok) throw new Error("Yuklashda xato");
      return res.json();
    },
    enabled: !!productName,
  });
}

function useProductionLines() {
  return useQuery<ProductionLine[]>({
    queryKey: ["production-lines"],
    queryFn: async () => {
      const res = await authFetch("/api/payroll/lines");
      if (!res.ok) return [];
      return res.json();
    },
    staleTime: 60 * 1000,
  });
}

function useCreateProduct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: ProductForm) => {
      const res = await authFetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Saqlashda xato");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
      // SKU-bog'lanish holati savdo-bot bo'limida ham yangilansin
      qc.invalidateQueries({ queryKey: ["savdo-bot-products"] });
      qc.invalidateQueries({ queryKey: ["erp-products-lite"] });
    },
  });
}

function useUpdateProduct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, ...data }: Omit<ProductForm, "inSales"> & { inSales?: boolean; name: string }) => {
      const doPatch = (body: Record<string, unknown>) =>
        authFetch(`/api/products/${encodeURIComponent(name)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      let res = await doPatch({ ...data });
      if (res.status === 409) {
        const err = await res.json().catch(() => ({} as any));
        if (err?.code === "WEIGHT_LEDGER_CONFLICT") {
          // Og'irlik o'zgarishi mavjud ishlab chiqarish (ledger) yozuvlariga ta'sir
          // qilmaydi — foydalanuvchidan aniq tasdiq so'raymiz.
          const ok = window.confirm(
            `${err.error ?? "Og'irlik o'zgarishi ledger yozuvlariga ta'sir qilmaydi."}\n\n` +
            `Eslatma: mavjud ${err.ledgerRows ?? ""} ta ledger yozuvi eski og'irlikda qoladi.`,
          );
          if (!ok) throw new Error("Og'irlik o'zgarishi bekor qilindi");
          res = await doPatch({ ...data, confirmWeightChange: true });
        }
      }
      if (!res.ok) throw new Error("Saqlashda xato");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
      // PATCH narx/nomni SKU orqali savdo botiga ham tarqatadi — ro'yxat yangilansin
      qc.invalidateQueries({ queryKey: ["savdo-bot-products"] });
      qc.invalidateQueries({ queryKey: ["erp-products-lite"] });
    },
  });
}

function useDeleteProduct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      const res = await authFetch(`/api/products/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("O'chirishda xato");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: PRODUCTS_KEY }),
  });
}

type AddBomVars = { productName: string; rawMaterialId: number; quantityRequired: number };
type DeleteBomVars = { id: number; productName: string };

function useAddBomItem() {
  const qc = useQueryClient();
  return useMutation<unknown, Error, AddBomVars>({
    mutationFn: async (data) => {
      const res = await authFetch("/api/product-materials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Qo'shishda xato");
      return res.json();
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: bomKey(vars.productName) });
      qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
    },
  });
}

function useDeleteBomItem() {
  const qc = useQueryClient();
  return useMutation<unknown, Error, DeleteBomVars>({
    mutationFn: async ({ id }) => {
      const res = await authFetch(`/api/product-materials/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("O'chirishda xato");
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: bomKey(vars.productName) });
      qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
    },
  });
}

function useTiers(productId: number | null) {
  return useQuery<Tier[]>({
    queryKey: tierKey(productId ?? 0),
    queryFn: async () => {
      if (!productId) return [];
      const res = await authFetch(`/api/sales-products/${productId}/tiers`);
      if (!res.ok) throw new Error("Yuklashda xato");
      return res.json();
    },
    enabled: !!productId,
  });
}

type AddTierVars = { productId: number; minQuantity: number; maxQuantity: number; price: number; currency: string };
type DeleteTierVars = { productId: number; tierId: number };

function useAddTier() {
  const qc = useQueryClient();
  return useMutation<unknown, Error, AddTierVars>({
    mutationFn: async ({ productId, ...body }) => {
      const res = await authFetch(`/api/sales-products/${productId}/tiers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Qo'shishda xato");
      }
      return res.json();
    },
    onSuccess: (_data, vars) => qc.invalidateQueries({ queryKey: tierKey(vars.productId) }),
  });
}

function useDeleteTier() {
  const qc = useQueryClient();
  return useMutation<unknown, Error, DeleteTierVars>({
    mutationFn: async ({ productId, tierId }) => {
      const res = await authFetch(`/api/sales-products/${productId}/tiers/${tierId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("O'chirishda xato");
    },
    onSuccess: (_data, vars) => qc.invalidateQueries({ queryKey: tierKey(vars.productId) }),
  });
}

// ── Cost summary ──────────────────────────────────────────────────────────────
function CostSummary({
  rawMaterialCost, rate, rateType, electricityCost, otherCost, salePrice, weight, currencyType, usdRate, unitType, payrollMethod, lineSalaryRate, costPrice,
}: {
  rawMaterialCost: number;
  rate: number;
  rateType: string;
  electricityCost: number;
  otherCost: number;
  salePrice: number;
  weight: number;
  currencyType: string;
  usdRate: number;
  unitType: string;
  payrollMethod?: string;
  lineSalaryRate?: number;
  costPrice?: number;
}) {
  const isKg      = unitType === "kg";
  const isRolePay = payrollMethod === "ROLE_BASED_KG";
  const w         = weight > 0 ? weight : 1;
  const saleRate  = currencyType === "USD" ? (usdRate > 0 ? usdRate : 1) : 1;
  const effSale   = salePrice * saleRate * (isKg ? w : 1);
  // ROLE_BASED_KG: lineSalaryRate = line_role_config SUM(rate) (API dan keladi yoki formda lineRoleCfg dan).
  // dona: 1 dona uchun SUM(rate); kg: SUM(rate) × og'irlik.
  // lineSalaryRate yo'q bo'lsa (mahsulot stavkali bo'lim) — mahsulotning o'z stavkasi.
  const effSalary = isRolePay && lineSalaryRate !== undefined
    ? (isKg ? (lineSalaryRate ?? 0) * w : (lineSalaryRate ?? 0))
    : (rateType === "kg" ? rate * w : rate);
  const effElec   = isKg ? electricityCost * w : electricityCost;
  const effOther  = isKg ? otherCost * w : otherCost;
  // Qo'lda tan narx (>0) — BOM/maosh/elektr o'rniga to'liq ishlatiladi
  const manualCost = (costPrice ?? 0) > 0;
  const totalCost = manualCost
    ? (costPrice ?? 0) * saleRate * (isKg ? w : 1)
    : rawMaterialCost + effSalary + effElec + effOther;
  const profit    = effSale - totalCost;
  const marginPct = effSale > 0 ? (profit / effSale) * 100 : 0;
  const fmt = (v: number) => formatCurrency(v);

  return (
    <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5 text-xs">
      {isKg && w !== 1 && (
        <div className="flex justify-between font-medium text-foreground border-b pb-1.5">
          <span>Og'irlik</span>
          <span className="font-mono">{w} kg</span>
        </div>
      )}
      {manualCost ? (
        <div className="flex justify-between text-muted-foreground">
          <span>Tan narx (qo'lda){isKg && w !== 1 ? ` (×${w})` : ""}</span>
          <span className="font-mono">{fmt(totalCost)}</span>
        </div>
      ) : (<>
      <div className="flex justify-between text-muted-foreground">
        <span>Xomashyo (retsept)</span>
        <span className="font-mono">{fmt(rawMaterialCost)}</span>
      </div>
      <div className="flex justify-between text-muted-foreground">
        <span>
          {isRolePay
            ? `Liniya maoshi${isKg ? ` (×${w})` : ""}`
            : `Maosh${rateType === "kg" ? ` (×${w})` : ""}`}
        </span>
        <span className={`font-mono ${isRolePay && !lineSalaryRate ? "text-amber-500 italic" : ""}`}>
          {isRolePay
            ? (lineSalaryRate ? fmt(effSalary) : "stavka kiritilmagan")
            : (effSalary > 0 ? fmt(effSalary) : "—")}
        </span>
      </div>
      <div className="flex justify-between text-muted-foreground">
        <span>Elektr xarajati{isKg ? ` (×${w})` : ""}</span>
        <span className="font-mono">{fmt(effElec)}</span>
      </div>
      <div className="flex justify-between text-muted-foreground">
        <span>Boshqa xarajatlar{isKg ? ` (×${w})` : ""}</span>
        <span className="font-mono">{fmt(effOther)}</span>
      </div>
      </>)}
      <div className="flex justify-between font-semibold border-t pt-1.5">
        <span>Jami xarajat</span>
        <span className="font-mono">{fmt(totalCost)}</span>
      </div>
      <div className="flex justify-between text-muted-foreground">
        <span>Sotuv narxi{isKg && w !== 1 ? ` (×${w})` : ""}</span>
        <span className="font-mono">{fmt(effSale)}</span>
      </div>
      <div
        className={`flex justify-between font-bold text-sm ${
          profit >= 0 ? "text-green-700" : "text-red-600"
        }`}
      >
        <span>Foyda</span>
        <span className="font-mono">{fmt(profit)}</span>
      </div>
      <div
        className={`flex justify-between font-semibold ${
          marginPct >= 20 ? "text-green-700" : marginPct >= 0 ? "text-amber-600" : "text-red-600"
        }`}
      >
        <span>Margin</span>
        <span className="font-mono">{marginPct.toFixed(1)}%</span>
      </div>
      {currencyType === "USD" && (
        <div className="flex justify-between text-[10px] text-muted-foreground pt-1.5 border-t">
          <span>Kurs (jonli, cbu.uz)</span>
          <span className="font-mono">1$ = {formatCurrency(saleRate)}</span>
        </div>
      )}
    </div>
  );
}

// Qidiruv normalizatsiyasi: katta-kichik harf va apostrof variantlari (ʻ ' ’ `)
// farq qilmasin — katalog nomlarida apostroflar aralash yozilgan.
function normSearch(s: string): string {
  return s.toLowerCase().replace(/[ʼʻ'’`´]/g, "").replace(/\s+/g, " ").trim();
}

// ── BOM tab ───────────────────────────────────────────────────────────────────
function BomTab({
  product, rawMaterials,
}: {
  product: Product; rawMaterials: RawMaterial[];
}) {
  const { data: bom = [], isLoading } = useBom(product.name);
  const { data: exRate } = useExchangeRate();
  const addBom = useAddBomItem();
  const deleteBom = useDeleteBomItem();
  const [selMat, setSelMat] = useState<string>("");
  const [qty, setQty] = useState<string>("");
  const [matOpen, setMatOpen] = useState(false);
  const [matQuery, setMatQuery] = useState("");

  // Xom ashyo jami UZS ekvivalentida (USD xom ashyo jonli kursda aylantirilgan).
  const rawMatCost = bom.reduce((s, b) => s + b.calculatedUzsLineCost, 0);
  const usedIds = new Set(bom.map(b => b.rawMaterialId));
  const available = rawMaterials.filter(m => m.active && !usedIds.has(m.id));
  const matLabel = (m: RawMaterial) => `${m.name} (${m.unitType}) — ${formatCurrency(m.defaultCost)}`;
  const selectedMat = available.find(m => String(m.id) === selMat);
  const filteredMats = matQuery.trim()
    ? available.filter(m => normSearch(m.name).includes(normSearch(matQuery)))
    : available;

  function handleAdd() {
    if (!selMat || !qty || isNaN(Number(qty))) return;
    addBom.mutate(
      { productName: product.name, rawMaterialId: Number(selMat), quantityRequired: Number(qty) },
      { onSuccess: () => { setSelMat(""); setQty(""); } },
    );
  }

  return (
    <div className="space-y-4">
      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map(i => <Skeleton key={i} className="h-9 w-full" />)}
        </div>
      ) : bom.length === 0 ? (
        <div className="text-center py-8 text-sm text-muted-foreground border rounded-lg">
          <Package className="w-8 h-8 mx-auto mb-2 opacity-30" />
          Xom ashyo qo'shilmagan
        </div>
      ) : (
        <div className="rounded-lg border overflow-hidden text-sm">
          <div className="grid grid-cols-[2fr_0.8fr_1fr_1.2fr_auto] text-xs text-muted-foreground px-3 py-2 bg-muted/40 font-medium">
            <span>Xom ashyo</span>
            <span>Birlik</span>
            <span>Narx/birlik</span>
            <span>Miqdor → Jami</span>
            <span />
          </div>
          {bom.map(item => (
            <div
              key={item.id}
              className="grid grid-cols-[2fr_0.8fr_1fr_1.2fr_auto] items-center px-3 py-2 border-t"
            >
              <span className="font-medium truncate">{item.rawMaterialName}</span>
              <span className="text-muted-foreground text-xs">{item.unitType}</span>
              <span className="font-mono text-xs">{formatCurrency(item.defaultCost)}</span>
              <span className="font-mono text-xs">
                {item.quantityRequired} →{" "}
                <strong>{formatCurrency(item.calculatedUzsLineCost)}</strong>
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-destructive hover:text-destructive"
                onClick={() => deleteBom.mutate({ id: item.id, productName: product.name })}
                disabled={deleteBom.isPending}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      {available.length > 0 && (
        <div className="rounded-lg border p-3 bg-muted/10 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Xom ashyo qo'shish</p>
          <div className="flex gap-2">
            {/* Qidiruvli combobox: ichki scroll (max-h) tufayli ro'yxat hech
                qachon ekrandan chiqib ketmaydi — Select'dagi eski xato shu edi. */}
            <Popover
              open={matOpen}
              onOpenChange={(o) => { setMatOpen(o); if (!o) setMatQuery(""); }}
              modal
            >
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  role="combobox"
                  aria-expanded={matOpen}
                  className="flex-1 h-8 min-w-0 justify-between px-3 text-sm font-normal"
                >
                  <span className={cn("truncate", !selectedMat && "text-muted-foreground")}>
                    {selectedMat ? matLabel(selectedMat) : "Xom ashyo tanlang..."}
                  </span>
                  <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="w-[var(--radix-popover-trigger-width)] p-0"
                align="start"
                collisionPadding={12}
              >
                <Command shouldFilter={false}>
                  <CommandInput
                    placeholder="Qidirish..."
                    value={matQuery}
                    onValueChange={setMatQuery}
                  />
                  {/* Balandlik: 15rem — yuqori chegara; joy tor bo'lsa (iPad
                      klaviaturasi, split view) Radix bergan bo'sh joyga qisqaradi
                      (3.25rem — qidiruv inputi uchun zaxira). Var bo'lmasa min()
                      bekor bo'lib, komponentning o'z max-h klassi ishlaydi. */}
                  <CommandList
                    style={{
                      maxHeight:
                        "min(15rem, calc(var(--radix-popover-content-available-height) - 3.25rem))",
                    }}
                  >
                    <CommandEmpty>Hech narsa topilmadi</CommandEmpty>
                    {filteredMats.map(m => (
                      <CommandItem
                        key={m.id}
                        value={String(m.id)}
                        onSelect={() => { setSelMat(String(m.id)); setMatOpen(false); setMatQuery(""); }}
                      >
                        <Check
                          className={cn(
                            "mr-2 h-3.5 w-3.5 shrink-0",
                            selMat === String(m.id) ? "opacity-100" : "opacity-0",
                          )}
                        />
                        <span className="truncate">{matLabel(m)}</span>
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            <Input
              type="number"
              min={0}
              step="0.001"
              placeholder="Miqdor"
              value={qty}
              onChange={e => setQty(e.target.value)}
              className="w-24 h-8 text-sm"
            />
            <Button
              size="sm"
              className="h-8 shrink-0"
              onClick={handleAdd}
              disabled={!selMat || !qty || addBom.isPending}
            >
              <Plus className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>
      )}

      <CostSummary
        rawMaterialCost={rawMatCost}
        rate={product.rate}
        rateType={product.rateType}
        electricityCost={product.electricityCost}
        otherCost={product.otherCost}
        salePrice={product.defaultSalePrice}
        weight={product.weight}
        currencyType={product.currencyType}
        usdRate={exRate?.rate ?? 0}
        unitType={product.unitType}
        payrollMethod={product.payrollMethod}
        lineSalaryRate={product.lineSalaryRate}
        costPrice={product.costPrice}
      />
    </div>
  );
}

// ── Tier pricing tab ──────────────────────────────────────────────────────────
function TierTab({ product }: { product: Product }) {
  const { data: tiers = [], isLoading } = useTiers(product.id);
  const addTier = useAddTier();
  const deleteTier = useDeleteTier();
  const [minQ, setMinQ] = useState<string>("");
  const [maxQ, setMaxQ] = useState<string>("");
  const [price, setPrice] = useState<string>("");
  const [currency, setCurrency] = useState<string>(product.currencyType || "UZS");
  const [error, setError] = useState<string>("");

  const fmt = (v: number, cur: string) =>
    cur === "USD"
      ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : formatCurrency(v);

  function handleAdd() {
    setError("");
    const mn = Number(minQ), mx = Number(maxQ), pr = Number(price);
    if (!minQ || !maxQ || !price || isNaN(mn) || isNaN(mx) || isNaN(pr)) {
      setError("Barcha maydonlarni to'g'ri kiriting"); return;
    }
    if (mx < mn) { setError("Maksimal miqdor minimaldan kichik bo'lmasligi kerak"); return; }
    addTier.mutate(
      { productId: product.id, minQuantity: mn, maxQuantity: mx, price: pr, currency },
      {
        onSuccess: () => { setMinQ(""); setMaxQ(""); setPrice(""); },
        onError: (e) => setError(e.message),
      },
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Hajm bo'yicha narx bosqichlari. Sotuvda miqdorga mos bosqich avtomatik tanlanadi
        (min ≤ miqdor ≤ maks). Mos bosqich bo'lmasa standart sotuv narxi ishlatiladi.
      </p>

      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map(i => <Skeleton key={i} className="h-9 w-full" />)}
        </div>
      ) : tiers.length === 0 ? (
        <div className="text-center py-8 text-sm text-muted-foreground border rounded-lg">
          <Package className="w-8 h-8 mx-auto mb-2 opacity-30" />
          Narx bosqichi qo'shilmagan
        </div>
      ) : (
        <div className="rounded-lg border overflow-hidden text-sm">
          <div className="grid grid-cols-[1.5fr_1.5fr_auto] text-xs text-muted-foreground px-3 py-2 bg-muted/40 font-medium">
            <span>Miqdor oralig'i ({product.unitType})</span>
            <span>Narx/birlik</span>
            <span />
          </div>
          {tiers.map(t => (
            <div
              key={t.id}
              className="grid grid-cols-[1.5fr_1.5fr_auto] items-center px-3 py-2 border-t"
            >
              <span className="font-mono text-xs">
                {t.minQty.toLocaleString()} – {t.maxQty.toLocaleString()}
              </span>
              <span className="font-mono text-xs font-medium">{fmt(t.price, t.currency)}</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-destructive hover:text-destructive"
                onClick={() => deleteTier.mutate({ productId: product.id, tierId: t.id })}
                disabled={deleteTier.isPending}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-lg border p-3 bg-muted/10 space-y-2">
        <p className="text-xs font-medium text-muted-foreground">Bosqich qo'shish</p>
        <div className="flex gap-2 flex-wrap">
          <Input
            type="number" min={0} step="1" placeholder="Min"
            value={minQ} onChange={e => setMinQ(e.target.value)}
            className="w-20 h-8 text-sm"
          />
          <Input
            type="number" min={0} step="1" placeholder="Maks"
            value={maxQ} onChange={e => setMaxQ(e.target.value)}
            className="w-20 h-8 text-sm"
          />
          <Input
            type="number" min={0} step="0.01" placeholder="Narx"
            value={price} onChange={e => setPrice(e.target.value)}
            className="flex-1 min-w-[6rem] h-8 text-sm"
          />
          <Select value={currency} onValueChange={setCurrency}>
            <SelectTrigger className="w-24 h-8 text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="UZS">UZS</SelectItem>
              <SelectItem value="USD">USD</SelectItem>
            </SelectContent>
          </Select>
          <Button
            size="sm"
            className="h-8 shrink-0"
            onClick={handleAdd}
            disabled={!minQ || !maxQ || !price || addTier.isPending}
          >
            <Plus className="w-3.5 h-3.5" />
          </Button>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
    </div>
  );
}

// ── Product dialog ────────────────────────────────────────────────────────────
// Nomdan SKU taklifi — serverdagi skuFromName bilan bir xil qoida
function suggestSku(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/['’ʼ`´]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 24)
    .replace(/-+$/g, "");
}

function ProductDialog({
  open, onClose, product, rawMaterials,
}: {
  open: boolean;
  onClose: () => void;
  product?: Product | null;
  rawMaterials: RawMaterial[];
}) {
  const [tab, setTab] = useState<"info" | "bom" | "tiers" | "catalog">("info");
  const isEdit = !!product;
  // Yagona katalog (#282) faqat migratsiyadan keyin yoqiladi.
  const catalogReady = useGetCatalogStatus().data?.ready === true;
  const { data: allProducts } = useProducts();
  const createProd = useCreateProduct();
  const updateProd = useUpdateProduct();
  const isPending = createProd.isPending || updateProd.isPending;
  const qc = useQueryClient();

  const form = useForm<ProductForm>({
    resolver: zodResolver(productSchema),
    // Ro'yxat qayta yuklanganda (masalan, katalog profili saqlangach) foydalanuvchining
    // saqlanmagan asosiy ma'lumot tahrirlari yo'qolmasin.
    resetOptions: { keepDirtyValues: true },
    values: {
      name: product?.name ?? "",
      sku: product?.sku ?? "",
      unitType: (product?.unitType as "dona" | "kg") ?? "dona",
      currencyType: (product?.currencyType as "UZS" | "USD") ?? "UZS",
      defaultSalePrice: product?.defaultSalePrice ?? 0,
      weight: product?.weight ?? 1,
      rollLengthM: product?.rollLengthM ?? 0,
      rate: product?.rate ?? 0,
      rateType: ((product?.rateType === "kg" || product?.rateType === "dona") ? product.rateType : (product?.unitType as "dona" | "kg")) ?? "dona",
      payrollMethod: (product?.payrollMethod as "PRODUCT_RATE" | "ROLE_BASED_KG") ?? "PRODUCT_RATE",
      lineId: product?.lineId ?? null,
      electricityCost: product?.electricityCost ?? 0,
      otherCost: product?.otherCost ?? 0,
      costPrice: product?.costPrice ?? 0,
      minimumStock: product?.minimumStock ?? 0,
      piecesPerBox: product?.piecesPerBox ?? 1,
      active: product?.active ?? true,
      inSales: product?.inSales ?? true,
      inProduction: product?.inProduction ?? true,
    },
  });

  // Yangi mahsulotda SKU'ni nomdan avtomatik taklif qilamiz (foydalanuvchi
  // o'zi yozsa — taklif to'xtaydi, "mixed" rejim)
  const [skuTouched, setSkuTouched] = useState(false);
  const watchedName = form.watch("name");
  useEffect(() => {
    if (isEdit || skuTouched) return;
    form.setValue("sku", suggestSku(watchedName ?? ""));
  }, [watchedName, isEdit, skuTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Avto" tugmasi — serverdan unikal SKU oladi (band bo'lsa -2, -3 qo'shilgan
  // bo'ladi). Tahrirlashda mahsulotning o'z SKU'si band hisoblanmaydi.
  // Poyga himoyasi (skuGenSeq): so'rov ketayotganda foydalanuvchi SKU'ni qo'lda
  // yozsa yoki nomni o'zgartirsa, kechikib kelgan javob yangi qiymatni ustidan
  // yozmasligi kerak — eskirgan javob shunchaki tashlab yuboriladi.
  const [skuGenBusy, setSkuGenBusy] = useState(false);
  const skuGenSeq = useRef(0);
  async function handleGenerateSku() {
    const name = (form.getValues("name") ?? "").trim();
    if (!name || skuGenBusy) return;
    const seq = ++skuGenSeq.current;
    setSkuGenBusy(true);
    form.clearErrors("sku");
    try {
      const res = await authFetch(
        `/api/products/sku-suggest?name=${encodeURIComponent(name)}` +
          (isEdit ? `&exclude=${encodeURIComponent(product!.name)}` : ""),
      );
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      // Javob eskirgan: qo'lda yozildi yoki nom o'zgardi — qo'llamaymiz
      if (seq !== skuGenSeq.current) return;
      if ((form.getValues("name") ?? "").trim() !== name) return;
      setSkuTouched(true);
      form.setValue("sku", String(data.sku ?? ""), { shouldDirty: true });
    } catch {
      if (seq === skuGenSeq.current) {
        form.setError("sku", { message: "SKU yaratib bo'lmadi — qayta urinib ko'ring" });
      }
    } finally {
      setSkuGenBusy(false);
    }
  }

  const watchedSalePrice = form.watch("defaultSalePrice");
  const watchedWeight    = form.watch("weight");
  const watchedRate      = form.watch("rate");
  const watchedUnitType  = form.watch("unitType");
  const watchedElec      = form.watch("electricityCost");
  const watchedOther          = form.watch("otherCost");
  const watchedCostPrice      = form.watch("costPrice");
  const watchedCurrency       = form.watch("currencyType");
  const watchedPayrollMethod  = form.watch("payrollMethod");
  const watchedLineId         = form.watch("lineId");
  const { data: exRate } = useExchangeRate();
  const { data: lines = [] } = useProductionLines();
  const { data: roleRates = [] } = useRoleRates();
  const { data: lineRoleCfg = [] } = useLineRoleConfig(watchedLineId ?? null);
  const watchedRateType = form.watch("rateType");
  // Yangi mahsulotda maosh birligi sotuv birligiga ergashadi, foydalanuvchi o'zi tanlamaguncha.
  useEffect(() => {
    if (isEdit || form.formState.dirtyFields.rateType) return;
    form.setValue("rateType", watchedUnitType);
  }, [watchedUnitType, isEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  // Liniya bo'yicha maosh, lekin stavka mahsulotning o'zida: bo'lim tanlanmagan (ishchining bo'limi)
  // yoki bo'lim «mahsulot stavkasi × birlik, teng bo'linadi» rejimida (Reja ip, Kurtka, Shlanka).
  const productRateOnLine = watchedPayrollMethod === "ROLE_BASED_KG"
    && (!watchedLineId || lineRoleCfg.some(c => c.payMode === "product_rate_pooled"));

  function onSubmit(values: ProductForm) {
    if (isEdit) {
      // «Savdoda ishlatiladi» faqat shu formada o'zgartirilgan bo'lsa yuboriladi —
      // aks holda Katalog profilida saqlangan «Sotish mumkin» eski qiymat bilan ustidan yozilmaydi.
      const { inSales, ...rest } = values;
      updateProd.mutate(
        { ...rest, ...(form.formState.dirtyFields.inSales ? { inSales } : {}), name: product!.name },
        { onSuccess: () => handleClose() },
      );
    } else {
      createProd.mutate(values, {
        onSuccess: () => { form.reset(); handleClose(); },
      });
    }
  }

  function handleClose() {
    setTab("info");
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={o => !o && handleClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Mahsulotni tahrirlash" : "Yangi mahsulot"}</DialogTitle>
          {isEdit && <DialogDescription>{product!.name}</DialogDescription>}
        </DialogHeader>

        {isEdit && <ProductImageField productId={product!.id} />}

        {isEdit && (
          <div className="flex gap-1 border-b">
            {(catalogReady ? (["info", "catalog", "tiers"] as const) : (["info", "bom", "tiers"] as const)).map(t => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                  tab === t
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t === "info" ? "Asosiy ma'lumot" : t === "bom" ? "Xarajatlar (BOM)" : t === "tiers" ? "Narx bosqichlari" : "Turi va retsept"}
              </button>
            ))}
          </div>
        )}

        {(!isEdit || tab === "info") && (
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              {/* ─── 1. Asosiy ma'lumot ─── */}
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                1 · Asosiy ma'lumot
              </p>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Nomi</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        disabled={isEdit}
                        className={isEdit ? "bg-muted" : ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="sku"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>SKU {isEdit ? "" : "(avtomatik taklif — o'zgartirish mumkin)"}</FormLabel>
                    <div className="flex gap-2">
                      <FormControl>
                        <Input
                          {...field}
                          placeholder="ARQON-6MM"
                          onChange={(e) => { skuGenSeq.current++; setSkuTouched(true); field.onChange(e.target.value.toUpperCase()); }}
                        />
                      </FormControl>
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 gap-1.5"
                        onClick={handleGenerateSku}
                        disabled={skuGenBusy || !(watchedName ?? "").trim()}
                        title="Nomdan avtomatik unikal SKU yaratish"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                        {skuGenBusy ? "..." : "Avto"}
                      </Button>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="unitType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Birlik turi</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="dona">Dona</SelectItem>
                          <SelectItem value="kg">Kilogramm</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="currencyType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Valyuta</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="UZS">UZS (so'm)</SelectItem>
                          <SelectItem value="USD">USD ($)</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />
              </div>
              {/* Bitta mahsulot bazasi: modullar (Savdo / Ishlab chiqarish) */}
              <div className="rounded-md border bg-muted/30 p-3 space-y-2">
                <p className="text-xs font-semibold text-muted-foreground">
                  Savdo va ishlab chiqarish
                </p>
                <FormField
                  control={form.control}
                  name="inSales"
                  render={({ field }) => (
                    <FormItem className="flex items-center gap-2 space-y-0">
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                      <div>
                        <FormLabel className="font-normal">Sotiladi</FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Savdo bot va agent ilovasi katalogida avtomatik ko'rinadi
                        </p>
                      </div>
                    </FormItem>
                  )}
                />
                <FormField
                    control={form.control}
                    name="costPrice"
                    render={({ field }) => (
                      <FormItem className="pb-1">
                        <FormLabel className="font-normal">
                          Tan narx
                          <span className="text-muted-foreground font-normal ml-1 text-xs">
                            ({watchedUnitType === "kg" ? "1 kg uchun" : "1 dona uchun"}, {watchedCurrency})
                          </span>
                        </FormLabel>
                        <FormControl>
                          <Input type="number" step="0.01" min={0} {...field} />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">
                          Sotib olinadigan xomashyo uchun — sotib olish narxi: boshqa mahsulot retseptida shu narx ishlatiladi.
                          Diyor ishlab chiqaradigan mahsulotda 0 qoldirsangiz — tannarx retsept + ish haqi + svet/boshqa xarajatdan hisoblanadi.
                        </p>
                      </FormItem>
                    )}
                  />
                <FormField
                  control={form.control}
                  name="inProduction"
                  render={({ field }) => (
                    <FormItem className="flex items-center gap-2 space-y-0">
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                      <div>
                        <FormLabel className="font-normal">Diyor o'zi ishlab chiqaradi</FormLabel>
                        <p className="text-xs text-muted-foreground">
                          Ishchilar botda shu mahsulotni ishlab chiqarish sifatida yozadi; Top Mart narxi = sotuv narxi × 1.12.
                          Tashqaridan sotib olinadigan mahsulot va xomashyoda o'chiring.
                        </p>
                      </div>
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={form.control}
                name="defaultSalePrice"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Sotuv narxi
                      <span className="text-muted-foreground font-normal ml-1 text-xs">
                        ({watchedUnitType === "kg" ? "1 kg uchun" : "1 dona uchun"}, {watchedCurrency})
                      </span>
                    </FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" min={0} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* ─── 2. Xarajat tuzilishi ─── */}
              <div className="pt-2 border-t">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1 mb-3">
                  2 · Xarajat tuzilishi
                </p>
                <div className="space-y-3">
                  <FormField
                    control={form.control}
                    name="weight"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Og'irlik (kg)</FormLabel>
                        <FormControl>
                          <Input type="number" step="0.0001" min={0} {...field} />
                        </FormControl>
                        {isEdit && Number(watchedWeight) !== Number(product?.weight ?? 1) && (
                          <p className="text-xs text-amber-600">
                            Diqqat: og'irlik o'zgarishi mavjud ishlab chiqarish (ledger)
                            yozuvlariga ta'sir qilmaydi — ular eski og'irlikda qoladi.
                          </p>
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="rollLengthM"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>
                          O'ramdagi metr
                          <span className="text-muted-foreground font-normal ml-1 text-xs">
                            (etiketkada METRI; 0 = nomdan olinadi)
                          </span>
                        </FormLabel>
                        <FormControl>
                          <Input type="number" step="0.01" min={0} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="electricityCost"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>
                            Elektr xarajati
                            <span className="text-muted-foreground font-normal ml-1 text-xs">
                              (so'm/{watchedUnitType === "kg" ? "kg" : "dona"})
                            </span>
                          </FormLabel>
                          <FormControl>
                            <Input type="number" step="0.01" min={0} {...field} />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="otherCost"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>
                            Boshqa xarajat
                            <span className="text-muted-foreground font-normal ml-1 text-xs">
                              (so'm/{watchedUnitType === "kg" ? "kg" : "dona"})
                            </span>
                          </FormLabel>
                          <FormControl>
                            <Input type="number" step="0.01" min={0} {...field} />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="minimumStock"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Minimal qoldiq</FormLabel>
                          <FormControl>
                            <Input type="number" step="1" min={0} {...field} />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="piecesPerBox"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>
                            Dona/quti
                            <span className="text-muted-foreground font-normal ml-1 text-xs">(etiketika)</span>
                          </FormLabel>
                          <FormControl>
                            <Input type="number" step="1" min={1} {...field} />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div />
                    <FormField
                      control={form.control}
                      name="active"
                      render={({ field }) => (
                        <FormItem className="flex flex-col justify-end pb-1">
                          <FormLabel>Faol</FormLabel>
                          <div className="flex items-center gap-2 mt-1">
                            <FormControl>
                              <Switch checked={field.value} onCheckedChange={field.onChange} />
                            </FormControl>
                            <span className="text-sm text-muted-foreground">
                              {field.value ? "Ha" : "Yo'q"}
                            </span>
                          </div>
                        </FormItem>
                      )}
                    />
                  </div>
                </div>
              </div>

              {/* ─── 3. Maosh ─── */}
              <div className="pt-2 border-t">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1 mb-3">
                  3 · Maosh
                </p>
                <div className="space-y-3">
                  <FormField
                    control={form.control}
                    name="payrollMethod"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Maosh usuli</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="PRODUCT_RATE">Mahsulot stavkasi</SelectItem>
                            <SelectItem value="ROLE_BASED_KG">
                              Liniya bo'yicha
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </FormItem>
                    )}
                  />

                  {watchedPayrollMethod === "ROLE_BASED_KG" && (
                    <FormField
                      control={form.control}
                      name="lineId"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Bo‘lim (liniya)</FormLabel>
                          <Select
                            onValueChange={v => field.onChange(v === "none" ? null : Number(v))}
                            value={field.value != null ? String(field.value) : "none"}
                          >
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Liniyani tanlang…" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="none">Ishchining bo‘limi bo‘yicha (bir nechta bo‘lim)</SelectItem>
                              {lines.map(l => (
                                <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {lines.length === 0 && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Liniyalar yo'q — avval Maosh sahifasida liniya qo'shing
                            </p>
                          )}
                        </FormItem>
                      )}
                    />
                  )}

                  {watchedPayrollMethod === "ROLE_BASED_KG" && !productRateOnLine ? (
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium">Liniya stavkalari</p>
                      {lineRoleCfg.length === 0 ? (
                        <p className="text-xs text-amber-500">Bu liniya uchun rol konfiguratsiyasi yo'q</p>
                      ) : (
                        <div className={`rounded-md border bg-muted/30 p-2.5 grid gap-2 text-xs`}
                          style={{ gridTemplateColumns: `repeat(${Math.min(lineRoleCfg.length, 4)}, 1fr)` }}>
                          {lineRoleCfg.map(cfg => (
                            <div key={cfg.roleKey} className="flex flex-col items-center gap-0.5 rounded border bg-background p-1.5">
                              <span className="text-muted-foreground text-center leading-tight">{cfg.label || cfg.roleKey}</span>
                              <span className="font-semibold font-mono">{cfg.rate.toLocaleString()}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-muted-foreground">Stavkalarni o'zgartirish uchun → Bo‘limlar</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-3">
                        <FormField
                          control={form.control}
                          name="rate"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>
                                Maosh stavkasi
                                <span className="text-muted-foreground font-normal ml-1 text-xs">
                                  ({watchedRateType === "kg" ? "so'm/kg" : "so'm/dona"})
                                </span>
                              </FormLabel>
                              <FormControl>
                                <Input type="number" step="0.01" min={0} {...field} data-testid="input-product-rate" />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="rateType"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Maosh birligi</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="select-product-rate-type"><SelectValue /></SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  <SelectItem value="kg">kg dan</SelectItem>
                                  <SelectItem value="dona">donadan</SelectItem>
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                      </div>
                      {watchedRateType !== watchedUnitType && (
                        <p className="text-xs text-muted-foreground">
                          Sotuv {watchedUnitType === "kg" ? "kg" : "dona"} hisobida, maosh esa {watchedRateType === "kg" ? "partiyada kiritilgan umumiy kg" : "dona soni"} dan hisoblanadi.
                        </p>
                      )}
                      {productRateOnLine && (
                        <p className="text-xs text-muted-foreground">
                          {watchedLineId
                            ? "Bo‘limning kunlik jami (birlik × shu stavka) bo‘lim a’zolariga teng bo‘linadi."
                            : "Partiya uni kiritgan ishchining bo‘limiga yoziladi; bo‘limning kunlik jami a’zolarga teng bo‘linadi."}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* ─── 4. Foyda ko'rinishi ─── */}
              <div className="pt-2 border-t">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1 mb-3">
                  4 · Foyda ko'rinishi
                </p>
                <CostSummary
                  rawMaterialCost={isEdit ? (product?.rawMaterialCost ?? 0) : 0}
                  rate={Number(watchedRate) || 0}
                  rateType={watchedRateType}
                  electricityCost={Number(watchedElec) || 0}
                  otherCost={Number(watchedOther) || 0}
                  salePrice={Number(watchedSalePrice) || 0}
                  weight={Number(watchedWeight) || 1}
                  currencyType={watchedCurrency}
                  usdRate={exRate?.rate ?? 0}
                  unitType={watchedUnitType}
                  payrollMethod={watchedPayrollMethod}
                  lineSalaryRate={productRateOnLine ? undefined : (lineRoleCfg.length > 0 ? lineRoleCfg.reduce((s, r) => s + r.rate, 0) : undefined)}
                  costPrice={Number(watchedCostPrice) || 0}
                />
              </div>

              <DialogFooter>
                <Button type="submit" disabled={isPending}>
                  {isPending ? "Saqlanmoqda..." : isEdit ? "Saqlash" : "Yaratish"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        )}

        {isEdit && tab === "bom" && (
          <BomTab product={product!} rawMaterials={rawMaterials} />
        )}

        {isEdit && tab === "tiers" && (
          <TierTab product={product!} />
        )}

        {isEdit && catalogReady && tab === "catalog" && (
          <CatalogProfileTab
            productId={product!.id}
            productUnitType={product!.unitType}
            productWeight={product!.weight}
            usdRate={exRate?.rate ?? 0}
            costById={new Map((allProducts ?? []).map(p => [p.id, { costPrice: p.costPrice, currencyType: p.currencyType }]))}
            onProfileSaved={(p) => {
              // Ota formadagi savdo belgisi profil bilan moslanadi (dirty emas).
              form.resetField("inSales", { defaultValue: p.canBeSold });
              qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
              qc.invalidateQueries({ queryKey: ["savdo-bot-products"] });
              qc.invalidateQueries({ queryKey: ["erp-products-lite"] });
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Weight audit ─────────────────────────────────────────────────────────────
// Og'irlik auditi: mahsulot og'irligi o'zgartirilgan bo'lsa, eski ishlab
// chiqarish (PRODUCE ledger) yozuvlari eski og'irlikda qolgan bo'lishi mumkin.
// Bu dialog har bir yozuvning nazarda tutilgan birlik og'irligini joriy
// og'irlik bilan solishtirib, farqlarni ko'rsatadi.
type WeightAuditRow = {
  id: number;
  createdAt: string;
  lineId: number;
  createdBy: string;
  note: string;
  weightKg: number;
  quantity: number | null;
  impliedUnitWeight: number | null;
  deviationKg: number | null;
  deviationPct: number | null;
  status: "ok" | "outdated" | "unknown";
};

type WeightAudit = {
  product: string;
  unitType: string;
  currentWeight: number;
  tolerance: number;
  totals: { ledgerRows: number; ok: number; outdated: number; unknownQty: number; totalKg: number };
  rows: WeightAuditRow[];
};

function useWeightAudit(productName: string | null) {
  return useQuery<WeightAudit>({
    queryKey: ["weight-audit", productName],
    queryFn: async () => {
      const res = await authFetch(`/api/products/${encodeURIComponent(productName!)}/weight-audit`);
      if (!res.ok) throw new Error("Auditni yuklashda xato");
      return res.json();
    },
    enabled: !!productName,
  });
}

const auditStatusBadge = (status: WeightAuditRow["status"]) => {
  if (status === "outdated") {
    return <Badge className="bg-red-100 text-red-700 hover:bg-red-100 border border-red-200 shadow-none">Eski og'irlik</Badge>;
  }
  if (status === "unknown") {
    return <Badge variant="secondary">Miqdor noma'lum</Badge>;
  }
  return <Badge className="bg-green-100 text-green-700 hover:bg-green-100 border border-green-200 shadow-none">Mos</Badge>;
};

function WeightAuditDialog({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { data, isLoading, isError } = useWeightAudit(product?.name ?? null);

  return (
    <Dialog open={!!product} onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-primary" /> Og'irlik auditi — {product?.name}
          </DialogTitle>
          <DialogDescription>
            Har bir ishlab chiqarish yozuvining nazarda tutilgan birlik og'irligi
            joriy og'irlik bilan solishtiriladi. Og'irlik o'zgartirilgan bo'lsa,
            eski yozuvlar eski qiymatda qoladi — farqlar shu yerda ko'rinadi.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="space-y-2">
            {[1, 2, 3].map(i => <Skeleton key={i} className="h-9 w-full" />)}
          </div>
        ) : isError || !data ? (
          <div className="text-center py-8 text-sm text-destructive border rounded-lg">
            Auditni yuklashda xato yuz berdi
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Joriy og'irlik</div>
                <div className="font-mono font-semibold">{data.currentWeight} kg</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Ledger yozuvlari</div>
                <div className="font-mono font-semibold">{data.totals.ledgerRows} ta</div>
              </div>
              <div className={`rounded-lg border p-3 ${data.totals.outdated > 0 ? "border-red-200 bg-red-50" : ""}`}>
                <div className="text-xs text-muted-foreground">Eski og'irlikda</div>
                <div className={`font-mono font-semibold ${data.totals.outdated > 0 ? "text-red-700" : "text-green-700"}`}>
                  {data.totals.outdated} ta
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Miqdor noma'lum</div>
                <div className="font-mono font-semibold">{data.totals.unknownQty} ta</div>
              </div>
            </div>

            {data.rows.length === 0 ? (
              <div className="text-center py-8 text-sm text-muted-foreground border rounded-lg">
                <Package className="w-8 h-8 mx-auto mb-2 opacity-30" />
                Bu mahsulot bo'yicha ishlab chiqarish yozuvlari yo'q
              </div>
            ) : (
              <div className="rounded-lg border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Sana</TableHead>
                      <TableHead>Izoh</TableHead>
                      <TableHead className="text-right">Miqdor</TableHead>
                      <TableHead className="text-right">Ledger kg</TableHead>
                      <TableHead className="text-right">Birlik og'irligi</TableHead>
                      <TableHead className="text-right">Farq</TableHead>
                      <TableHead>Holat</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.map(r => (
                      <TableRow key={r.id} className={r.status === "outdated" ? "bg-red-50/50" : ""}>
                        <TableCell className="text-xs whitespace-nowrap">
                          {new Date(r.createdAt).toLocaleString("uz-UZ", {
                            year: "numeric", month: "2-digit", day: "2-digit",
                            hour: "2-digit", minute: "2-digit",
                          })}
                          <div className="text-[10px] text-muted-foreground">{r.createdBy}</div>
                        </TableCell>
                        <TableCell className="text-xs max-w-[180px] truncate" title={r.note}>{r.note}</TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {r.quantity != null ? r.quantity : "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">{r.weightKg} kg</TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {r.impliedUnitWeight != null ? `${r.impliedUnitWeight} kg` : "—"}
                        </TableCell>
                        <TableCell className={`text-right font-mono text-xs ${
                          r.status === "outdated" ? "text-red-600 font-semibold" : "text-muted-foreground"
                        }`}>
                          {r.deviationKg != null
                            ? `${r.deviationKg > 0 ? "+" : ""}${r.deviationKg} kg (${r.deviationPct! > 0 ? "+" : ""}${r.deviationPct}%)`
                            : "—"}
                        </TableCell>
                        <TableCell>{auditStatusBadge(r.status)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Ishchi narxi yo'q: shu joyning o'zida narx kiritish ─────────────────────
function WorkerRateQuickFix({ product }: { product: Product }) {
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: async (rate: number) => {
      const res = await authFetch(`/api/products/${encodeURIComponent(product.name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as { error?: string }));
        throw new Error(err.error || "Saqlashda xato");
      }
      return res.json();
    },
    onSuccess: () => {
      setValue("");
      setError("");
      qc.invalidateQueries({ queryKey: PRODUCTS_KEY });
    },
    onError: (e: Error) => setError(e.message),
  });
  const unit = product.rateType === "kg" ? "kg" : "dona";
  const submit = () => {
    const n = Number(value.replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) {
      setError("Musbat son kiriting");
      return;
    }
    save.mutate(n);
  };
  return (
    <div className="flex items-center gap-1.5 mt-1.5">
      <Input
        value={value}
        onChange={e => { setValue(e.target.value); setError(""); }}
        onKeyDown={e => { if (e.key === "Enter") submit(); }}
        inputMode="decimal"
        placeholder={`so‘m / ${unit}`}
        className="h-8 w-32 text-sm"
        aria-label={`${product.name} ishchi narxi`}
      />
      <Button size="sm" className="h-8" onClick={submit} disabled={save.isPending || !value.trim()}>
        {save.isPending ? "Saqlanmoqda..." : "Saqlash"}
      </Button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function Products() {
  const [createOpen, setCreateOpen]   = useState(false);
  const [editProduct, setEditProduct] = useState<Product | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [auditProduct, setAuditProduct] = useState<Product | null>(null);
  const [view, setView] = useState<"active" | "needsProfile" | "noRate" | "all">("active");
  const [query, setQuery] = useState("");

  const { data: allProducts = [], isLoading } = useProducts();
  // Profil kerak: faol, lekin sotuv narxi kiritilmagan va savdo/ishlab chiqarishga belgilanmagan
  // (real sanoqda yangi ochilgan mahsulotlar shu holatda keladi).
  const needsProfile = (p: Product) =>
    p.active && Number(p.defaultSalePrice) === 0 && !p.inSales && !p.inProduction;
  const activeCount = allProducts.filter(p => p.active).length;
  const needsProfileCount = allProducts.filter(needsProfile).length;
  const noRateCount = allProducts.filter(p => p.workerRateMissing).length;
  const q = normSearch(query.trim());
  const products = allProducts.filter(p =>
    (view === "all"
      || (view === "active" ? p.active
        : view === "noRate" ? p.workerRateMissing
        : needsProfile(p)))
    && (!q || normSearch(p.name).includes(q) || normSearch(p.sku || "").includes(q)));
  const { data: rawMaterials = [] }        = useRawMaterials();
  const deleteProd = useDeleteProduct();

  // Jami narx/xarajat/foyda API'da UZS'ga normallashtirilgan (USD jonli kursda) — UZS'da ko'rsatamiz.
  const fmtPrice   = (p: Product) => formatCurrency(p.effectiveSalePrice);
  const fmtCost    = (p: Product) => formatCurrency(p.totalCost);
  const fmtProfit  = (p: Product) => formatCurrency(p.profit);

  return (
    <>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Package className="w-6 h-6 text-primary" /> Mahsulotlar
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {isLoading
              ? "Yuklanmoqda..."
              : `${products.length} ta ko‘rsatilmoqda · ${activeCount} faol · ${allProducts.length - activeCount} arxivda`}
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="w-4 h-4 mr-2" /> Yangi mahsulot
        </Button>
      </div>

      <div className="flex flex-col sm:flex-row gap-2 mb-4">
        <div className="inline-flex rounded-lg border bg-card p-1 gap-1">
          {([
            ["active", `Faol (${activeCount})`],
            ["needsProfile", `Profil kerak (${needsProfileCount})`],
            ["noRate", `Ishchi narxi yo‘q (${noRateCount})`],
            ["all", `Hammasi (${allProducts.length})`],
          ] as const).map(([v, label]) => (
            <Button
              key={v}
              size="sm"
              variant={view === v ? "default" : "ghost"}
              onClick={() => setView(v)}
              className={v === "noRate" && noRateCount > 0 && view !== v ? "text-red-600 hover:text-red-700" : undefined}
            >
              {label}
            </Button>
          ))}
        </div>
        <Input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Nom yoki SKU bo‘yicha qidirish..."
          className="sm:max-w-xs"
        />
      </div>

      {view === "noRate" && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            Bu mahsulotlar ishlab chiqariladi, lekin ishchi narxi <strong>0</strong>.
            Partiya kiritilsa ishchiga 0 so‘m yoziladi. Narxni shu yerda kiriting
            (1 dona yoki 1 kg uchun, so‘mda). Liniya stavkasi bilan to‘lanadigan mahsulotlar bu ro‘yxatga kirmaydi.
          </div>
        </div>
      )}

      <div className="rounded-xl border bg-card shadow-sm overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nomi</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead>Birlik</TableHead>
              <TableHead>Valyuta</TableHead>
              <TableHead className="text-right">Sotuv narxi</TableHead>
              <TableHead className="text-right">Jami xarajat</TableHead>
              <TableHead className="text-right">Foyda</TableHead>
              <TableHead className="text-right">Margin%</TableHead>
              <TableHead>Holat</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading
              ? Array.from({ length: 6 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: 10 }).map((_c, j) => (
                      <TableCell key={j}>
                        <Skeleton className="h-5 w-full" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              : products.length === 0
                ? (
                  <TableRow>
                    <TableCell colSpan={10} className="text-center py-12 text-muted-foreground">
                      <Package className="w-10 h-10 mx-auto mb-2 opacity-20" />
                      {allProducts.length === 0 ? "Mahsulotlar yo'q" : "Bu filtr bo‘yicha mahsulot topilmadi"}
                    </TableCell>
                  </TableRow>
                )
                : products.map(p => {
                    const marginPct  = p.marginPct ?? 0;
                    const profitCls  = p.profit >= 0 ? "text-green-700" : "text-red-600";
                    const marginCls  = marginPct >= 20
                      ? "text-green-700"
                      : marginPct >= 0
                        ? "text-amber-600"
                        : "text-red-600";
                    return (
                      <TableRow key={p.id} className={!p.active ? "opacity-50" : ""}>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{p.name}</span>
                            {p.inSales && (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-blue-200 text-blue-700 bg-blue-50">
                                Savdo
                              </Badge>
                            )}
                            {p.inProduction && (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-violet-200 text-violet-700 bg-violet-50">
                                I.chiqarish
                              </Badge>
                            )}
                            {p.workerRateMissing && (
                              <Badge
                                variant="outline"
                                className="text-[10px] px-1.5 py-0 border-red-200 text-red-700 bg-red-50"
                                title="Ishchi narxi 0 — partiya kiritilsa ishchiga 0 so‘m yoziladi"
                              >
                                Ishchi narxi yo‘q
                              </Badge>
                            )}
                          </div>
                          {view === "noRate" && p.workerRateMissing && (
                            <>
                              {p.lineName && (
                                <div className="text-xs text-muted-foreground mt-0.5">Liniya: {p.lineName}</div>
                              )}
                              <WorkerRateQuickFix product={p} />
                            </>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs font-mono">
                          {p.sku || "—"}
                        </TableCell>
                        <TableCell className="text-xs">
                          {p.unitType}
                          {p.weight && p.weight !== 1
                            ? <span className="text-muted-foreground"> · {p.weight} kg</span>
                            : null}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-xs">
                            {p.currencyType}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm">
                          {fmtPrice(p)}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm text-muted-foreground">
                          {fmtCost(p)}
                        </TableCell>
                        <TableCell className={`text-right font-mono text-sm font-semibold ${profitCls}`}>
                          {fmtProfit(p)}
                        </TableCell>
                        <TableCell className={`text-right font-semibold text-sm ${marginCls}`}>
                          {marginPct.toFixed(1)}%
                        </TableCell>
                        <TableCell>
                          {p.active
                            ? (
                              <Badge className="bg-green-100 text-green-700 hover:bg-green-100 border border-green-200 shadow-none">
                                Faol
                              </Badge>
                            )
                            : <Badge variant="secondary">Nofaol</Badge>}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="Og'irlik auditi"
                              onClick={() => setAuditProduct(p)}
                            >
                              <Scale className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => setEditProduct(p)}
                            >
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-destructive hover:text-destructive"
                              onClick={() => setDeleteTarget(p)}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
          </TableBody>
        </Table>
      </div>

      <SalesBotProductsSection onCreateMaster={() => setCreateOpen(true)} />

      <LabelBrandsSection />

      <WeightAuditDialog product={auditProduct} onClose={() => setAuditProduct(null)} />

      <ProductDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        rawMaterials={rawMaterials}
      />
      <ProductDialog
        open={!!editProduct}
        onClose={() => setEditProduct(null)}
        product={editProduct}
        rawMaterials={rawMaterials}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={o => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mahsulotni o'chirish</AlertDialogTitle>
            <AlertDialogDescription>
              <strong>{deleteTarget?.name}</strong> mahsulotini o'chirmoqchimisiz?
              Bu amalni bekor qilib bo'lmaydi.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!deleteTarget) return;
                deleteProd.mutate(deleteTarget.name, {
                  onSuccess: () => setDeleteTarget(null),
                });
              }}
              disabled={deleteProd.isPending}
            >
              {deleteProd.isPending ? "O'chirilmoqda..." : "O'chirish"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
