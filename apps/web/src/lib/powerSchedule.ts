import type { ActionPlan, PowerSchedule, ScheduleRun, Weekday } from '@keepwatch/shared';

export function runLabel({ action, status }: Pick<ScheduleRun, 'action' | 'status'>): string {
  const stop = action === 'off';
  switch (status) {
    case 'running':
      return stop ? 'Stopping' : 'Starting';
    case 'done':
      return stop ? 'Stopped' : 'Started';
    case 'skipped':
      return stop ? 'Stop skipped' : 'Start skipped';
    case 'failed':
      return stop ? 'Stop failed' : 'Start failed';
  }
}

export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const titleDay = (day: Weekday) => day[0]?.toUpperCase() + day.slice(1);
export type PowerWindow = Pick<PowerSchedule, 'days' | 'off' | 'on'>;

export function daysLabel(days: readonly Weekday[]): string {
  if (days.length === 7) return 'Every day';
  const index = days.map((day) => WEEKDAYS.indexOf(day));
  const contiguous = index.every((n, i) => i === 0 || n === (index[i - 1] ?? 0) + 1);
  const first = days[0];
  const last = days.at(-1);
  if (contiguous && days.length > 1 && first && last) return `${titleDay(first)}–${titleDay(last)}`;
  return days.map(titleDay).join(', ');
}

function isTime(v: unknown): v is string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

/** Runbook form defaults use CSV. Submitted values and plans use arrays. */
export function readPowerWindow({ off, on, days }: ActionPlan['params']): PowerWindow | null {
  const input = Array.isArray(days) ? days : String(days ?? '').split(',');
  const selected = WEEKDAYS.filter((day) => input.includes(day));
  return isTime(off) && isTime(on) && off !== on && selected.length ? { off, on, days: selected } : null;
}

const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));

/**
 * The scheduler fires BOTH transitions on the selected weekdays, in lab time.
 * With an overnight stop on Friday, the guest stays off until the next selected
 * morning. Painting only Saturday morning would hide the remainder of that gap.
 */
export function offPeriods(window: PowerWindow, day: Weekday): [number, number][] {
  const from = minutes(window.off);
  const to = minutes(window.on);
  if (!window.days.length || from === to) return [];
  if (!window.days.includes(day)) return from > to ? [[0, 1440]] : [];
  if (from < to) return [[from, to]];
  return to === 0
    ? [[from, 1440]]
    : [
        [0, to],
        [from, 1440],
      ];
}
