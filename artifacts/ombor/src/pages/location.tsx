import { useMemo, useState } from 'react';
import { useParams, Link } from 'wouter';
import { History } from 'lucide-react';
import { useStock } from '@/hooks/use-stock';
import { SearchBox, RefreshBtn, RowLink, Panel, SectionLabel, ListSkeleton, Empty, InlineError, Qty, TypeTag } from '@/components/ui-bits';
import { locationTypeLabel, norm, fmtNum } from '@/lib/format';

export default function LocationPage() {
  const { id } = useParams<{ id: string }>();
  const wid = Number(id);
  const q = useStock();
  const [term, setTerm] = useState('');
  const t = norm(term);
  const loc = q.data?.locations.find((l) => l.id === wid);
  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => r.warehouseId === wid).sort((a, b) => a.productName.localeCompare(b.productName)), [q.data, wid]);
  const shown = useMemo(() => (t ? rows.filter((r) => norm(r.productName).includes(t) || norm(r.sku).includes(t)) : rows), [rows, t]);
  const totalKg = rows.reduce((s, r) => s + r.weightKg, 0);
  const totalBags = rows.filter((r) => r.unitType === 'kg').reduce((s, r) => s + r.quantity, 0);

  return (
    <div className="screen">
      {q.isPending ? (<><div className="skel mb-3 h-20" /><ListSkeleton /></>)
        : q.isError ? <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} />
        : !loc ? <Empty title="Joy topilmadi" hint="Bu joy o'chirilgan yoki mavjud emas" /> : (
          <>
            <div className="label-tab mb-3 rounded-xl border border-card-border bg-card px-4 py-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{locationTypeLabel[loc.locationType] ?? loc.locationType}</div>
                  <h1 className="truncate text-[21px] font-extrabold tracking-tight" data-testid="text-location-name">{loc.name}</h1>
                </div>
                <RefreshBtn onClick={() => q.refetch()} spinning={q.isFetching} />
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 border-t border-border pt-2">
                <Stat label="Mahsulot" value={String(rows.length)} />
                <Stat label="Qop" value={fmtNum(totalBags, 0)} />
                <Stat label="Jami kg" value={fmtNum(totalKg)} />
              </div>
              <Link href={'/tarix?warehouseId=' + loc.id} data-testid="link-location-history" className="mt-2 inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary">
                <History className="h-4 w-4" />Shu joy tarixi
              </Link>
            </div>
            {rows.length > 0 && <SearchBox value={term} onChange={setTerm} placeholder="Shu joyda qidirish" testId="input-search-location" />}
            <SectionLabel right={shown.length + ' ta'}>Mahsulotlar</SectionLabel>
            {rows.length === 0 ? <Empty title="Bu joy bo'sh" hint="Hozircha qoldiq yo'q" />
              : shown.length === 0 ? <Empty title="Topilmadi" hint="Boshqa nom yoki SKU kiriting" /> : (
              <Panel>
                {shown.map((r, i) => (
                  <RowLink key={r.productId} i={i} href={'/mahsulot/' + r.productId} testId={'row-product-' + r.productId}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14.5px] font-semibold">{r.productName}</div>
                      <div className="mt-0.5 flex items-center gap-1.5"><span className="num text-[12px] text-muted-foreground">{r.sku}</span><TypeTag t={r.productType} /></div>
                    </div>
                    <Qty unitType={r.unitType} quantity={r.quantity} weightKg={r.weightKg} />
                  </RowLink>
                ))}
              </Panel>
            )}
          </>
        )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><div className="text-[10.5px] text-muted-foreground">{label}</div><div className="num text-[16px] font-semibold">{value}</div></div>;
}
