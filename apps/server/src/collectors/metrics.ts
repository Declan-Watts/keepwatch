import type { HostDetail } from '@keepwatch/shared';
import { usagePct } from '../rules';
import type { MetricSample } from '../store/db';

export function hostMetrics(host: HostDetail, ts: number): MetricSample[] {
  if (host.status === 'down' || host.status === 'unknown') return [];
  return Object.entries({ cpu: host.cpuPct, memoryPct: usagePct(host.memory), diskPct: usagePct(host.disk) }).flatMap(
    ([metric, value]) => (value === undefined ? [] : [{ hostId: host.id, metric, ts, value }]),
  );
}
