import { useId } from 'react';
import type { Tone } from '../lib/format';
import { Icon } from './Icon';

const RING_COLORS: Record<RingTone, string> = {
  ok: 'var(--green)',
  warn: 'var(--amber)',
  crit: 'var(--bad)',
  sky: 'var(--blue)',
  ai: 'var(--violet)',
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
      <g transform={`rotate(-90 ${c} ${c})`} fill="none" strokeWidth={stroke} strokeLinecap="round">
        {segs && segs.length > 0 ? (
          segs.map((segTone, i) => {
            const n = segs.length;
            const per = C / n;
            const gap = n > 1 ? Math.min(per * 0.8, stroke + 1.5) : 0;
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
                stroke={segTone ? RING_COLORS[segTone] : 'var(--track)'}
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
              stroke={RING_COLORS[tone]}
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
  const glyph = ({ ok: 'check', crit: 'x', warn: 'alert', off: 'pause', sky: 'pulse', ai: 'spark' } as const)[tone];
  return (
    <span
      role="img"
      aria-label={
        { ok: 'Healthy', warn: 'Warning', crit: 'Critical', off: 'Unavailable', sky: 'Activity', ai: 'Assistant' }[tone]
      }
      className={`sti t-${tone}`}
    >
      <Icon name={glyph} size={size} />
    </span>
  );
}

export function Bars90({ days }: { days: string }) {
  const chars = [...days];
  return (
    <span
      className="b90"
      role="img"
      aria-label={`${chars.length}-day uptime history, ${chars.filter((c) => c === 'x').length} down, ${chars.filter((c) => c === '-').length} missing`}
    >
      {chars.map((ch, idx) => {
        const cls = ch === 'd' ? 'd' : ch === 'x' ? 'x' : ch === '-' ? 'n' : '';
        // biome-ignore lint/suspicious/noArrayIndexKey: 90 fixed sequential day bars
        return <i key={idx} className={cls} />;
      })}
    </span>
  );
}
