import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { ApiError, isForcedDemo } from './api/client';
import { useSession } from './api/queries';
import { DemoBanner } from './components/DemoBanner';
import { Hoot } from './components/Hoot';
import { AppProvider } from './context/AppContext';
import { ActionsPage } from './pages/ActionsPage';
import { AgentsPage } from './pages/AgentsPage';
import { AppsPage } from './pages/AppsPage';
import { AssistantPage } from './pages/AssistantPage';
import { BackupsPage } from './pages/BackupsPage';
import { HostDetailPage } from './pages/HostDetailPage';
import { HostsPage } from './pages/HostsPage';
import { LoginPage, LoginSurface } from './pages/LoginPage';
import { LogsPage } from './pages/LogsPage';
import { MonitorsPage } from './pages/MonitorsPage';
import { NetworkPage } from './pages/NetworkPage';
import { OverviewPage } from './pages/OverviewPage';
import { ServicesPage } from './pages/ServicesPage';
import { SettingsPage } from './pages/SettingsPage';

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
        <Outlet />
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
