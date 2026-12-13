import type { HostSummary, Usage } from '@keepwatch/shared';
import { formatUsageParts, pct } from './format';

export const metrics = ['CPU', 'RAM', 'Disk'] as const;
export type Metric = (typeof metrics)[number];
export type HostOrder = 'By host' | Metric;

export function usageLabel(usage?: Usage) {
  if (!usage || usage.total <= 0) return '—';
  const { used, total, unit } = formatUsageParts(usage.used, usage.total);
  return `${used} / ${total} ${unit}`;
}

export const online = (h: HostSummary) => h.status !== 'down' && h.status !== 'unknown';
export function reading(h: HostSummary, key: Metric) {
  if (!online(h)) return undefined;
  if (key === 'CPU') return h.cpuPct;
  const u = key === 'RAM' ? h.memory : h.disk;
  return u && u.total > 0 ? pct(u.used, u.total) : undefined;
}
export function compareGroups(hosts: HostSummary[], order: HostOrder) {
  if (order !== 'By host')
    return [
      {
        name: `By ${order} usage`,
        rows: hosts.slice().sort((a, b) => (reading(b, order) ?? -1) - (reading(a, order) ?? -1)),
      },
    ];
  const compute = (h: HostSummary) => ['vm', 'lxc', 'hypervisor'].includes(h.kind);
  return [
    { name: 'Hypervisors & guests', rows: hosts.filter(compute) },
    { name: 'Storage & network', rows: hosts.filter((h) => !compute(h)) },
  ].filter((g) => g.rows.length);
}
