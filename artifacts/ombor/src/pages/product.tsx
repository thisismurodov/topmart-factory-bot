import { useMemo } from 'react';
import { useParams, Link } from 'wouter';
import { History } from 'lucide-react';
import { useStock } from '@/hooks/use-stock';
import { RefreshBtn, RowLink, Panel, SectionLabel, ListSkeleton, Empty, InlineError, Qty, TypeTag } from '@/components/ui-bits';
import { locationTypeLabel, qtyParts, tashkent } from '@/lib/format';

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const pid = Number(id);
  const q = useStock();
  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => r.productId === pid).sort((a, b) => b.weightKg - a.weightKg || b.quantity - a.quantity), [q.data, pid]);
  const p = rows[0];
  const totQ = rows.reduce((s, r) => s + r.quantity, 0);
  const totKg = rows.reduce((s, r) => s + r.weightKg, 0);
  const tot = p ? qtyParts(p.unitType, totQ, totKg) : null;

  return (
    <div className="screen">
      {q.isPending ? (<><div className="skel mb-3 h-28" /><ListSkeleton rows={4} /></>)
        : q.isError ? <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} />
        : !p || !tot ? <Empty title="Qoldiq yo'q" hint="Bu mahsulot hozir hech bir joyda yo'q" /> : (
          <>
            <div className="label-tab rounded-xl border border-card-border bg-card px-4 py-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5"><span className="num text-[12px] text-muted-foreground" data-testid="text-sku">{p.sku}</span><TypeTag t={p.productType} /></div>
                  <h1 className="mt-0.5 text-[19px] font-extrabold leading-snug tracking-tight" data-testid="text-product-name">{p.productName}</h1>
                </div>
                <RefreshBtn onClick={() => q.refetch()} spinning={q.isFetching} />
              </div>
              <div className="mt-3 flex items-end justify-between border-t border-border pt-2.5">
                <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Jami</div>
                <div className="text-right" data-testid="text-total">
                  <span className="num text-[26px] font-bold text-primary">{tot.main}</span><span className="ml-1 text-[13px] font-semibold text-muted-foreground">{tot.mainUnit}</span>
                  {tot.sub && <div className="num text-[13px] text-muted-foreground">{tot.sub}</div>}
                </div>
              </div>
              <Link href={'/tarix?productId=' + pid} data-testid="link-product-history" className="mt-1 inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary">
                <History className="h-4 w-4" />Mahsulot tarixi
              </Link>
            </div>
            <SectionLabel right={rows.length + ' joy'}>Joylashuv</SectionLabel>
            <Panel>
              {rows.map((r, i) => (
                <RowLink key={r.warehouseId} i={i} href={'/joy/' + r.warehouseId} testId={'row-holding-' + r.warehouseId}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{r.warehouseName}</div>
                    <div className="text-[12px] text-muted-foreground">{locationTypeLabel[r.locationType] ?? r.locationType}{r.updatedAt && <span className="num"> · {tashkent(r.updatedAt)}</span>}</div>
                  </div>
                  <Qty unitType={r.unitType} quantity={r.quantity} weightKg={r.weightKg} />
                </RowLink>
              ))}
            </Panel>
          </>
        )}
    </div>
  );
}
