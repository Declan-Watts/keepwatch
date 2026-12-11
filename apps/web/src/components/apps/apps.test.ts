import { describe, expect, it } from 'bun:test';
import type { AppSuggestion } from '@keepwatch/shared';
import { filterSuggestions, groupSuggestions } from './suggestionList';
import { placePopover } from './UrlPopover';

const viewport = { w: 1440, h: 900 };
const size = { w: 310, h: 90 };
const anchor = (left: number, top: number, width = 200, height = 66) => ({
  left,
  right: left + width,
  top,
  bottom: top + height,
  width,
});

describe('URL popover placement', () => {
  it('opens under the tile, left-aligned', () => {
    expect(placePopover(anchor(300, 200), size, viewport)).toEqual({ left: 300, top: 272 });
  });

  it('flips above near the bottom of the screen', () => {
    const p = placePopover(anchor(300, 800), size, viewport);
    expect(p.top).toBe(800 - 6 - 90);
  });

  it('right-aligns at the right edge and never leaves the viewport', () => {
    const p = placePopover(anchor(1230, 200), size, viewport);
    expect(p.left).toBe(1430 - 310);
    expect(p.left + size.w).toBeLessThanOrEqual(viewport.w - 8);
    const tiny = placePopover(anchor(0, 10), { w: 380, h: 900 }, { w: 390, h: 844 });
    expect(tiny.left).toBeGreaterThanOrEqual(8);
    expect(tiny.top).toBeGreaterThanOrEqual(8);
  });
});

describe('new app suggestions', () => {
  const s = (id: string, name: string, hostId?: string, port?: number): AppSuggestion => ({
    id,
    name,
    hostId,
    port,
    source: 'nginx',
    why: 'new proxy host',
  });
  const hostNames = { h1: 'zeta', h2: 'alpha' };
  const list = [s('1', 'web', 'h1', 8080), s('2', 'api', 'h1', 3000), s('3', 'db', 'h2', 5432), s('4', 'site')];

  it('groups by host name, then the source, names sorted', () => {
    const groups = groupSuggestions(list, hostNames);
    expect(groups.map(([k]) => k)).toEqual(['alpha', 'nginx', 'zeta']);
    expect(groups[2]?.[1].map((x) => x.name)).toEqual(['api', 'web']);
  });

  it('searches name, host and port', () => {
    expect(filterSuggestions(list, 'ZET', hostNames).map((x) => x.id)).toEqual(['1', '2']);
    expect(filterSuggestions(list, '5432', hostNames).map((x) => x.id)).toEqual(['3']);
    expect(filterSuggestions(list, '  ', hostNames)).toHaveLength(4);
  });
});
