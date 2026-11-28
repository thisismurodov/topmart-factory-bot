import { Link } from 'wouter';
import { ArrowDownToLine, ArrowUpFromLine, ArrowLeftRight, ShoppingBag, ChevronRight } from 'lucide-react';

const items = [
  { href: '/amal/kirim', title: 'Kirim', sub: 'Joyga mahsulot qabul qilish', Icon: ArrowDownToLine, testId: 'action-kirim' },
  { href: '/amal/chiqim', title: 'Chiqim', sub: 'Joydan mahsulot chiqarish', Icon: ArrowUpFromLine, testId: 'action-chiqim' },
  { href: '/amal/otkazish', title: "O'tkazish", sub: "Bir joydan boshqa joyga", Icon: ArrowLeftRight, testId: 'action-otkazish' },
  { href: '/amal/tashqi-xarid', title: 'Tashqi xarid', sub: 'Top Mart C-03 ga chek bilan kirim', Icon: ShoppingBag, testId: 'action-tashqi' },
];

export default function ActionsPage() {
  return (
    <div className="screen">
      <div className="px-1 pb-3">
        <h1 className="text-[22px] font-extrabold tracking-tight">Amallar</h1>
        <p className="text-[12.5px] text-muted-foreground">Har bir amal botdagi bilan bir xil qoldiqqa yoziladi</p>
      </div>
      <div className="space-y-2">
        {items.map(({ href, title, sub, Icon, testId }, i) => (
          <Link key={href} href={href} data-testid={testId} style={{ animationDelay: i * 40 + 'ms' }}
            className="rise label-tab flex items-center gap-3.5 rounded-xl border border-card-border bg-card px-4 py-3.5 active:bg-muted/70 transition-colors">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[16px] font-bold tracking-tight">{title}</span>
              <span className="block text-[12.5px] text-muted-foreground">{sub}</span>
            </span>
            <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
          </Link>
        ))}
      </div>
    </div>
  );
}
