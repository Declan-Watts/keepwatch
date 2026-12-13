import type { LogLevel, LogLine, LogsView } from '@keepwatch/shared';
import { countLogLevels } from '../../lib/network';

const day = 24 * 60 * 60 * 1000;
const wallTime = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
type WindowEnd = number | string;

function clockMs(value: string) {
  const match = wallTime.exec(value);
  if (!match) return Number.NaN;
  return (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)) * 1000;
}

export function eventTime(value: string) {
  if (wallTime.test(value)) return value;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
}

function clock(value: number, demo: boolean) {
  const dt = new Date(value);
  const hh = demo ? dt.getUTCHours() : dt.getHours();
  const mm = demo ? dt.getUTCMinutes() : dt.getMinutes();
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** The API supplies an all-host histogram, independent of the log query. Recompute
 * filtered buckets from the loaded sample and keep older rows out of the 24 h window. */
export function logTimeline(
  histogram: LogsView['histogram'],
  lines: LogLine[],
  end: WindowEnd,
  sample: boolean,
  levels: Record<LogLevel, boolean>,
) {
  const demo = typeof end === 'string';
  const now = demo ? clockMs(end) : end;
  const step = histogram.stepSeconds * 1000;
  const count = histogram.buckets.length;
  const start = now - step * count;
  const rows = histogram.buckets.map(() => [] as LogLine[]);
  for (const line of lines) {
    let time = demo ? clockMs(line.time) : Date.parse(line.time);
    if (demo && time > now) time -= day;
    if (!Number.isFinite(time) || time < start || time > now || !step) continue;
    const idx = Math.min(count - 1, Math.floor((time - start) / step));
    rows[idx]?.push(line);
  }
  const bars = histogram.buckets.map((bucket, i) => {
    const items = rows[i] ?? [];
    const values = sample ? countLogLevels(items) : bucket;
    const info = levels.info ? values.info : 0,
      warn = levels.warn ? values.warn : 0,
      error = levels.error ? values.error : 0;
    const time = start + i * step;
    return { info, warn, error, time, label: clock(time, demo), until: clock(time + step, demo), items };
  });
  const peak = Math.max(1, ...bars.map((b) => b.info + b.warn + b.error));
  return { bars, peak };
}

export const allLevels = { info: true, warn: true, error: true };

export function toggleLevel(levels: Record<LogLevel, boolean>, target: LogLevel) {
  if (levels.info && levels.warn && levels.error)
    return { info: target === 'info', warn: target === 'warn', error: target === 'error' };
  const next = { ...levels, [target]: !levels[target] };
  return next.info || next.warn || next.error ? next : allLevels;
}

export function mergeLogPages(pages: LogLine[][]) {
  const seen = new Set<string>();
  return pages.flat().filter((line) => {
    if (seen.has(line.id)) return false;
    seen.add(line.id);
    return true;
  });
}
