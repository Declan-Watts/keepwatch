import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

const MARGIN = 8;
const GAP = 6;
const MIN_W = 310;

export interface Anchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

/**
 * Where the popover goes: under the anchor (above when it would leave the screen), left-aligned with it (right-aligned
 * when that overflows), always inside the viewport.
 */
export function placePopover(
  anchor: Anchor,
  size: { w: number; h: number },
  viewport: { w: number; h: number },
): { left: number; top: number } {
  const maxLeft = viewport.w - size.w - MARGIN;
  const left = Math.max(
    MARGIN,
    Math.min(anchor.left + size.w > viewport.w - MARGIN ? anchor.right - size.w : anchor.left, maxLeft),
  );
  const below = anchor.bottom + GAP;
  const top = below + size.h <= viewport.h - MARGIN ? below : Math.max(MARGIN, anchor.top - GAP - size.h);
  return { left, top };
}

interface Props {
  anchor: Anchor;
  onClose: () => void;
  onEnter: () => void;
  onLeave: () => void;
  children: ReactNode;
}

/** An app's URLs, floating above every tile (fixed to the viewport). Closes on Esc, outside click or scroll. */
export function UrlPopover({ anchor, onClose, onEnter, onLeave, children }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const width = Math.min(Math.max(anchor.width, MIN_W), window.innerWidth - MARGIN * 2);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(
      placePopover(anchor, { w: el.offsetWidth, h: el.offsetHeight }, { w: window.innerWidth, h: window.innerHeight }),
    );
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="upop"
      role="dialog"
      aria-label="Addresses"
      style={{ width, left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {children}
    </div>
  );
}
