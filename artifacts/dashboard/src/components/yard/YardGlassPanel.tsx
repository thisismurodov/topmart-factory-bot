import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { X, Layers, Cylinder, Package, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Warehouse } from "lucide-react";
import { authFetch } from "@/App";

type Item = {
  id: number;
  product: string;
  productId: number | null;
  imageUrl: string | null;
  quantity: number;
  weightKg: number | null;
  productType: "raw" | "pre-finished" | "finished";
  unit: string;
};

type Movement = {
  id: number;
  product: string;
  quantity: number;
  weightKg: number | null;
  movementType: "IN" | "OUT" | "TRANSFER";
  fromWarehouseId: number | null;
  toWarehouseId: number | null;
  fromWarehouse: string | null;
  toWarehouse: string | null;
  createdBy: string;
  createdAt: string;
};

const nf1 = (n: number) => n.toLocaleString("uz-UZ", { maximumFractionDigits: 1 });
const nf0 = (n: number) => Math.round(n).toLocaleString("uz-UZ");

function TypeIcon({ t, className }: { t: Item["productType"]; className?: string }) {
  if (t === "raw") return <Layers className={className} />;
  if (t === "pre-finished") return <Cylinder className={className} />;
  return <Package className={className} />;
}

const TYPE_LABEL: Record<Item["productType"], string> = { raw: "Xom ashyo", "pre-finished": "Yarim tayyor", finished: "Tayyor" };

function when(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("uz-UZ", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tashkent" });
}

function amount(kg: number | null, qty: number) {
  const parts: string[] = [];
  if (kg != null && kg > 0) parts.push(`${nf1(kg)} kg`);
  if (qty > 0) parts.push(`${nf0(qty)} qop`);
  return parts.join(" · ") || "0";
}

export function YardGlassPanel({
  warehouseId, name, onClose, side,
}: {
  warehouseId: number | null;
  name: string;
  onClose: () => void;
  side: "right" | "bottom";
}) {
  const items = useQuery<{ items: Item[] }>({
    queryKey: ["yard-container", warehouseId],
    queryFn: async () => {
      const r = await authFetch(`/api/ombor/containers/${warehouseId}/items`);
      if (!r.ok) throw new Error("Ma'lumot olinmadi");
      return r.json();
    },
    enabled: warehouseId != null,
  });
  const moves = useQuery<Movement[]>({
    queryKey: ["yard-container-moves", warehouseId],
    queryFn: async () => {
      const r = await authFetch(`/api/ombor/movements?warehouse=${warehouseId}&limit=12`);
      if (!r.ok) throw new Error("Harakatlar olinmadi");
      return r.json();
    },
    enabled: warehouseId != null,
  });

  const list = items.data?.items ?? [];
  const totalKg = list.reduce((s, i) => s + (i.weightKg ?? 0), 0);
  const totalQop = list.reduce((s, i) => s + (i.quantity > 0 ? i.quantity : 0), 0);

  const anim = side === "right"
    ? { initial: { opacity: 0, x: 40 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: 40 } }
    : { initial: { opacity: 0, y: 60 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: 60 } };

  return (
    <motion.aside
      {...anim}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      onClick={(e) => e.stopPropagation()}
      className={
        "z-20 flex flex-col overflow-hidden rounded-3xl border border-white/50 bg-white/45 text-slate-900 shadow-[0_20px_60px_-15px_rgba(10,40,20,0.45)] backdrop-blur-2xl backdrop-saturate-150 " +
        (side === "right" ? "absolute right-4 top-4 bottom-4 w-[min(400px,42%)]" : "relative w-full max-h-[75vh] bg-gradient-to-b from-emerald-50/90 to-white/80")
      }
      data-testid="yard-glass-panel"
    >
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-900/70">
            {name.startsWith("Ayvon") ? "Ayvon" : "Konteyner"}
          </div>
          <h2 className="text-3xl font-black tracking-tight text-emerald-950">{name}</h2>
        </div>
        <button
          onClick={onClose}
          className="rounded-full bg-white/60 p-2 text-slate-700 transition hover:bg-white hover:text-slate-950"
          aria-label="Yopish"
          data-testid="button-yard-close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mx-5 mt-4 grid grid-cols-3 gap-2">
        {[
          { k: "Jami vazn", v: items.isLoading ? "…" : `${nf1(totalKg)}`, u: "kg" },
          { k: "Qop", v: items.isLoading ? "…" : nf0(totalQop), u: "dona" },
          { k: "Mahsulot", v: items.isLoading ? "…" : String(list.length), u: "tur" },
        ].map((c) => (
          <div key={c.k} className="rounded-2xl bg-white/55 px-3 py-2.5 ring-1 ring-white/60">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-600">{c.k}</div>
            <div className="text-lg font-extrabold leading-tight text-emerald-950 tabular-nums">{c.v}</div>
            <div className="text-[10px] text-slate-500">{c.u}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <div className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-700">Ichidagi mahsulotlar</div>
        {items.isError && <div className="rounded-xl bg-red-50/80 p-3 text-sm text-red-700">Ma'lumot olinmadi</div>}
        {items.isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-2xl bg-white/50" />)}</div>}
        {!items.isLoading && !items.isError && list.length === 0 && (
          <div className="flex items-center gap-3 rounded-2xl bg-white/45 p-4 text-sm text-slate-600">
            <Warehouse className="h-5 w-5" /> Bo‘sh — ichida mahsulot yo‘q
          </div>
        )}
        <ul className="space-y-2">
          {list.map((it, idx) => (
            <motion.li
              key={it.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.05 * idx + 0.15 }}
              className="flex items-center gap-3 rounded-2xl bg-white/60 p-2 ring-1 ring-white/70"
              data-testid={`yard-item-${it.id}`}
            >
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-emerald-900/10 text-emerald-800">
                {it.imageUrl
                  ? <img src={it.imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                  : <TypeIcon t={it.productType} className="h-6 w-6" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-slate-900" title={it.product}>{it.product}</div>
                <div className="text-[11px] text-slate-500">{TYPE_LABEL[it.productType] ?? it.productType}</div>
              </div>
              <div className="text-right text-sm font-bold tabular-nums text-emerald-900">
                {(it.weightKg ?? 0) > 0 && <div>{nf1(it.weightKg ?? 0)} kg</div>}
                {it.quantity > 0 && <div className="text-[11px] font-semibold text-slate-600">{nf0(it.quantity)} qop</div>}
              </div>
            </motion.li>
          ))}
        </ul>

        <div className="mb-2 mt-5 text-xs font-bold uppercase tracking-wider text-slate-700">Oxirgi kirim / chiqim</div>
        {moves.isLoading && <div className="h-24 animate-pulse rounded-2xl bg-white/50" />}
        {moves.isError && <div className="rounded-xl bg-red-50/80 p-3 text-sm text-red-700">Harakatlar olinmadi</div>}
        {!moves.isLoading && (moves.data?.length ?? 0) === 0 && !moves.isError && (
          <div className="rounded-2xl bg-white/45 p-3 text-sm text-slate-600">Harakat yo‘q</div>
        )}
        <ul className="divide-y divide-white/60 overflow-hidden rounded-2xl bg-white/45">
          {(moves.data ?? []).map((m) => {
            const isIn = m.toWarehouseId === warehouseId && m.fromWarehouseId !== warehouseId;
            const isOut = m.fromWarehouseId === warehouseId && m.toWarehouseId !== warehouseId;
            const Icon = isIn ? ArrowDownLeft : isOut ? ArrowUpRight : ArrowLeftRight;
            const other = isIn ? m.fromWarehouse : isOut ? m.toWarehouse : null;
            return (
              <li key={m.id} className="flex items-center gap-2.5 px-3 py-2">
                <span className={"flex h-7 w-7 shrink-0 items-center justify-center rounded-full " + (isIn ? "bg-emerald-600/15 text-emerald-700" : isOut ? "bg-rose-600/15 text-rose-700" : "bg-slate-500/15 text-slate-700")}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-slate-900" title={m.product}>{m.product}</div>
                  <div className="truncate text-[11px] text-slate-500">
                    {when(m.createdAt)}{other ? ` · ${other} ${isIn ? "dan" : "ga"}` : ""}{m.createdBy ? ` · ${m.createdBy}` : ""}
                  </div>
                </div>
                <div className={"text-right text-[12px] font-bold tabular-nums " + (isIn ? "text-emerald-800" : isOut ? "text-rose-700" : "text-slate-700")}>
                  {isIn ? "+" : isOut ? "−" : ""}{amount(m.weightKg, m.quantity)}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </motion.aside>
  );
}
