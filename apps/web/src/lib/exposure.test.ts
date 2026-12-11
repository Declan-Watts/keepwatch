import { describe, expect, it } from 'bun:test';
import { network as demoNetwork } from '@keepwatch/fixtures/network';
import type { NetworkView, PortForward, TopologyNode } from '@keepwatch/shared';
import { HOUSE_MIN_H, houseLayout, houseShellPath } from './exposure';

function liveNetwork(hostCount: number, forwardCount: number): NetworkView {
  const nodes: TopologyNode[] = [
    { id: 'internet', label: 'Internet', kind: 'internet', status: 'ok' },
    { id: 'router:gw', label: 'gw', kind: 'router', status: 'ok', hostId: 'router:gw' },
    ...Array.from({ length: hostCount }, (_, i) => ({
      id: `vm-${i}`,
      label: `vm ${i}`,
      kind: 'vm' as const,
      status: 'ok' as const,
      hostId: `vm-${i}`,
      ports: i % 3 === 0 ? [] : [8000 + i, 9000 + i, 10000 + i],
    })),
  ];
  const forwards: PortForward[] = Array.from({ length: forwardCount }, (_, i) => ({
    id: `f${i}`,
    externalPort: 20000 + i,
    protocol: 'tcp',
    targetHostId: `vm-${i % Math.max(hostCount, 1)}`,
    targetPort: 80,
    source: 'router',
    risk: 'ok',
  }));
  return {
    nodes,
    edges: [],
    forwards,
    probe: { running: false },
    firewall: [],
    traffic: { wan: {}, talkers: [], blocked: [], events: [] },
  };
}

function overlaps(a: { x: number; y: number; w: number }, b: { x: number; y: number; w: number }) {
  return a.x < b.x + b.w && b.x < a.x + a.w && Math.abs(a.y - b.y) < 64;
}

describe('houseLayout', () => {
  it('keeps the hand-placed demo layout', () => {
    const layout = houseLayout(demoNetwork('typical'));
    expect(layout.height).toBe(HOUSE_MIN_H);
    expect(layout.blockedId).toBe('cams');
    expect(layout.hosts.find((h) => h.node.id === 'edge')).toMatchObject({ x: 480, y: 214 });
    expect(houseShellPath(layout.height)).toContain('V664');
  });

  it('grows the house for many live hosts and doors without overlap', () => {
    const layout = houseLayout(liveNetwork(23, 9));
    expect(layout.hosts).toHaveLength(23);
    for (const [i, a] of layout.hosts.entries()) {
      for (const b of layout.hosts.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    }
    for (let i = 1; i < layout.doorYs.length; i++) {
      expect((layout.doorYs[i] ?? 0) - (layout.doorYs[i - 1] ?? 0)).toBeGreaterThanOrEqual(56);
    }
    const bottom = Math.max(...layout.hosts.map((h) => h.y), ...layout.doorYs);
    expect(layout.height).toBeGreaterThan(bottom + 32);
  });

  it('handles a sparse lab with no forwards', () => {
    const layout = houseLayout(liveNetwork(1, 0));
    expect(layout.doorYs).toEqual([]);
    expect(layout.hosts).toHaveLength(1);
    expect(layout.height).toBe(HOUSE_MIN_H);
  });
});
