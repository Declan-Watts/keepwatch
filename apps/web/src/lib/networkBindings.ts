import type { HostSummary, PortBinding, PortForward, ServiceSummary } from '@keepwatch/shared';

/** Resolve an address only when the router didn't supply an id and it has one owner. */
export function listenerHost(forward: PortForward, hosts: HostSummary[]) {
  if (forward.targetHostId) return forward.targetHostId;
  if (!forward.targetIp) return undefined;
  const matches = hosts.filter((host) => host.ip === forward.targetIp);
  return matches.length === 1 ? matches[0]?.id : undefined;
}

export interface ServiceRow {
  service: ServiceSummary;
  host?: HostSummary;
  bindings: (PortBinding & { forward?: PortForward })[];
}

/** A forwarding rule addresses a specific host, protocol and internal port.
 * Multiple external numbers may lead to the same binding. */
export function serviceRows(services: ServiceSummary[], hosts: HostSummary[], forwards: PortForward[]): ServiceRow[] {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const key = (id: string, port: number, protocol: string) => `${id}/${port}/${protocol}`;
  const byBinding = new Map<string, PortForward>();
  for (const f of forwards) {
    const id = listenerHost(f, hosts);
    if (!id) continue;
    const binding = key(id, f.targetPort, f.protocol);
    if (!byBinding.has(binding)) byBinding.set(binding, f);
  }
  return services.map((service) => ({
    service,
    host: byId.get(service.hostId),
    bindings: service.ports.map((port) => {
      const forward = byBinding.get(key(service.hostId, port.port, port.protocol));
      return { ...port, forward, public: Boolean(port.public || forward) };
    }),
  }));
}
