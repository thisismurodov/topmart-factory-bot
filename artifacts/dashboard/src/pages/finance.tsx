import { useMemo, useState } from "react";
import {
  useGetMe,
  getGetMeQueryKey,
  useGetTopmartFinance,
  getGetTopmartFinanceQueryKey,
} from "@workspace/api-client-react";
import type { GetTopmartFinance200MetricsItem } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshCw, ChevronDown, ChevronRight, Lock, Info, AlertTriangle } from "lucide-react";

type Preset = "today" | "week" | "month" | "range";
const TZ = "Asia/Tashkent";
const PAGE = 20;

function tashkentToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function addDays(d: string, n: number): string {
  const dt = new Date(`${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
function presetRange(p: Preset, today: string): { from: string; to: string } {
  if (p === "week") {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    return { from: addDays(today, -((dow + 6) % 7)), to: today };
  }
  if (p === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: today, to: today };
}
function fmtNum(v: string): string {
  const n = Number(v);
  if (v.trim() === "" || !Number.isFinite(n)) return v;
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n);
}
function fmtDate(v: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join(".");
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }).format(d);
}

const STATUS: Record<string, { label: string; cls: string }> = {
  recorded: { label: "Bazada qayd etilgan", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  partial: { label: "Qisman ma'lumot", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  unavailable: { label: "Ma’lumot yetarli emas", cls: "bg-slate-100 text-slate-600 border-slate-200" },
};

function MetricCard({ m }: { m: GetTopmartFinance200MetricsItem }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const st = STATUS[m.status] ?? STATUS.unavailable;
  const unavailable = m.status === "unavailable" || m.values.length === 0;
  const pages = Math.max(1, Math.ceil(m.details.length / PAGE));
  const rows = m.details.slice(page * PAGE, page * PAGE + PAGE);

  return (
    <div className="rounded-lg border border-border bg-card shadow-sm" data-testid={`card-metric-${m.id}`}>
      <button
        type="button"
        className="w-full text-left p-4 flex gap-3 items-start hover:bg-muted/40 rounded-lg"
        onClick={() => setOpen((o) => !o)}
        data-testid={`button-expand-${m.id}`}
      >
        {open ? <ChevronDown className="w-4 h-4 mt-1 shrink-0" /> : <ChevronRight className="w-4 h-4 mt-1 shrink-0" />}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="font-medium text-foreground">{m.title}</span>
            <span className={`text-[11px] px-2 py-0.5 rounded border ${st.cls}`}>{st.label}</span>
          </div>
          {unavailable ? (
            <div className="text-lg text-muted-foreground italic" data-testid={`text-value-${m.id}`}>Ma’lumot yetarli emas</div>
          ) : (
            <div className="flex flex-wrap gap-x-5 gap-y-1" data-testid={`text-value-${m.id}`}>
              {m.values.map((v, i) => (
                <span key={i} className="text-2xl font-semibold tabular-nums tracking-tight">
                  {fmtNum(v.value)} <span className="text-sm font-normal text-muted-foreground">{v.currency}</span>
                </span>
              ))}
            </div>
          )}
          {m.status === "partial" && !unavailable && (
            <div className="text-xs text-amber-700 mt-1">Ayrim yozuvlar hisobga olinmagan bo'lishi mumkin</div>
          )}
        </div>
        <span className="text-xs text-muted-foreground shrink-0 mt-1">{m.details.length} yozuv</span>
      </button>
      {open && (
        <div className="border-t border-border p-4 space-y-4 text-sm">
          <dl className="grid gap-3 md:grid-cols-3">
            <div><dt className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Formula</dt><dd className="font-mono text-xs break-words">{m.formula || "—"}</dd></div>
            <div><dt className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Manba</dt><dd className="break-words">{m.source || "—"}</dd></div>
            <div><dt className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Izoh</dt><dd className="break-words">{m.note || "—"}</dd></div>
          </dl>
          {m.details.length === 0 ? (
            <div className="text-muted-foreground text-sm border border-dashed rounded-md p-4 text-center">Tafsilot yozuvlari yo'q</div>
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left p-2">Hujjat</th>
                      <th className="text-left p-2">Sana</th>
                      <th className="text-left p-2">Tavsif</th>
                      <th className="text-right p-2">Qiymat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((d, i) => (
                      <tr key={`${d.reference}-${i}`} className="border-t" data-testid={`row-detail-${m.id}-${page * PAGE + i}`}>
                        <td className="p-2 font-mono text-xs">{d.reference}</td>
                        <td className="p-2 whitespace-nowrap">{fmtDate(d.date)}</td>
                        <td className="p-2">{d.label}</td>
                        <td className="p-2 text-right tabular-nums whitespace-nowrap">{fmtNum(d.value)} {d.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pages > 1 && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">{page * PAGE + 1}–{Math.min((page + 1) * PAGE, m.details.length)} / {m.details.length}</span>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)} data-testid={`button-prev-${m.id}`}>Oldingi</Button>
                    <Button size="sm" variant="outline" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} data-testid={`button-next-${m.id}`}>Keyingi</Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, hint, metrics }: { title: string; hint: string; metrics: GetTopmartFinance200MetricsItem[] }) {
  if (metrics.length === 0) return null;
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {metrics.map((m) => <MetricCard key={m.id} m={m} />)}
      </div>
    </section>
  );
}

export default function Finance() {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const today = useMemo(() => tashkentToday(), []);
  const [preset, setPreset] = useState<Preset>("today");
  const [custom, setCustom] = useState(() => presetRange("month", today));
  const range = preset === "range" ? custom : presetRange(preset, today);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(range.from) && /^\d{4}-\d{2}-\d{2}$/.test(range.to) && range.from <= range.to;
  const isAdmin = me?.role === "admin";

  const q = useGetTopmartFinance(range, {
    query: { enabled: isAdmin && valid, queryKey: getGetTopmartFinanceQueryKey(range), retry: false },
  });

  if (me && !isAdmin) {
    return (
      <div className="flex flex-col items-center text-center py-20" data-testid="status-forbidden">
        <Lock className="w-10 h-10 text-muted-foreground mb-3" />
        <div className="font-medium">Ruxsat yo'q</div>
        <div className="text-sm text-muted-foreground">Umumiy moliya faqat administratorlar uchun.</div>
      </div>
    );
  }

  const metrics = q.data?.metrics ?? [];
  const presets: { id: Preset; label: string }[] = [
    { id: "today", label: "Bugun" },
    { id: "week", label: "Shu hafta" },
    { id: "month", label: "Shu oy" },
    { id: "range", label: "Oraliq" },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-sky-200 bg-sky-50 text-sky-900 p-3 text-sm flex gap-2" data-testid="text-phase-info">
        <Info className="w-4 h-4 mt-0.5 shrink-0" />
        <div>
          1-bosqich: faqat ko'rish rejimi. Bu sahifada hech narsa o'zgartirilmaydi. "Bazada qayd etilgan" — qiymat tizimga yozilgan ma'lumotlardan hisoblangan, lekin audit qilinmagan.
          Sanalar Toshkent vaqti (UTC+5) bo'yicha.
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3">
        <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-3 py-1.5 text-sm rounded ${preset === p.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
              data-testid={`button-preset-${p.id}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === "range" && (
          <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:w-auto sm:grid-cols-2">
            <label className="min-w-0 text-xs text-muted-foreground">Dan
              <Input type="date" value={custom.from} max={today} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-9 w-full min-w-0 max-w-full" data-testid="input-from" />
            </label>
            <label className="min-w-0 text-xs text-muted-foreground">Gacha
              <Input type="date" value={custom.to} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-9 w-full min-w-0 max-w-full" data-testid="input-to" />
            </label>
          </div>
        )}
        <div className="text-sm text-muted-foreground" data-testid="text-range">
          {fmtDate(range.from)} — {fmtDate(range.to)}
        </div>
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => q.refetch()} disabled={!valid || q.isFetching} data-testid="button-refresh">
          <RefreshCw className={`w-4 h-4 mr-2 ${q.isFetching ? "animate-spin" : ""}`} />Yangilash
        </Button>
      </div>

      {!valid && <div className="text-sm text-destructive" data-testid="status-invalid-range">Sana oralig'i noto'g'ri: boshlanish sanasi tugash sanasidan keyin bo'lmasligi kerak.</div>}

      {q.data && (
        <div className="text-xs text-muted-foreground" data-testid="text-asof">Holat vaqti: {fmtDate(q.data.asOf)}</div>
      )}

      {(q.isLoading || !me) && valid ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-lg" />)}
        </div>
      ) : q.isError ? (
        <div className="flex flex-col items-center text-center py-12 rounded-lg border bg-card" data-testid="status-error">
          <AlertTriangle className="w-8 h-8 text-destructive mb-2" />
          <div className="font-medium">Moliya ma'lumotlarini yuklab bo'lmadi</div>
          <Button className="mt-3" onClick={() => q.refetch()} data-testid="button-retry">Qayta urinish</Button>
        </div>
      ) : q.data && metrics.length === 0 ? (
        <div className="text-center py-12 rounded-lg border border-dashed text-muted-foreground" data-testid="status-empty">Ko'rsatkichlar mavjud emas</div>
      ) : q.data ? (
        <div className="space-y-8">
          <Section title="Hozirgi holat" hint="Tanlangan davrga bog'liq emas — joriy paytdagi qoldiq va qarzlar." metrics={metrics.filter((m) => m.scope === "current")} />
          <Section title="Tanlangan davr" hint={`${fmtDate(range.from)} — ${fmtDate(range.to)} oralig'idagi harakatlar.`} metrics={metrics.filter((m) => m.scope !== "current")} />
        </div>
      ) : null}
    </div>
  );
}
