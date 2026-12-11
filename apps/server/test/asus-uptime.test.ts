import { expect, test } from 'bun:test';
import { parseAppGet } from '../src/collectors/asus';

test('parses the unquoted uptime() that stock ASUSWRT returns', () => {
  const body = '{\n"vts_enable_x":"1",\n"uptime":Fri, 11 Dec 2026 06:20:00 +1300(86400 secs since boot)\n}';
  const data = parseAppGet(body);
  expect(data?.vts_enable_x).toBe('1');
  expect(String(data?.uptime)).toContain('86400 secs since boot');
});
