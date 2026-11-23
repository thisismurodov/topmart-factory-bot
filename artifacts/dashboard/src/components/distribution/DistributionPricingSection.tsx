import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/App";
import { pricingFields } from "./pricing-calculation";
import {
  useGetDistributionPricing,
  useUpdateDistributionPricing,
  useUpdateDistributionBotVisibility,
  getGetDistributionPricingQueryKey,
  type DistributionPricing,
} from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertTriangle, Pencil, RefreshCw, Search, Tags } from "lucide-react";

function fmt(value: number, digits = 2) {
  return new Intl.NumberFormat("uz-UZ", { maximumFractionDigits: digits }).format(value);
}

function decimals(raw: string) {
  const i = raw.indexOf(".");
  return i === -1 ? 0 : raw.length - i - 1;
}

function EditPricingDialog({ row, onClose }: { row: DistributionPricing; onClose: () => void }) {
  const [supply, setSupply] = useState(row.supplyPrice != null ? String(row.supplyPrice) : "");
  const [markup, setMarkup] = useState(row.markupPercent != null ? String(row.markupPercent) : "");
  const [retail, setRetail] = useState(String(row.retailPrice));
  const [priceSource, setPriceSource] = useState<"markup" | "retail">("retail");
  const fx = useQuery<{ rate: number; stale: boolean; source: string }>({
    queryKey: ["pricing-exchange-rate"],
    enabled: row.currency === "USD",
    queryFn: async () => {
      const response = await authFetch("/api/exchange-rate");
      if (!response.ok) throw new Error("Valyuta kursini olishda xato");
      return response.json();
    },
    staleTime: 0,
  });
  const rate = row.currency === "UZS" ? 1
    : fx.data?.source === "cbu.uz" && !fx.data.stale && fx.data.rate > 0 ? fx.data.rate : null;
  const { toast } = useToast();
  const qc = useQueryClient();
  const mutation = useUpdateDistributionPricing();

  const supplyNorm = supply.trim().replace(",", ".");
  const supplyNum = Number(supplyNorm);
  const { basis, markupValue, retailValue } = pricingFields(priceSource, supplyNum, rate, markup, retail);
  const markupNorm = markupValue.trim().replace(",", ".");
  const markupNum = Number(markupNorm);
  const retailNum = Number(retailValue);

  let supplyError: string | null = null;
  if (!supplyNorm) supplyError = "Xarid narxini kiriting";
  else if (!Number.isFinite(supplyNum) || supplyNum <= 0) supplyError = "Musbat son bo'lishi kerak";
  else if (supplyNum > 999999999) supplyError = "Eng ko'pi 999 999 999";
  else if (decimals(supplyNorm) > 2) supplyError = "Ko'pi bilan 2 kasr raqam";

  let markupError: string | null = null;
  if (!markupNorm) markupError = row.markupPercent == null ? "Ustama hali belgilanmagan — aniq qiymat kiriting" : "Ustamani kiriting";
  else if (!Number.isFinite(markupNum) || markupNum < 0) markupError = "0 yoki undan katta bo'lishi kerak";
  else if (markupNum > 10000) markupError = "Eng ko'pi 10 000%";
  else if (decimals(markupNorm) > 4) markupError = "Ko'pi bilan 4 kasr raqam";

  const retailError = !retailValue.trim() || !Number.isSafeInteger(retailNum) || retailNum <= 0 || retailNum > 999999999
    ? "Sotuv narxi 1–999 999 999 oralig‘ida butun so‘m bo‘lsin"
    : basis !== null && retailNum < basis ? "Sotuv narxi kirim narxidan kam bo‘lmasin" : null;
  const valid = !supplyError && !markupError && !retailError && rate !== null;

  const save = () => {
    if (!valid) return;
    mutation.mutate(
      { id: row.id, data: {
        supplyPrice: supplyNum, markupPercent: markupNum, expectedRetailPrice: row.retailPrice,
        expectedSupplyPrice: row.supplyPrice, expectedMarkupPercent: row.markupPercent,
        expectedCurrency: row.currency, expectedProduction: row.production,
        ...(priceSource === "retail" ? { retailPrice: retailNum } : {}),
        ...(row.currency === "USD" && rate !== null ? { expectedExchangeRate: rate } : {}),
      } },
      {
        onSuccess: async () => {
          await Promise.all([
            qc.invalidateQueries({ queryKey: getGetDistributionPricingQueryKey() }),
            qc.invalidateQueries({ queryKey: ["savdo-bot-products"] }),
            qc.invalidateQueries({ queryKey: ["v3-products"] }),
            qc.invalidateQueries({ queryKey: ["erp-products-lite"] }),
          ]);
          toast({ title: "Narx saqlandi", description: row.name });
          onClose();
        },
        onError: (err) => {
          toast({ title: "Saqlab bo'lmadi", description: err instanceof Error ? err.message : "Noma'lum xatolik", variant: "destructive" });
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !mutation.isPending && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-edit-pricing">
        <DialogHeader>
          <DialogTitle>Narxni tahrirlash</DialogTitle>
          <DialogDescription>
            {row.name} · <span className="font-mono">{row.sku}</span> · {row.unit}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="input-supply-price">{row.production ? "Diyor kirim narxi" : "Tashqi xarid kirim narxi"} ({row.currency})</Label>
            <Input id="input-supply-price" data-testid="input-supply-price" inputMode="decimal" value={supply}
              onChange={(e) => setSupply(e.target.value)} aria-invalid={!!supplyError} aria-describedby="supply-help" />
            <p id="supply-help" className={`text-xs ${supplyError && supply ? "text-destructive" : "text-muted-foreground"}`}>
              {supplyError && supply ? supplyError : `Valyuta (${row.currency}) bu yerda o'zgartirilmaydi.`}
            </p>
            {!row.production && row.lastPurchaseUnitCost != null && (
              <p className="text-xs text-muted-foreground">
                Oxirgi tashqi xarid: {fmt(row.lastPurchaseUnitCost)} UZS / {row.unit}.
                {row.supplySource === "receipt" ? " Kirim narxi shu hujjatdan olindi." : " Qo‘lda belgilangan narx alohida saqlanadi."}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="input-markup-percent">Ustama, % (xarid narxiga qo'shiladi)</Label>
            <Input id="input-markup-percent" data-testid="input-markup-percent" inputMode="decimal" value={markupValue}
              placeholder={row.markupPercent == null ? "Belgilanmagan" : undefined}
              onChange={(e) => { setMarkup(e.target.value); setPriceSource("markup"); }} aria-invalid={!!markupError} aria-describedby="markup-help" />
            <p id="markup-help" className={`text-xs ${markupError && (markup || row.markupPercent == null) ? "text-destructive" : "text-muted-foreground"}`}>
              {markupError ?? "Sotuv = xarid x (1 + ustama/100). Bu marja emas."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="input-retail-price">Top Mart sotuv narxi (UZS)</Label>
            <Input id="input-retail-price" data-testid="input-retail-price" inputMode="numeric"
              value={retailValue} onChange={(e) => { setRetail(e.target.value); setPriceSource("retail"); }}
              aria-invalid={!!retailError} aria-describedby="retail-help" />
            <p id="retail-help" className={`text-xs ${retailError ? "text-destructive" : "text-muted-foreground"}`}>
              {retailError ?? "Sotuv narxini yozsangiz ustama; ustamani yozsangiz sotuv narxi hisoblanadi."}
            </p>
            <p className="text-xs text-muted-foreground">
              Kirim narxi o‘zgarsa, oxirgi kiritilgan {priceSource === "retail" ? "sotuv narxi" : "ustama"} saqlanadi.
            </p>
          </div>
          <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-1">
            <div className="flex justify-between"><span className="text-muted-foreground">Hozirgi saqlangan sotuv narxi</span>
              <span className="font-medium tabular-nums" data-testid="text-current-retail">{fmt(row.retailPrice)} UZS</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Yangi sotuv narxi</span>
              <span className="tabular-nums" data-testid="text-preview-retail">{valid ? `${fmt(retailNum, 0)} UZS` : "—"}</span></div>
            {row.currency === "USD" && (
              <p className="text-xs text-muted-foreground">
                {rate === null ? "Ishonchli CBU kursi olinmaguncha saqlash yopiq." : `CBU kursi: 1 USD = ${fmt(rate)} UZS. Ustama so‘mga o‘girilgan kirim narxidan hisoblanadi.`}
              </p>
            )}
          </div>
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" role="note">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Yangi narx faqat keyingi hujjatlarga ta'sir qiladi. Avval yaratilgan savdo va kirim hujjatlari eski narxda qoladi.</span>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={mutation.isPending} data-testid="button-cancel-pricing">Bekor qilish</Button>
            <Button type="submit" disabled={!valid || mutation.isPending} data-testid="button-save-pricing">
              {mutation.isPending ? "Saqlanmoqda..." : "Saqlash"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BotVisibilitySwitch({ row }: { row: DistributionPricing }) {
  const mutation = useUpdateDistributionBotVisibility();
  const qc = useQueryClient();
  const { toast } = useToast();
  return <div className="flex items-center gap-2">
    <Switch checked={row.botVisible} disabled={mutation.isPending}
      aria-label={`${row.name}: Top Mart savdo botida ko‘rsatish`}
      data-testid={`switch-bot-visible-${row.id}`}
      onCheckedChange={(visible) => mutation.mutate({
        id: row.id, data: { visible, expectedVisible: row.botVisible },
      }, {
        onSuccess: async () => {
          await qc.invalidateQueries({ queryKey: getGetDistributionPricingQueryKey() });
          toast({ title: visible ? "Botda ko‘rsatiladi" : "Botdan yashirildi", description: row.name });
        },
        onError: async (error) => {
          await qc.invalidateQueries({ queryKey: getGetDistributionPricingQueryKey() });
          toast({ title: "Belgi saqlanmadi", description: error.message, variant: "destructive" });
        },
      })} />
    <span className="text-xs text-muted-foreground">{row.botVisible ? "Ko‘rinadi" : "Yashirilgan"}</span>
  </div>;
}

export function DistributionPricingSection() {
  const query = useGetDistributionPricing({ query: {
    queryKey: getGetDistributionPricingQueryKey(), staleTime: 0, refetchInterval: 60_000,
  } });
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<DistributionPricing | null>(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = query.data ?? [];
    return q ? list.filter((r) => r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)) : list;
  }, [query.data, search]);

  return (
    <Card data-testid="section-distribution-pricing">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Tags className="h-5 w-5" /> Top Mart narxlari</CardTitle>
        <CardDescription>Diyor xarid narxi va unga qo'shiladigan ustama. “Botda ko‘rsatish” faqat yangi bot tanloviga ta’sir qiladi; agent ilovasi, qoldiq va savdo tarixi o‘zgarmaydi.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input data-testid="input-pricing-search" aria-label="Mahsulot yoki SKU bo'yicha qidirish" className="pl-9"
            placeholder="Mahsulot yoki SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {query.isLoading ? (
          <div data-testid="status-pricing-loading" className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-9 animate-pulse rounded bg-muted" />)}
          </div>
        ) : query.isError ? (
          <div data-testid="status-pricing-error" className="flex flex-col items-center gap-2 py-8 text-sm text-destructive">
            <span>{query.error instanceof Error ? query.error.message : "Narxlarni yuklab bo'lmadi"}</span>
            <Button size="sm" variant="outline" onClick={() => query.refetch()} data-testid="button-retry-pricing">
              <RefreshCw className="mr-1 h-4 w-4" /> Qayta urinish
            </Button>
          </div>
        ) : !rows.length ? (
          <div data-testid="status-pricing-empty" className="py-8 text-center text-sm text-muted-foreground">
            {search ? "Qidiruv bo'yicha mahsulot topilmadi" : "Katalogda mahsulot yo'q"}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Mahsulot</TableHead>
                <TableHead className="text-right">Kirim narxi</TableHead>
                <TableHead className="text-right">Ustama %</TableHead>
                <TableHead className="text-right">Top Mart sotuv narxi</TableHead>
                <TableHead>Botda ko‘rsatish</TableHead>
                <TableHead className="w-12"><span className="sr-only">Amallar</span></TableHead>
              </TableRow></TableHeader>
              <TableBody>{rows.map((r) => (
                <TableRow key={r.id} data-testid={`row-pricing-${r.id}`}>
                  <TableCell className="py-2">
                    <BotVisibilitySwitch row={r} />
                  </TableCell>
                  <TableCell className="py-2">
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground"><span className="font-mono">{r.sku}</span> · {r.unit}{r.production ? " · ishlab chiqarish" : ""}</div>
                  </TableCell>
                  <TableCell className="py-2 text-right tabular-nums whitespace-nowrap" data-testid={`text-supply-${r.id}`}>
                    {r.supplyPrice == null ? <span className="text-muted-foreground">—</span> : <>{fmt(r.supplyPrice)}{" "}
                      <span className={r.currency === "USD" ? "rounded bg-sky-100 px-1.5 py-0.5 text-xs font-semibold text-sky-800 dark:bg-sky-900/40 dark:text-sky-200" : "text-xs text-muted-foreground"}>{r.currency}</span></>}
                    <div className="text-xs text-muted-foreground">
                      {({ diyor: "Diyor", manual: "Qo‘lda belgilangan", receipt: "Oxirgi tashqi xariddan", profile: "Mahsulot kartasidan", unset: "Belgilanmagan" })[r.supplySource]}
                    </div>
                    {!r.production && r.lastPurchaseUnitCost != null && r.supplySource !== "receipt" && (
                      <div className="text-xs text-muted-foreground">
                        Oxirgi xarid: {fmt(r.lastPurchaseUnitCost)} UZS / {r.unit}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="py-2 text-right tabular-nums" data-testid={`text-markup-${r.id}`}>
                    {r.markupPercent == null ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">belgilanmagan</span> : `${fmt(r.markupPercent, 4)}%`}
                  </TableCell>
                  <TableCell className="py-2 text-right font-medium tabular-nums whitespace-nowrap" data-testid={`text-retail-${r.id}`}>
                    {fmt(r.retailPrice)} <span className="text-xs text-muted-foreground">UZS</span>
                  </TableCell>
                  <TableCell className="py-2">
                    <Button size="icon" variant="ghost" aria-label={`${r.name} narxini tahrirlash`} data-testid={`button-edit-pricing-${r.id}`} onClick={() => setEditing(r)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          </div>
        )}
        <p className="text-xs text-muted-foreground" data-testid="text-pricing-count">Ko'rsatilgan: {rows.length} / {query.data?.length ?? 0}</p>
      </CardContent>
      {editing && <EditPricingDialog key={editing.id} row={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}
