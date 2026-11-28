import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import ActionsPage from '@/pages/actions';
import MovePage from '@/pages/move';
import IssuePage from '@/pages/issue';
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
          <Route path="/" component={ActionsPage} />
          <Route path="/amal" component={ActionsPage} />
          <Route path="/amal/tashqi-xarid" component={ExternalPurchasePage} />
          <Route path="/amal/chiqim/maqsad" component={IssuePage} />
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
