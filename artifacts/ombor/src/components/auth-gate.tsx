import type { ReactNode } from 'react';
import { useGetOmborAppMe, getGetOmborAppMeQueryKey } from '@workspace/api-client-react';
import { Smartphone, ShieldX, CloudOff } from 'lucide-react';
import { errStatus } from '@/lib/format';
import { Shell } from './shell';

function FullState({ icon, title, body, action, testId }: { icon: ReactNode; title: string; body: ReactNode; action?: ReactNode; testId: string }) {
  return (
    <div className="pt-safe flex min-h-[100dvh] items-center justify-center px-6" data-testid={testId}>
      <div className="screen w-full max-w-[340px] text-center">
        <div className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl border border-border bg-card label-tab">{icon}</div>
        <h1 className="text-[20px] font-extrabold tracking-tight">{title}</h1>
        <div className="mt-2 text-[14px] leading-relaxed text-muted-foreground">{body}</div>
        {action && <div className="mt-6">{action}</div>}
        <p className="mt-10 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">Diyor Mahsulotlari</p>
      </div>
    </div>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const me = useGetOmborAppMe({
    query: {
      queryKey: getGetOmborAppMeQueryKey(),
      staleTime: 5 * 60 * 1000,
      retry: (n, e) => { const s = errStatus(e); return s !== 401 && s !== 403 && n < 1; },
    },
  });

  if (me.isPending) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-3" data-testid="state-loading">
        <div className="grid h-12 w-12 place-items-center rounded-xl bg-primary text-[14px] font-extrabold text-primary-foreground animate-pulse">DM</div>
        <p className="text-[13px] text-muted-foreground">Ombor ochilmoqda...</p>
      </div>
    );
  }
  if (me.isError) {
    const s = errStatus(me.error);
    if (s === 401) {
      return <FullState testId="state-401" icon={<Smartphone className="h-7 w-7 text-primary" />} title="Telegram orqali oching"
        body={<>Bu ilova faqat Telegram ombor boti ichida ishlaydi. Botda <b className="text-foreground">«📱 Ilovani ochish»</b> tugmasini bosing.</>} />;
    }
    if (s === 403) {
      return <FullState testId="state-403" icon={<ShieldX className="h-7 w-7 text-destructive" />} title="Ruxsat yo'q"
        body="Ilovadan faqat admin va omborchilar foydalana oladi. Kirish kerak bo'lsa, administratorga murojaat qiling." />;
    }
    return <FullState testId="state-network" icon={<CloudOff className="h-7 w-7 text-destructive" />} title="Server bilan aloqa yo'q"
      body={s === 503 ? "Server vaqtincha ishlamayapti. Birozdan so'ng qayta urining." : "Internet aloqasini tekshirib, qayta urining."}
      action={<button type="button" data-testid="button-retry-me" onClick={() => me.refetch()} disabled={me.isFetching}
        className="h-11 w-full rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground active:scale-[.98] disabled:opacity-60">
        {me.isFetching ? 'Yuklanmoqda...' : 'Qayta urinish'}</button>} />;
  }
  return <Shell me={me.data}>{children}</Shell>;
}
