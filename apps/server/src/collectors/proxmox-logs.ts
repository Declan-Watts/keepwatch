/** Proxmox node syslog + task log as log lines (GET only). Owner: Builder D (logs). Phase-2 stub. */
import type { ProxmoxConfig } from './proxmox';
import { type Collector, CollectorError } from './types';

export function proxmoxLogsCollector(config: ProxmoxConfig): Collector {
  return {
    id: 'proxmox-logs',
    name: 'Proxmox logs',
    kind: 'proxmox',
    intervalSeconds: Math.max(60, config.interval),
    async run() {
      throw new CollectorError('Proxmox logs collector is not built yet');
    },
  };
}
