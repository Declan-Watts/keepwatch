import type { CompanionMood } from '../companion/types';
import { Hoot } from './Hoot';

const trees = [
  [100, 198, 0.48],
  [130, 184, 0.84],
  [200, 193, 1.15],
  [248, 186, 0.6],
  [516, 163, 1.62],
  [469, 161, 0.78],
  [436, 184, 0.52],
  [294, 186, 0.39],
  [552, 184, 1.22],
];

export function Grove({ mood }: { mood: CompanionMood }) {
  return (
    <div className="kw-grove" aria-hidden="true">
      <svg viewBox="0 0 560 218" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
        <g className="kw-sky">
          <circle cx="386" cy="85" r="63" fill="var(--sun)" />
          <circle className="kw-moon" cx="365" cy="64" r="53" fill="var(--grove)" />
        </g>
        <path fill="var(--far)" d="M0 166 Q80 163 162 124 T350 116 T560 60 V218H0" />
        <path fill="var(--middle)" d="M0 198 Q120 137 240 153 T466 113 L560 115V218H0" />
        <path
          d="M246 56q8-3 14 5q2-10 13-10m-60 25q6-4 11 4q2-8 10-8"
          fill="none"
          stroke="var(--ink)"
          strokeOpacity=".68"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        {trees.map(([x, y, s]) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
            <path d="M0 6V-70" stroke="#173f36" strokeWidth="5" />
            <path d="M0-96L-17-51H-11L-26-18H26L11-51H17Z" fill="#144c40" />
            <path d="M0-96V-18H26L11-51H17Z" fill="#2e7058" />
          </g>
        ))}
        <path fill="var(--near)" d="M0 218Q180 197 286 175T560 152V218Z" />
        <path d="M270 218 Q315 187 415 191T560 167V218Z" fill="#184d40" />
        <g fill="#ffd789">
          {[183, 232, 282, 436, 457, 469, 531].map((x, i) => (
            <circle key={x} cx={x} cy={204 - (i % 3) * 6} r="2.5" />
          ))}
        </g>
      </svg>
      <Hoot className="kw-perch" size={108} mood={mood} />
    </div>
  );
}
