import { describe, expect, it } from 'bun:test';
import type { App } from '@keepwatch/shared';
import {
  filterApps,
  formatBytes,
  formatDuration,
  formatInterval,
  formatUsageParts,
  isLightHex,
  shortUrl,
  statusToTone,
} from './format';

const GB = 1024 ** 3;
const TB = 1024 ** 4;

describe('formatBytes', () => {
  it('formats zero, KB, MB, GB, and TB cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(4096)).toBe('4 KB');
    expect(formatBytes(256 * 1024 * 1024)).toBe('256 MB');
    expect(formatBytes(3.2 * GB)).toBe('3.2 GB');
    expect(formatBytes(420 * GB)).toBe('420 GB');
    expect(formatBytes(14.3 * TB)).toBe('14.3 TB');
    expect(formatBytes(undefined)).toBe('—');
  });

  it('formats shared usage pairs for rings', () => {
    expect(formatUsageParts(1.9 * TB, 20 * TB)).toEqual({ used: '1.9', total: '20', unit: 'TB' });
    expect(formatUsageParts(97 * GB, 128 * GB)).toEqual({ used: '97', total: '128', unit: 'GB' });
    expect(formatUsageParts(1.4 * GB, 2 * GB)).toEqual({ used: '1.4', total: '2', unit: 'GB' });
  });
});

describe('formatDuration & formatInterval', () => {
  it('formats durations across seconds, minutes, hours, and days', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(180)).toBe('3 min');
    expect(formatDuration(7200)).toBe('2 h');
    expect(formatDuration(112 * 86_400)).toBe('112 d');
  });

  it('formats collector intervals', () => {
    expect(formatInterval(0)).toBe('live');
    expect(formatInterval(30)).toBe('30 s');
    expect(formatInterval(300)).toBe('5 min');
    expect(formatInterval(3600)).toBe('1 h');
  });
});

describe('filterApps', () => {
  const sampleApps: App[] = [
    {
      id: 'plex',
      name: 'Plex',
      group: 'Media',
      urls: [
        { kind: 'lan', url: 'http://192.168.20.21:32400/web' },
        { kind: 'public', url: 'https://plex.lab.example.net' },
      ],
      hostId: 'media',
      port: 32400,
      status: 'ok',
      auth: 'login',
      source: 'docker',
      pinned: true,
    },
    {
      id: 'home',
      name: 'Home Assistant',
      group: 'Home',
      urls: [
        { kind: 'lan', url: 'http://192.168.20.23:8123' },
        { kind: 'tailnet', url: 'http://home.tailnet.ts.net:8123' },
      ],
      hostId: 'home',
      port: 8123,
      status: 'ok',
      auth: 'login',
      source: 'config',
      pinned: true,
    },
    {
      id: 'minio',
      name: 'MinIO',
      group: 'Dev',
      urls: [{ kind: 'lan', url: 'http://192.168.20.20:9001' }],
      hostId: 'devbox',
      port: 9001,
      status: 'ok',
      auth: 'login',
      source: 'docker',
      pinned: false,
    },
  ];

  it('returns all apps when query is empty or whitespace', () => {
    expect(filterApps(sampleApps, '')).toHaveLength(3);
    expect(filterApps(sampleApps, '   ')).toHaveLength(3);
  });

  it('matches by name, host, URL, and port case-insensitively', () => {
    expect(filterApps(sampleApps, 'PLEX').map((a) => a.id)).toEqual(['plex']);
    expect(filterApps(sampleApps, '32400').map((a) => a.id)).toEqual(['plex']);
    expect(filterApps(sampleApps, 'tailnet.ts.net').map((a) => a.id)).toEqual(['home']);
    expect(filterApps(sampleApps, 'devbox').map((a) => a.id)).toEqual(['minio']);
    expect(filterApps(sampleApps, 'nonexistent')).toHaveLength(0);
  });

  it('matches resolved host display names', () => {
    expect(filterApps(sampleApps, 'living-hub', { home: 'living-hub' }).map((a) => a.id)).toEqual(['home']);
  });
});

describe('small visual helpers', () => {
  it('strips http(s) protocol', () => {
    expect(shortUrl('https://plex.lab.example.net/web')).toBe('plex.lab.example.net/web');
    expect(shortUrl('http://192.168.20.21:32400')).toBe('192.168.20.21:32400');
  });

  it('detects light tints accurately', () => {
    expect(isLightHex('#F5D34C')).toBe(true);
    expect(isLightHex('#232631')).toBe(false);
    expect(isLightHex(undefined)).toBe(false);
  });

  it('maps statuses to Glance tones', () => {
    expect(statusToTone('ok')).toBe('ok');
    expect(statusToTone('warn')).toBe('warn');
    expect(statusToTone('down')).toBe('crit');
    expect(statusToTone('unknown')).toBe('off');
  });
});
