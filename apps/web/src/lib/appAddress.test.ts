import { expect, test } from 'bun:test';
import { appAddress } from './appAddress';

test('app addresses must be usable HTTP URLs without credentials', () => {
  for (const bad of [
    '',
    '   ',
    'http://',
    'ftp://example.test',
    'https://name:pass@example.test',
    'not an address',
    'javascript:alert(1)',
  ])
    expect(appAddress(bad)).toBeUndefined();
  expect(appAddress(' portal.example.test:3000 ')).toEqual({ url: 'https://portal.example.test:3000', port: 3000 });
  expect(appAddress('http://[::1]:8080/')?.port).toBe(8080);
});
