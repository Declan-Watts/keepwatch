import { afterEach, describe, expect, test } from 'bun:test';
import type { HostDetail } from '@keepwatch/shared';
import { scheduleVersion } from '@keepwatch/shared';
import { ActionEngine } from '../src/actions/engine';
import { powerRunbooks, powerScheduleRunbook } from '../src/actions/runbooks/power';
import type { ProxmoxWriter } from '../src/actions/types';
import { parseConfig } from '../src/config';
import { daysLabel, labInstant, nextSlot, PowerSchedules, parseDays, WEEKDAYS } from '../src/schedules';

const TZ = 'Europe/London';
const WEEKDAYS_ONLY = WEEKDAYS.slice(0, 5);

describe('next-run maths', () => {
  test('lab time to UTC, summer and winter', () => {
    expect(labInstant('2026-07-01', '23:30', TZ).toISOString()).toBe('2026-07-01T22:30:00.000Z');
    expect(labInstant('2026-12-01', '23:30', TZ).toISOString()).toBe('2026-12-01T23:30:00.000Z');
  });

  test('a time skipped by spring forward runs an hour later', () => {
    // 2026-03-29: 01:00 GMT jumps to 02:00 BST, so 01:30 never happens.
    expect(labInstant('2026-03-29', '01:30', TZ).toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });

  test('a time that happens twice at fall back runs the first time', () => {
    // 2026-10-25: 02:00 BST falls back to 01:00 GMT, so 01:30 happens at 00:30Z and 01:30Z.
    expect(labInstant('2026-10-25', '01:30', TZ).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });

  test('the same wall time across a DST change', () => {
    const tz = 'Pacific/Auckland';
    // NZ starts daylight time on 2026-09-27 (+12 → +13).
    const before = nextSlot('07:00', WEEKDAYS, tz, new Date('2026-09-25T00:00:00Z'));
    const after = nextSlot('07:00', WEEKDAYS, tz, new Date('2026-09-26T00:00:00Z'));
    expect(before?.toISOString()).toBe('2026-09-25T19:00:00.000Z');
    expect(after?.toISOString()).toBe('2026-09-26T18:00:00.000Z');
  });

  test('day sets skip the days not picked', () => {
    // Friday 2026-12-11 23:40 London: the next weekday 23:30 is Monday.
    const from = new Date('2026-12-11T23:40:00Z');
    expect(nextSlot('23:30', WEEKDAYS_ONLY, TZ, from)?.toISOString()).toBe('2026-12-14T23:30:00.000Z');
    expect(nextSlot('07:00', ['sat', 'sun'], TZ, from)?.toISOString()).toBe('2026-12-12T07:00:00.000Z');
    expect(nextSlot('07:00', ['wed'], TZ, from)?.toISOString()).toBe('2026-12-16T07:00:00.000Z');
    expect(nextSlot('07:00', [], TZ, from)).toBeUndefined();
  });

  test('strictly after: a slot at exactly `from` is next week', () => {
    const from = new Date('2026-12-14T23:30:00Z');
    expect(nextSlot('23:30', ['mon'], TZ, from)?.toISOString()).toBe('2026-12-21T23:30:00.000Z');
  });

  test('days parse and read back short', () => {
    expect(parseDays('fri,mon,Mon, tue,nope')).toEqual(['mon', 'tue', 'fri']);
    expect(parseDays(['sun', 'sat'])).toEqual(['sat', 'sun']);
    expect(daysLabel(WEEKDAYS)).toBe('Every day');
    expect(daysLabel(WEEKDAYS_ONLY)).toBe('Mon–Fri');
    expect(daysLabel(['sat', 'sun'])).toBe('Sat–Sun');
    expect(daysLabel(['mon', 'wed', 'fri'])).toBe('Mon, Wed, Fri');
    expect(daysLabel(['thu'])).toBe('Thu');
  });
});

/* ------------------------------------------------------------------------------- with a real engine */

const fresh = (): HostDetail[] => [
  { id: 'pve:node:orbit', name: 'orbit', kind: 'hypervisor', status: 'ok' },
  { id: 'pve:qemu:301', name: 'media', kind: 'vm', status: 'ok', parentId: 'pve:node:orbit', vmid: 301 },
  {
    id: 'pve:qemu:302',
    name: 'games',
    kind: 'vm',
    status: 'down',
    reason: 'Guest stopped',
    parentId: 'pve:node:orbit',
    vmid: 302,
  },
];

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

function setup() {
  const hosts = fresh();
  const calls: string[] = [];
  const tasks: { ok: boolean; hold?: Promise<void> } = { ok: true };
  const task = (what: string) => async () => {
    calls.push(what);
    return 'UPID:orbit:fake';
  };
  const proxmox: ProxmoxWriter = {
    isRunning: async () => true,
    start: task('start'),
    shutdown: task('shutdown'),
    stop: task('stop'),
    snapshot: task('snapshot'),
    rollback: task('rollback'),
    deleteSnapshot: task('delete'),
    resizeDisk: async () => {},
    setConfig: async () => {},
    waitTask: async () => {
      await tasks.hold;
      return tasks.ok ? { ok: true, exit: 'OK' } : { ok: false, exit: 'guest refused' };
    },
  };
  // Friday 2026-12-11, 20:00 London (GMT).
  const clock = { now: new Date('2026-12-11T20:00:00Z') };
  const schedules = new PowerSchedules({ dataDir: '/nonexistent', memory: true, timezone: TZ, now: () => clock.now });
  const config = parseConfig(`
    mode: live
    actions:
      enabled: true
      plan_ttl: 30m
  `);
  const engine = new ActionEngine(
    config,
    {
      dataDir: '/nonexistent',
      memory: true,
      demoSet: () => 'typical',
      details: () => hosts,
      services: () => [],
      changed: () => {},
    },
    {
      proxmox,
      runbooks: [...powerRunbooks, powerScheduleRunbook(schedules)],
      now: () => clock.now,
      preApproved: (plan) => schedules.preApproved(plan),
    },
  );
  open.push(engine, schedules);
  const at = (iso: string) => {
    clock.now = new Date(iso);
  };
  /** The owner's flow: plan the schedule, read the preview, approve it. */
  const save = async (hostId: string, params: Record<string, string>) => {
    const plan = await engine.plan({ runbookId: 'power-schedule', hostId, params }, 'owner');
    await engine.run(plan.id, 'owner');
    await engine.idle();
    const saved = schedules.forHost(hostId);
    if (!saved) throw new Error('not saved');
    return saved;
  };
  const tick = async () => {
    await schedules.tick(engine);
    await engine.idle();
  };
  return { hosts, calls, tasks, schedules, engine, at, save, tick };
}

const MON_FRI = { off: '23:30', on: '07:00', days: 'mon,tue,wed,thu,fri' };

describe('saving a schedule', () => {
  test('the owner approves a plan that only saves it', async () => {
    const { engine, schedules, calls } = setup();
    const plan = await engine.plan({ runbookId: 'power-schedule', hostId: 'pve:qemu:301', params: MON_FRI }, 'owner');
    expect(plan.steps).toEqual([
      { label: 'Save power schedule', where: 'keepwatch', command: 'Stop media at 23:30, start at 07:00, Mon–Fri' },
    ]);
    expect(plan.params).toEqual({ off: '23:30', on: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
    expect(schedules.list()).toEqual([]);
    await engine.run(plan.id, 'owner');
    await engine.idle();
    const [saved] = schedules.list();
    expect(saved).toMatchObject({ hostId: 'pve:qemu:301', off: '23:30', on: '07:00', active: true });
    expect(saved?.nextOff).toBe('2026-12-11T23:30:00.000Z');
    expect(saved?.nextOn).toBe('2026-12-14T07:00:00.000Z');
    expect(calls).toEqual([]);
  });

  test('an approved edit retains identity and pause, rejects stale plans and never operates a guest', async () => {
    const { engine, schedules, save, calls } = setup();
    const hostId = 'pve:qemu:301';
    const saved = await save(hostId, MON_FRI);
    schedules.setActive(saved.id, false);
    const params = { off: '22:15', on: '06:30', days: ['sat', 'sun'], previous: scheduleVersion(saved) };
    const plan = await engine.plan({ runbookId: 'power-schedule', hostId, params }, 'owner');
    const stale = await engine.plan(
      { runbookId: 'power-schedule', hostId, params: { ...params, off: '21:00' } },
      'owner',
    );
    expect(plan.steps[0]?.command).toContain('22:15');
    expect(schedules.get(saved.id)?.off).toBe('23:30');
    await engine.run(plan.id, 'owner');
    await engine.idle();
    expect(schedules.list()).toHaveLength(1);
    expect(schedules.get(saved.id)).toMatchObject({
      active: false,
      off: '22:15',
      days: ['sat', 'sun'],
      createdAt: saved.createdAt,
    });
    const blocked = await engine.run(stale.id, 'owner');
    await engine.idle();
    expect(engine.get(blocked.id)?.status).toBe('failed');
    expect(schedules.get(saved.id)?.off).toBe('22:15');
    await expect(engine.plan({ runbookId: 'power-schedule', hostId: 'pve:qemu:302', params }, 'owner')).rejects.toThrow(
      'Schedule changed',
    );
    expect(calls).toEqual([]);
  });
  test('one schedule per guest, and bad times are refused', async () => {
    const { engine, save } = setup();
    await save('pve:qemu:301', MON_FRI);
    const again = await engine.plan({ runbookId: 'power-schedule', hostId: 'pve:qemu:301', params: MON_FRI }, 'owner');
    expect(again.blockers).toEqual(['Already has a schedule']);
    const plan = (params: Record<string, string>) =>
      engine.plan({ runbookId: 'power-schedule', hostId: 'pve:qemu:302', params }, 'owner');
    await expect(plan({ ...MON_FRI, off: '25:00' })).rejects.toThrow('Expected HH:MM');
    await expect(plan({ ...MON_FRI, on: '23:30' })).rejects.toThrow('Off and on must differ');
    await expect(plan({ ...MON_FRI, days: '' })).rejects.toThrow();
  });

  test('describe offers guests without a schedule', async () => {
    const { engine, save } = setup();
    const targets = () => engine.view().runbooks.find((r) => r.id === 'power-schedule')?.targets;
    expect(targets()).toEqual(['pve:qemu:301', 'pve:qemu:302']);
    await save('pve:qemu:301', MON_FRI);
    expect(targets()).toEqual(['pve:qemu:302']);
  });
});

describe('the minute tick', () => {
  test('runs a due stop once, as a pre-approved schedule run', async () => {
    const { at, save, tick, calls, schedules, engine } = setup();
    const saved = await save('pve:qemu:301', MON_FRI);
    at('2026-12-11T23:29:00Z');
    await tick();
    expect(calls).toEqual([]);
    at('2026-12-11T23:30:00Z');
    await tick();
    expect(calls).toEqual(['shutdown']);
    const last = schedules.get(saved.id)?.lastRun;
    expect(last).toMatchObject({ action: 'off', slot: '2026-12-11T23:30:00.000Z', status: 'running' });
    expect(engine.get(last?.runId ?? '')).toMatchObject({ runbookId: 'stop-guest', requestedBy: 'schedule' });
    expect(engine.approvals()).toEqual([]);
    at('2026-12-11T23:31:00Z');
    await tick();
    expect(calls).toEqual(['shutdown']);
    expect(schedules.get(saved.id)?.lastRun?.status).toBe('done');
  });

  test('a new schedule does not fire for a slot that passed before it was saved', async () => {
    const { at, save, tick, calls } = setup();
    at('2026-12-11T23:40:00Z');
    await save('pve:qemu:301', { ...MON_FRI, days: 'mon,tue,wed,thu,fri,sat,sun' });
    await tick();
    expect(calls).toEqual([]);
  });

  test('skips when the guest is already in the target state', async () => {
    const { at, save, tick, calls, schedules } = setup();
    const saved = await save('pve:qemu:302', MON_FRI);
    at('2026-12-11T23:30:00Z');
    await tick();
    expect(calls).toEqual([]);
    expect(schedules.get(saved.id)?.lastRun).toMatchObject({ action: 'off', status: 'skipped', note: 'Already off' });
  });

  test('a failed run is recorded and the schedule keeps going', async () => {
    const { at, save, tick, calls, tasks, schedules, hosts } = setup();
    const saved = await save('pve:qemu:301', MON_FRI);
    tasks.ok = false;
    at('2026-12-11T23:30:00Z');
    await tick();
    at('2026-12-11T23:31:00Z');
    await tick();
    expect(schedules.get(saved.id)?.lastRun).toMatchObject({ status: 'failed', action: 'off' });
    expect(schedules.get(saved.id)?.active).toBe(true);
    // Monday morning: the guest is off now and the start runs.
    tasks.ok = true;
    const media = hosts.find((h) => h.id === 'pve:qemu:301');
    if (media) Object.assign(media, { status: 'down', reason: 'Guest stopped' });
    at('2026-12-14T07:00:00Z');
    await tick();
    expect(calls).toEqual(['shutdown', 'start']);
    expect(schedules.get(saved.id)?.lastRun).toMatchObject({ action: 'on', status: 'running' });
  });

  test('never stops a guest another run holds: retries, then records it missed', async () => {
    const { at, save, calls, tasks, schedules, engine } = setup();
    const saved = await save('pve:qemu:301', MON_FRI);
    // The owner's own snapshot run holds the guest's lock until its task finishes.
    let release = () => {};
    tasks.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    at('2026-12-11T23:29:00Z');
    const snap = await engine.plan({ runbookId: 'snapshot', hostId: 'pve:qemu:301', params: {} }, 'owner');
    await engine.run(snap.id, 'owner');
    at('2026-12-11T23:30:00Z');
    await schedules.tick(engine);
    expect(calls).toEqual(['snapshot']);
    expect(schedules.get(saved.id)?.lastRun).toBeUndefined();
    at('2026-12-12T00:01:00Z');
    await schedules.tick(engine);
    expect(calls).toEqual(['snapshot']);
    expect(schedules.get(saved.id)?.lastRun).toMatchObject({
      status: 'failed',
      note: 'Missed: Another action is running on this host',
    });
    release();
    await engine.idle();
  });
});

describe('approval rule', () => {
  test('pre-approves only the plan the tick is running', async () => {
    const { save, engine, schedules } = setup();
    await save('pve:qemu:301', MON_FRI);
    // Any other stop request (assistant, or a stray "schedule" request) waits for the owner.
    const plan = await engine.plan({ runbookId: 'stop-guest', hostId: 'pve:qemu:301', params: {} });
    expect(schedules.preApproved(plan)).toBe(false);
    const run = await engine.run(plan.id, 'schedule');
    expect(run.status).toBe('awaiting-approval');
    expect(engine.approvals()).toHaveLength(1);
  });

  test('pause stops runs; resume does not catch up', async () => {
    const { at, save, tick, calls, schedules } = setup();
    const saved = await save('pve:qemu:301', MON_FRI);
    expect(schedules.setActive(saved.id, false)).toMatchObject({ active: false, nextOff: undefined });
    at('2026-12-11T23:30:00Z');
    await tick();
    expect(calls).toEqual([]);
    at('2026-12-11T23:45:00Z');
    expect(schedules.setActive(saved.id, true).nextOff).toBe('2026-12-14T23:30:00.000Z');
    await tick();
    expect(calls).toEqual([]);
  });

  test('a paused schedule is never pre-approved, even mid-tick', async () => {
    const { at, save, schedules, engine } = setup();
    const saved = await save('pve:qemu:301', MON_FRI);
    at('2026-12-11T23:30:00Z');
    // Pause lands between the tick's plan and its run.
    const paused = {
      plan: engine.plan.bind(engine),
      run: async (planId: string, by?: 'schedule') => {
        schedules.setActive(saved.id, false);
        return engine.run(planId, by);
      },
      get: engine.get.bind(engine),
    };
    await schedules.tick(paused);
    await engine.idle();
    expect(engine.approvals()).toHaveLength(1);
    expect(engine.approvals()[0]?.requestedBy.by).toBe('schedule');
  });

  test('delete removes the schedule and its runs', async () => {
    const { at, save, tick, calls, schedules } = setup();
    const saved = await save('pve:qemu:302', MON_FRI);
    at('2026-12-11T23:30:00Z');
    await tick();
    expect(schedules.runs(saved.id)).toHaveLength(1);
    schedules.remove(saved.id);
    expect(schedules.list()).toEqual([]);
    expect(schedules.runs(saved.id)).toEqual([]);
    expect(() => schedules.remove(saved.id)).toThrow('Schedule not found');
    at('2026-12-14T07:00:00Z');
    await tick();
    expect(calls).toEqual([]);
  });
});

test('demo seed replaces the list and keeps the last run', () => {
  const schedules = new PowerSchedules({ dataDir: '/nonexistent', memory: true, timezone: TZ });
  open.push(schedules);
  const lastRun = { action: 'on', slot: '2026-12-11T07:00:00Z', at: '2026-12-11T07:00:00Z', status: 'done' } as const;
  const base = {
    hostId: 'games',
    off: '23:30',
    on: '07:00',
    days: [...WEEKDAYS_ONLY],
    createdAt: '2026-12-01T00:00:00Z',
  };
  schedules.seed([{ ...base, id: 'a', active: true }]);
  schedules.seed([{ ...base, id: 'b', active: false, lastRun }]);
  expect(schedules.list().map((s) => [s.id, s.active, s.lastRun?.status])).toEqual([['b', false, 'done']]);
});
