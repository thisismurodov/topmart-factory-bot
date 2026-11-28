import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { Boxes, History, ClipboardPen, Banknote } from 'lucide-react';
import type { OmborAppMe } from '@workspace/api-client-react';
import { tg } from '@/lib/telegram';
import { cn } from '@/lib/utils';

function useTgBackButton() {
  const [loc] = useLocation();
  useEffect(() => {
    const bb = tg?.BackButton;
    if (!bb) return;
    const back = () => window.history.back();
    if (loc !== '/' && loc !== '/tarix' && loc !== '/amal' && loc !== '/savdo') { bb.show(); bb.onClick(back); } else bb.hide();
    return () => { bb.offClick(back); };
  }, [loc]);
}

export function Shell({ me, children }: { me: OmborAppMe; children: ReactNode }) {
  const [loc] = useLocation();
  useTgBackButton();
  const initials = me.name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
  const tabs = [
    { href: '/', label: 'Qoldiq', Icon: Boxes, active: loc !== '/tarix' && !loc.startsWith('/amal') && !loc.startsWith('/savdo'), testId: 'nav-stock' },
    { href: '/amal', label: 'Amallar', Icon: ClipboardPen, active: loc.startsWith('/amal'), testId: 'nav-actions' },
    // Savdo va nasiya — bot kabi faqat admin uchun (server ham 403 qaytaradi).
    ...(me.role === 'admin' ? [{ href: '/savdo', label: 'Savdo', Icon: Banknote, active: loc.startsWith('/savdo'), testId: 'nav-sales' }] : []),
    { href: '/tarix', label: 'Tarix', Icon: History, active: loc === '/tarix', testId: 'nav-history' },
  ];
  return (
    <div className="mx-auto flex min-h-[100dvh] max-w-[480px] flex-col">
      <header className="pt-safe sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur">
        <div className="flex items-center gap-2.5 px-4 py-2.5">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-[11px] font-extrabold tracking-tight text-primary-foreground">TM</div>
          <div className="flex-1 leading-tight">
            <div className="text-[15px] font-extrabold tracking-tight">TopMart <span className="text-primary">Ombor</span></div>
            <div className="text-[11px] text-muted-foreground">Ombor daftari</div>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-border bg-card py-1 pl-1 pr-2.5" data-testid="text-user">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[10px] font-bold text-accent-foreground">{initials || 'U'}</span>
            <span className="max-w-[96px] truncate text-[12px] font-semibold">{me.name}</span>
            <span className="rounded bg-muted px-1 text-[10px] font-bold uppercase text-muted-foreground" data-testid="text-role">{me.role}</span>
          </div>
        </div>
      </header>
      <main className="flex-1 px-3 pb-24 pt-3">{children}</main>
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card/95 backdrop-blur">
        <div className={cn('mx-auto grid max-w-[480px] gap-1.5 px-3 py-2', tabs.length > 3 ? 'grid-cols-4' : 'grid-cols-3')}>
          {tabs.map(({ href, label, Icon, active, testId }) => (
            <Link key={href} href={href} data-testid={testId}
              className={cn('flex h-11 items-center justify-center rounded-xl font-semibold transition-colors',
                tabs.length > 3 ? 'flex-col gap-0.5 text-[11.5px]' : 'gap-2 text-[14px]',
                active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground active:bg-muted')}>
              <Icon className="h-[18px] w-[18px]" />{label}
            </Link>
          ))}
        </div>
      </nav>
    </div>
  );
}
