import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence } from "framer-motion";
import { RefreshCw, Maximize2, HelpCircle } from "lucide-react";
import { authFetch } from "@/App";
import { YardScene, fmtKg, type YardStock } from "@/components/yard/YardScene";
import { YardGlassPanel } from "@/components/yard/YardGlassPanel";
import { FULL_VIEW, PLACED_NAMES, YARD_SLOTS, focusView, type ViewBox } from "@/components/yard/yard-layout";

type ContainerSummary = YardStock & { name: string; locationType: "container" | "ayvon" };

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** viewBox'ni silliq animatsiya qiladi (rAF, ~750ms). */
function useAnimatedView(target: ViewBox): ViewBox {
  const [view, setView] = useState<ViewBox>(target);
  const fromRef = useRef<ViewBox>(target);
  const viewRef = useRef<ViewBox>(target);
  viewRef.current = view;
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { setView(target); return; }
    fromRef.current = viewRef.current;
    const start = performance.now();
    const dur = 750;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / dur);
      const k = ease(t);
      const f = fromRef.current;
      setView({
        x: f.x + (target.x - f.x) * k,
        y: f.y + (target.y - f.y) * k,
        w: f.w + (target.w - f.w) * k,
        h: f.h + (target.h - f.h) * k,
      });
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target.x, target.y, target.w, target.h]);
  return view;
}

function useIsWide() {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= 900);
  useEffect(() => {
    const on = () => setWide(window.innerWidth >= 900);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return wide;
}

export default function YardPage() {
  const [selected, setSelected] = useState<string | null>(null);
  const wide = useIsWide();

  const containers = useQuery<ContainerSummary[]>({
    queryKey: ["yard-containers"],
    queryFn: async () => {
      const r = await authFetch("/api/ombor/containers");
      if (!r.ok) throw new Error("Konteynerlar olinmadi");
      return r.json();
    },
    refetchInterval: 60_000,
  });

  const byName = useMemo(() => {
    const m = new Map<string, ContainerSummary>();
    for (const c of containers.data ?? []) m.set(c.name, c);
    return m;
  }, [containers.data]);

  const unplaced = useMemo(
    () => (containers.data ?? []).filter((c) => !PLACED_NAMES.has(c.name)).sort((a, b) => a.name.localeCompare(b.name)),
    [containers.data],
  );

  const stageRef = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(0);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAspect(el.clientWidth / Math.max(1, el.clientHeight)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const slot = selected ? YARD_SLOTS.find((s) => s.name === selected) ?? null : null;
  const target = slot ? focusView(slot, wide, aspect) : FULL_VIEW;
  const view = useAnimatedView(target);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSelected(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const totals = useMemo(() => {
    let kg = 0, busy = 0;
    for (const c of containers.data ?? []) { kg += c.totalWeightKg; if (c.skuCount > 0) busy++; }
    return { kg, busy, all: containers.data?.length ?? 0 };
  }, [containers.data]);

  const sel = selected ? byName.get(selected) : undefined;

  return (
    <div className="flex flex-col gap-4" data-testid="page-yard">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Hovli</h1>
          <p className="text-sm text-muted-foreground">
            Konteynerni bosing — yaqinlashib, ichidagi mahsulotlar va oxirgi harakatlar ko‘rinadi.
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <span className="rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-800 ring-1 ring-emerald-200">
            {totals.busy}/{totals.all} band · {fmtKg(totals.kg)}
          </span>
          <button
            onClick={() => containers.refetch()}
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-muted-foreground transition hover:bg-muted hover:text-foreground"
            data-testid="button-yard-refresh"
          >
            <RefreshCw className={"h-3.5 w-3.5 " + (containers.isFetching ? "animate-spin" : "")} /> Yangilash
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="relative w-full overflow-hidden rounded-3xl bg-[#2a2c40] shadow-[0_30px_60px_-30px_rgba(10,20,40,0.6)] ring-1 ring-black/5"
        style={
          wide
            ? { aspectRatio: "2 / 1", maxHeight: "78vh" }
            : { aspectRatio: "2 / 1" }
        }
      >
        <YardScene view={view} stockByName={byName} selected={selected} onSelect={setSelected} />

        {containers.isError && (
          <div className="absolute left-4 top-4 rounded-xl bg-red-50/90 px-3 py-2 text-sm text-red-700 backdrop-blur">
            Konteyner ma’lumotlari olinmadi
          </div>
        )}

        {selected && (
          <button
            onClick={() => setSelected(null)}
            className="absolute left-4 top-4 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/60 bg-white/50 px-3 py-1.5 text-sm font-semibold text-slate-800 backdrop-blur-xl transition hover:bg-white/80"
            data-testid="button-yard-overview"
          >
            <Maximize2 className="h-3.5 w-3.5" /> Butun hovli
          </button>
        )}

        <AnimatePresence>
          {selected && wide && (
            <YardGlassPanel
              key={selected}
              warehouseId={sel?.id ?? null}
              name={selected}
              onClose={() => setSelected(null)}
              side="right"
            />
          )}
        </AnimatePresence>
      </div>

      {/* Telefonda panel sahna ostida — konteyner yopilib qolmasin */}
      <AnimatePresence>
        {selected && !wide && (
          <YardGlassPanel
            key={selected}
            warehouseId={sel?.id ?? null}
            name={selected}
            onClose={() => setSelected(null)}
            side="bottom"
          />
        )}
      </AnimatePresence>

      {unplaced.length > 0 && (
        <div className="rounded-2xl border bg-card p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-muted-foreground">
            <HelpCircle className="h-4 w-4" /> Hovlida joyi hali belgilanmagan
          </div>
          <div className="flex flex-wrap gap-2">
            {unplaced.map((c) => (
              <button
                key={c.id}
                onClick={() => setSelected(c.name)}
                className={
                  "rounded-xl border px-3 py-2 text-left transition hover:-translate-y-0.5 hover:shadow-md " +
                  (selected === c.name ? "border-emerald-500 bg-emerald-50" : "bg-emerald-700 text-white border-emerald-800")
                }
                data-testid={`yard-unplaced-${c.name}`}
              >
                <div className="text-sm font-extrabold">{c.name}</div>
                <div className={"text-xs " + (selected === c.name ? "text-emerald-800" : "text-emerald-100")}>
                  {c.skuCount === 0 ? "bo‘sh" : c.totalWeightKg > 0 ? fmtKg(c.totalWeightKg) : `${c.totalQty} qop`}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
