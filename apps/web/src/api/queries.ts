import type { KeepwatchEvent, LogsQuery } from '@keepwatch/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { apiClient } from './client';
import type { CreateAppInput, PatchAppInput } from './demoStore';
import { networkApiClient } from './networkClient';

export const queryKeys = {
  session: ['session'] as const,
  health: ['health'] as const,
  overview: ['overview'] as const,
  hosts: ['hosts'] as const,
  host: (id: string) => ['hosts', id] as const,
  services: ['services'] as const,
  apps: ['apps'] as const,
  monitors: ['monitors'] as const,
  backups: ['backups'] as const,
  findings: ['findings'] as const,
  collectors: ['collectors'] as const,
  network: ['network'] as const,
  logs: (query: LogsQuery) => ['logs', query] as const,
};

export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: apiClient.getSession,
    staleTime: Infinity,
    retry: false,
  });
}

/** Server health and mode. Fetching it also tells the client whether the server runs in demo or live mode. */
export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: () => apiClient.getHealth(),
    staleTime: 60_000,
    retry: false,
  });
}

export function useOverview() {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: () => apiClient.getOverview(),
    staleTime: 15_000,
  });
}

export function useHosts() {
  return useQuery({
    queryKey: queryKeys.hosts,
    queryFn: () => apiClient.getHosts(),
    staleTime: 15_000,
  });
}

export function useHostDetail(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.host(id ?? ''),
    queryFn: () => apiClient.getHostDetail(id ?? ''),
    enabled: Boolean(id),
    staleTime: 15_000,
  });
}

export function useServices() {
  return useQuery({
    queryKey: queryKeys.services,
    queryFn: () => apiClient.getServices(),
    staleTime: 15_000,
  });
}

export function useApps() {
  return useQuery({
    queryKey: queryKeys.apps,
    queryFn: () => apiClient.getApps(),
    staleTime: 15_000,
  });
}

export function useMonitors() {
  return useQuery({
    queryKey: queryKeys.monitors,
    queryFn: () => apiClient.getMonitors(),
    staleTime: 15_000,
  });
}

export function useBackups() {
  return useQuery({
    queryKey: queryKeys.backups,
    queryFn: () => apiClient.getBackups(),
    staleTime: 15_000,
  });
}

export function useFindings() {
  return useQuery({
    queryKey: queryKeys.findings,
    queryFn: () => apiClient.getFindings(),
    staleTime: 15_000,
  });
}

export function useCollectors() {
  return useQuery({
    queryKey: queryKeys.collectors,
    queryFn: () => apiClient.getCollectors(),
    staleTime: 15_000,
  });
}

export function useNetwork() {
  return useQuery({
    queryKey: queryKeys.network,
    queryFn: () => networkApiClient.getNetwork(),
    staleTime: 15_000,
  });
}

export function useProbeNetwork() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => networkApiClient.probeNetwork(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.network });
    },
  });
}

export function useLogs(query: LogsQuery = {}, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.logs(query),
    queryFn: () => networkApiClient.getLogs(query),
    enabled: options?.enabled ?? true,
    staleTime: 10_000,
  });
}

export function usePatchApp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PatchAppInput }) => apiClient.patchApp(id, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.apps });
    },
  });
}

export function useCreateApp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAppInput) => apiClient.createApp(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.apps });
    },
  });
}

export function useAcceptSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiClient.acceptSuggestion(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.apps });
    },
  });
}

export function useIgnoreSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiClient.ignoreSuggestion(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.apps });
    },
  });
}

/** Subscribes to /api/events SSE whenever a server answers (live or server demo mode) and invalidates queries. */
export function useKeepwatchEvents(enabled: boolean): void {
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/events');
    const handleMessage = (ev: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(ev.data) as KeepwatchEvent;
        if (parsed.type === 'collector') {
          void qc.invalidateQueries({ queryKey: queryKeys.collectors });
          return;
        }
        if (parsed.type === 'snapshot') {
          void qc.invalidateQueries({ queryKey: queryKeys.overview });
          for (const key of parsed.changed) {
            if (key === 'hosts') {
              void qc.invalidateQueries({ queryKey: queryKeys.hosts });
            } else if (key === 'services') {
              void qc.invalidateQueries({ queryKey: queryKeys.services });
            } else if (key === 'apps') {
              void qc.invalidateQueries({ queryKey: queryKeys.apps });
            } else if (key === 'monitors') {
              void qc.invalidateQueries({ queryKey: queryKeys.monitors });
            } else if (key === 'backups') {
              void qc.invalidateQueries({ queryKey: queryKeys.backups });
            } else if (key === 'findings') {
              void qc.invalidateQueries({ queryKey: queryKeys.findings });
            } else if (key === 'collectors') {
              void qc.invalidateQueries({ queryKey: queryKeys.collectors });
            } else if (key === 'network') {
              void qc.invalidateQueries({ queryKey: queryKeys.network });
            } else if (key === 'logs') {
              void qc.invalidateQueries({ queryKey: ['logs'] });
            }
          }
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    };

    es.addEventListener('message', handleMessage);
    es.addEventListener('snapshot', handleMessage);
    es.addEventListener('collector', handleMessage);
    es.onerror = () => {
      // EventSource hides HTTP status codes, so check whether a reconnect failed due to sign-out.
      void apiClient.checkSession().catch(() => undefined);
    };

    return () => {
      es.close();
    };
  }, [enabled, qc]);
}
