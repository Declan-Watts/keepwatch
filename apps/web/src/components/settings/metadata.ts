import type { CollectorStatus, NotifyView } from '@keepwatch/shared';
import { formatInterval } from '../../lib/format';
import { offPeriods, readPowerWindow, WEEKDAYS } from '../../lib/powerSchedule';

/** Collector targets in the overview can be host names or summaries. A URL only contributes its host. */
export function targetLabel(target?: string): string | undefined {
  if (!target) return;
  if (/^https?:\/\//i.test(target)) {
    try {
      return new URL(target).host;
    } catch {
      return;
    }
  }
  if (/^(?:[\w.-]+(?::\d{1,5})?|\d+ \w+|[\w.-]+ \+ [\w.-]+)$/.test(target)) return target;
}

export const intervalLabel = (c: CollectorStatus) =>
  c.intervalSeconds > 0 ? formatInterval(c.intervalSeconds) : 'Stream';

export const severityLabel: Record<NotifyView['minSeverity'], string> = {
  info: 'All alerts',
  warn: 'Warning and above',
  crit: 'Critical only',
};

export function quietWindow(quietHours?: string) {
  const [off, on] = quietHours?.split('-') ?? [];
  if (!off || !on) return;
  const window = readPowerWindow({ off, on, days: [...WEEKDAYS] });
  if (window) return { off, on, periods: offPeriods(window, 'mon') };
}

/** The API supplies short, redacted summaries. Discard credential-bearing text if a source sent it anyway. */
export function displaySummary(value?: string) {
  if (!value) return value;
  if (
    /(?:bearer\s+\S+|(?:pass(?:word|wd)?|secret|token|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*(?![•])\S+|:\/\/[^/\s]*:[^/\s]+@)/i.test(
      value,
    )
  )
    return 'Sensitive details hidden';
  return value;
}
