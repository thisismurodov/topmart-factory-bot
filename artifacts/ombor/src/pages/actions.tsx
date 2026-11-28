import { Link } from 'wouter';
import { ArrowDownToLine, ArrowUpFromLine, ArrowLeftRight, ShoppingBag } from 'lucide-react';

const items = [
  { href: '/amal/kirim', title: 'Kirim', sub: 'Qabul qilish', Icon: ArrowDownToLine, testId: 'action-kirim' },
  { href: '/amal/chiqim', title: 'Chiqim', sub: 'Chiqarish', Icon: ArrowUpFromLine, testId: 'action-chiqim' },
  { href: '/amal/otkazish', title: "O'tkazish", sub: 'Joydan joyga', Icon: ArrowLeftRight, testId: 'action-otkazish' },
  { href: '/amal/tashqi-xarid', title: 'Tashqi xarid', sub: 'C-03 ga chek bilan', Icon: ShoppingBag, testId: 'action-tashqi' },
];

export default function ActionsPage() {
  return (
    <div className="screen">
      <h1 className="px-1 pb-3 text-[22px] font-extrabold tracking-tight">Amallar</h1>
      <div className="grid grid-cols-2 gap-2.5">
        {items.map(({ href, title, sub, Icon, testId }, i) => (
          <Link key={href} href={href} data-testid={testId} style={{ animationDelay: i * 40 + 'ms' }}
            className="rise flex aspect-[1/0.9] flex-col justify-between rounded-2xl border border-card-border bg-card p-4 transition-colors active:bg-muted/70">
            <span className="grid h-12 w-12 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="h-6 w-6" /></span>
            <span>
              <span className="block text-[17px] font-bold tracking-tight">{title}</span>
              <span className="block text-[12.5px] text-muted-foreground">{sub}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
