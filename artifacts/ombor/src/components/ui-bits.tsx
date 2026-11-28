import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { RefreshCw, Search, X, ChevronRight, CloudOff, PackageOpen } from 'lucide-react';
import { qtyParts, productTypeLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

export function Qty({ unitType, quantity, weightKg, className }: { unitType: string; quantity: number; weightKg: number; className?: string }) {
  const p = qtyParts(unitType, quantity, weightKg);
  return (
    <div className={cn('text-right leading-tight shrink-0', className)}>
      <div className="num text-[17px] font-semibold">{p.main}<span className="ml-1 text-[12px] font-medium text-muted-foreground">{p.mainUnit}</span></div>
      {p.sub && <div className="num text-[12px] text-muted-foreground">{p.sub}</div>}
    </div>
  );
}

const typeTone: Record<string, string> = {
  finished: 'bg-primary/10 text-primary',
  'pre-finished': 'bg-accent/20 text-accent-foreground dark:text-accent',
  raw: 'bg-muted text-muted-foreground',
};
export function TypeTag({ t }: { t: string }) {
  return <span className={cn('inline-block rounded px-1.5 py-[1px] text-[10.5px] font-semibold uppercase tracking-wide', typeTone[t] ?? typeTone.raw)}>{productTypeLabel[t] ?? t}</span>;
}

export function SearchBox({ value, onChange, placeholder, testId }: { value: string; onChange: (v: string) => void; placeholder: string; testId: string }) {
  return (
    <label className="relative flex items-center">
      <Search className="absolute left-3 h-[18px] w-[18px] text-muted-foreground" />
      <input
        type="search" inputMode="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        data-testid={testId}
        className="h-11 w-full rounded-xl border border-input bg-card pl-10 pr-10 text-[16px] outline-none placeholder:text-muted-foreground/80 focus:border-primary focus:ring-2 focus:ring-primary/20 transition"
      />
      {value && (
        <button type="button" onClick={() => onChange('')} data-testid={testId + '-clear'} className="absolute right-2 grid h-7 w-7 place-items-center rounded-full bg-muted text-muted-foreground" aria-label="Tozalash">
          <X className="h-4 w-4" />
        </button>
      )}
    </label>
  );
}

export function RefreshBtn({ onClick, spinning }: { onClick: () => void; spinning: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={spinning} data-testid="button-refresh" aria-label="Yangilash"
      className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-card text-foreground active:scale-95 transition disabled:opacity-60">
      <RefreshCw className={cn('h-4 w-4', spinning && 'animate-spin')} />
    </button>
  );
}

export function RowLink({ href, children, i, testId }: { href: string; children: ReactNode; i: number; testId: string }) {
  return (
    <Link href={href} data-testid={testId} style={{ animationDelay: Math.min(i, 14) * 22 + 'ms' }}
      className="rise flex items-center gap-3 px-3.5 py-2.5 active:bg-muted/70 transition-colors">
      {children}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60" />
    </Link>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('overflow-hidden rounded-xl border border-card-border bg-card divide-y divide-border', className)}>{children}</div>;
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-1.5 mt-4 flex items-baseline justify-between px-1">
      <h2 className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{children}</h2>
      {right && <span className="num text-[11px] text-muted-foreground">{right}</span>}
    </div>
  );
}

export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <Panel>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3.5 py-3">
          <div className="flex-1 space-y-1.5"><div className="skel h-3.5" style={{ width: 40 + ((i * 37) % 45) + '%' }} /><div className="skel h-2.5 w-1/4" /></div>
          <div className="skel h-4 w-14" />
        </div>
      ))}
    </Panel>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rise flex flex-col items-center rounded-xl border border-dashed border-border px-6 py-10 text-center" data-testid="state-empty">
      <div className="mb-3 grid h-12 w-12 place-items-center rounded-xl bg-muted"><PackageOpen className="h-6 w-6 text-muted-foreground" /></div>
      <p className="text-[15px] font-semibold">{title}</p>
      {hint && <p className="mt-1 text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function InlineError({ onRetry, retrying }: { onRetry: () => void; retrying?: boolean }) {
  return (
    <div className="rise flex flex-col items-center rounded-xl border border-destructive/30 bg-destructive/5 px-6 py-8 text-center" data-testid="state-error">
      <CloudOff className="mb-2 h-6 w-6 text-destructive" />
      <p className="text-[15px] font-semibold">Ma'lumot yuklanmadi</p>
      <p className="mt-1 text-[13px] text-muted-foreground">Internet aloqasini tekshirib, qayta urining.</p>
      <button type="button" onClick={onRetry} disabled={retrying} data-testid="button-retry"
        className="mt-4 h-10 rounded-lg bg-primary px-5 text-[14px] font-semibold text-primary-foreground active:scale-[.98] disabled:opacity-60">
        {retrying ? 'Yuklanmoqda...' : 'Qayta urinish'}
      </button>
    </div>
  );
}
