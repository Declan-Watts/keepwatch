import { describe, expect, it } from 'bun:test';
import { clampView, defaultView, fitView, fitWidthView, PHONE_MIN_SCALE, zoomAt } from './mapView';

const world = { w: 1280, h: 744 };
const phone = { w: 360, h: 440 };
const desktop = { w: 1140, h: 668 };

describe('map view', () => {
  it('fits the whole map on desktop', () => {
    const v = defaultView(desktop, world);
    expect(v).toEqual(fitView(desktop, world));
    expect(v.s).toBeLessThan(1);
    expect(v.x).toBeGreaterThanOrEqual(0);
  });

  it('grows the map to fill a big screen, up to a readable cap', () => {
    const wide = fitView({ w: 1850, h: 890 }, world);
    expect(wide.s).toBeCloseTo((890 - 24) / 744);
    expect(wide.y).toBeCloseTo((890 - 744 * wide.s) / 2);
    expect(fitView({ w: 4000, h: 3000 }, world).s).toBe(1.25);
  });

  it('keeps a readable scale on phone and starts at the internet side', () => {
    const fit = fitView(phone, world);
    expect(fit.s).toBeLessThan(0.3);
    const v = defaultView(phone, world, PHONE_MIN_SCALE);
    expect(v.s).toBe(PHONE_MIN_SCALE);
    expect(v.x).toBeGreaterThan(0);
    expect(v.x).toBeLessThan(40);
  });

  it('zooms around the given point', () => {
    const box = { w: 600, h: 600 };
    const v = { s: 1, x: -200, y: -50 };
    const z = zoomAt(v, 1.5, 300, 300, box, world);
    expect(z.s).toBe(1.5);
    // The world point under the cursor stays under the cursor.
    expect((300 - z.x) / z.s).toBeCloseTo((300 - v.x) / v.s);
    expect((300 - z.y) / z.s).toBeCloseTo((300 - v.y) / v.s);
  });

  it('clamps zoom and keeps the map on screen', () => {
    const v = defaultView(phone, world, PHONE_MIN_SCALE);
    expect(zoomAt(v, 100, 0, 0, phone, world).s).toBeLessThan(3);
    expect(zoomAt(v, 0.001, 0, 0, phone, world).s).toBeGreaterThan(0.1);
    const far = clampView({ s: 0.7, x: -5000, y: 5000 }, phone, world);
    expect(far.x).toBeGreaterThanOrEqual(phone.w - world.w * 0.7 - 60);
    expect(far.y).toBeLessThanOrEqual(60);
  });

  it('fits the phone column to the width and starts at the top', () => {
    const column = { w: 360, h: 1400 };
    const v = fitWidthView(phone, column);
    expect(v.s).toBeCloseTo((phone.w - 8) / 360);
    expect(column.w * v.s).toBeLessThanOrEqual(phone.w);
    expect(v.y).toBeLessThan(10);
    // A short column is centred vertically.
    const short = fitWidthView(phone, { w: 360, h: 300 });
    expect(short.y).toBeGreaterThan(0);
    expect(short.y + 300 * short.s).toBeLessThan(phone.h);
  });
});
