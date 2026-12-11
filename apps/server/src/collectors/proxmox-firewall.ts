/** Proxmox firewall rules (GET only). Owner: Builder C (network model). Phase-2 stub: replace the body, keep the export. */
import type { ProxmoxConfig } from './proxmox';
import { type Collector, CollectorError } from './types';

export function proxmoxFirewallCollector(config: ProxmoxConfig): Collector {
  return {
    id: 'proxmox-firewall',
    name: 'Proxmox firewall',
    kind: 'proxmox',
    intervalSeconds: Math.max(300, config.interval),
    async run() {
      throw new CollectorError('Proxmox firewall collector is not built yet');
    },
  };
}
