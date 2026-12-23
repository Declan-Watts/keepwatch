import type { LogLevel, LogLine, LogsView } from '@keepwatch/shared';

const wallTime = /^\d{2}:\d{2}(?::\d{2})?$/;

export function eventTime(value: string, today = new Date()) {
  if (wallTime.test(value)) return value;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const date = new Date(ms);
  const time = date.toLocaleTimeString('en-GB', { hour12: false });
  if (date.toDateString() === today.toDateString()) return time;
  const day = date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  });
  return `${day} ${time}`;
}

function clock(value: number) {
  return new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function logTimeline(histogram: LogsView['histogram'], levels: Record<LogLevel, boolean>) {
  const start = Date.parse(histogram.start);
  const step = histogram.stepSeconds * 1000;
  const bars = histogram.buckets.map((bucket, i) => {
    const time = start + i * step;
    return {
      info: levels.info ? bucket.info : 0,
      warn: levels.warn ? bucket.warn : 0,
      error: levels.error ? bucket.error : 0,
      time,
      label: clock(time),
      until: clock(time + step),
      bounds: { since: new Date(time).toISOString(), until: new Date(time + step).toISOString() },
    };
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
