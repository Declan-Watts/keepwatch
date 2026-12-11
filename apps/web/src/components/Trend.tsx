import { useId } from 'react';
import type { RingTone } from './Ring';

const TONE_COLOR: Record<RingTone, string> = {
  ok: '#5C926D',
  warn: '#D39947',
  crit: '#C4584B',
  sky: '#6C8EE6',
  ai: '#8C70E6',
};

interface TrendProps {
  values: (number | null)[];
  width?: number;
  height?: number;
  tone?: RingTone;
  base?: number | null;
  min?: number | null;
  max?: number | null;
  dot?: boolean;
  className?: string;
}

export function Trend({
  values,
  width = 180,
  height = 68,
  tone = 'warn',
  base = null,
  min = null,
  max = null,
  dot = true,
  className = '',
}: TrendProps) {
  const uid = useId().replace(/:/g, '');
  const numeric = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (numeric.length < 2) {
    return (
      <svg
        className={`trend ${className}`.trim()}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
      >
        <line
          x1={6}
          y1={height / 2}
          x2={width - 6}
          y2={height / 2}
          stroke="var(--track)"
          strokeWidth={2}
          strokeDasharray="3 4"
        />
      </svg>
    );
  }

  const pad = 5;
  const lo = min ?? Math.min(...numeric, base ?? Number.POSITIVE_INFINITY);
  const hi = max ?? Math.max(...numeric, base ?? Number.NEGATIVE_INFINITY);
  const span = hi - lo || 1;
  const count = values.length;

  const toX = (i: number) => pad + (i * (width - pad * 2)) / Math.max(count - 1, 1);
  const toY = (v: number) => height - pad - ((v - lo) / span) * (height - pad * 2);

  const pts: [number, number][] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      pts.push([toX(i), toY(v)]);
    }
  }

  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return null;

  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${line} L${last[0].toFixed(1)} ${height} L${first[0].toFixed(1)} ${height} Z`;
  const col = TONE_COLOR[tone];

  return (
    <svg
      className={`trend ${className}`.trim()}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={col} stopOpacity={0.26} />
          <stop offset="1" stopColor={col} stopOpacity={0} />
        </linearGradient>
      </defs>
      {base !== null && <path className="base" d={`M${pad} ${toY(base).toFixed(1)} H${width - pad}`} />}
      <path className="fill" d={area} fill={`url(#${uid})`} />
      <path className="line" d={line} stroke={col} />
      {dot && <circle className="dot" cx={last[0]} cy={last[1]} r={4.2} fill="#fff" stroke={col} strokeWidth={2.5} />}
    </svg>
  );
}
