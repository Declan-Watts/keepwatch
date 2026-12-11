import { useId } from 'react';
import type { Tone } from '../lib/format';
import { Icon } from './Icon';

const GRADIENT_TONES: Record<'ok' | 'warn' | 'crit' | 'sky' | 'ai', [string, string]> = {
  ok: ['#A9D8B5', '#5C926D'],
  warn: ['#F4D396', '#D39947'],
  crit: ['#F0A698', '#C4584B'],
  sky: ['#B7C8FA', '#6C8EE6'],
  ai: ['#CDBFF9', '#8C70E6'],
};

export type RingTone = 'ok' | 'warn' | 'crit' | 'sky' | 'ai';

interface RingProps {
  size?: number;
  stroke?: number;
  segs?: (RingTone | null)[];
  frac?: number;
  tone?: RingTone;
}

export function Ring({ size = 150, stroke = 13, segs, frac = 0, tone = 'sky' }: RingProps) {
  const uid = useId().replace(/:/g, '');
  const c = size / 2;
  const r = c - stroke / 2 - 3;
  const C = 2 * Math.PI * r;

  return (
    <svg className="kw-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <defs>
        {(Object.entries(GRADIENT_TONES) as [RingTone, [string, string]][]).map(([k, [a, b]]) => (
          <linearGradient key={k} id={`${uid}-${k}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={a} />
            <stop offset="1" stopColor={b} />
          </linearGradient>
        ))}
      </defs>
      <g transform={`rotate(-90 ${c} ${c})`} fill="none" strokeWidth={stroke} strokeLinecap="round">
        {segs && segs.length > 0 ? (
          segs.map((segTone, i) => {
            const n = segs.length;
            const per = C / n;
            const gap = n > 1 ? stroke + (n > 8 ? 3.5 : 6) : 0;
            const L = Math.max(per - gap, 0.6);
            const offset = -i * per - gap / 2;
            return (
              <circle
                // biome-ignore lint/suspicious/noArrayIndexKey: Ring segments are positional slots
                key={`${uid}-seg-${i}`}
                className={segTone ? 'seg' : 'seg off'}
                cx={c}
                cy={c}
                r={r}
                stroke={segTone ? `url(#${uid}-${segTone})` : 'var(--track)'}
                strokeDasharray={`${L.toFixed(2)} ${(C - L).toFixed(2)}`}
                strokeDashoffset={offset.toFixed(2)}
              />
            );
          })
        ) : (
          <>
            <circle cx={c} cy={c} r={r} stroke="var(--track)" />
            <circle
              cx={c}
              cy={c}
              r={r}
              stroke={`url(#${uid}-${tone})`}
              strokeDasharray={`${Math.max(C * Math.max(0, Math.min(frac, 1)), 0.01).toFixed(2)} ${C.toFixed(2)}`}
            />
          </>
        )}
      </g>
    </svg>
  );
}

interface MiniRingProps {
  frac: number;
  tone?: RingTone;
  label?: string | number;
  size?: number;
}

export function MiniRing({ frac, tone = 'sky', label = '', size = 48 }: MiniRingProps) {
  return (
    <span className="mring" style={{ width: size, height: size }}>
      <Ring size={size} stroke={5} frac={frac} tone={tone} />
      {label !== '' && <b>{label}</b>}
    </span>
  );
}

export function StatusIcon({ tone, size = 11 }: { tone: Tone; size?: number }) {
  const glyph = tone === 'ok' ? 'check' : tone === 'crit' ? 'x' : tone === 'off' ? 'pause' : 'alert';
  return (
    <span className={`sti t-${tone}`}>
      <Icon name={glyph} size={size} />
    </span>
  );
}

export function Bars90({ days }: { days: string }) {
  const chars = [...days];
  return (
    <span className="b90" role="img" aria-label="90-day uptime history">
      {chars.map((ch, idx) => {
        const cls = ch === 'd' ? 'd' : ch === 'x' ? 'x' : ch === '-' ? 'n' : '';
        // biome-ignore lint/suspicious/noArrayIndexKey: 90 fixed sequential day bars
        return <i key={idx} className={cls} />;
      })}
    </span>
  );
}
