import type { Series, TrafficView } from '@keepwatch/shared';

const hour = 3600;
const day = 24;
const GB = 1024 ** 3;

// Router samples are byte deltas. The demo provides the same deltas in GB.
// Keep empty hours null, even if the other side of the chart has data.
function hourly(series: Series | undefined, demo: boolean) {
  const hours: (number | null)[] = Array(day).fill(null);
  if (!series || series.stepSeconds <= 0) return hours;
  for (let i = 0; i < series.values.length; i++) {
    const value = series.values[series.values.length - 1 - i];
    const index = day - 1 - Math.floor((i * series.stepSeconds) / hour);
    if (index < 0) break;
    if (value == null || value < 0 || !Number.isFinite(value)) continue;
    hours[index] = (hours[index] ?? 0) + value * (demo ? GB : 1);
  }
  return hours;
}

export function wanChart(wan: TrafficView['wan'], demo: boolean) {
  const inbound = hourly(wan.in, demo),
    outbound = hourly(wan.out, demo);
  const samples = [...inbound, ...outbound].filter((n): n is number => n != null);
  const peak = Math.max(0, ...samples);
  const unit = 2 ** (10 * Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(1, peak)) / 10))));
  const maximum = Math.max(1, Math.ceil(peak / unit) * unit);
  const bars = inbound.map((value, i) => ({ ago: day - i, inbound: value, outbound: outbound[i] ?? null }));
  return { bars, maximum, hasSamples: samples.length > 0 };
}

export function trafficPair(inbound: number, outbound: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const highest = Math.max(inbound, outbound);
  const index = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(1, highest)) / 10)));
  const div = 2 ** (10 * index);
  const value = (n: number) => (n > 0 && n / div < 0.05 ? '<0.1' : String(Math.round((n / div) * 10) / 10));
  return { inbound: value(inbound), outbound: value(outbound), total: value(inbound + outbound), unit: units[index] };
}
