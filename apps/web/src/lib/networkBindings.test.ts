import { describe, expect, it } from 'bun:test';
import { hosts, services } from '@keepwatch/fixtures/api';
import { network } from '@keepwatch/fixtures/network';
import type { PortForward, ServiceSummary } from '@keepwatch/shared';
import { listenerHost, serviceRows } from './networkBindings';

describe('Network service bindings', () => {
  it('pairs the four forwarded demo bindings with the right listeners', () => {
    const rows = serviceRows(services(), hosts(), network().forwards);
    expect(rows.flatMap((r) => r.bindings.filter((p) => p.public))).toHaveLength(4);
    expect(rows.find((r) => r.service.name === 'nginx')?.bindings.map((p) => p.forward?.externalPort)).toEqual([
      undefined,
      443,
    ]);
  });
  it('distinguishes host, translated port and TCP or UDP', () => {
    const service: ServiceSummary = {
      id: 'web',
      hostId: 'host-a',
      name: 'web',
      source: 'config',
      state: 'running',
      ports: [
        { port: 8000, protocol: 'tcp' },
        { port: 8000, protocol: 'udp' },
      ],
    };
    const rule: PortForward = {
      id: 'publish',
      externalPort: 443,
      targetHostId: 'host-a',
      targetPort: 8000,
      protocol: 'tcp',
      source: 'config',
      risk: 'ok',
    };
    const [a, b] = serviceRows([service, { ...service, id: 'web-2', hostId: 'host-b' }], [], [rule]);
    expect(a?.bindings[0]?.forward?.externalPort).toBe(443);
    expect(a?.bindings[1]?.public).toBe(false);
    expect(b?.bindings.some((p) => p.public)).toBe(false);
  });
  it('leaves missing or ambiguous addresses unresolved', () => {
    const rule: PortForward = {
      id: 'fwd',
      externalPort: 8080,
      targetIp: '192.0.2.3',
      targetPort: 80,
      protocol: 'tcp',
      source: 'router',
      risk: 'ok',
    };
    const group = hosts()
      .slice(0, 2)
      .map((h) => ({ ...h, ip: rule.targetIp }));
    expect(listenerHost(rule, [])).toBeUndefined();
    expect(listenerHost(rule, group)).toBeUndefined();
    expect(listenerHost(rule, group.slice(0, 1))).toBe(group[0]?.id);
  });
});
