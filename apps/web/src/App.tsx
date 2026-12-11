import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { AppsPage } from './pages/AppsPage';
import { BackupsPage } from './pages/BackupsPage';
import { HostDetailPage } from './pages/HostDetailPage';
import { HostsPage } from './pages/HostsPage';
import { MonitorsPage } from './pages/MonitorsPage';
import { OverviewPage } from './pages/OverviewPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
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

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppProvider>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/apps" element={<AppsPage />} />
            <Route path="/hosts" element={<HostsPage />} />
            <Route path="/hosts/:id" element={<HostDetailPage />} />
            <Route path="/services" element={<ServicesPage />} />
            <Route path="/monitors" element={<MonitorsPage />} />
            <Route path="/backups" element={<BackupsPage />} />
            <Route path="/settings" element={<SettingsPage />} />

            {/* Phase 2–4 placeholders */}
            <Route path="/network" element={<PlaceholderPage title="Network" phase={2} />} />
            <Route path="/logs" element={<PlaceholderPage title="Logs" phase={2} />} />
            <Route path="/actions" element={<PlaceholderPage title="Actions" phase={3} />} />
            <Route path="/agents" element={<PlaceholderPage title="Agents" phase={4} />} />
            <Route path="/assistant" element={<PlaceholderPage title="Assistant" phase={4} />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AppProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
