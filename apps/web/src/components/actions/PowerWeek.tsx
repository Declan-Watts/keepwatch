import { Fragment } from 'react';
import { daysLabel, offPeriods, type PowerWindow, titleDay, WEEKDAYS } from '../../lib/powerSchedule';

export function PowerWeek({ window, compact = false }: { window: PowerWindow | null; compact?: boolean }) {
  const spansGap = window && window.off > window.on && window.days.length < 7;
  return (
    <div className="kw-week">
      {!compact && <h3>Quiet hours · Lab time</h3>}
      <div className="kw-week-chart" aria-hidden="true">
        <span>Day</span>
        <div className="kw-week-axis">
          {['00', '06', '12', '18', '24'].map((hour) => (
            <span key={hour}>{hour}</span>
          ))}
        </div>
        {WEEKDAYS.map((day) => (
          <Fragment key={day}>
            <span>{titleDay(day)}</span>
            <div className="kw-week-track">
              {window &&
                offPeriods(window, day).map(([start, end]) => (
                  <i key={start} style={{ left: `${start / 14.4}%`, width: `${(end - start) / 14.4}%` }} />
                ))}
            </div>
          </Fragment>
        ))}
      </div>
      <small aria-live={compact ? undefined : 'polite'}>
        {compact && window ? (
          <span className="kw-meta">
            <span>{daysLabel(window.days)}</span>
            <span>Lab time</span>
          </span>
        ) : window ? (
          `${daysLabel(window.days)} · Off ${window.off} · On ${window.on}`
        ) : (
          'Select days and two different times.'
        )}
      </small>
      {spansGap && <p>Both times run on selected days. The guest stays off through unselected days.</p>}
    </div>
  );
}
