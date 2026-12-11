import { expect, test } from 'bun:test';
import type { HostDetail } from '@keepwatch/shared';
import { ActionEngine, ActionError } from '../src/actions/engine';
import type { ExecStep, GuestExec, ProxmoxWriter, RunbookImpl } from '../src/actions/types';
import { parseConfig } from '../src/config';

const hosts: HostDetail[] = [
  { id: 'pve:node:orbit', name: 'orbit', kind: 'hypervisor', status: 'ok' },
  { id: 'pve:qemu:701', name: 'alpha', kind: 'vm', status: 'ok', parentId: 'pve:node:orbit', vmid: 701 },
  { id: 'pve:lxc:702', name: 'beta', kind: 'lxc', status: 'ok', parentId: 'pve:node:orbit', vmid: 702 },
];

function fakeProxmox(calls: string[]): ProxmoxWriter {
  const task = (what: string) => async () => {
    calls.push(what);
    return 'UPID:orbit:fake';
  };
  return {
    start: task('start'),
    shutdown: task('shutdown'),
    stop: task('stop'),
    snapshot: async (_t, name) => {
      calls.push(`snapshot ${name}`);
      return 'UPID:orbit:fake';
    },
    rollback: async (_t, name) => {
      calls.push(`rollback ${name}`);
      return 'UPID:orbit:fake';
    },
    deleteSnapshot: async (_t, name) => {
      calls.push(`delete ${name}`);
      return 'UPID:orbit:fake';
    },
    resizeDisk: async () => {
      calls.push('resize');
    },
    setConfig: async () => {
      calls.push('config');
    },
    waitTask: async () => ({ ok: true, exit: 'OK' }),
  };
}

const guest: GuestExec = { available: async () => false, run: () => Promise.reject(new Error('no exec')) };

function setup(options: { enabled?: boolean; mode?: 'live' | 'demo' } = {}) {
  const config = parseConfig(`
    mode: ${options.mode ?? 'live'}
    actions:
      enabled: ${options.enabled ?? true}
      plan_ttl: 30m
  `);
  const calls: string[] = [];
  let changed = 0;
  const clock = { now: new Date('2026-12-11T09:00:00Z') };
  const runbook: RunbookImpl & { steps: () => ExecStep[] } = {
    id: 'snapshot',
    steps: () => [],
    describe: () => ({
      id: 'snapshot',
      name: 'Snapshot',
      icon: 'camera',
      why: 'Test runbook',
      risk: 'none',
      targets: ['pve:qemu:701'],
      params: [],
      snapshot: true,
    }),
    async plan(_ctx, hostId) {
      return {
        plan: { runbookId: 'snapshot', hostId, params: {}, steps: [], risk: 'none', snapshot: true },
        steps: runbook.steps(),
        result: async () => 'All good',
      };
    },
  };
  const engine = new ActionEngine(
    config,
    {
      dataDir: '/nonexistent',
      memory: true,
      demoSet: () => 'typical',
      details: () => hosts,
      services: () => [],
      changed: () => {
        changed++;
      },
    },
    { proxmox: fakeProxmox(calls), guest, runbooks: [runbook], now: () => clock.now, demoStepMs: 5 },
  );
  const plan = (hostId = 'pve:qemu:701') => engine.plan({ runbookId: 'snapshot', hostId, params: {} });
  return { engine, calls, clock, runbook, plan, changes: () => changed };
}

const step = (label: string, calls: string[], options: { fail?: boolean; wait?: Promise<void> } = {}): ExecStep => ({
  label,
  where: 'hypervisor',
  command: `fake ${label}`,
  async run(ctx) {
    if (options.wait) await options.wait;
    calls.push(`run ${label}`);
    ctx.log(`${label} output`);
    if (options.fail) throw new Error(`${label} broke`);
  },
  async undo() {
    calls.push(`undo ${label}`);
  },
});

const status = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ActionError) return error.status;
    throw error;
  }
  return 200;
};

test('owner run: plan shows every step, runs in order, keeps the snapshot for rollback', async () => {
  const { engine, calls, runbook, plan, changes } = setup();
  runbook.steps = () => [
    {
      label: 'Take snapshot',
      where: 'hypervisor',
      command: 'snapshot kw-test',
      async run(ctx) {
        const target = ctx.target('pve:qemu:701');
        if (!target) throw new Error('no target');
        await ctx.proxmox.snapshot(target, 'kw-test', 'Keepwatch test');
      },
    },
    step('Second', calls),
  ];
  const planned = await plan();
  expect(planned.steps).toEqual([
    { label: 'Take snapshot', where: 'hypervisor', command: 'snapshot kw-test' },
    { label: 'Second', where: 'hypervisor', command: 'fake Second' },
  ]);
  expect(planned.expiresAt).toBe('2026-12-11T09:30:00.000Z');
  const run = await engine.run(planned.id);
  expect(run.status).toBe('running');
  await engine.idle();
  const done = engine.get(run.id);
  expect(done).toMatchObject({
    status: 'done',
    progress: 1,
    result: 'All good',
    requestedBy: 'owner',
    rollback: { available: true, snapshot: 'kw-test', until: '2026-12-14T09:00:00.000Z' },
  });
  expect(done?.steps.map((s) => s.state)).toEqual(['done', 'done']);
  expect(done?.steps[1]?.output).toEqual(['Second output']);
  expect(calls).toEqual(['snapshot kw-test', 'run Second']);
  expect(engine.view().runs[0]?.id).toBe(run.id);
  expect(changes()).toBeGreaterThan(2);
  expect(engine.auditLines().map((l) => l.message)).toEqual([
    'Snapshot on alpha: started by owner',
    'Snapshot on alpha: done · All good',
  ]);
  // A plan runs once.
  expect(await status(engine.run(planned.id))).toBe(404);
  engine.close();
});

test('planning cannot change anything', async () => {
  const { engine, runbook, calls } = setup();
  const original = runbook.plan;
  runbook.plan = async (ctx, hostId, params) => {
    const target = ctx.target(hostId);
    if (target) await ctx.proxmox.stop(target);
    return original(ctx, hostId, params);
  };
  expect(await status(engine.plan({ runbookId: 'snapshot', hostId: 'pve:qemu:701', params: {} }))).toBe(400);
  expect(await status(engine.plan({ runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: {} }))).toBe(404);
  expect(calls).toEqual([]);
  engine.close();
});

test('a failing step undoes finished steps in reverse', async () => {
  const { engine, calls, runbook, plan } = setup();
  runbook.steps = () => [step('A', calls), step('B', calls), step('C', calls, { fail: true }), step('D', calls)];
  const run = await engine.run((await plan()).id);
  await engine.idle();
  const result = engine.get(run.id);
  expect(calls).toEqual(['run A', 'run B', 'run C', 'undo B', 'undo A']);
  expect(result?.status).toBe('rolled-back');
  expect(result?.result).toBe('Rolled back after a failure');
  expect(result?.steps.map((s) => s.state)).toEqual(['done', 'done', 'failed', 'skipped']);
  expect(result?.steps[2]?.output).toContain('C broke');

  // Nothing to undo → failed.
  runbook.steps = () => [{ label: 'Only', where: 'guest', run: () => Promise.reject(new Error('nope')) }];
  const second = await engine.run((await plan()).id);
  await engine.idle();
  expect(engine.get(second.id)).toMatchObject({ status: 'failed', result: 'Failed at step 1' });
  engine.close();
});

test('disabled actions refuse to run (403) but still plan', async () => {
  const { engine, plan } = setup({ enabled: false });
  const planned = await plan();
  expect(await status(engine.run(planned.id))).toBe(403);
  expect(engine.view().enabled).toBe(false);
  engine.close();
});

test('expired, unknown and blocked plans never run (404/409)', async () => {
  const { engine, clock, plan, runbook } = setup();
  const planned = await plan();
  clock.now = new Date('2026-12-11T09:31:00Z');
  expect(await status(engine.run(planned.id))).toBe(409);
  expect(await status(engine.run('nope'))).toBe(404);
  const original = runbook.plan;
  runbook.plan = async (ctx, hostId, params) => {
    const p = await original(ctx, hostId, params);
    return { ...p, plan: { ...p.plan, blockers: ['Guest agent off'] } };
  };
  expect(await status(engine.run((await plan()).id))).toBe(409);
  engine.close();
});

test('assistant run waits for approval, then runs once approved', async () => {
  const { engine, calls, runbook, plan } = setup();
  runbook.steps = () => [step('A', calls)];
  const run = await engine.run((await plan()).id, 'assistant', 'Desk client');
  expect(run).toMatchObject({ status: 'awaiting-approval', requestedBy: 'assistant', client: 'Desk client' });
  expect(calls).toEqual([]);
  const [approval] = engine.approvals();
  expect(approval).toMatchObject({
    kind: 'action',
    status: 'pending',
    runId: run.id,
    requestedBy: { by: 'assistant', client: 'Desk client' },
    expiresAt: '2026-12-11T09:30:00.000Z',
  });
  if (!approval) throw new Error('no approval');
  const decided = await engine.decide(approval.id, 'approve');
  expect(decided.status).toBe('approved');
  await engine.idle();
  expect(engine.get(run.id)?.status).toBe('done');
  expect(calls).toEqual(['run A']);
  expect(await status(engine.decide(approval.id, 'approve'))).toBe(409);
  expect(engine.auditLines().map((l) => l.message)).toContain(
    'Snapshot on alpha: requested by Desk client, awaiting approval',
  );
  engine.close();
});

test('denied requests never run; unapproved requests expire with the plan', async () => {
  const { engine, calls, runbook, plan, clock } = setup();
  runbook.steps = () => [step('A', calls)];
  const run = await engine.run((await plan()).id, 'schedule');
  const approval = engine.approvals()[0];
  if (!approval) throw new Error('no approval');
  expect((await engine.decide(approval.id, 'deny')).status).toBe('denied');
  expect(engine.get(run.id)).toMatchObject({ status: 'denied' });

  const later = await engine.run((await plan()).id, 'assistant', 'Desk client');
  clock.now = new Date('2026-12-11T10:00:00Z');
  const expired = engine.approvals().find((a) => a.runId === later.id);
  expect(expired?.status).toBe('expired');
  expect(engine.get(later.id)).toMatchObject({ status: 'cancelled', result: 'Approval expired' });
  expect(await status(engine.decide(expired?.id ?? '', 'approve'))).toBe(409);
  expect(calls).toEqual([]);
  engine.close();
});

test('cancel stops between steps and undoes', async () => {
  const { engine, calls, runbook, plan } = setup();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  runbook.steps = () => [step('A', calls), step('B', calls, { wait: gate }), step('C', calls)];
  const run = await engine.run((await plan()).id);
  await Bun.sleep(5);
  await engine.cancel(run.id);
  release();
  await engine.idle();
  expect(calls).toEqual(['run A', 'run B', 'undo B', 'undo A']);
  expect(engine.get(run.id)).toMatchObject({ status: 'cancelled', result: 'Cancelled by owner' });
  expect(engine.get(run.id)?.steps.map((s) => s.state)).toEqual(['done', 'done', 'skipped']);
  expect(await status(engine.cancel(run.id))).toBe(409);
  engine.close();
});

test('one run per host at a time', async () => {
  const { engine, calls, runbook, plan } = setup();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  runbook.steps = () => [step('Slow', calls, { wait: gate })];
  await engine.run((await plan()).id);
  const second = await plan();
  expect(await status(engine.run(second.id))).toBe(409);
  // A request can wait, but approving it while the host is busy is refused.
  await engine.run((await plan()).id, 'assistant', 'Desk client');
  const approval = engine.approvals().find((a) => a.status === 'pending');
  expect(await status(engine.decide(approval?.id ?? '', 'approve'))).toBe(409);
  // Other hosts are free.
  runbook.steps = () => [step('Other', calls)];
  expect((await engine.run((await plan('pve:lxc:702')).id)).status).toBe('running');
  release();
  await engine.idle();
  expect(await engine.decide(approval?.id ?? '', 'approve')).toMatchObject({ status: 'approved' });
  await engine.idle();
  engine.close();
});

test('rollback to the run snapshot inside the window; old kw- snapshots are swept', async () => {
  const { engine, calls, runbook, plan, clock } = setup();
  runbook.steps = () => [
    {
      label: 'Take snapshot',
      where: 'hypervisor',
      async run(ctx) {
        const target = ctx.target('pve:qemu:701');
        if (target) await ctx.proxmox.snapshot(target, 'kw-test', 'Keepwatch test');
      },
    },
  ];
  const first = await engine.run((await plan()).id);
  await engine.idle();
  const rolling = await engine.rollback(first.id);
  expect(rolling.status).toBe('running');
  await engine.idle();
  expect(engine.get(first.id)).toMatchObject({ status: 'rolled-back', rollback: { available: false } });
  expect(calls).toEqual(['snapshot kw-test', 'rollback kw-test']);
  expect(await status(engine.rollback(first.id))).toBe(409);

  const second = await engine.run((await plan()).id);
  await engine.idle();
  clock.now = new Date('2026-12-14T10:00:00Z');
  expect(await status(engine.rollback(second.id))).toBe(409);
  expect(await engine.sweep()).toBe(1);
  expect(calls.at(-1)).toBe('delete kw-test');
  // At most hourly.
  expect(await engine.sweep()).toBe(0);
  engine.close();
});

test('demo mode simulates runs and approvals without touching anything', async () => {
  const { engine, calls } = setup({ mode: 'demo', enabled: false });
  const planned = await engine.plan({ runbookId: 'free-space', hostId: 'devbox', params: {} });
  expect(planned.steps.length).toBeGreaterThan(0);
  const run = await engine.run(planned.id);
  expect(run.status).toBe('running');
  await engine.idle();
  expect(engine.get(run.id)).toMatchObject({ status: 'done', progress: 1, result: 'Simulated · nothing changed' });
  expect(engine.view().runs[0]?.id).toBe(run.id);
  const fixture = engine.approvals().find((a) => a.status === 'pending');
  expect(fixture).toBeDefined();
  expect((await engine.decide(fixture?.id ?? '', 'deny')).status).toBe('denied');
  expect(calls).toEqual([]);
  engine.close();
});
