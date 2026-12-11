/** Pan/zoom maths for the network map viewport: screen = offset + world × scale. Pure so it can be tested. */

export interface MapView {
  s: number;
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

/** Smallest scale at which map labels stay readable on a phone. */
export const PHONE_MIN_SCALE = 0.7;
const MAX_SCALE = 2.4;

/** Largest fitted scale: a big screen fills with the map without cartoon-sized labels. */
const MAX_FIT_SCALE = 1.25;

/** Scale that fits the whole world in the box (with a little padding). */
export function fitScale(box: Size, world: Size, pad = 24): number {
  return Math.max(0.1, Math.min(MAX_FIT_SCALE, (box.w - pad) / world.w, (box.h - pad) / world.h));
}

/** The whole map, centred. */
export function fitView(box: Size, world: Size, pad = 24): MapView {
  const s = fitScale(box, world, pad);
  return { s, x: (box.w - world.w * s) / 2, y: (box.h - world.h * s) / 2 };
}

/**
 * Starting view. Desktop: the fitted map. Phone (`minScale` set): never below a readable scale; when that is larger
 * than fit, start at the internet/router side (the map reads left to right) and centre vertically.
 */
export function defaultView(box: Size, world: Size, minScale?: number): MapView {
  const fit = fitView(box, world);
  if (!minScale || fit.s >= minScale) return fit;
  const s = minScale;
  return clampView({ s, x: 12, y: (box.h - world.h * s) / 2 }, box, world);
}

/**
 * Phone column view: the whole width visible, top first; taller maps scroll vertically (drag). The column is ~360
 * world px, so on a phone the scale lands near 1 and labels keep their size.
 */
export function fitWidthView(box: Size, world: Size, pad = 8): MapView {
  const s = Math.min(1.2, (box.w - pad) / world.w);
  const h = world.h * s;
  return { s, x: (box.w - world.w * s) / 2, y: h <= box.h ? (box.h - h) / 2 : pad / 2 };
}

export function scaleLimits(box: Size, world: Size): { min: number; max: number } {
  const fit = fitScale(box, world);
  return { min: fit * 0.65, max: Math.max(MAX_SCALE * fit, 1.6) };
}

/** Keeps part of the map on screen: the world may not be dragged further than `margin` past either edge. */
export function clampView(view: MapView, box: Size, world: Size, margin = 60): MapView {
  const clampAxis = (off: number, boxLen: number, worldLen: number) => {
    const a = margin;
    const b = boxLen - worldLen * view.s - margin;
    return Math.min(Math.max(off, Math.min(a, b)), Math.max(a, b));
  };
  return { s: view.s, x: clampAxis(view.x, box.w, world.w), y: clampAxis(view.y, box.h, world.h) };
}

/** Zooms to `nextScale` (clamped) keeping the world point under screen point (cx, cy) fixed. */
export function zoomAt(view: MapView, nextScale: number, cx: number, cy: number, box: Size, world: Size): MapView {
  const { min, max } = scaleLimits(box, world);
  const s = Math.min(max, Math.max(min, nextScale));
  const k = s / view.s;
  return clampView({ s, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k }, box, world);
}
