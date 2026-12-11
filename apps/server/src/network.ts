/**
 * Builds NetworkView from live hosts, services and every collector's NetworkPart. Owner after the phase-2 skeleton:
 * Builder C (network model). This first version only lays out hosts and passes collector facts through; Builder C
 * adds the real edges (reverse-proxy upstreams, storage mounts, router forwards to hosts), lanes and vhosts.
 */
import type { HostDetail, NetworkView, NodeKind, ServiceSummary, TopologyNode } from '@keepwatch/shared';
import type { NetworkPart } from './collectors/types';

export interface NetworkInput {
  hosts: HostDetail[];
  services: ServiceSummary[];
  parts: NetworkPart[];
  probe: { lastRunAt?: string; running: boolean };
}

const LANE: Record<NodeKind, number> = {
  internet: 0,
  router: 1,
  hypervisor: 2,
  vm: 2,
  lxc: 3,
  device: 4,
  nas: 4,
  storage: 4,
  cloud: 5,
};

export function buildNetworkView({ hosts, parts, probe }: NetworkInput): NetworkView {
  const rows = new Map<number, number>();
  const node = (n: Omit<TopologyNode, 'lane' | 'row'>): TopologyNode => {
    const lane = LANE[n.kind];
    const row = rows.get(lane) ?? 0;
    rows.set(lane, row + 1);
    return { ...n, lane, row };
  };
  const nodes: TopologyNode[] = [
    node({ id: 'internet', label: 'Internet', kind: 'internet', status: 'ok' }),
    ...hosts.map((h) =>
      node({
        id: h.id,
        label: h.name,
        kind: h.kind === 'device' ? 'device' : h.kind,
        hostId: h.id,
        parentId: h.parentId,
        status: h.status,
        ports: [...new Set((h.services ?? []).flatMap((s) => s.ports.map((p) => p.port)))].slice(0, 4),
      }),
    ),
  ];
  const probes = Object.assign({}, ...parts.map((p) => p.probes ?? {})) as NonNullable<NetworkPart['probes']>;
  return {
    nodes,
    edges: parts.flatMap((p) => p.edges ?? []),
    forwards: parts.flatMap((p) => p.forwards ?? []).map((f) => ({ ...f, probe: probes[f.externalPort] ?? f.probe })),
    probe,
    firewall: parts.flatMap((p) => p.firewall ?? []),
    traffic: {
      wan: parts.find((p) => p.wan)?.wan ?? {},
      talkers: parts.flatMap((p) => p.talkers ?? []),
      blocked: parts.flatMap((p) => p.blocked ?? []),
      events: parts.flatMap((p) => p.events ?? []),
    },
  };
}
