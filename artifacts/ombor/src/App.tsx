import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import StockPage from '@/pages/stock';
import LocationPage from '@/pages/location';
import ProductPage from '@/pages/product';
import HistoryPage from '@/pages/history';
import ActionsPage from '@/pages/actions';
import MovePage from '@/pages/move';
import ExternalPurchasePage from '@/pages/external';
import SalesPage, { SaleDetailPage } from '@/pages/sales';
import SaleNewPage from '@/pages/sale-new';
import DebtsPage, { CustomerDebtsPage } from '@/pages/debts';
import { AuthGate } from '@/components/auth-gate';
import { Route, Switch, useLocation, Router as WouterRouter } from 'wouter';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

function Router() {
  return (
    <AuthGate>
      <RoutedErrorBoundary>
        <Switch>
          <Route path="/" component={StockPage} />
          <Route path="/joy/:id" component={LocationPage} />
          <Route path="/mahsulot/:id" component={ProductPage} />
          <Route path="/tarix" component={HistoryPage} />
          <Route path="/amal" component={ActionsPage} />
          <Route path="/amal/tashqi-xarid" component={ExternalPurchasePage} />
          <Route path="/amal/:type" component={MovePage} />
          <Route path="/savdo" component={SalesPage} />
          <Route path="/savdo/yangi" component={SaleNewPage} />
          <Route path="/savdo/nasiya" component={DebtsPage} />
          <Route path="/savdo/nasiya/:customerId" component={CustomerDebtsPage} />
          <Route path="/savdo/:id" component={SaleDetailPage} />
          <Route component={NotFound} />
        </Switch>
      </RoutedErrorBoundary>
    </AuthGate>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}><div key={location}>{children}</div></ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
