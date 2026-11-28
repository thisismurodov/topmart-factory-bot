type TgWebApp = {
  initData: string;
  colorScheme?: 'light' | 'dark';
  ready: () => void;
  expand: () => void;
  onEvent?: (e: string, cb: () => void) => void;
  BackButton?: { show: () => void; hide: () => void; onClick: (cb: () => void) => void; offClick: (cb: () => void) => void };
  HapticFeedback?: { selectionChanged: () => void };
};
declare global { interface Window { Telegram?: { WebApp?: TgWebApp } } }

export const tg: TgWebApp | undefined = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;
export const initData: string = tg?.initData || '';

function applyTheme() {
  const dark = tg?.colorScheme === 'dark';
  document.documentElement.classList.toggle('dark', dark);
}

export function initTelegram() {
  try {
    tg?.ready();
    tg?.expand();
  } catch { /* ignore */ }
  applyTheme();
  tg?.onEvent?.('themeChanged', applyTheme);
}

export function haptic() {
  try { tg?.HapticFeedback?.selectionChanged(); } catch { /* ignore */ }
}
