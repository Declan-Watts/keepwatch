/**
 * Power schedules (0.2.0): stop a guest at one lab time and start it at another, on chosen weekdays. Owner: Builder X.
 *
 * Saving a schedule is a `power-schedule` plan the owner approves (actions/runbooks/power.ts), and that approval covers
 * the schedule's future runs. A minute tick (live server only, like cloud.ts) plans `stop-guest` / `start-guest` for
 * due slots and runs them as `requestedBy: 'schedule'`. The engine starts them only through `preApproved`, which holds
 * for exactly the plan the tick is running, for an active schedule. Anything else a schedule asks for waits as an
 * Approval. Pausing or deleting a schedule stops its future runs at once.
 */
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionPlan, ActionRun, PowerSchedule, ScheduleRun, Weekday } from '@keepwatch/shared';
import { scheduleVersion } from '@keepwatch/shared';
import { z } from 'zod';
import type { ActionEngine } from './actions/engine';
import { NOT_RUNNING, NOT_STOPPED } from './actions/runbooks/power';
import { ActionError } from './actions/types';
import { calendarDay } from './time';

/* ------------------------------------------------------------------------------------------------- types */

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const satisfies readonly Weekday[];
/** `off` stops the guest, `on` starts it. */
export type PowerAction = ScheduleRun['action'];
export type { PowerSchedule, ScheduleRun, Weekday };

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');

/** A new schedule: what the runbook plans and `POST /api/schedules` accepts. */
export const scheduleInput = z
  .object({
    hostId: z.string().min(1).max(200),
    off: hhmm,
    on: hhmm,
    days: z.array(z.enum(WEEKDAYS)).min(1).max(7),
  })
  .refine((value) => value.off !== value.on, { message: 'Off and on must differ', path: ['on'] });
export type ScheduleInput = z.infer<typeof scheduleInput>;

/** Days in week order, no repeats. Accepts an array or "mon,tue". */
export function parseDays(raw: unknown): Weekday[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const picked = new Set(list.map((day) => String(day).trim().toLowerCase()));
  return WEEKDAYS.filter((day) => picked.has(day));
}

const title = (day: Weekday) => day[0]?.toUpperCase() + day.slice(1);

/** "Every day", "Mon–Fri", "Sat–Sun", or "Mon, Wed, Fri". */
export function daysLabel(days: readonly Weekday[]) {
  if (days.length === 7) return 'Every day';
  const index = days.map((day) => WEEKDAYS.indexOf(day));
  const contiguous = index.every((n, i) => i === 0 || n === (index[i - 1] ?? 0) + 1);
  const first = days[0];
  const last = days.at(-1);
  if (contiguous && days.length > 1 && first && last) return `${title(first)}–${title(last)}`;
  return days.map(title).join(', ');
}

/** "Stop media at 23:30, start at 07:00, Mon–Fri". */
export const describeSchedule = (name: string, s: Pick<PowerSchedule, 'off' | 'on' | 'days'>) =>
  `Stop ${name} at ${s.off}, start at ${s.on}, ${daysLabel(s.days)}`;

/* ------------------------------------------------------------------------------------------------- time */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Offset of `timeZone` from UTC at `ms`, in ms (lab time = UTC + offset). */
function offsetAt(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return wall - Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/**
 * The instant a lab wall time happens on a lab calendar day. A time skipped by a DST jump runs that much later (02:30
 * on a spring-forward night runs at 03:30); a time that happens twice runs the first time.
 */
export function labInstant(day: string, time: string, timeZone: string): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, date, hour, minute);
  const before = offsetAt(wall - DAY_MS / 2, timeZone);
  const after = offsetAt(wall + DAY_MS / 2, timeZone);
  const valid = [before, after].map((offset) => wall - offset).filter((ms) => wall - offsetAt(ms, timeZone) === ms);
  return new Date(valid.length ? Math.min(...valid) : wall - before);
}

const weekday = (day: string): Weekday => WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7] ?? 'mon';
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** First time `time` happens on one of `days` strictly after `from`, in the lab's timezone. */
export function nextSlot(time: string, days: readonly Weekday[], timeZone: string, from: Date): Date | undefined {
  const today = calendarDay(from, timeZone);
  for (let n = -1; n <= 8; n++) {
    const day = addDays(today, n);
    if (!days.includes(weekday(day))) continue;
    const at = labInstant(day, time, timeZone);
    if (at.getTime() > from.getTime()) return at;
  }
}

/* ------------------------------------------------------------------------------------------------ store */

/** What the tick needs from the action engine (ActionEngine satisfies it). */
export type ScheduleEngine = Pick<ActionEngine, 'plan' | 'run' | 'get'>;

/** A slot more than this late (Keepwatch was down, or the guest stayed busy) is recorded as missed, not run. */
const LATE_MS = 30 * MINUTE_MS;
const TICK_MS = MINUTE_MS;
const KEEP_RUNS = 500;

const migrations = [
  `
    CREATE TABLE schedules (
      id TEXT PRIMARY KEY, host_id TEXT NOT NULL, off_at TEXT NOT NULL, on_at TEXT NOT NULL, days TEXT NOT NULL,
      active INTEGER NOT NULL, created_at TEXT NOT NULL, active_since TEXT NOT NULL,
      handled_off TEXT, handled_on TEXT
    );
    CREATE TABLE runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id TEXT NOT NULL, action TEXT NOT NULL, slot TEXT NOT NULL,
      at TEXT NOT NULL, status TEXT NOT NULL, note TEXT, run_id TEXT
    );
    CREATE INDEX runs_schedule ON runs (schedule_id, id);
  `,
];

interface Row {
  id: string;
  host_id: string;
  off_at: string;
  on_at: string;
  days: string;
  active: number;
  created_at: string;
  active_since: string;
  handled_off: string | null;
  handled_on: string | null;
}

interface RunRow {
  id: number;
  action: string;
  slot: string;
  at: string;
  status: string;
  note: string | null;
  run_id: string | null;
}

const RUN_STATUSES = ['running', 'done', 'skipped', 'failed'] as const;

const fromRun = (row: RunRow): ScheduleRun => ({
  action: row.action === 'on' ? 'on' : 'off',
  slot: row.slot,
  at: row.at,
  status: RUN_STATUSES.find((s) => s === row.status) ?? 'failed',
  note: row.note ?? undefined,
  runId: row.run_id ?? undefined,
});

/** Engine run states that are over, and what the schedule shows for them. */
const FINISHED: Partial<Record<ActionRun['status'], ScheduleRun['status']>> = {
  done: 'done',
  failed: 'failed',
  'rolled-back': 'failed',
  denied: 'failed',
  cancelled: 'failed',
};

const RUNBOOK = { off: 'stop-guest', on: 'start-guest' } as const;

export interface ScheduleOptions {
  dataDir: string;
  memory?: boolean;
  timezone: string;
  now?: () => Date;
}

export class PowerSchedules {
  private readonly db: Database;
  private readonly now: () => Date;
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private closed = false;
  /** The one plan the tick is running right now: the only thing `preApproved` lets through. */
  private armed?: { row: Row; planId: string; action: PowerAction };
  /** Why a due slot is waiting (guest busy), for the note if it ends up missed. */
  private readonly waiting = new Map<string, string>();

  constructor(private readonly options: ScheduleOptions) {
    this.now = options.now ?? (() => new Date());
    if (!options.memory) mkdirSync(options.dataDir, { recursive: true });
    this.db = new Database(options.memory ? ':memory:' : join(options.dataDir, 'schedules.db'), { strict: true });
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db
      .transaction(() => {
        const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
        if (version > migrations.length) throw new Error('Keepwatch schedules database was created by a newer version');
        for (const [index, sql] of migrations.entries()) {
          if (index < version) continue;
          this.db.exec(sql);
          this.db.exec(`PRAGMA user_version = ${index + 1}`);
        }
      })
      .immediate();
  }

  /* ------------------------------------------------------------------------------------------- reads */

  list(hostId?: string): PowerSchedule[] {
    if (this.closed) return [];
    return this.rows()
      .filter((row) => !hostId || row.host_id === hostId)
      .map((row) => this.toSchedule(row));
  }

  get(id: string): PowerSchedule | undefined {
    const row = this.row(id);
    return row ? this.toSchedule(row) : undefined;
  }

  /** Newest first. */
  runs(id: string, limit = 20): ScheduleRun[] {
    if (this.closed) return [];
    return this.db
      .query<RunRow, [string, number]>('SELECT * FROM runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?')
      .all(id, limit)
      .map(fromRun);
  }

  /** The host's schedule, if it has one: one per guest keeps stop and start times from fighting. */
  forHost(hostId: string): PowerSchedule | undefined {
    return this.list(hostId)[0];
  }

  /* ------------------------------------------------------------------------------------------ writes */

  /** Called by the approved `power-schedule` run. */
  create(input: ScheduleInput): PowerSchedule {
    if (this.closed) throw new ActionError('Keepwatch is shutting down', 409);
    const parsed = scheduleInput.safeParse(input);
    if (!parsed.success) throw new ActionError(parsed.error.issues[0]?.message ?? 'Invalid schedule');
    const { hostId, off, on, days } = parsed.data;
    if (this.forHost(hostId)) throw new ActionError('Already has a schedule', 409);
    const id = randomUUID();
    const at = this.now().toISOString();
    this.db
      .query(
        `INSERT INTO schedules (id, host_id, off_at, on_at, days, active, created_at, active_since)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, hostId, off, on, parseDays(days).join(','), at, at);
    return this.mustGet(id);
  }

  /** An approved edit changes future times only. Keep the id, paused state and previous runs intact. */
  edit(input: ScheduleInput, previous: string): PowerSchedule {
    const parsed = scheduleInput.safeParse(input);
    if (!parsed.success) throw new ActionError('Invalid schedule');
    const { hostId, off, on, days } = parsed.data;
    const schedule = this.forHost(hostId);
    if (!schedule || scheduleVersion(schedule) !== previous)
      throw new ActionError('Schedule changed. Preview again.', 409);
    this.db
      .query(`UPDATE schedules SET off_at=?,on_at=?,days=?,active_since=?,handled_off=NULL,handled_on=NULL
      WHERE id=? AND host_id=?`)
      .run(off, on, parseDays(days).join(','), this.now().toISOString(), schedule.id, hostId);
    this.waiting.delete(`${schedule.id}:off`);
    this.waiting.delete(`${schedule.id}:on`);
    return this.mustGet(schedule.id);
  }

  /** Pause or resume. A resumed schedule picks up from now: slots it slept through never run. */
  setActive(id: string, active: boolean): PowerSchedule {
    const row = this.row(id);
    if (!row) throw new ActionError('Schedule not found', 404);
    if ((row.active === 1) !== active) {
      this.db
        .query('UPDATE schedules SET active = ?, active_since = ? WHERE id = ?')
        .run(active ? 1 : 0, this.now().toISOString(), id);
    }
    return this.mustGet(id);
  }

  /** Demo mode only (the tick never runs there): replace every schedule and its runs with fixtures. */
  seed(list: readonly PowerSchedule[]) {
    if (this.closed) return;
    this.db.transaction(() => {
      this.db.exec('DELETE FROM schedules; DELETE FROM runs;');
      for (const s of list) {
        this.db
          .query(
            `INSERT INTO schedules (id, host_id, off_at, on_at, days, active, created_at, active_since)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(s.id, s.hostId, s.off, s.on, parseDays(s.days).join(','), s.active ? 1 : 0, s.createdAt, s.createdAt);
        if (s.lastRun) this.record(s.id, s.lastRun);
      }
    })();
  }

  remove(id: string) {
    if (!this.row(id)) throw new ActionError('Schedule not found', 404);
    this.db.transaction(() => {
      this.db.query('DELETE FROM schedules WHERE id = ?').run(id);
      this.db.query('DELETE FROM runs WHERE schedule_id = ?').run(id);
    })();
  }

  /* ---------------------------------------------------------------------------------- engine rule */

  private stillActive(row: Row) {
    const current = this.row(row.id);
    return (
      current?.active === 1 &&
      current.active_since === row.active_since &&
      current.off_at === row.off_at &&
      current.on_at === row.on_at &&
      current.days === row.days
    );
  }

  /**
   * The engine rule: a schedule request starts at once only when it is the exact plan this tick is running, for the
   * matching stop/start of a schedule that is still active. Everything else waits as an Approval.
   */
  preApproved(plan: ActionPlan): boolean {
    const armed = this.armed;
    if (!armed || this.closed || plan.id !== armed.planId || plan.blockers?.length) return false;
    const row = armed.row;
    return this.stillActive(row) && plan.hostId === row.host_id && plan.runbookId === RUNBOOK[armed.action];
  }

  /* ------------------------------------------------------------------------------------------- tick */

  /** Check every minute. Lead wiring: live mode only. */
  start(engine: ScheduleEngine) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(engine), TICK_MS);
    this.timer.unref?.();
  }

  /** Settle finished runs, then run every due slot in time order. */
  async tick(engine: ScheduleEngine) {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    try {
      this.settle(engine);
      const now = this.now();
      const due = this.rows()
        .filter((row) => row.active === 1)
        .flatMap((row) =>
          (['off', 'on'] as const).flatMap((action) => {
            const slot = this.dueSlot(row, action, now);
            return slot ? [{ row, action, slot }] : [];
          }),
        )
        .sort((a, b) => a.slot.getTime() - b.slot.getTime());
      for (const { row, action, slot } of due) await this.fire(engine, row, action, slot, now);
    } finally {
      this.ticking = false;
    }
  }

  /** The slot to run now for this action, if one is due (after the last handled slot and since it became active). */
  private dueSlot(row: Row, action: PowerAction, now: Date): Date | undefined {
    const handled = action === 'off' ? row.handled_off : row.handled_on;
    const from =
      [row.active_since, handled]
        .filter((at): at is string => Boolean(at))
        .sort()
        .at(-1) ?? row.active_since;
    const slot = nextSlot(
      action === 'off' ? row.off_at : row.on_at,
      parseDays(row.days),
      this.options.timezone,
      new Date(from),
    );
    return slot && slot.getTime() <= now.getTime() ? slot : undefined;
  }

  private async fire(engine: ScheduleEngine, row: Row, action: PowerAction, slot: Date, now: Date) {
    if (!this.stillActive(row)) return;
    const key = `${row.id}:${action}`;
    const record = (status: ScheduleRun['status'], note?: string, runId?: string) => {
      this.waiting.delete(key);
      // Deleted (or shut down) while the plan was being made: nothing to record against.
      if (!this.stillActive(row)) return;
      this.handle(row.id, action, slot);
      this.record(row.id, { action, slot: slot.toISOString(), at: this.now().toISOString(), status, note, runId });
    };
    if (now.getTime() - slot.getTime() > LATE_MS) {
      const why = this.waiting.get(key);
      return record('failed', why ? `Missed: ${why}` : 'Missed');
    }
    try {
      const plan = await engine.plan({ runbookId: RUNBOOK[action], hostId: row.host_id, params: { schedule: row.id } });
      // Read at call time: power.ts imports this module too.
      const [blocker, already] = action === 'off' ? [NOT_RUNNING, 'Already off'] : [NOT_STOPPED, 'Already on'];
      if (plan.blockers?.includes(blocker)) return record('skipped', already);
      if (plan.blockers?.length) throw new ActionError(plan.blockers[0] ?? 'Plan is blocked', 400);
      // Paused or deleted while planning: this slot no longer runs.
      if (!this.stillActive(row)) return;
      this.armed = { row, planId: plan.id, action };
      let run: ActionRun;
      try {
        run = await engine.run(plan.id, 'schedule');
      } finally {
        this.armed = undefined;
      }
      record('running', run.status === 'awaiting-approval' ? 'Waiting for approval' : undefined, run.id);
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Schedule failed';
      // Busy (another run holds the guest) or shutting down: try again next minute until the slot is too late.
      if (error instanceof ActionError && error.status === 409) {
        this.waiting.set(key, text);
        return;
      }
      record('failed', text);
    }
  }

  /** Copy the outcome of finished engine runs onto their schedule runs. */
  private settle(engine: ScheduleEngine) {
    const open = this.db
      .query<{ id: number; run_id: string }, []>(
        "SELECT id, run_id FROM runs WHERE status = 'running' AND run_id IS NOT NULL",
      )
      .all();
    for (const { id, run_id } of open) {
      const run = engine.get(run_id);
      const status = run ? FINISHED[run.status] : 'failed';
      if (!status) continue;
      const note = run ? run.result : 'Run lost';
      this.db.query('UPDATE runs SET status = ?, note = ? WHERE id = ?').run(status, note ?? null, id);
    }
  }

  /* ----------------------------------------------------------------------------------------- helpers */

  private rows(): Row[] {
    return this.closed ? [] : this.db.query<Row, []>('SELECT * FROM schedules ORDER BY created_at, id').all();
  }

  private row(id: string): Row | undefined {
    return this.closed
      ? undefined
      : (this.db.query<Row, [string]>('SELECT * FROM schedules WHERE id = ?').get(id) ?? undefined);
  }

  private mustGet(id: string) {
    const found = this.get(id);
    if (!found) throw new ActionError('Schedule not found', 404);
    return found;
  }

  private toSchedule(row: Row): PowerSchedule {
    const days = parseDays(row.days);
    const active = row.active === 1;
    const now = this.now();
    const next = (time: string) =>
      active ? nextSlot(time, days, this.options.timezone, now)?.toISOString() : undefined;
    return {
      id: row.id,
      hostId: row.host_id,
      off: row.off_at,
      on: row.on_at,
      days,
      active,
      createdAt: row.created_at,
      nextOff: next(row.off_at),
      nextOn: next(row.on_at),
      lastRun: this.runs(row.id, 1)[0],
    };
  }

  private handle(id: string, action: PowerAction, slot: Date) {
    const column = action === 'off' ? 'handled_off' : 'handled_on';
    this.db.query(`UPDATE schedules SET ${column} = ? WHERE id = ?`).run(slot.toISOString(), id);
  }

  private record(id: string, run: ScheduleRun) {
    this.db
      .query('INSERT INTO runs (schedule_id, action, slot, at, status, note, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, run.action, run.slot, run.at, run.status, run.note ?? null, run.runId ?? null);
    this.db.query('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT ?)').run(KEEP_RUNS);
  }

  close() {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed = true;
    this.db.close();
  }
}
