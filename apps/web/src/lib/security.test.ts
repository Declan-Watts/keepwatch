import { expect, test } from 'bun:test';
import { collectors, overview, security, services } from '@keepwatch/fixtures/api';
import { findingNextStep } from './findings';
import { coverageWarnings, packageRows } from './security';

test('security shows critical published fixes first, retains unpatched cases and makes stale results obvious', () => {
  const scan = security('incident').hosts[0]?.scan;
  if (!scan) throw new Error('No demo scan');
  const rows = packageRows(scan);
  expect(rows.map(({ risk }) => risk.severity)).toEqual(['CRITICAL', 'HIGH', 'LOW']);
  expect(rows[0]?.target.containers).toContain('agent-gateway');
  expect(coverageWarnings(scan, Date.parse(scan.attemptedAt) + 26 * 3600_000).join(' ')).toContain('overdue');
  expect(
    findingNextStep(
      {
        id: 'a',
        title: 'Full',
        source: 'rule',
        severity: 'crit',
        basedOn: [],
        hostId: 'pve:qemu:2',
        link: { page: 'security', id: 'pve:qemu:2' },
      },
      () => '',
      () => true,
    ),
  ).toEqual({ kind: 'page', to: '/security?host=pve%3Aqemu%3A2', label: 'Review security' });
});

test('support warnings only use the OS from the package check that produced the result', () => {
  const scan = security('incident').hosts[0]?.scan;
  if (!scan) throw new Error('No demo scan');
  scan.os = 'New release';
  const target = { kind: 'host' as const, id: 'host', label: 'Host', eol: true, packages: 1, risks: [] };
  scan.targets = [{ ...target, checkedAt: scan.attemptedAt }];
  expect(coverageWarnings(scan)).toContain('Host · Support ended for New release.');
  scan.targets = [{ ...target, checkedAt: '2025-01-01T00:00:00Z', error: 'Unavailable' }];
  expect(coverageWarnings(scan)).toContain('Host · Support ended for an unidentified OS.');
  scan.targets = [{ ...target, os: 'Old release', error: 'Unavailable' }];
  expect(coverageWarnings(scan)).toContain('Host · Support ended for Old release.');
});

test('the demo briefing links to a daily scan with the advertised fix and the sample lab’s running images', () => {
  for (const set of ['typical', 'incident'] as const) {
    const finding = overview(set).findings.find((f) => f.link?.page === 'security');
    const report = security(set).hosts.find((h) => h.hostId === finding?.link?.id)?.scan;
    if (!report || !finding) throw new Error('Missing demo security finding or report');
    const first = packageRows(report)[0]?.risk;
    expect(finding.basedOn[0]).toContain(first?.name ?? 'missing package');
    expect(finding.basedOn[0]).toContain(first?.fixed ?? 'missing version');
    expect(collectors(set).find((c) => c.kind === 'security')?.intervalSeconds).toBe(86400);
    const names = services(set)
      .filter((s) => s.hostId === report.hostId && s.state === 'running')
      .map((s) => s.name);
    expect(report.targets.flatMap((t) => t.containers ?? []).sort()).toEqual(names.sort());
  }
});
