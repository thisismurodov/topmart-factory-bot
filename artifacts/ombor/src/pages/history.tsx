import { useEffect, useMemo, useState } from 'react';
import { useSearch, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useGetOmborAppMovements, getGetOmborAppMovementsQueryKey, getOmborAppMovements, type OmborAppMovement, type GetOmborAppMovementsParams } from '@workspace/api-client-react';
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Flag, X, ChevronDown } from 'lucide-react';
import { useStock } from '@/hooks/use-stock';
import { RefreshBtn, Panel, ListSkeleton, Empty, InlineError } from '@/components/ui-bits';
import { movementLabel, qtyText, tashkent, tashkentDay, productTypeLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

const LIMIT = 30;
const tone: Record<string, { cls: string; Icon: typeof Flag; sign: string }> = {
  IN: { cls: 'bg-chart-1/12 text-chart-1', Icon: ArrowDownLeft, sign: '+' },
  OUT: { cls: 'bg-chart-2/12 text-chart-2', Icon: ArrowUpRight, sign: '\u2212' },
  TRANSFER: { cls: 'bg-chart-3/12 text-chart-3', Icon: ArrowLeftRight, sign: '' },
  BASELINE: { cls: 'bg-muted text-muted-foreground', Icon: Flag, sign: '' },
};

export default function HistoryPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const sp = new URLSearchParams(search);
  const warehouseId = sp.get('warehouseId') ? Number(sp.get('warehouseId')) : undefined;
  const productId = sp.get('productId') ? Number(sp.get('productId')) : undefined;
  const type = sp.get('type') || undefined;
  const params: GetOmborAppMovementsParams = useMemo(() => {
    const p: GetOmborAppMovementsParams = { limit: LIMIT };
    if (warehouseId) p.warehouseId = warehouseId;
    if (productId) p.productId = productId;
    if (type) (p as Record<string, unknown>).type = type;
    return p;
  }, [warehouseId, productId, type]);

  const setParam = (k: string, v: string | undefined) => {
    const n = new URLSearchParams(search);
    if (v) n.set(k, v); else n.delete(k);
    const s = n.toString();
    navigate('/tarix' + (s ? '?' + s : ''), { replace: true });
  };

  const stock = useStock();
  const qc = useQueryClient();
  const first = useGetOmborAppMovements(params, { query: { queryKey: getGetOmborAppMovementsQueryKey(params), staleTime: 30000 } });
  const [extra, setExtra] = useState<OmborAppMovement[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreErr, setMoreErr] = useState(false);

  useEffect(() => { setExtra([]); setCursor(first.data?.nextBeforeId ?? null); setMoreErr(false); }, [first.data]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true); setMoreErr(false);
    try {
      const page = await getOmborAppMovements({ ...params, beforeId: cursor });
      setExtra((e) => [...e, ...page.items]);
      setCursor(page.nextBeforeId);
    } catch { setMoreErr(true); } finally { setLoadingMore(false); }
  };

  const items = useMemo(() => [...(first.data?.items ?? []), ...extra], [first.data, extra]);
  const products = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of stock.data?.rows ?? []) m.set(r.productId, r.productName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [stock.data]);
  const productName = productId ? (products.find((p) => p[0] === productId)?.[1] ?? items.find((i) => i.productId === productId)?.productName ?? '#' + productId) : undefined;

  let lastDay = '';
  return (
    <div className="screen">
      <div className="flex items-end justify-between px-1 pb-2">
        <h1 className="text-[22px] font-extrabold tracking-tight">Harakatlar tarixi</h1>
        <RefreshBtn onClick={() => { setExtra([]); qc.invalidateQueries({ queryKey: getGetOmborAppMovementsQueryKey(params) }); }} spinning={first.isFetching} />
      </div>

      <div className="-mx-3 flex gap-1.5 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
        <Chip active={!type} onClick={() => setParam('type', undefined)} testId="filter-type-all">Hammasi</Chip>
        {Object.entries(movementLabel).map(([k, v]) => (
          <Chip key={k} active={type === k} onClick={() => setParam('type', k)} testId={'filter-type-' + k}>{v}</Chip>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Picker value={warehouseId ? String(warehouseId) : ''} onChange={(v) => setParam('warehouseId', v || undefined)} testId="select-location" placeholder="Barcha joylar"
          options={(stock.data?.locations ?? []).map((l) => [String(l.id), l.name])} />
        <Picker value={productId ? String(productId) : ''} onChange={(v) => setParam('productId', v || undefined)} testId="select-product" placeholder="Barcha mahsulotlar"
          options={(() => { const o = products.map(([i, n]) => [String(i), n] as [string, string]); if (productId && !products.some((p) => p[0] === productId)) o.unshift([String(productId), productName ?? '']); return o; })()} />
      </div>

      <div className="mt-3">
        {first.isPending ? <ListSkeleton rows={7} />
          : first.isError ? <InlineError onRetry={() => first.refetch()} retrying={first.isFetching} />
          : items.length === 0 ? <Empty title="Harakat topilmadi" hint={warehouseId || productId || type ? "Filtrlarni o'zgartirib ko'ring" : "Hozircha harakatlar yo'q"} /> : (
            <>
              <Panel>
                {items.map((m, i) => {
                  const day = tashkentDay(m.createdAt);
                  const head = day !== lastDay; lastDay = day;
                  const tn = tone[m.movementType] ?? tone.BASELINE;
                  return (
                    <div key={m.id}>
                      {head && <div className="bg-muted/60 px-3.5 py-1 num text-[11px] font-semibold text-muted-foreground">{day}</div>}
                      <div className="rise flex gap-3 px-3.5 py-2.5" style={{ animationDelay: Math.min(i % LIMIT, 14) * 20 + 'ms' }} data-testid={'row-movement-' + m.id}>
                        <div className={cn('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg', tn.cls)}><tn.Icon className="h-4 w-4" /></div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[14.5px] font-semibold">{m.productName}</span>
                            <span className="num shrink-0 text-[11.5px] text-muted-foreground">{tashkent(m.createdAt, false)}</span>
                          </div>
                          <div className="num text-[14px] font-semibold">{tn.sign}{qtyText(m.unitType, m.quantity, m.weightKg)}</div>
                          <div className="mt-0.5 text-[12px] leading-snug text-muted-foreground">
                            <span className="font-semibold">{movementLabel[m.movementType] ?? m.movementType}</span>
                            {(m.fromWarehouseName || m.toWarehouseName) && <> · {m.fromWarehouseName ?? '\u2014'}{m.toWarehouseName && m.fromWarehouseName ? ' \u2192 ' : ''}{m.fromWarehouseName ? (m.toWarehouseName ?? '') : m.toWarehouseName}</>}
                            {productTypeLabel[m.productType] && <> · {productTypeLabel[m.productType]}</>}
                          </div>
                          {(m.createdBy || m.note) && <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground/80">{m.createdBy}{m.note ? ' \u2014 ' + m.note : ''}</div>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </Panel>
              {cursor ? (
                <button type="button" onClick={loadMore} disabled={loadingMore} data-testid="button-load-more"
                  className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-card text-[14px] font-semibold text-primary active:scale-[.99] disabled:opacity-60">
                  {loadingMore ? 'Yuklanmoqda...' : moreErr ? 'Xato. Qayta urinish' : <>Yana yuklash <ChevronDown className="h-4 w-4" /></>}
                </button>
              ) : <p className="mt-3 text-center text-[11.5px] text-muted-foreground">Ro'yxat oxiri</p>}
            </>
          )}
      </div>
    </div>
  );
}

function Chip({ active, onClick, children, testId }: { active: boolean; onClick: () => void; children: string; testId: string }) {
  return (
    <button type="button" onClick={onClick} data-testid={testId}
      className={cn('h-8 shrink-0 rounded-full border px-3 text-[13px] font-semibold transition-colors',
        active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground/80')}>{children}</button>
  );
}

function Picker({ value, onChange, options, placeholder, testId }: { value: string; onChange: (v: string) => void; options: [string, string][]; placeholder: string; testId: string }) {
  return (
    <div className="relative">
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}
        className={cn('h-10 w-full appearance-none truncate rounded-lg border bg-card pl-3 pr-8 text-[16px] outline-none focus:border-primary', value ? 'border-primary/60 font-semibold' : 'border-input text-muted-foreground')}>
        <option value="">{placeholder}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {value ? (
        <button type="button" onClick={() => onChange('')} aria-label="Tozalash" data-testid={testId + '-clear'} className="absolute right-1.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground"><X className="h-4 w-4" /></button>
      ) : <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />}
    </div>
  );
}
