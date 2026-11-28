import { createRoot } from 'react-dom/client';
import { setExtraHeadersGetter } from '@workspace/api-client-react';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { initTelegram, initData } from '@/lib/telegram';

import './index.css';

initTelegram();
setExtraHeadersGetter(() => {
  const h: Record<string, string> = {};
  if (initData) h['X-Telegram-Init-Data'] = initData;
  else if (import.meta.env.DEV) {
    const dev = new URLSearchParams(location.search).get('devId') || localStorage.getItem('ombor_dev_id');
    if (dev) { localStorage.setItem('ombor_dev_id', dev); h['X-Ombor-Dev-Id'] = dev; }
  }
  return h;
});

createRoot(document.getElementById('root')!, {
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
