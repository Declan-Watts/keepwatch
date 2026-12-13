import type { Series } from '@keepwatch/shared';
import { formatDuration } from './format';

// Leading empty buckets can cover almost the entire chart on a new install.
// Preserve all gaps after the first sample, including a stale tail.
export function historyWindow(series?: Series) {
  if (!series) return;
  const start = series.values.findIndex((v) => v != null && Number.isFinite(v));
  if (start < 0) return;
  const values = series.values.slice(start);
  const seconds = (values.length - 1) * series.stepSeconds;
  return {
    values,
    label: seconds ? formatDuration(seconds) : '1 sample',
    axisStart: seconds ? `${formatDuration(seconds)} ago` : '1 sample',
  };
}
