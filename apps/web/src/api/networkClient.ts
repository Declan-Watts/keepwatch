import type { LogsQuery, LogsView, NetworkRoutes, NetworkView } from '@keepwatch/shared';
import { buildLogsQueryParams } from '../lib/network';
import { apiClient, getDemoSet, getRuntimeMode } from './client';
import { getDemoLogs, getDemoNetwork, runDemoProbe } from './demoStore';

export type Phase2Response<T> = { status: 'ready'; data: T } | { status: 'collecting' };

async function fetchPhase2<T>(url: string, demoCall: () => T): Promise<Phase2Response<T>> {
  if (getRuntimeMode() === 'demo') {
    return { status: 'ready', data: demoCall() };
  }

  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 404 || res.status === 501) {
      // Live server does not expose phase-2 routes yet: show calm "collecting" state, never demo data.
      return { status: 'collecting' };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (res.ok && contentType.includes('application/json')) {
      return { status: 'ready', data: (await res.json()) as T };
    }
    // Non-JSON / 5xx proxy error when backend is not running: let health probe decide demo vs live.
    await apiClient.getHealth();
    if (getRuntimeMode() === 'demo') {
      return { status: 'ready', data: demoCall() };
    }
    return { status: 'collecting' };
  } catch {
    await apiClient.getHealth();
    if (getRuntimeMode() === 'demo') {
      return { status: 'ready', data: demoCall() };
    }
    return { status: 'collecting' };
  }
}

export const networkApiClient = {
  getNetwork(): Promise<Phase2Response<NetworkView>> {
    return fetchPhase2<NetworkRoutes['GET /api/network']>('/api/network', () => getDemoNetwork(getDemoSet()));
  },

  async probeNetwork(): Promise<NetworkRoutes['POST /api/network/probe']> {
    if (getRuntimeMode() === 'demo') {
      return runDemoProbe(getDemoSet());
    }
    try {
      const res = await fetch('/api/network/probe', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
      if (res.status === 404 || res.status === 501) {
        return { started: false };
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (res.ok && contentType.includes('application/json')) {
        return (await res.json()) as NetworkRoutes['POST /api/network/probe'];
      }
      return { started: false };
    } catch {
      return { started: false };
    }
  },

  getLogs(query: LogsQuery = {}): Promise<Phase2Response<LogsView>> {
    const qs = buildLogsQueryParams(query).toString();
    const url = qs ? `/api/logs?${qs}` : '/api/logs';
    return fetchPhase2<NetworkRoutes['GET /api/logs']>(url, () => getDemoLogs(getDemoSet(), query));
  },
};
