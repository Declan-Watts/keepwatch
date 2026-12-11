import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostDetail, LogLine, RunbookId } from '@keepwatch/shared';
import { ActionEngine, ActionError, redact } from '../src/actions/engine';
import { show } from '../src/actions/runbooks/disk';
import { ActionStore } from '../src/actions/store';
import {
  type ExecStep,
  type GuestExec,
  type ProxmoxWriter,
  type RunbookImpl,
  UnknownStateError,
} from '../src/actions/types';
import { parseConfig } from '../src/config';

const hosts: HostDetail[] = [
  { id: 'pve:node:orbit', name: 'orbit', kind: 'hypervisor', status: 'ok' },
  { id: 'pve:qemu:701', name: 'alpha', kind: 'vm', status: 'ok', parentId: 'pve:node:orbit', vmid: 701 },
  { id: 'pve:lxc:702', name: 'beta', kind: 'lxc', status: 'ok', parentId: 'pve:node:orbit', vmid: 702 },
];

interface Tasks {
  ok: boolean;
  /** What Proxmox reports as the guest's live power state. */
  running: boolean;
  /** Holds snapshot deletes until it resolves. */
  hold?: Promise<void>;
}

function fakeProxmox(calls: string[], tasks: Tasks): ProxmoxWriter {
  const task = (what: string) => async () => {
    calls.push(what);
    return 'UPID:orbit:fake';
  };
  return {
    isRunning: async () => tasks.running,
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
      await tasks.hold;
      calls.push(`delete ${name}`);
      return 'UPID:orbit:fake';
    },
    resizeDisk: async () => {
      calls.push('resize');
    },
    setConfig: async () => {
      calls.push('config');
    },
    waitTask: async () => (tasks.ok ? { ok: true, exit: 'OK' } : { ok: false, exit: 'snapshot failed' }),
  };
}

const guest: GuestExec = { available: async () => false, run: () => Promise.reject(new Error('no exec')) };

function setup(
  options: {
    enabled?: boolean;
    mode?: 'live' | 'demo';
    id?: RunbookId;
    drainMs?: number;
    /** A real database file (shared between engines) instead of memory. */
    dataDir?: string;
    passive?: boolean;
  } = {},
) {
  const id = options.id ?? 'grow-disk';
  const config = parseConfig(`
    mode: ${options.mode ?? 'live'}
    actions:
      enabled: ${options.enabled ?? true}
      plan_ttl: 30m
  `);
  const calls: string[] = [];
  const tasks: Tasks = { ok: true, running: true };
  const audited: LogLine[] = [];
  let changed = 0;
  const clock = { now: new Date('2026-12-11T09:00:00Z') };
  const runbook: RunbookImpl & { steps: () => ExecStep[]; hosts?: string[] } = {
    id,
    steps: () => [],
    describe: () => ({
      id,
      name: 'Grow disk',
      icon: 'camera',
      why: 'Test runbook',
      risk: 'none',
      targets: ['pve:qemu:701'],
      params: [],
      snapshot: true,
    }),
    async plan(_ctx, hostId, params) {
      return {
        plan: { runbookId: id, hostId, params, steps: [], risk: 'none', snapshot: true },
        steps: runbook.steps(),
        hosts: runbook.hosts,
        result: async () => 'All good',
      };
    },
  };
  const engine = new ActionEngine(
    config,
    {
      dataDir: options.dataDir ?? '/nonexistent',
      memory: !options.dataDir,
      demoSet: () => 'typical',
      details: () => hosts,
      services: () => [],
      changed: () => {
        changed++;
      },
      audit: (line) => audited.push(line),
    },
    {
      proxmox: fakeProxmox(calls, tasks),
      guest,
      runbooks: [runbook],
      now: () => clock.now,
      demoStepMs: 5,
      drainMs: options.drainMs,
      passive: options.passive,
    },
  );
  /** The owner's own plan, as `POST /api/actions/plan` makes it. */
  const plan = (hostId = 'pve:qemu:701') => engine.plan({ runbookId: id, hostId, params: {} }, 'owner');
  return { engine, calls, clock, runbook, plan, tasks, audited, changes: () => changed };
}

/** A step that takes a `kw-` snapshot and waits for its task, as the runbooks do. */
const snapshotStep = (name = 'kw-test'): ExecStep => ({
  label: 'Take snapshot',
  where: 'hypervisor',
  command: `snapshot ${name}`,
  async run(ctx) {
    const target = ctx.target('pve:qemu:701');
    if (!target) throw new Error('no target');
    const task = await ctx.proxmox.waitTask(target.node, await ctx.proxmox.snapshot(target, name, 'test'), 1000);
    if (!task.ok) throw new Error('Snapshot failed');
  },
});

/** A gate a step can wait on. */
const gate = () => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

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
  runbook.steps = () => [snapshotStep(), step('Second', calls)];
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
    'Grow disk on alpha: started by owner',
    'Grow disk on alpha: done · All good',
  ]);
  // A plan runs once.
  expect(await status(engine.run(planned.id))).toBe(404);
  await engine.close();
});

test('planning cannot change anything', async () => {
  const { engine, runbook, calls } = setup();
  const original = runbook.plan;
  runbook.plan = async (ctx, hostId, params) => {
    const target = ctx.target(hostId);
    if (target) await ctx.proxmox.stop(target);
    return original(ctx, hostId, params);
  };
  expect(await status(engine.plan({ runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: {} }))).toBe(400);
  expect(await status(engine.plan({ runbookId: 'free-space', hostId: 'pve:qemu:701', params: {} }))).toBe(404);
  expect(calls).toEqual([]);
  await engine.close();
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
  await engine.close();
});

test('disabled actions refuse to run (403) but still plan', async () => {
  const { engine, plan } = setup({ enabled: false });
  const planned = await plan();
  expect(await status(engine.run(planned.id))).toBe(403);
  expect(engine.view().enabled).toBe(false);
  await engine.close();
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
  await engine.close();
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
    'Grow disk on alpha: requested by Desk client, awaiting approval',
  );
  await engine.close();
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
  await engine.close();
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
  await engine.close();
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
  await engine.close();
});

test('rollback to the run snapshot inside the window; old kw- snapshots are swept', async () => {
  const { engine, calls, runbook, plan, clock } = setup();
  runbook.steps = () => [snapshotStep()];
  const first = await engine.run((await plan()).id);
  await engine.idle();
  const rolling = await engine.rollback(first.id);
  expect(rolling.status).toBe('running');
  await engine.idle();
  expect(engine.get(first.id)).toMatchObject({ status: 'rolled-back', rollback: { available: false } });
  // alpha was running: a disk-only rollback stops it, so it is started again.
  expect(calls).toEqual(['snapshot kw-test', 'rollback kw-test', 'start']);
  expect(await status(engine.rollback(first.id))).toBe(409);

  const second = await engine.run((await plan()).id);
  await engine.idle();
  clock.now = new Date('2026-12-14T10:00:00Z');
  expect(await status(engine.rollback(second.id))).toBe(409);
  expect(await engine.sweep()).toBe(1);
  expect(calls.at(-1)).toBe('delete kw-test');
  // At most hourly.
  expect(await engine.sweep()).toBe(0);
  await engine.close();
});

test('demo mode simulates runs and approvals without touching anything', async () => {
  const { engine, calls } = setup({ mode: 'demo', enabled: false });
  const planned = await engine.plan({ runbookId: 'free-space', hostId: 'devbox', params: {} }, 'owner');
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
  await engine.close();
});

test('the owner only runs their own plans; assistant plans go through an Approval', async () => {
  const { engine, calls, runbook } = setup();
  runbook.steps = () => [step('A', calls)];
  // engine.plan defaults to the assistant (MCP); only the owner's route passes 'owner'.
  const assistantPlan = await engine.plan({ runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: {} });
  expect(await status(engine.run(assistantPlan.id, 'owner'))).toBe(403);
  const run = await engine.run(assistantPlan.id, 'assistant', 'Desk client');
  expect(run.status).toBe('awaiting-approval');
  expect(calls).toEqual([]);
  await engine.close();
});

test('every host a run touches is locked, for runs, approvals, rollback and the sweep', async () => {
  const { engine, calls, runbook, plan, clock } = setup();
  // An earlier run on beta left a snapshot that is due for the sweep.
  runbook.steps = () => [snapshotStep()];
  const old = await engine.run((await plan('pve:lxc:702')).id);
  await engine.idle();
  expect(engine.get(old.id)?.rollback?.available).toBe(true);

  const slow = gate();
  runbook.hosts = ['pve:lxc:702'];
  runbook.steps = () => [step('Slow', calls, { wait: slow.promise })];
  await engine.run((await plan()).id);
  // beta is busy through the first run's extra host.
  runbook.hosts = undefined;
  runbook.steps = () => [step('Other', calls)];
  expect(await status(engine.run((await plan('pve:lxc:702')).id))).toBe(409);
  await engine.run((await plan('pve:lxc:702')).id, 'assistant', 'Desk client');
  const approval = engine.approvals().find((a) => a.status === 'pending');
  expect(await status(engine.decide(approval?.id ?? '', 'approve'))).toBe(409);
  expect(await status(engine.rollback(old.id))).toBe(409);
  clock.now = new Date('2026-12-14T10:00:00Z');
  expect(await engine.sweep()).toBe(0);
  expect(calls).not.toContain('delete kw-test');
  slow.open();
  await engine.idle();
  await engine.close();
});

test('a snapshot is Keepwatch’s only once its task finished OK; the owner’s manual snapshots are never swept', async () => {
  const failed = setup();
  failed.tasks.ok = false;
  failed.runbook.steps = () => [snapshotStep()];
  const run = await failed.engine.run((await failed.plan()).id);
  await failed.engine.idle();
  expect(failed.engine.get(run.id)?.rollback).toBeUndefined();
  failed.clock.now = new Date('2026-12-14T10:00:00Z');
  failed.tasks.ok = true;
  expect(await failed.engine.sweep()).toBe(0);
  await failed.engine.close();

  const manual = setup({ id: 'snapshot' });
  manual.runbook.steps = () => [snapshotStep('kw-mine')];
  const mine = await manual.engine.run((await manual.plan()).id);
  await manual.engine.idle();
  expect(manual.engine.get(mine.id)?.rollback).toMatchObject({ available: true, snapshot: 'kw-mine' });
  manual.clock.now = new Date('2026-12-20T10:00:00Z');
  expect(await manual.engine.sweep()).toBe(0);
  expect(manual.calls).not.toContain('delete kw-mine');
  await manual.engine.close();
});

test('a guest command in an unknown state fails the run, skips undo and keeps the host locked', async () => {
  const { engine, calls, runbook, plan } = setup();
  const settled = gate();
  runbook.steps = () => [
    step('A', calls),
    {
      label: 'Stuck',
      where: 'guest',
      run: () => Promise.reject(new UnknownStateError(settled.promise)),
    },
  ];
  const run = await engine.run((await plan()).id);
  await engine.idle();
  expect(engine.get(run.id)).toMatchObject({ status: 'failed', result: 'State unknown: check the guest' });
  expect(engine.get(run.id)?.steps[1]?.output).toContain('State unknown: check the guest');
  expect(calls).toEqual(['run A']);
  runbook.steps = () => [step('Next', calls)];
  expect(await status(engine.run((await plan()).id))).toBe(409);
  settled.open();
  await Bun.sleep(1);
  expect((await engine.run((await plan()).id)).status).toBe('running');
  await engine.idle();
  await engine.close();
});

test('close() cancels running actions and waits for their undo, bounded', async () => {
  const { engine, calls, runbook, plan, audited } = setup();
  const slow = gate();
  runbook.steps = () => [step('A', calls), step('B', calls, { wait: slow.promise }), step('C', calls)];
  await engine.run((await plan()).id);
  await Bun.sleep(5);
  const closing = engine.close();
  expect(await status(engine.run((await plan()).id))).toBe(409);
  slow.open();
  await closing;
  expect(calls).toEqual(['run A', 'run B', 'undo B', 'undo A']);
  expect(audited.at(-1)?.message).toBe('Grow disk on alpha: cancelled · Cancelled by owner');

  // An undo that never finishes doesn't hold shutdown forever.
  const stuck = setup({ drainMs: 20 });
  stuck.runbook.steps = () => [
    { label: 'Hangs', where: 'guest', run: () => Bun.sleep(5), undo: () => new Promise<void>(() => {}) },
    step('Waits', stuck.calls, { wait: new Promise<void>(() => {}) }),
  ];
  await stuck.engine.run((await stuck.plan()).id);
  await Bun.sleep(10);
  await stuck.engine.close();
});

test('the preview shows exactly what runs; stored output, audit log and settled approvals keep no credentials', async () => {
  expect(redact('curl -H "Authorization: Bearer abc.def" https://x.example.test')).toBe(
    'curl -H "Authorization: Bearer •••" https://x.example.test',
  );
  expect(redact('DB_PASSWORD=hunter2 api-key: k1 TOKEN="a b" ok=1')).toBe(
    'DB_PASSWORD=••• api-key: ••• TOKEN=••• ok=1',
  );
  const { engine, runbook, audited } = setup();
  const original = runbook.plan;
  runbook.plan = async (ctx, hostId) => original(ctx, hostId, { command: 'deploy --token=s3cr3t' });
  runbook.steps = () => [
    {
      label: 'Run it',
      where: 'guest',
      command: "sh -c 'deploy --token=s3cr3t'",
      async run(ctx) {
        ctx.log('login ok, password: s3cr3t');
      },
    },
  ];
  const planned = await engine.plan({ runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: {} }, 'owner');
  // What the owner approves is exactly what runs.
  expect(planned.steps[0]?.command).toBe("sh -c 'deploy --token=s3cr3t'");
  expect(planned.params).toEqual({ command: 'deploy --token=s3cr3t' });
  const run = await engine.run(planned.id);
  await engine.idle();
  expect(engine.get(run.id)?.steps[0]?.output).toEqual(['login ok, password: •••']);
  expect(JSON.stringify([engine.get(run.id), audited])).not.toContain('s3cr3t');

  // An assistant request shows the exact command while pending; once decided, history keeps no credentials.
  const asked = await engine.plan({ runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: {} });
  await engine.run(asked.id, 'assistant', 'desk');
  const [pending] = engine.approvals().filter((a) => a.status === 'pending');
  expect(pending?.plan?.steps[0]?.command).toBe("sh -c 'deploy --token=s3cr3t'");
  await engine.decide(pending?.id ?? '', 'deny');
  expect(JSON.stringify(engine.approvals())).not.toContain('s3cr3t');
  await engine.close();
});

test('plans keep the runbook’s cleaned params, not the raw input', async () => {
  const { engine, runbook } = setup();
  const original = runbook.plan;
  runbook.plan = async (ctx, hostId) => original(ctx, hostId, { size: 1000 });
  const planned = await engine.plan(
    { runbookId: 'grow-disk', hostId: 'pve:qemu:701', params: { size: '1000', extra: 'x' } },
    'owner',
  );
  expect(planned.params).toEqual({ size: 1000 });
  await engine.close();
});

test('redaction never hides what runs, and quoting never splits a secret out of view', () => {
  // Values stop at shell operators, so the rest of the command stays visible.
  expect(redact('TOKEN=fake;echo ok')).toBe('TOKEN=•••;echo ok');
  expect(redact('TOKEN=fake&&rm -rf /tmp/x|tee y>z')).toBe('TOKEN=•••&&rm -rf /tmp/x|tee y>z');
  expect(redact('TOKEN=fake`id` PASSWORD=x$(id)')).toBe('TOKEN=•••`id` PASSWORD=•••$(id)');
  expect(redact('TOKEN="$(cat /etc/hostname)"')).toBe('TOKEN="$(cat /etc/hostname)"');
  // JSON-style keys in output.
  expect(redact('{"password": "x1", "token":"y2"}')).toBe('{"password": •••, "token":•••}');
  // `KEY= cmd` sets an empty KEY and runs cmd: nothing to hide.
  expect(redact('TOKEN= echo ok')).toBe('TOKEN= echo ok');
  // Previews are never redacted: show() only quotes.
  expect(show(['sh', '-c', 'TOKEN=fake;echo ok'])).toBe("sh -c 'TOKEN=fake;echo ok'");
});

test('hosts are released when saving the run fails at start or at the end', async () => {
  const { engine, calls, runbook, plan } = setup();
  runbook.steps = () => [step('A', calls)];
  const save = ActionStore.prototype.saveRun;
  const spy = spyOn(ActionStore.prototype, 'saveRun');
  try {
    spy.mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(engine.run((await plan()).id)).rejects.toThrow('disk full');
    spy.mockImplementation(function (this: ActionStore, run) {
      if (run.status === 'done') throw new Error('disk full');
      save.call(this, run);
    });
    expect((await engine.run((await plan()).id)).status).toBe('running');
    await engine.idle();
  } finally {
    spy.mockRestore();
  }
  // Both failures released alpha: a new run starts.
  expect((await engine.run((await plan()).id)).status).toBe('running');
  await engine.idle();
  await engine.close();
});

test('a passive engine (stdio) reads and plans but never recovers, sweeps or acts', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'kw-actions-'));
  try {
    const server = setup({ dataDir });
    const slow = gate();
    server.runbook.steps = () => [step('Slow', server.calls, { wait: slow.promise })];
    const running = await server.engine.run((await server.plan()).id);
    await server.engine.run((await server.plan('pve:lxc:702')).id, 'assistant', 'Desk client');

    const stdio = setup({ dataDir, passive: true });
    // Opening it didn't mark the server's run interrupted or expire its approval.
    expect(stdio.engine.get(running.id)?.status).toBe('running');
    const approval = stdio.engine.approvals().find((a) => a.status === 'pending');
    expect(approval).toBeDefined();
    expect(stdio.engine.view().runs.length).toBe(2);
    const planned = await stdio.plan();
    expect(await status(stdio.engine.run(planned.id))).toBe(409);
    expect(await status(stdio.engine.decide(approval?.id ?? '', 'approve'))).toBe(409);
    expect(await status(stdio.engine.cancel(running.id))).toBe(409);
    expect(await status(stdio.engine.rollback(running.id))).toBe(409);
    stdio.clock.now = new Date('2026-12-20T10:00:00Z');
    expect(await stdio.engine.sweep()).toBe(0);
    expect(stdio.calls).toEqual([]);
    await stdio.engine.close();

    slow.open();
    await server.engine.idle();
    await server.engine.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('manual rollback restarts only if Proxmox says the guest is running right now', async () => {
  const { engine, calls, runbook, plan, tasks } = setup();
  runbook.steps = () => [snapshotStep()];
  const run = await engine.run((await plan()).id);
  await engine.idle();
  // The collector still says alpha is "ok", but it was shut down since.
  tasks.running = false;
  await engine.rollback(run.id);
  await engine.idle();
  expect(engine.get(run.id)?.status).toBe('rolled-back');
  expect(calls).toEqual(['snapshot kw-test', 'rollback kw-test']);
  await engine.close();
});

test('shutdown waits for a sweep in flight before closing the database', async () => {
  const { engine, runbook, plan, clock, tasks, audited } = setup();
  runbook.steps = () => [snapshotStep()];
  await engine.run((await plan()).id);
  await engine.idle();
  clock.now = new Date('2026-12-14T10:00:00Z');
  const hold = gate();
  tasks.hold = hold.promise;
  const sweeping = engine.sweep();
  const closing = engine.close();
  // No new sweep once closing.
  clock.now = new Date('2026-12-15T10:00:00Z');
  expect(await engine.sweep()).toBe(0);
  hold.open();
  await closing;
  expect(await sweeping).toBe(1);
  // The delete was recorded before the store closed.
  expect(audited.at(-1)?.message).toBe('Snapshot kw-test on alpha: deleted after 3 days');
});

test('the sweep never deletes a snapshot still offered for rollback', async () => {
  const { engine, calls, runbook, plan, clock } = setup();
  // The run takes its snapshot at 09:00 and finishes two hours later.
  runbook.steps = () => [
    snapshotStep(),
    {
      label: 'Slow step',
      where: 'guest',
      async run() {
        clock.now = new Date('2026-12-11T11:00:00Z');
      },
    },
  ];
  const run = await engine.run((await plan()).id);
  await engine.idle();
  expect(engine.get(run.id)?.rollback?.until).toBe('2026-12-14T11:00:00.000Z');
  // Three days after the snapshot, but still inside the rollback window.
  clock.now = new Date('2026-12-14T10:00:00Z');
  expect(await engine.sweep()).toBe(0);
  expect(calls).not.toContain('delete kw-test');
  expect((await engine.rollback(run.id)).status).toBe('running');
  await engine.idle();
  await engine.close();
});
