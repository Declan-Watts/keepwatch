import { describe, expect, it } from 'bun:test';
import { logs as demoLogs, network as demoNetwork } from '@keepwatch/fixtures/network';
import type { LogLine } from '@keepwatch/shared';
import {
  buildLogsQueryParams,
  buildMapEdges,
  countLogLevels,
  edgeStrokeWidth,
  filterLogLines,
  findDefaultTraceTarget,
  formatCompactCount,
  formatLogTimeShort,
  layoutTopology,
  minLevelParam,
  shortSiteName,
  tracePath,
} from './network';

const GB = 1024 ** 3;

describe('edgeStrokeWidth', () => {
  it('scales monotonically with 24h bytes and clamps bounds', () => {
    expect(edgeStrokeWidth(undefined)).toBe(1.8);
    expect(edgeStrokeWidth(0)).toBe(1.8);
    const tiny = edgeStrokeWidth(0.2 * GB);
    const mid = edgeStrokeWidth(4.2 * GB);
    const big = edgeStrokeWidth(96 * GB);
    const huge = edgeStrokeWidth(100_000 * GB);
    expect(tiny).toBeGreaterThanOrEqual(1.6);
    expect(mid).toBeGreaterThan(tiny);
    expect(big).toBeGreaterThan(mid);
    expect(huge).toBeLessThanOrEqual(5.6);
  });
});

describe('layoutTopology & buildMapEdges', () => {
  it('places all demo nodes and wraps hypervisor guests inside pve', () => {
    const net = demoNetwork('typical');
    const boxes = layoutTopology(net.nodes, net.forwards, { hasHypervisorPool: true });

    expect(boxes.internet?.shape).toBe('circle');
    expect(boxes.router?.shape).toBe('router');
    expect(boxes.pve?.shape).toBe('group');
    expect(boxes.nas?.shape).toBe('nas');
    expect(boxes.drive?.shape).toBe('circle');

    // Every guest of pve sits inside pve bounds
    const pve = boxes.pve;
    expect(pve).toBeDefined();
    if (!pve) return;
    for (const id of ['edge', 'home', 'media', 'games', 'devbox', 'rclone']) {
      const b = boxes[id];
      expect(b).toBeDefined();
      if (!b) continue;
      expect(b.x).toBeGreaterThan(pve.x);
      expect(b.y).toBeGreaterThan(pve.y);
      expect(b.x + b.w).toBeLessThan(pve.x + pve.w);
      expect(b.y + b.h).toBeLessThan(pve.y + pve.h);
    }

    const edges = buildMapEdges(net, boxes);
    expect(edges.some((e) => e.id === 'in-f443-a')).toBe(true);
    expect(edges.some((e) => e.id === 'in-f443-b')).toBe(true);
    expect(edges.some((e) => e.id === 'lan-edge-devbox')).toBe(true);
    expect(edges.some((e) => e.kind === 'blk')).toBe(true);
    expect(edges.some((e) => e.kind === 'up')).toBe(true);
  });

  it('marks edges to down hosts as cut in incident scenario', () => {
    const net = demoNetwork('incident');
    const boxes = layoutTopology(net.nodes, net.forwards);
    const edges = buildMapEdges(net, boxes);
    const mediaEdges = edges.filter((e) => e.from === 'media' || e.to === 'media');
    expect(mediaEdges.length).toBeGreaterThan(0);
    expect(mediaEdges.every((e) => e.cut)).toBe(true);
  });
});

describe('tracePath', () => {
  it('traces preview-a from Internet through gateway and edge to devbox:5183', () => {
    const net = demoNetwork('typical');
    const target = findDefaultTraceTarget(net);
    expect(target?.targetNodeId).toBe('devbox');
    expect(target?.vhost?.host).toContain('preview-a');
    if (!target) return;

    const traced = tracePath(net, target.targetNodeId, { vhost: target.vhost });
    expect(traced).not.toBeNull();
    if (!traced) return;
    expect(traced.nodeIds).toEqual(['internet', 'router', 'edge', 'devbox']);
    expect(traced.edgeIds).toEqual(['in-f443-a', 'in-f443-b', 'lan-edge-devbox']);
    expect(traced.hops.map((h) => h.portToNext)).toEqual(['443', '443', '5183', undefined]);
  });

  it('traces any reachable host via BFS and returns null for blocked/down/unknown targets', () => {
    const net = demoNetwork('typical');
    const toNas = tracePath(net, 'nas');
    expect(toNas).not.toBeNull();
    if (!toNas) return;
    expect(toNas.nodeIds[0]).toBe('internet');
    expect(toNas.nodeIds[toNas.nodeIds.length - 1]).toBe('nas');

    // cameras are blocked from internet
    expect(tracePath(net, 'cams')).toBeNull();
    expect(tracePath(net, 'nonexistent')).toBeNull();

    // media is down in incident scenario
    const inc = demoNetwork('incident');
    expect(tracePath(inc, 'media')).toBeNull();
  });
});

describe('log filters & query builder', () => {
  const sampleLines: LogLine[] = demoLogs('typical').lines;

  it('counts levels accurately', () => {
    const counts = countLogLevels(sampleLines);
    expect(counts.info + counts.warn + counts.error).toBe(sampleLines.length);
    expect(counts.error).toBeGreaterThanOrEqual(1);
    expect(counts.warn).toBeGreaterThanOrEqual(1);
  });

  it('filters by level chips, host (including router/gateway alias), and text query', () => {
    const errorsOnly = filterLogLines(sampleLines, {
      levels: { info: false, warn: false, error: true },
    });
    expect(errorsOnly.length).toBeGreaterThan(0);
    expect(errorsOnly.every((l) => l.level === 'error')).toBe(true);

    const routerLogs = filterLogLines(sampleLines, {
      levels: { info: true, warn: true, error: true },
      host: 'router',
    });
    expect(routerLogs.length).toBeGreaterThan(0);
    expect(routerLogs.every((l) => l.hostId === 'gateway')).toBe(true);

    const searchRes = filterLogLines(sampleLines, {
      q: 'wp-login',
      levels: { info: true, warn: true, error: true },
    });
    expect(searchRes).toHaveLength(1);
    expect(searchRes[0]?.source).toBe('nginx');
  });

  it('computes server min level and builds clean URLSearchParams', () => {
    expect(minLevelParam({ info: true, warn: true, error: true })).toBeUndefined();
    expect(minLevelParam({ info: false, warn: true, error: true })).toBe('warn');
    expect(minLevelParam({ info: false, warn: false, error: true })).toBe('error');

    const params = buildLogsQueryParams({ q: '  nginx ', host: 'edge', level: 'warn', limit: 900 });
    expect(params.get('q')).toBe('nginx');
    expect(params.get('host')).toBe('edge');
    expect(params.get('level')).toBe('warn');
    expect(params.get('limit')).toBe('500');
    expect(params.has('before')).toBe(false);
  });

  it('formats compact counts, site names, and short log times', () => {
    expect(formatCompactCount(14200)).toBe('14k');
    expect(formatCompactCount(1284)).toBe('1.3k');
    expect(formatCompactCount(812)).toBe('812');
    expect(shortSiteName('preview-a.dev.lab.example.net')).toBe('preview-a');
    expect(shortSiteName('plex.lab.example.net')).toBe('plex');
    expect(formatLogTimeShort('21:39:58')).toBe('21:39');
    expect(formatLogTimeShort('2026-12-10T21:39:58Z')).toBe('21:39');
  });
});
