import { afterAll, beforeAll, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import {
  type AgentsConfig,
  type AgentsDeps,
  agentsCollector,
  cronEvery,
  envNames,
  parseCrontab,
  timerEvery,
} from '../src/collectors/agents';
import type { Collection, CollectorContext } from '../src/collectors/types';
import { type AgentsFixture, agentsFixture, NOW, TEXT, VALUES } from './fixtures/agents';

let fx: AgentsFixture;
beforeAll(async () => {
  fx = await agentsFixture();
});
afterAll(async () => {
  await rm(fx.root, { recursive: true, force: true });
});

const context: CollectorContext = {
  now: NOW,
  signal: new AbortController().signal,
  hosts: () => [],
  apps: () => [],
};

const TIMERS = JSON.stringify([
  {
    next: 1765396800000000,
    left: 1,
    last: 1765310400000000,
    passed: 1,
    unit: 'digest.timer',
    activates: 'digest.service',
  },
  { next: 1765350000000000, left: 1, last: 1765346400000000, passed: 1, unit: 'sync.timer', activates: 'sync.service' },
  { next: null, left: null, last: null, passed: null, unit: 'fresh.timer', activates: 'fresh.service' },
]);
const SHOW = [
  'Id=digest.timer\nTimersCalendar={ OnCalendar=*-*-* 20:00:00 ; next_elapse=Thu 2026-12-11 09:00:00 UTC }',
  'Id=digest.service\nResult=success',
  'Id=sync.timer\nTimersMonotonic={ OnUnitActiveUSec=1h ; next_elapse=0 }',
  'Id=sync.service\nResult=exit-code',
  'Id=fresh.timer\nTimersCalendar={ OnCalendar=Mon *-*-* 09:00:00 ; next_elapse=0 }',
  'Id=fresh.service\nResult=success',
].join('\n\n');
const CRONTAB = `# synthetic crontab
MAILTO=nobody@example.test
0 3 * * * cd /opt/demo && TOKEN=${VALUES[0]} /opt/demo/bin/cleanup.sh --all
*/15 * * * * /usr/local/bin/sync-status ${VALUES[1]}
@reboot /opt/demo/start-gateway
`;

const calls: string[][] = [];
const exec: NonNullable<AgentsDeps['exec']> = async (argv) => {
  calls.push(argv);
  if (argv[0] === 'crontab') return CRONTAB;
  if (argv.includes('list-timers')) return TIMERS;
  if (argv.includes('show')) return SHOW;
  return null;
};

const config = (over: Partial<AgentsConfig> = {}): AgentsConfig => ({
  enabled: true,
  interval: 120,
  sources: [
    { kind: 'claude-code', path: fx.claude },
    { kind: 'codex', path: fx.codex },
    { kind: 'systemd-user-timers', path: '' },
    { kind: 'crontab', path: '' },
  ],
  secret_dirs: [fx.secrets],
  ...over,
});

const collect = (over: Partial<AgentsConfig> = {}): Promise<Collection> =>
  agentsCollector(config(over), { exec, unitDirs: [fx.units] }).run(context);

test('runs are metadata from session logs', async () => {
  const { agents, items, warning } = await collect();
  expect(warning).toBeUndefined();
  expect(items).toBe('3 runs · 6 bots · 3 secrets');
  expect(agents?.runs).toEqual([
    {
      id: 'claude-code:session-b',
      agent: 'Claude Code',
      trigger: 'delegated',
      status: 'running',
      startedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
      durationSeconds: 600,
      toolCalls: 0,
      project: 'tools',
    },
    {
      id: 'claude-code:session-a',
      agent: 'Claude Code',
      model: 'claude-test-model',
      trigger: 'manual',
      status: 'done',
      startedAt: new Date(NOW.getTime() - 90 * 60_000).toISOString(),
      durationSeconds: 30 * 60,
      toolCalls: 3,
      project: 'demo-app',
    },
    {
      id: 'codex:rollout-2026-12-10-codex-1',
      agent: 'Codex',
      model: 'codex-test-model',
      trigger: 'delegated',
      status: 'done',
      startedAt: new Date(NOW.getTime() - 200 * 60_000).toISOString(),
      durationSeconds: 20 * 60,
      toolCalls: 2,
      project: 'keep',
    },
  ]);
});

test('activity counts runs started per hour over 24 h', async () => {
  const { agents } = await collect();
  const values = agents?.activity.values ?? [];
  expect(agents?.activity.stepSeconds).toBe(3600);
  expect(values).toHaveLength(24);
  expect(values[23]).toBe(1); // 10 min ago
  expect(values[22]).toBe(1); // 90 min ago
  expect(values[20]).toBe(1); // 200 min ago
  expect(values.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(3);
});

test('bots from systemd user timers and crontab', async () => {
  const { agents } = await collect();
  expect(agents?.bots).toEqual([
    { name: 'digest', every: 'daily 20:00', last: 'ok', next: new Date(1765396800000).toISOString() },
    { name: 'sync', every: 'every 1h', last: 'failed', next: new Date(1765350000000).toISOString() },
    { name: 'fresh', every: 'Mon *-*-* 09:00:00', last: 'never' },
    { name: 'cleanup.sh', every: 'daily 03:00', last: 'ok' },
    { name: 'sync-status', every: 'every 15 min', last: 'ok' },
    { name: 'start-gateway', every: 'at boot', last: 'ok' },
  ]);
  expect(calls.find((argv) => argv.includes('show'))).toContain('fresh.service');
});

test('secrets are names and metadata only', async () => {
  const { agents } = await collect();
  expect(agents?.secrets).toEqual([
    {
      name: 'GITHUB_TOKEN',
      store: 'env file',
      scope: 'agents.env',
      usedBy: ['digest.service'],
      ageDays: 41,
      flags: ['wide'],
    },
    {
      name: 'MODEL_API_KEY',
      store: 'env file',
      scope: 'agents.env',
      usedBy: ['digest.service'],
      ageDays: 41,
      flags: ['wide'],
    },
    { name: 'deploy.key', store: 'file', scope: 'keys/deploy.key', usedBy: [], ageDays: 200, flags: ['old'] },
  ]);
});

test('no secret value or message text appears anywhere in the output', async () => {
  const json = JSON.stringify(await collect());
  for (const value of [...VALUES, ...TEXT]) expect(json).not.toContain(value);
  expect(json).not.toContain('SYNTHETIC');
  expect(json).not.toContain('kw-synthetic');
});

test('a failing or unknown source is a warning, not an error', async () => {
  const failing: NonNullable<AgentsDeps['exec']> = async () => null;
  const result = await agentsCollector(
    config({
      sources: [
        { kind: 'systemd-user-timers', path: '' },
        { kind: 'crontab', path: '' },
        { kind: 'x', path: '' },
      ],
    }),
    { exec: failing, unitDirs: [] },
  ).run(context);
  expect(result.agents?.bots).toEqual([]);
  expect(result.warning).toBe('Could not read: systemd timers, unknown source "x"');
});

test('missing dirs give empty lists', async () => {
  const missing = `${fx.root}/missing`;
  const result = await agentsCollector(
    config({ sources: [{ kind: 'claude-code', path: missing }], secret_dirs: [missing] }),
    { exec, unitDirs: [missing] },
  ).run(context);
  expect(result.agents?.runs).toEqual([]);
  expect(result.agents?.secrets).toEqual([]);
});

test('schedule and name helpers', () => {
  expect(cronEvery('0 * * * *')).toBe('hourly');
  expect(cronEvery('30 6 * * 1')).toBe('weekly Mon 06:30');
  expect(cronEvery('@daily')).toBe('daily');
  expect(cronEvery('5 4 1 * *')).toBe('5 4 1 * *');
  expect(timerEvery('{ OnCalendar=daily ; next_elapse=x }', '')).toBe('daily');
  expect(timerEvery('', '{ OnBootSec=5min ; next_elapse=0 }')).toBe('after boot');
  expect(envNames('A=1\n  export B_2=x\n3C=no\nlower=no\nD =no')).toEqual(['A', 'B_2']);
  expect(parseCrontab('PATH=/usr/bin\n0 1 * * * nice -n 10 /opt/x/backup arg\n').map((b) => b.name)).toEqual([
    'backup',
  ]);
});
