import type { ReactNode } from 'react';
import { CheckCircle2, AlertTriangle, Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

export function NumField({ label, value, onChange, unit, testId, invalid, hint, step = 1, decimal = true }: {
  label: string; value: string; onChange: (v: string) => void; unit: string; testId: string;
  invalid?: boolean; hint?: ReactNode; step?: number; decimal?: boolean;
}) {
  const bump = (d: number) => {
    const n = Number((value || '0').replace(',', '.'));
    if (!Number.isFinite(n)) return;
    onChange(String(Math.max(0, +(n + d).toFixed(4))));
  };
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-semibold text-muted-foreground">{label}</span>
      <div className={cn('flex h-12 items-center rounded-xl border bg-card transition focus-within:ring-2',
        invalid ? 'border-destructive focus-within:ring-destructive/20' : 'border-input focus-within:border-primary focus-within:ring-primary/20')}>
        <button type="button" onClick={() => bump(-step)} aria-label="Kamaytirish" data-testid={testId + '-minus'}
          className="grid h-full w-11 place-items-center text-muted-foreground active:text-foreground"><Minus className="h-4 w-4" /></button>
        <input value={value} onChange={(e) => onChange(e.target.value)} inputMode={decimal ? 'decimal' : 'numeric'}
          data-testid={testId} placeholder="0"
          className="num h-full min-w-0 flex-1 bg-transparent text-center text-[18px] font-semibold outline-none" />
        <span className="w-10 text-[12px] font-semibold text-muted-foreground">{unit}</span>
        <button type="button" onClick={() => bump(step)} aria-label="Oshirish" data-testid={testId + '-plus'}
          className="grid h-full w-11 place-items-center text-muted-foreground active:text-foreground"><Plus className="h-4 w-4" /></button>
      </div>
      {hint && <span className={cn('mt-1 block text-[12px]', invalid ? 'text-destructive' : 'text-muted-foreground')}>{hint}</span>}
    </label>
  );
}

export function TextField({ label, value, onChange, testId, placeholder, invalid }: {
  label: string; value: string; onChange: (v: string) => void; testId: string; placeholder?: string; invalid?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-semibold text-muted-foreground">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} data-testid={testId}
        className={cn('h-12 w-full rounded-xl border bg-card px-3.5 text-[16px] outline-none transition focus:ring-2',
          invalid ? 'border-destructive focus:ring-destructive/20' : 'border-input focus:border-primary focus:ring-primary/20')} />
    </label>
  );
}

export function PrimaryBtn({ children, onClick, disabled, testId, tone = 'primary' }: {
  children: ReactNode; onClick: () => void; disabled?: boolean; testId: string; tone?: 'primary' | 'muted';
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} data-testid={testId}
      className={cn('flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[15px] font-bold transition active:scale-[.98] disabled:opacity-50 disabled:active:scale-100',
        tone === 'primary' ? 'bg-primary text-primary-foreground' : 'border border-border bg-card text-foreground')}>
      {children}
    </button>
  );
}

export function ErrorNote({ text, testId = 'text-write-error' }: { text: string; testId?: string }) {
  return (
    <div className="rise flex gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-[13.5px]" data-testid={testId} role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <span>{text}</span>
    </div>
  );
}

export function Done({ title, body, children }: { title: string; body: ReactNode; children?: ReactNode }) {
  return (
    <div className="screen flex flex-col items-center px-2 pt-8 text-center" data-testid="state-done">
      <div className="mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-primary/10"><CheckCircle2 className="h-8 w-8 text-primary" /></div>
      <h1 className="text-[21px] font-extrabold tracking-tight">{title}</h1>
      <div className="mt-1.5 text-[14px] text-muted-foreground">{body}</div>
      <div className="mt-6 w-full space-y-2">{children}</div>
    </div>
  );
}

/** Pastki tugma paneli. `sticky` — sahifa oqimida joy egallaydi, shuning uchun ro'yxatning
 *  oxirgi qatorlarini yopib qo'ymaydi (fixed bo'lganda iOS klaviaturadan keyin o'rtada qolib ketardi). */
export function StickyBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-10 -mx-3 mt-4 border-t border-border bg-background/95 px-3 py-2.5 backdrop-blur">
      {children}
    </div>
  );
}
