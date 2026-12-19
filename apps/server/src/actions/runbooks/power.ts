/**
 * Power + snapshot runbooks: start-guest, stop-guest, snapshot, apply-pending (Builder H), and power-schedule
 * (`powerScheduleRunbook(schedules)`, Builder X).
 *
 * Plans only read `ctx.hosts()`; every write goes through `ctx.proxmox` inside a step's `run`/`undo`. State problems
 * (wrong power state, name clash) are plan blockers; malformed params throw ActionError 400.
 */

import type { HostDetail, Runbook, RunbookId } from '@keepwatch/shared';
import { scheduleVersion } from '@keepwatch/shared';
import { describeSchedule, type PowerSchedules, parseDays, scheduleInput, WEEKDAYS } from '../../schedules';
import { snapshotName } from '../proxmox-writer';
import {
  type ActionContext,
  ActionError,
  type ExecStep,
  type GuestTarget,
  type PlannedRunbook,
  type RunbookImpl,
} from '../types';

type Params = Record<string, string | number | string[]>;
type DescribeCtx = Pick<ActionContext, 'hosts' | 'services' | 'target'>;

const GIB = 1024 ** 3;
const START_WAIT_MS = 120_000;
const SNAPSHOT_WAIT_MS = 300_000;
const SNAPSHOT_DESCRIPTION = 'Keepwatch manual snapshot';
/** Power-state blockers. Power schedules read them as "already in the target state": a skip, not a failure. */
export const NOT_RUNNING = 'Guest is not running';
export const NOT_STOPPED = 'Guest is not stopped';

const running = (h: HostDetail) => h.status === 'ok' || h.status === 'warn' || h.status === 'crit';
const stopped = (h: HostDetail) => h.status === 'down' && h.reason !== 'Guest paused';
const isGuest = (ctx: DescribeCtx, h: HostDetail) => (h.kind === 'vm' || h.kind === 'lxc') && !!ctx.target(h.id);
const targetsWhere = (ctx: DescribeCtx, ok: (h: HostDetail) => boolean) =>
  ctx
    .hosts()
    .filter((h) => isGuest(ctx, h) && ok(h))
    .map((h) => h.id);

/** `qm` for VMs, `pct` for containers: the human-readable command shown in the plan. */
const cli = (t: GuestTarget, verb: string, rest = '') => `${t.kind === 'qemu' ? 'qm' : 'pct'} ${verb} ${t.vmid}${rest}`;

async function task(ctx: ActionContext, t: GuestTarget, upid: Promise<string>, timeoutMs: number, what: string) {
  const res = await ctx.proxmox.waitTask(t.node, await upid, timeoutMs);
  if (!res.ok) throw new Error(`${what} failed${res.exit ? `: ${res.exit}` : ''}`);
}

function guest(ctx: ActionContext, hostId: string): { host: HostDetail; target: GuestTarget } {
  const host = ctx.hosts().find((h) => h.id === hostId);
  const target = ctx.target(hostId);
  if (!host || !target) throw new ActionError('Not a Proxmox guest', 404);
  return { host, target };
}

function numberParam(params: Params, key: string): number | undefined {
  const raw = params[key];
  if (raw === undefined || raw === '') return;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) throw new ActionError(`Invalid ${key}`);
  return n;
}

function selectParam<T extends string>(params: Params, key: string, allowed: readonly T[], fallback: T): T {
  const raw = params[key];
  if (raw === undefined || raw === '') return fallback;
  const hit = allowed.find((a) => a === raw);
  if (!hit) throw new ActionError(`Invalid ${key}`);
  return hit;
}

function planned(
  runbookId: RunbookId,
  hostId: string,
  params: Params,
  meta: Pick<Runbook, 'risk' | 'snapshot'>,
  steps: ExecStep[],
  extra: { estimate?: number; blockers?: string[]; result?: PlannedRunbook['result'] } = {},
): PlannedRunbook {
  const blockers = extra.blockers?.length ? extra.blockers : undefined;
  return {
    plan: {
      runbookId,
      hostId,
      params,
      steps: steps.map(({ label, where, command }) => ({ label, where, command })),
      risk: meta.risk,
      snapshot: meta.snapshot,
      estimate: extra.estimate,
      blockers,
    },
    steps: blockers ? [] : steps,
    result: extra.result,
  };
}

function snapshotStep(target: GuestTarget, name: string): ExecStep {
  return {
    label: 'Take snapshot',
    where: 'hypervisor',
    command: cli(target, 'snapshot', ` ${name} --description "${SNAPSHOT_DESCRIPTION}"`),
    run: (ctx) =>
      task(ctx, target, ctx.proxmox.snapshot(target, name, SNAPSHOT_DESCRIPTION), SNAPSHOT_WAIT_MS, 'Snapshot'),
  };
}

function startStep(target: GuestTarget): ExecStep {
  return {
    label: 'Start and wait',
    where: 'hypervisor',
    command: cli(target, 'start'),
    run: (ctx) => task(ctx, target, ctx.proxmox.start(target), START_WAIT_MS, 'Start'),
  };
}

/* --------------------------------------------------------------- start-guest */

const startGuestMeta = {
  id: 'start-guest',
  name: 'Start guest',
  icon: 'play',
  why: 'More RAM, then start',
  risk: 'low',
  snapshot: false,
} as const;

const startGuest: RunbookImpl = {
  id: 'start-guest',
  describe: (ctx) => ({
    ...startGuestMeta,
    targets: targetsWhere(ctx, stopped),
    params: [{ key: 'memory', label: 'Memory', kind: 'size', unit: 'GB', min: 1 }],
  }),
  async plan(ctx, hostId, params) {
    const { host, target } = guest(ctx, hostId);
    const memory = numberParam(params, 'memory');
    const current = host.memory?.total ? Math.round((host.memory.total / GIB) * 100) / 100 : undefined;
    const blockers: string[] = [];
    if (!stopped(host)) blockers.push(NOT_STOPPED);
    if (memory !== undefined && current !== undefined && memory < current) blockers.push('Memory below current');
    const steps: ExecStep[] = [];
    const resize = memory !== undefined && memory !== current;
    if (resize) {
      const mb = Math.round(memory * 1024);
      steps.push({
        label: `Set memory to ${memory} GB`,
        where: 'hypervisor',
        command: cli(target, 'set', ` --memory ${mb}`),
        run: (c) => c.proxmox.setConfig(target, { memory: mb }),
        undo: host.memory?.total
          ? (c) => c.proxmox.setConfig(target, { memory: Math.round((host.memory?.total ?? 0) / 1024 ** 2) })
          : undefined,
      });
    }
    steps.push(startStep(target));
    const result = async () =>
      !resize ? 'Started' : current === undefined ? `Started · ${memory} GB` : `Started · ${current} → ${memory} GB`;
    return planned('start-guest', hostId, params, startGuestMeta, steps, { estimate: 30, blockers, result });
  },
};

/* ---------------------------------------------------------------- stop-guest */

const stopGuestMeta = {
  id: 'stop-guest',
  name: 'Stop guest',
  icon: 'stop',
  why: 'Clean shutdown, then force',
  risk: 'downtime',
  snapshot: false,
} as const;

const stopGuest: RunbookImpl = {
  id: 'stop-guest',
  describe: (ctx) => ({
    ...stopGuestMeta,
    targets: targetsWhere(ctx, running),
    params: [
      { key: 'timeout', label: 'Timeout', kind: 'number', unit: 's', default: 120, min: 10, max: 3600 },
      {
        key: 'force',
        label: 'Force stop',
        kind: 'select',
        default: 'no',
        options: [
          { value: 'no', label: 'No' },
          { value: 'yes', label: 'Yes' },
        ],
      },
    ],
  }),
  async plan(ctx, hostId, params) {
    const { host, target } = guest(ctx, hostId);
    const timeout = Math.round(numberParam(params, 'timeout') ?? 120);
    if (timeout < 10 || timeout > 3600) throw new ActionError('Invalid timeout');
    const force = selectParam(params, 'force', ['no', 'yes'], 'no') === 'yes';
    const blockers = running(host) ? [] : [NOT_RUNNING];
    let off = false;
    const steps: ExecStep[] = [
      {
        label: 'Shut down and wait',
        where: 'hypervisor',
        command: cli(target, 'shutdown', ` --timeout ${timeout}`),
        async run(c) {
          try {
            await task(c, target, c.proxmox.shutdown(target, timeout), (timeout + 30) * 1000, 'Shutdown');
            off = true;
          } catch (err) {
            if (!force) throw err;
            c.log(`${err instanceof Error ? err.message : 'Shutdown failed'}; forcing stop`);
          }
        },
      },
    ];
    if (force) {
      steps.push({
        label: 'Force stop if still on',
        where: 'hypervisor',
        command: cli(target, 'stop'),
        async run(c) {
          if (off) return c.log('Already off; nothing to force');
          await task(c, target, c.proxmox.stop(target), 60_000, 'Stop');
        },
      });
    }
    const result = async () => (off ? 'Stopped' : 'Stopped (forced)');
    return planned('stop-guest', hostId, params, stopGuestMeta, steps, { estimate: timeout, blockers, result });
  },
};

/* ------------------------------------------------------------------ snapshot */

const snapshotMeta = {
  id: 'snapshot',
  name: 'Snapshot',
  icon: 'camera',
  why: 'One click, named',
  risk: 'none',
  snapshot: false,
} as const;

const snapshot: RunbookImpl = {
  id: 'snapshot',
  describe: (ctx) => ({ ...snapshotMeta, targets: targetsWhere(ctx, (h) => running(h) || stopped(h)), params: [] }),
  async plan(ctx, hostId, params) {
    const { target } = guest(ctx, hostId);
    const name = snapshotName(ctx.now());
    const steps = [snapshotStep(target, name)];
    return planned('snapshot', hostId, params, snapshotMeta, steps, {
      estimate: 20,
      result: async () => name,
    });
  },
};

/* ------------------------------------------------------------- apply-pending */

const applyPendingMeta = {
  id: 'apply-pending',
  name: 'Apply pending changes',
  icon: 'restart',
  why: 'Needs a full stop/start',
  risk: 'downtime',
  snapshot: true,
} as const;

const applyPending: RunbookImpl = {
  id: 'apply-pending',
  describe: (ctx) => ({
    ...applyPendingMeta,
    targets: targetsWhere(ctx, (h) => running(h) && !!h.pending?.length),
    params: [],
  }),
  async plan(ctx, hostId, params) {
    const { host, target } = guest(ctx, hostId);
    const changes = host.pending?.length ?? 0;
    const blockers: string[] = [];
    if (!running(host)) blockers.push(NOT_RUNNING);
    if (!changes) blockers.push('No pending changes');
    const name = snapshotName(ctx.now());
    const timeout = 120;
    const steps: ExecStep[] = [
      snapshotStep(target, name),
      {
        label: 'Shut down and wait',
        where: 'hypervisor',
        command: cli(target, 'shutdown', ` --timeout ${timeout}`),
        run: (c) => task(c, target, c.proxmox.shutdown(target, timeout), (timeout + 30) * 1000, 'Shutdown'),
        // We stopped it: if a later step fails, bring it back up. The snapshot stays for a manual rollback.
        undo: (c) => task(c, target, c.proxmox.start(target), START_WAIT_MS, 'Start'),
      },
      startStep(target),
      {
        label: 'Report applied changes',
        where: 'keepwatch',
        async run(c) {
          for (const p of host.pending ?? []) c.log(`Applied: ${p.label}`);
        },
      },
    ];
    const result = async () => `Applied ${changes} change${changes === 1 ? '' : 's'}`;
    return planned('apply-pending', hostId, params, applyPendingMeta, steps, {
      estimate: 180,
      blockers,
      result,
    });
  },
};

/* ------------------------------------------------------------ power-schedule */

const powerScheduleMeta = {
  id: 'power-schedule',
  name: 'Power schedule',
  icon: 'moon',
  why: 'Off overnight',
  risk: 'downtime',
  snapshot: false,
} as const;

/**
 * Saves a schedule. The plan only stores it: the approval covers its future stop/start runs, which the schedule tick
 * (schedules.ts) plans as `stop-guest` / `start-guest` when they are due.
 */
export function powerScheduleRunbook(schedules: PowerSchedules): RunbookImpl {
  return {
    id: 'power-schedule',
    describe: (ctx) => ({
      ...powerScheduleMeta,
      targets: targetsWhere(ctx, (h) => (running(h) || stopped(h)) && !schedules.forHost(h.id)),
      params: [
        { key: 'off', label: 'Off at', kind: 'time', required: true, default: '23:30' },
        { key: 'on', label: 'On at', kind: 'time', required: true, default: '07:00' },
        {
          key: 'days',
          label: 'Days',
          kind: 'days',
          required: true,
          default: WEEKDAYS.join(','),
        },
      ],
    }),
    async plan(ctx, hostId, params) {
      const { host } = guest(ctx, hostId);
      const input = scheduleInput.safeParse({ hostId, off: params.off, on: params.on, days: parseDays(params.days) });
      if (!input.success) throw new ActionError(input.error.issues[0]?.message ?? 'Invalid schedule');
      const schedule = input.data;
      const previous = params.previous;
      const current = schedules.forHost(hostId);
      if (
        previous !== undefined &&
        (typeof previous !== 'string' || !current || previous !== scheduleVersion(current))
      ) {
        throw new ActionError('Schedule changed. Preview again.', 409);
      }
      const blockers = current && !previous ? ['Already has a schedule'] : [];
      const steps: ExecStep[] = [
        {
          label: previous ? 'Update power schedule' : 'Save power schedule',
          where: 'keepwatch',
          command: describeSchedule(host.name, schedule),
          async run(c) {
            if (previous) schedules.edit(schedule, previous);
            else schedules.create(schedule);
            c.log('Schedule saved');
          },
        },
      ];
      const cleaned = { off: schedule.off, on: schedule.on, days: schedule.days, ...(previous ? { previous } : {}) };
      return planned('power-schedule', hostId, cleaned, powerScheduleMeta, steps, {
        estimate: 1,
        blockers,
        result: async () => `${schedule.off} off · ${schedule.on} on`,
      });
    },
  };
}

export const powerRunbooks: RunbookImpl[] = [startGuest, stopGuest, snapshot, applyPending];
