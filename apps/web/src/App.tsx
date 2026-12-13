import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { ApiError, isForcedDemo } from './api/client';
import { useSession } from './api/queries';
import { DemoBanner } from './components/DemoBanner';
import { Hoot } from './components/Hoot';
import { AppProvider } from './context/AppContext';
import { LoginPage, LoginSurface } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';

const AgentsPage = lazy(() => import('./pages/AgentsPage').then((m) => ({ default: m.AgentsPage })));
const ActionsPage = lazy(() => import('./pages/ActionsPage').then((m) => ({ default: m.ActionsPage })));
const AppsPage = lazy(() => import('./pages/AppsPage').then((m) => ({ default: m.AppsPage })));
const AssistantPage = lazy(() => import('./pages/AssistantPage').then((m) => ({ default: m.AssistantPage })));
const BackupsPage = lazy(() => import('./pages/BackupsPage').then((m) => ({ default: m.BackupsPage })));
const HostDetailPage = lazy(() => import('./pages/HostDetailPage').then((m) => ({ default: m.HostDetailPage })));
const HostsPage = lazy(() => import('./pages/HostsPage').then((m) => ({ default: m.HostsPage })));
const LogsPage = lazy(() => import('./pages/LogsPage').then((m) => ({ default: m.LogsPage })));
const MonitorsPage = lazy(() => import('./pages/MonitorsPage').then((m) => ({ default: m.MonitorsPage })));
const NetworkPage = lazy(() => import('./pages/NetworkPage').then((m) => ({ default: m.NetworkPage })));
const SecurityPage = lazy(() => import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage })));
const ServicesPage = lazy(() => import('./pages/ServicesPage').then((m) => ({ default: m.ServicesPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function AuthGate() {
  const { data, error, refetch } = useSession();
  if (data) {
    return (
      <AppProvider>
        <Suspense
          fallback={
            <div className="kw-loading" role="status">
              <Hoot mood="thinking" size={64} />
              Loading…
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </AppProvider>
    );
  }
  const unavailable = error && !(error instanceof ApiError && error.status === 401);
  return (
    <LoginSurface>
      {unavailable ? (
        <div className="tile login-card">
          <Hoot mood="concerned" size={96} />
          <p>Could not check your session.</p>
          <button className="btn primary" type="button" onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <Hoot mood="sleepy" size={96} />
      )}
    </LoginSurface>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <DemoBanner />
        <Routes>
          <Route path="/login" element={isForcedDemo() ? <Navigate to="/" replace /> : <LoginPage />} />
          <Route element={<AuthGate />}>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/apps" element={<AppsPage />} />
            <Route path="/hosts" element={<HostsPage />} />
            <Route path="/hosts/:id" element={<HostDetailPage />} />
            <Route path="/security" element={<SecurityPage />} />
            <Route path="/services" element={<ServicesPage />} />
            <Route path="/monitors" element={<MonitorsPage />} />
            <Route path="/backups" element={<BackupsPage />} />
            <Route path="/settings" element={<SettingsPage />} />

            <Route path="/network" element={<NetworkPage />} />
            <Route path="/logs" element={<LogsPage />} />
            <Route path="/actions" element={<ActionsPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/assistant" element={<AssistantPage />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
