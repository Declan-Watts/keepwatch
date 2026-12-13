import { describe, expect, it } from 'bun:test';
import { displaySummary, quietWindow, targetLabel } from './metadata';

describe('management metadata', () => {
  it('limits reported targets to the host or a short summary', () => {
    expect(targetLabel('https://user:password@lab.example.test:8006/path?key=hidden#fragment')).toBe(
      'lab.example.test:8006',
    );
    expect(targetLabel('lab.example.test:90')).toBe('lab.example.test:90');
    expect(targetLabel('6 hosts')).toBe('6 hosts');
    expect(targetLabel('owner@lab.example.test')).toBeUndefined();
    expect(targetLabel('TOKEN=hidden')).toBeUndefined();
    expect(targetLabel('https://')).toBeUndefined();
  });
  it('drops accidental credentials and preserves already redacted MCP summaries', () => {
    for (const example of [
      'Bearer example',
      'api_key=example',
      'Authorization: Basic example',
      'password: "example value"',
      'https://a:b@lab.example.test/api',
    ]) {
      expect(displaySummary(example)).toBe('Sensitive details hidden');
    }
    expect(displaySummary('token: ••• · since: 30d')).toBe('token: ••• · since: 30d');
    expect(displaySummary('archive · 380 GB')).toBe('archive · 380 GB');
  });
  it('represents notification quiet hours on either side of midnight', () => {
    expect(quietWindow('22:00-07:00')?.periods).toEqual([
      [0, 420],
      [1320, 1440],
    ]);
    expect(quietWindow('02:00-06:30')?.periods).toEqual([[120, 390]]);
    expect(quietWindow('26:00-07:00')).toBeUndefined();
    expect(quietWindow()).toBeUndefined();
  });
});
