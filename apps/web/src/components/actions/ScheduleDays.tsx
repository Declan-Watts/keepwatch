import type { Weekday } from '@keepwatch/shared';
import { WEEKDAYS } from './ScheduleList';

const SHORT: Record<Weekday, string> = { mon: 'M', tue: 'T', wed: 'W', thu: 'T', fri: 'F', sat: 'S', sun: 'S' };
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
            {SHORT[day]}
          </button>
        );
      })}
    </div>
  );
}
