import { describe, expect, it } from 'bun:test';
import { historyWindow } from './historyWindow';

describe('reported history', () => {
  it('shows only the available span without joining gaps or hiding missing recent data', () => {
    const series = { stepSeconds: 3600, values: [null, null, 0, null, 28, null] };
    expect(historyWindow(series)).toEqual({ values: [0, null, 28, null], label: '3 h', axisStart: '3 h ago' });
    expect(series.values).toHaveLength(6);
  });
  it('does not imply an entire month of data from two daily readings', () => {
    expect(historyWindow({ stepSeconds: 86400, values: [...Array(28).fill(null), 7, 8] })?.axisStart).toBe('1 d ago');
  });
  it('distinguishes a single sample from no data', () => {
    expect(historyWindow({ stepSeconds: 60, values: [null, 0] })?.label).toBe('1 sample');
    expect(historyWindow({ stepSeconds: 60, values: [null, null] })).toBeUndefined();
    expect(historyWindow()).toBeUndefined();
  });
});
