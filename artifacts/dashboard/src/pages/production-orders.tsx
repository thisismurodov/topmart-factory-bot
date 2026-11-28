import { useState } from "react";
import {
  useGetCatalogStatus,
  useListProductionOrders,
  useGetProductionOrder,
  getListProductionOrdersQueryKey,
  getGetProductionOrderQueryKey,
  type ProductionOrder,
  type ListProductionOrdersStatus,
} from "@workspace/api-client-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Factory, RefreshCw } from "lucide-react";

// Ishlab chiqarish topshiriqlari (#283) — faqat ko'rish. Topshiriqlar bot
// «➖ Chiqim → 🏭 Ishlab chiqarish» oqimida yaratiladi.

const STATUS_LABEL: Record<string, string> = {
  ISSUED: "Berildi",
  CANCELLED: "To‘xtatildi",
  CLOSED: "Yopildi",
  DRAFT: "Qoralama",
};
const STATUS_CLASS: Record<string, string> = {
  ISSUED: "bg-green-100 text-green-700 border-green-200",
  CANCELLED: "bg-amber-100 text-amber-700 border-amber-200",
  CLOSED: "bg-slate-100 text-slate-700 border-slate-200",
  DRAFT: "bg-muted text-muted-foreground",
};
const REASON_LABEL: Record<string, string> = {
  NEW_ORDER: "Yangi buyurtma",
  NOT_ENOUGH: "Qoldiq yetarli emas",
  RESERVE: "Zaxira uchun",
  OTHER: "Boshqa sabab",
};

const fmt = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
const fmtDate = (s: string | null) =>
  s ? new Date(s).toLocaleString("ru-RU", { timeZone: "Asia/Tashkent", dateStyle: "short", timeStyle: "short" }) : "—";

function amount(o: ProductionOrder): string {
  if (o.status !== "ISSUED" && o.status !== "CLOSED") return "—";
  if (o.issuedWeightKg > 0) return `${fmt(o.issuedWeightKg)} kg · ${o.issuedBags} qop`;
  return `${fmt(o.issuedQuantity)} dona`;
}

function OrderDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { data, isLoading, isError } = useGetProductionOrder(id, {
    query: { queryKey: getGetProductionOrderQueryKey(id) },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Topshiriq #{id}</DialogTitle>
        </DialogHeader>
        {isLoading && <Skeleton className="h-40 w-full" />}
        {isError && <p className="text-sm text-destructive">Topshiriqni yuklab bo‘lmadi.</p>}
        {data && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-[10rem_1fr] gap-y-1.5">
              <dt className="text-muted-foreground">Holat</dt>
              <dd><Badge className={`${STATUS_CLASS[data.status]} shadow-none`}>{STATUS_LABEL[data.status]}</Badge></dd>
              <dt className="text-muted-foreground">Xomashyo</dt><dd>{data.componentProductName}</dd>
              <dt className="text-muted-foreground">Tayyor mahsulot</dt><dd>{data.outputProductName}</dd>
              <dt className="text-muted-foreground">Qayerdan</dt><dd>{data.sourceWarehouseName}</dd>
              <dt className="text-muted-foreground">Bo‘lim</dt><dd>{data.lineName ?? "—"}</dd>
              <dt className="text-muted-foreground">Miqdor</dt><dd>{amount(data)}</dd>
              <dt className="text-muted-foreground">Sabab</dt>
              <dd>
                {data.overrideReasonCode ? REASON_LABEL[data.overrideReasonCode] : "—"}
                {data.overrideNote ? ` — ${data.overrideNote}` : ""}
              </dd>
              <dt className="text-muted-foreground">Xodimlar</dt><dd>{data.workers.join(", ") || "—"}</dd>
              <dt className="text-muted-foreground">Kim</dt><dd>{data.createdBy}</dd>
              <dt className="text-muted-foreground">Vaqt</dt><dd>{fmtDate(data.issuedAt ?? data.cancelledAt ?? data.createdAt)}</dd>
            </dl>
            <div>
              <h4 className="font-medium mb-1.5">Qaror paytidagi qoldiq (DM-001 va C-03 hisobga olinmagan)</h4>
              {data.stockCheck.length === 0 ? (
                <p className="text-muted-foreground">Qoldiq yo‘q edi.</p>
              ) : (
                <ul className="list-disc pl-5">
                  {data.stockCheck.map((s) => (
                    <li key={s.warehouseId}>{s.warehouse}: {fmt(s.weightKg)} kg · {fmt(s.quantity)} dona/qop</li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4 className="font-medium mb-1.5">Ombor harakatlari</h4>
              {data.movements.length === 0 ? (
                <p className="text-muted-foreground">Ombor o‘zgarmagan.</p>
              ) : (
                <ul className="list-disc pl-5">
                  {data.movements.map((m) => (
                    <li key={m.id}>#{m.id} {m.movementType} — {fmt(m.weightKg)} kg · {fmt(m.quantity)} ({fmtDate(m.createdAt)})</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function ProductionOrdersPage() {
  const [status, setStatus] = useState<"ALL" | ListProductionOrdersStatus>("ALL");
  const [openId, setOpenId] = useState<number | null>(null);
  const catalog = useGetCatalogStatus();
  const ready = catalog.data?.ready === true;
  const params = status === "ALL" ? { limit: 200 } : { status, limit: 200 };
  const list = useListProductionOrders(params, {
    query: { queryKey: getListProductionOrdersQueryKey(params), enabled: ready },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Factory className="w-5 h-5" />
          <h1 className="text-xl font-semibold">Ishlab chiqarish topshiriqlari</h1>
        </div>
        <div className="flex items-center gap-2">
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Barchasi</SelectItem>
              <SelectItem value="ISSUED">Berilgan</SelectItem>
              <SelectItem value="CANCELLED">To‘xtatilgan</SelectItem>
              <SelectItem value="CLOSED">Yopilgan</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={() => list.refetch()} disabled={!ready} aria-label="Yangilash">
            <RefreshCw className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {catalog.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : !ready ? (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">
          Topshiriqlar yagona katalog migratsiyasidan keyin ko‘rinadi. Hozircha ishlab chiqarishga chiqim eski tartibda.
        </p>
      ) : list.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : list.isError ? (
        <p className="text-sm text-destructive">Ro‘yxatni yuklab bo‘lmadi.</p>
      ) : (list.data ?? []).length === 0 ? (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">Topshiriq yo‘q.</p>
      ) : (
        <div className="rounded-md border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Vaqt</TableHead>
                <TableHead>Holat</TableHead>
                <TableHead>Xomashyo</TableHead>
                <TableHead>Tayyor mahsulot</TableHead>
                <TableHead>Qayerdan → Bo‘lim</TableHead>
                <TableHead className="text-right">Miqdor</TableHead>
                <TableHead>Sabab</TableHead>
                <TableHead>Kim</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(list.data ?? []).map((o) => (
                <TableRow key={o.id} className="cursor-pointer" onClick={() => setOpenId(o.id)}>
                  <TableCell className="font-mono text-xs">{o.id}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmtDate(o.createdAt)}</TableCell>
                  <TableCell>
                    <Badge className={`${STATUS_CLASS[o.status]} shadow-none text-xs`}>{STATUS_LABEL[o.status]}</Badge>
                  </TableCell>
                  <TableCell>{o.componentProductName}</TableCell>
                  <TableCell>{o.outputProductName}</TableCell>
                  <TableCell>{o.sourceWarehouseName}{o.lineName ? ` → ${o.lineName}` : ""}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{amount(o)}</TableCell>
                  <TableCell>{o.overrideReasonCode ? REASON_LABEL[o.overrideReasonCode] : "—"}</TableCell>
                  <TableCell>{o.createdBy}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {openId !== null && <OrderDialog id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
