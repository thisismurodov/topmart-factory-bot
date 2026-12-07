import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEffect } from "react";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import Batches from "@/pages/batches";
import Workers from "@/pages/workers";
import Products from "@/pages/products";
import Salary from "@/pages/salary";
import Payroll from "@/pages/payroll";
import Customers from "@/pages/customers";
import Sales from "@/pages/sales";
import Inventory from "@/pages/inventory";
import IshJarayoni from "@/pages/ish-jarayoni";
import FlowMapPage from "@/pages/flow-map";
import YardPage from "@/pages/yard";
import ProductionOrdersPage from "@/pages/production-orders";
import Debts from "@/pages/debts";
import Reports from "@/pages/reports";
import AiPage from "@/pages/ai";
import Packers from "@/pages/packers";
import RawMaterials from "@/pages/raw-materials";
import AuditLog from "@/pages/audit";
import Distribution from "@/pages/distribution";
import Finance from "@/pages/finance";
import Login from "@/pages/login";
import { Layout } from "@/components/layout";
import { setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react";
const AUTH_TOKEN_KEY = "topmart_auth_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(AUTH_TOKEN_KEY);
}
export function storeToken(token: string): void {
  localStorage.setItem(AUTH_TOKEN_KEY, token);
}
export function clearToken(): void {
  localStorage.removeItem(AUTH_TOKEN_KEY);
}

setBaseUrl(import.meta.env.VITE_API_URL ?? null);
setAuthTokenGetter(() => getStoredToken());

export async function authFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  const token = getStoredToken();
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string> ?? {}) };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(url, { ...opts, headers });
  if (res.status === 401) {
    clearToken();
    window.location.href = "/dashboard/login";
  }
  return res;
}

const queryClient = new QueryClient();

function RedirectToDashboard() {
  const [, setLocation] = useLocation();
  useEffect(() => { setLocation("/dashboard"); }, [setLocation]);
  return null;
}

function Router() {
  return (
    <Switch>
      <Route path="/login" component={Login} />
      <Route path="/">
        <RedirectToDashboard />
      </Route>
      <Route>
        <Layout>
          <Switch>
            <Route path="/dashboard" component={Dashboard} />
            <Route path="/batches" component={Batches} />
            <Route path="/workers" component={Workers} />
            <Route path="/products" component={Products} />
            <Route path="/salary" component={Salary} />
            <Route path="/payroll" component={Payroll} />
            <Route path="/customers" component={Customers} />
            <Route path="/sales" component={Sales} />
            <Route path="/inventory" component={Inventory} />
            <Route path="/hovli" component={YardPage} />
            <Route path="/ish-jarayoni" component={IshJarayoni} />
            <Route path="/flow-map" component={FlowMapPage} />
            <Route path="/production-orders" component={ProductionOrdersPage} />
            <Route path="/debts" component={Debts} />
            <Route path="/packers" component={Packers} />
            <Route path="/raw-materials" component={RawMaterials} />
            <Route path="/reports" component={Reports} />
            <Route path="/ai" component={AiPage} />
            <Route path="/distribution" component={Distribution} />
            <Route path="/finance" component={Finance} />
            <Route path="/audit" component={AuditLog} />
            <Route component={NotFound} />
          </Switch>
        </Layout>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
