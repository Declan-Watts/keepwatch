import { expect, test } from 'bun:test';
import type { AuditSource, SecurityScan } from '@keepwatch/shared';
import {
  isSafeTemplate,
  nmapArgs,
  parseDockerBench,
  parseLynis,
  parseNmap,
  parseNuclei,
  portChecks,
  runAudits,
  webTargets,
} from '../src/security/audits';
import { securitySchema } from '../src/security/config';
import { incomplete, markAuditChanges, scanFindings } from '../src/security/findings';
import type { Run } from '../src/security/runner';

const now = '2026-12-17T03:00:00.000Z';
const ok = (stdout = '') => ({ code: 0, stdout });

const lynis = `lynis_version=3.1.6
warning[]=KRNL-5830|Reboot of system is most likely needed||text:reboot|
warning[]=KRNL-5830|Reboot of system is most likely needed||text:reboot|
suggestion[]=SSH-7408|Consider hardening SSH configuration|AllowTcpForwarding (set YES to NO)|-|
hardening_index=59
`;

const bench = JSON.stringify({
  tests: [
    {
      id: '5',
      results: [
        {
          id: '5.5',
          desc: 'Ensure that privileged containers are not used (Automated)',
          result: 'WARN',
          items: ['web'],
        },
        { id: '5.11', desc: 'Ensure that the memory usage for containers is limited (Automated)', result: 'WARN' },
        { id: '5.1', desc: 'Ensure swarm mode is not enabled (Scored)', result: 'PASS' },
      ],
    },
  ],
});

const nmap = `<?xml version="1.0"?><nmaprun><host><status state="up" reason="user-set"/><address addr="192.0.2.10" addrtype="ipv4"/><ports>
<port protocol="tcp" portid="22"><state state="open" reason="syn-ack"/><service name="ssh" product="OpenSSH" version="9.6"/></port>
<port protocol="tcp" portid="111"><state state="open" reason="syn-ack"/><service name="rpcbind"/></port>
<port protocol="tcp" portid="443"><state state="open" reason="syn-ack"/><service name="http" product="nginx" tunnel="ssl"/></port>
<port protocol="tcp" portid="3306"><state state="open" reason="syn-ack"/><service name="mysql" product="MariaDB"/></port>
<port protocol="tcp" portid="8080"><state state="open" reason="syn-ack"/><service name="http"/></port>
</ports></host><runstats><finished time="1" exit="success"/></runstats></nmaprun>`;

const nuclei = [
  JSON.stringify({
    'template-id': 'git-config',
    'matched-at': 'http://192.0.2.10:8080/.git/config',
    info: { name: 'Git config exposed', severity: 'medium' },
  }),
  JSON.stringify({
    'template-id': 'tech',
    'matched-at': 'http://192.0.2.10:8080',
    info: { name: 'Tech', severity: 'info' },
  }),
  'not json',
].join('\n');

test('Lynis warnings need attention and suggestions stay low', () => {
  const { score, checks } = parseLynis(lynis);
  expect(score).toBe(59);
  expect(checks.map((c) => [c.severity, c.title])).toEqual([
    ['MEDIUM', 'Reboot of system is most likely needed'],
    ['LOW', 'Consider hardening SSH configuration'],
  ]);
  expect(checks[1]?.detail).toBe('SSH-7408 · AllowTcpForwarding (set YES to NO)');
  expect(() => parseLynis('warning[]=A-1|x|-|-|')).toThrow();
});

test('Docker Bench keeps warnings and raises host takeover risks', () => {
  const { checks } = parseDockerBench(bench);
  expect(checks).toEqual([
    { id: '5.5', title: 'Ensure that privileged containers are not used', severity: 'HIGH', detail: 'web' },
    { id: '5.11', title: 'Ensure that the memory usage for containers is limited', severity: 'LOW', detail: undefined },
  ]);
});

test('nmap ports rank databases above ordinary services and find web targets', () => {
  const ports = parseNmap(nmap);
  expect(ports).toHaveLength(5);
  const checks = portChecks(ports);
  expect(checks[0]).toMatchObject({ id: 'tcp/3306@192.0.2.10', severity: 'HIGH', detail: 'mysql · MariaDB' });
  expect(checks[1]).toMatchObject({ id: 'tcp/111@192.0.2.10', severity: 'MEDIUM' });
  expect(checks.filter((c) => c.severity === 'LOW')).toHaveLength(3);
  expect(webTargets(ports)).toEqual(['https://192.0.2.10:443', 'http://192.0.2.10:8080']);
  expect(() => parseNmap('<nmaprun>')).toThrow();
  // A timed-out host exits 0 with no ports. It must not clear earlier results.
  expect(() => parseNmap(nmap.replace('<host>', '<host timedout="true">'))).toThrow();
  // Nothing open is still a successful scan that clears earlier ports.
  const closed = nmap.replace(/<ports>.*<\/ports>/s, '<ports><extraports state="closed" count="65535"/></ports>');
  expect(parseNmap(closed)).toEqual([]);
  expect(nmapArgs('192.0.2.10')).not.toContain('--open');
});

test('an inconclusive report retains the last port and web results without repeating alerts on recovery', async () => {
  const audit = { helper: false, addresses: ['192.0.2.10'], web: true };
  const previous: AuditSource[] = [
    { tool: 'nmap', checkedAt: now, checks: portChecks(parseNmap(nmap)) },
    { tool: 'nuclei', checkedAt: now, checks: parseNuclei(nuclei) },
  ];
  for (const states of [
    '<extraports state="filtered" count="65535"/>',
    '<port protocol="tcp" portid="443"><state state="filtered"/></port>',
  ]) {
    const report = nmap.replace(/<ports>.*<\/ports>/s, `<ports>${states}</ports>`);
    const calls: string[][] = [];
    const retained = await runAudits(
      audit,
      fake([]),
      fake(calls, { nmap: ok(report) }),
      '2026-12-18T03:00:00.000Z',
      previous,
    );
    expect(calls).toHaveLength(1);
    expect(retained.every((source) => source.error && source.checkedAt === now)).toBe(true);
    expect(retained.map((source) => source.checks)).toEqual(previous.map((source) => source.checks));
    expect(markAuditChanges(base(previous), base(retained))).toBe(false);
  }
  const mixed = nmap.replace(
    /<ports>.*<\/ports>/s,
    '<ports><extraports state="filtered" count="4"/><extraports state="closed" count="1"/></ports>',
  );
  expect(parseNmap(mixed)).toEqual([]);
});

test('nmap never treats the address as an option', () => {
  const args = nmapArgs('192.0.2.10');
  expect(args.at(-2)).toBe('--');
  expect(args.at(-1)).toBe('192.0.2.10');
  const config = (addresses: string[]) =>
    securitySchema.safeParse({ enabled: true, hosts: [{ host_id: 'h', audit: { addresses } }] }).success;
  expect(config(['192.0.2.10', '2001:db8::1'])).toBe(true);
  for (const bad of [['-oX/tmp/x'], ['192.0.2.1-254'], ['nas.lan'], ['192.0.2.0/24'], ['fe80::1%eth0']])
    expect(config(bad)).toBe(false);
  expect(nmapArgs('2001:db8::1').slice(0, 2)).toEqual(['nmap', '-6']);
});

test('Nuclei skips informational and malformed lines', () => {
  expect(parseNuclei(nuclei)).toEqual([
    {
      id: 'git-config@http://192.0.2.10:8080/.git/config',
      title: 'Git config exposed',
      severity: 'MEDIUM',
      detail: 'http://192.0.2.10:8080/.git/config',
    },
  ]);
});

function fake(calls: string[][], overrides: Record<string, ReturnType<typeof ok>> = {}): Run {
  return async (args) => {
    calls.push(args);
    const tool = args[0] ?? '';
    if (overrides[tool]) return overrides[tool];
    if (tool === 'nc')
      return ok(
        JSON.stringify({
          sources: [
            { tool: 'lynis', score: 59, ...parseLynis(lynis) },
            { tool: 'docker-bench', ...parseDockerBench(bench) },
          ],
        }),
      );
    if (tool === 'nmap') return ok(nmap);
    if (tool === 'nuclei') return args[1] === '-ut' ? ok() : ok(nuclei);
    return { code: 1, stdout: '' };
  };
}

test('runs the helper on the host and network checks from the server', async () => {
  const host: string[][] = [];
  const local: string[][] = [];
  const list = async () => '/tmp/keepwatch-test-list/templates.txt';
  const audit = { helper: true, addresses: ['192.0.2.10'], web: true };
  const sources = await runAudits(audit, fake(host), fake(local), now, undefined, list);
  expect(host.map((a) => a[0])).toEqual(['nc']);
  expect(local.map((a) => a[0])).toEqual(['nmap', 'nuclei', 'nuclei']);
  expect(local[2]?.[2]).toBe('https://192.0.2.10:443,http://192.0.2.10:8080');
  expect(local[2]?.slice(3, 5)).toEqual(['-t', '/tmp/keepwatch-test-list/templates.txt']);
  expect(local[2]).toContain('-dr');
  expect(sources.map((s) => [s.tool, s.checks.length, s.error])).toEqual([
    ['lynis', 2, undefined],
    ['docker-bench', 2, undefined],
    ['nmap', 5, undefined],
    ['nuclei', 1, undefined],
  ]);
  expect(sources.every((s) => s.checkedAt === now)).toBe(true);
});

test('docker false excludes Docker Bench from helper results and failures', async () => {
  const audit = { helper: true, docker: false, addresses: [], web: false };
  const lynisOnly = ok(JSON.stringify({ sources: [{ tool: 'lynis', score: 59, checks: [] }] }));
  for (const host of [fake([]), fake([], { nc: lynisOnly })]) {
    const sources = await runAudits(audit, host, fake([]), now);
    expect(sources.map((s) => s.tool)).toEqual(['lynis']);
    expect(incomplete(base(sources))).toBe(false);
  }
  const failed = await runAudits(audit, fake([], { nc: { code: 1, stdout: '' } }), fake([]), now);
  expect(failed.map((s) => s.tool)).toEqual(['lynis']);
  expect(incomplete(base(failed))).toBe(true);
  const expected = await runAudits({ ...audit, docker: 'socket' }, fake([], { nc: lynisOnly }), fake([]), now);
  expect(expected[1]).toMatchObject({ tool: 'docker-bench', error: 'Not reported by the audit helper' });
});

test('failed checks keep earlier results and skip dependent web checks', async () => {
  const previous: AuditSource[] = [
    { tool: 'lynis', checkedAt: now, score: 61, checks: [{ id: 'a', title: 'A', severity: 'MEDIUM', changed: true }] },
  ];
  const sources = await runAudits(
    { helper: true, addresses: ['192.0.2.10'], web: true },
    fake([], { nc: { code: 1, stdout: '' } }),
    fake([], { nmap: { code: 1, stdout: '' } }),
    '2026-12-18T03:00:00.000Z',
    previous,
  );
  expect(sources[0]).toMatchObject({ tool: 'lynis', checkedAt: now, score: 61, checks: [{ id: 'a' }] });
  expect(sources[0]?.checks[0]?.changed).toBeUndefined();
  expect(sources.map((s) => [s.tool, !!s.error])).toEqual([
    ['lynis', true],
    ['docker-bench', true],
    ['nmap', true],
    ['nuclei', true],
  ]);
});

const base = (audits: AuditSource[]): SecurityScan => ({
  hostId: 'pve:qemu:1',
  attemptedAt: now,
  updates: [],
  targets: [],
  warnings: [],
  audits,
});

test('medium Lynis warnings stay visible in Security without creating a notification or Needs you finding', () => {
  const scan = base([{ tool: 'lynis', checkedAt: now, ...parseLynis(lynis) }]);
  expect(markAuditChanges(scan, base([]))).toBe(false);
  expect(scanFindings(scan, now)).toEqual([]);
  expect(scan.audits?.[0]?.checks[0]?.severity).toBe('MEDIUM');
  const high = base([{ tool: 'lynis', checkedAt: now, checks: [{ id: 'a', title: 'A', severity: 'HIGH' }] }]);
  expect(markAuditChanges(high, scan)).toBe(true);
  expect(scanFindings(high, now).some((f) => f.id.endsWith(':hardening'))).toBe(true);
});

test('serious hardening results become one finding and new exposure notifies', () => {
  const ports = portChecks(parseNmap(nmap));
  const scan = base([
    { tool: 'lynis', checkedAt: now, ...parseLynis(lynis) },
    { tool: 'nmap', checkedAt: now, checks: ports },
  ]);
  const finding = scanFindings(scan, now).find((f) => f.id.endsWith(':hardening'));
  expect(finding).toMatchObject({
    severity: 'warn',
    title: 'Hardening and exposure issues',
    notificationRevision: now,
  });
  expect(finding?.basedOn).toContain('Lynis hardening index 59/100');
  expect(finding?.basedOn[0]).toBe('1 issue to review');
  const web = base([{ tool: 'nuclei', checkedAt: now, checks: parseNuclei(nuclei) }]);
  expect(scanFindings(web, now).find((f) => f.id.endsWith(':hardening'))?.basedOn[0]).toBe('1 issue to review');

  const before = base([{ tool: 'nmap', checkedAt: now, checks: ports.filter((c) => c.severity === 'LOW') }]);
  expect(markAuditChanges(scan, before)).toBe(true);
  expect(scan.audits?.[1]?.checks.find((c) => c.id.startsWith('tcp/3306'))?.changed).toBe(true);
  // A failed run keeps its last successful checks as the baseline.
  const failedRun = base([{ tool: 'nmap', checkedAt: now, error: 'Port scan failed', checks: ports }]);
  expect(markAuditChanges(base([{ tool: 'nmap', checkedAt: now, checks: ports }]), failedRun)).toBe(false);
  // A known check that becomes more severe counts as new.
  const raised = ports.map((c) => (c.id.startsWith('tcp/111') ? { ...c, severity: 'HIGH' as const } : c));
  expect(markAuditChanges(base([{ tool: 'nmap', checkedAt: now, checks: raised }]), failedRun)).toBe(true);
  // A tool's first success notifies for serious results even though nothing is marked new.
  const never = base([{ tool: 'nmap', error: 'Port scan failed', checks: [] }]);
  const first = base([{ tool: 'nmap', checkedAt: now, checks: portChecks(parseNmap(nmap)) }]);
  expect(markAuditChanges(first, never)).toBe(true);
  expect(first.audits?.[0]?.checks.some((c) => c.changed)).toBe(false);
  expect(
    markAuditChanges(
      base([{ tool: 'nmap', checkedAt: now, checks: ports }]),
      base([{ tool: 'nmap', checkedAt: now, checks: ports }]),
    ),
  ).toBe(false);
});

test('an unavailable audit tool marks the scan incomplete', () => {
  const scan = base([{ tool: 'docker-bench', error: 'Docker Bench failed', checks: [] }]);
  expect(incomplete(scan)).toBe(true);
  expect(scanFindings(scan, now).find((f) => f.id.endsWith(':coverage'))?.basedOn).toEqual([
    'Docker Bench · Docker Bench failed',
  ]);
});

test('only read-only templates aimed at the scanned host are allowed', () => {
  const get = { id: 'a', info: {}, http: [{ method: 'GET', path: ['{{BaseURL}}/.git/config'] }] };
  expect(isSafeTemplate(get)).toBe(true);
  expect(isSafeTemplate({ ...get, http: [{ raw: ['GET /x HTTP/1.1\nHost: {{Hostname}}\n\n'] }] })).toBe(true);
  const unsafe = [
    { ...get, http: [{ method: 'POST', path: ['{{BaseURL}}/users'] }] },
    { ...get, http: [{ raw: ['POST /nacos/v1/auth/users HTTP/1.1\nHost: {{Hostname}}\n\n'] }] },
    { ...get, http: [{ raw: ['GET /x HTTP/1.1\nHost: {{Hostname}}\n\nbody=1'] }] },
    { ...get, http: [{ raw: ['GET /x HTTP/1.1\nHost: evil.test\n\n'] }] },
    { ...get, http: [{ path: ['{{BaseURL}}/x'], payloads: { key: ['a'] }, attack: 'batteringram' }] },
    { ...get, http: [{ path: ['https://third.party/{{Hostname}}'] }] },
    { ...get, http: [{ path: ['{{BaseURL}}/{{interactsh-url}}'] }] },
    { ...get, flow: 'http(1)' },
    { ...get, http: [] },
    { ...get, http: [{ path: ['{{BaseURL}}:80/SMS_DP_SMSPKG$/Datalib'] }] },
    { ...get, http: [{ path: ['{{BaseURL}}/x'], port: 8530 }] },
    { ...get, http: [{ path: ['{{BaseURL}}/x'], headers: { Authorization: 'Basic eDp5' } }] },
    { ...get, http: [{ raw: ['GET /x HTTP/1.1\nHost: {{Hostname}}\nCookie: session=admin\n\n'] }] },
    { ...get, http: [{ path: ['{{BaseURL}}/x'], matchers: [{ type: 'dsl', dsl: ['resolve("a.example")'] }] }] },
  ];
  for (const template of unsafe) expect(isSafeTemplate(template)).toBe(false);
});
