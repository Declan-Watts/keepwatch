import { describe, expect, it } from 'bun:test';
import { daysLabel, offPeriods, readPowerWindow, runLabel, WEEKDAYS } from './powerSchedule';

describe('weekly power preview', () => {
  it('distinguishes completed changes from an attempted start or stop', () => {
    expect(runLabel({ action: 'on', status: 'done' })).toBe('Started');
    expect(runLabel({ action: 'off', status: 'failed' })).toBe('Stop failed');
    expect(runLabel({ action: 'off', status: 'skipped' })).toBe('Stop skipped');
    expect(runLabel({ action: 'on', status: 'running' })).toBe('Starting');
  });
  it('handles CSV defaults and Tuesday-only shutdown from a submitted plan', () => {
    const s = readPowerWindow({ off: '01:00', on: '07:15', days: 'tue' });
    expect(s).toEqual(readPowerWindow({ off: '01:00', on: '07:15', days: ['tue'] }));
    if (!s) throw Error('Expected a window');
    expect(offPeriods(s, 'tue')).toEqual([[60, 435]]);
    expect(offPeriods(s, 'wed')).toEqual([]);
    expect(daysLabel(s.days)).toBe('Tue');
  });
  it('shades through all unselected days until a scheduled start, including the week boundary', () => {
    const s = readPowerWindow({ off: '23:30', on: '07:00', days: WEEKDAYS.slice(0, 5) });
    if (!s) throw Error('Expected a window');
    expect(daysLabel(s.days)).toBe('Mon–Fri');
    expect(offPeriods(s, 'fri')).toEqual([
      [0, 420],
      [1410, 1440],
    ]);
    expect(offPeriods(s, 'sat')).toEqual([[0, 1440]]);
    expect(offPeriods(s, 'sun')).toEqual([[0, 1440]]);
    expect(offPeriods(s, 'mon')).toEqual([
      [0, 420],
      [1410, 1440],
    ]);
  });
  it('does not render empty intervals at midnight', () => {
    expect(offPeriods({ off: '21:45', on: '00:00', days: ['sat'] }, 'sat')).toEqual([[1305, 1440]]);
  });
  it('ignores blank, invalid and equal times and unselected days', () => {
    for (const off of ['', '24:34', '00:61', '07:00'])
      expect(readPowerWindow({ off, on: '07:00', days: ['mon'] })).toBeNull();
    expect(readPowerWindow({ off: '22:00', on: '06:00', days: [] })).toBeNull();
  });
});
