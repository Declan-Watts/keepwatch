import type { Weekday } from '@keepwatch/shared';
import { WEEKDAYS } from '../../lib/powerSchedule';

const NAME: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/**
 * Mon–Sun chips for the power-schedule form (a `days` param, see the PR's lead wiring). The value is the picked days
 * in week order; the server also accepts "mon,tue".
 */
export function ScheduleDays({ value, onChange }: { value: string[]; onChange: (days: string[]) => void }) {
  return (
    <div className="hpick days">
      {WEEKDAYS.map((day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            className={on ? 'on' : ''}
            aria-pressed={on}
            aria-label={NAME[day]}
            title={NAME[day]}
            onClick={() => onChange(WEEKDAYS.filter((d) => (d === day ? !on : value.includes(d))))}
          >
            {NAME[day].slice(0, 2)}
          </button>
        );
      })}
    </div>
  );
}
