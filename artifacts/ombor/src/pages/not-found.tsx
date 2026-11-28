import { Link } from 'wouter';

export default function NotFound() {
  return (
    <div className="screen flex flex-col items-center py-16 text-center">
      <div className="num text-[44px] font-bold text-primary">404</div>
      <p className="mt-1 text-[15px] font-semibold">Sahifa topilmadi</p>
      <Link href="/" data-testid="link-home" className="mt-5 rounded-xl bg-primary px-5 py-2.5 text-[14px] font-semibold text-primary-foreground">Qoldiqlarga qaytish</Link>
    </div>
  );
}
