import type { HostDetail } from '@keepwatch/shared';
import { usagePct } from '../rules';
import type { MetricSample } from '../store/db';

export function hostMetrics(host: HostDetail, ts: number): MetricSample[] {
  if (host.status === 'down' || host.status === 'unknown') return [];
  const values: Record<string, number | undefined> = {
    cpu: host.cpuPct,
    memoryPct: usagePct(host.memory),
    diskPct: usagePct(host.disk),
    // Restarts show as an uptime reset; pools fill like disks.
    uptime: host.uptimeSeconds,
    ...Object.fromEntries((host.pools ?? []).map((pool) => [`poolPct:${pool.id}`, usagePct(pool.usage)])),
  };
  return Object.entries(values).flatMap(([metric, value]) =>
    value === undefined ? [] : [{ hostId: host.id, metric, ts, value }],
  );
}
