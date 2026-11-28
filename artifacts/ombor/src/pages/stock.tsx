import { useMemo, useState } from 'react';
import { Warehouse, Truck, Container, Building2, Layers } from 'lucide-react';
import { useStock } from '@/hooks/use-stock';
import { SearchBox, RefreshBtn, RowLink, Panel, SectionLabel, ListSkeleton, Empty, InlineError, Qty } from '@/components/ui-bits';
import { locationTypeLabel, norm, tashkent } from '@/lib/format';

const locIcon: Record<string, typeof Warehouse> = { container: Container, ayvon: Warehouse, vehicle: Truck, department: Building2, general: Layers };

export default function StockPage() {
  const q = useStock();
  const [term, setTerm] = useState('');
  const t = norm(term);

  const results = useMemo(() => {
    if (!q.data || !t) return [];
    return q.data.rows.filter((r) => norm(r.productName).includes(t) || norm(r.sku).includes(t)).slice(0, 200);
  }, [q.data, t]);

  const groups = useMemo(() => {
    const order = ['container', 'ayvon', 'vehicle', 'department', 'general'];
    const m = new Map<string, NonNullable<typeof q.data>['locations']>();
    for (const l of q.data?.locations ?? []) { const k = l.locationType; if (!m.has(k)) m.set(k, []); m.get(k)!.push(l); }
    // Qoldig'i bor joylar yuqorida, bo'shlari pastda (nom tartibi saqlanadi).
    for (const list of m.values()) list.sort((a, b) => Number(b.productCount > 0) - Number(a.productCount > 0));
    return [...m.entries()].sort((a, b) => (order.indexOf(a[0]) + 99) % 99 - (order.indexOf(b[0]) + 99) % 99);
  }, [q.data]);

  return (
    <div className="screen">
      <div className="flex items-end justify-between px-1 pb-2">
        <div>
          <h1 className="text-[22px] font-extrabold tracking-tight">Qoldiqlar</h1>
          <p className="num text-[11.5px] text-muted-foreground" data-testid="text-asof">{q.data ? 'Holat: ' + tashkent(q.data.asOf) : '\u00a0'}</p>
        </div>
        <RefreshBtn onClick={() => q.refetch()} spinning={q.isFetching} />
      </div>
      <SearchBox value={term} onChange={setTerm} placeholder="Mahsulot nomi yoki SKU" testId="input-search-stock" />

      {q.isPending ? (<><SectionLabel>Joylar</SectionLabel><ListSkeleton /></>)
        : q.isError ? <div className="mt-4"><InlineError onRetry={() => q.refetch()} retrying={q.isFetching} /></div>
        : t ? (
          <>
            <SectionLabel right={results.length + ' ta'}>Qidiruv natijasi</SectionLabel>
            {results.length === 0 ? <Empty title="Hech narsa topilmadi" hint={'«' + term.trim() + '» bo\'yicha qoldiq yo\'q'} /> : (
              <Panel>
                {results.map((r, i) => (
                  <RowLink key={r.warehouseId + '-' + r.productId} i={i} href={'/mahsulot/' + r.productId} testId={'row-result-' + r.warehouseId + '-' + r.productId}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14.5px] font-semibold">{r.productName}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                        <span className="num">{r.sku}</span><span>·</span><span className="truncate font-medium text-foreground/80">{r.warehouseName}</span>
                      </div>
                    </div>
                    <Qty unitType={r.unitType} quantity={r.quantity} weightKg={r.weightKg} />
                  </RowLink>
                ))}
              </Panel>
            )}
          </>
        ) : groups.length === 0 ? <div className="mt-4"><Empty title="Joylar yo'q" hint="Hozircha ombor joylari qo'shilmagan" /></div> : (
          groups.map(([type, locs]) => {
            const Icon = locIcon[type] ?? Layers;
            return (
              <div key={type}>
                <SectionLabel right={locs.length + ' joy'}>{locationTypeLabel[type] ?? type}</SectionLabel>
                <Panel>
                  {locs.map((l, i) => (
                    <RowLink key={l.id} i={i} href={'/joy/' + l.id} testId={'row-location-' + l.id}>
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="h-[18px] w-[18px]" /></div>
                      <div className="min-w-0 flex-1 truncate text-[15px] font-semibold">{l.name}</div>
                      <div className="text-right leading-tight">
                        <div className={'num text-[17px] font-semibold ' + (l.productCount ? '' : 'text-muted-foreground/60')}>{l.productCount}</div>
                        <div className="text-[10.5px] text-muted-foreground">mahsulot</div>
                      </div>
                    </RowLink>
                  ))}
                </Panel>
              </div>
            );
          })
        )}
      {!t && q.data && q.data.rows.length > 0 && (
        <p className="mt-4 px-1 text-[11.5px] text-muted-foreground">Jami <span className="num font-semibold text-foreground">{q.data.rows.length}</span> qoldiq qatori.</p>
      )}
    </div>
  );
}
