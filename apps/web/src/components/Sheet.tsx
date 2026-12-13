import { type ReactNode, useLayoutEffect, useRef } from 'react';

interface SheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  className?: string;
  children: ReactNode;
}

/**
 * Side sheet on desktop/tablet (≥ 640px) and bottom sheet with drag handle + swipe-down on phone (< 640px).
 */
export function Sheet({ open, onClose, ariaLabel, className = '', children }: SheetProps) {
  const startYRef = useRef<number | null>(null);

  const sheetRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    if (!open) return;
    const owner = document.activeElement;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const preferred = sheet.querySelector<HTMLElement>('[data-initial-focus]') ?? sheet;
    preferred.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      const sheets = document.querySelectorAll('.gl-layer .sheet');
      if (sheets[sheets.length - 1] !== sheet) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = Array.from(
        sheet.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),a[href],select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
        ),
      ).filter((el) => el.getClientRects().length);
      if (e.shiftKey && (document.activeElement === focusable[0] || document.activeElement === sheet)) {
        e.preventDefault();
        focusable.at(-1)?.focus();
      }
      if (!e.shiftKey && document.activeElement === focusable.at(-1)) {
        e.preventDefault();
        focusable[0]?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (owner instanceof HTMLElement && owner.isConnected) owner.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="gl-layer">
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <aside
        ref={sheetRef}
        tabIndex={-1}
        className={`sheet ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onTouchStart={(e) => {
          const touch = e.touches[0];
          startYRef.current =
            touch &&
            window.matchMedia('(max-width:639px)').matches &&
            e.currentTarget.scrollTop <= 0 &&
            touch.clientY - e.currentTarget.getBoundingClientRect().top < 84
              ? touch.clientY
              : null;
        }}
        onTouchEnd={(e) => {
          const touch = e.changedTouches[0];
          if (startYRef.current !== null && touch && touch.clientY - startYRef.current > 70) {
            onClose();
          }
          startYRef.current = null;
        }}
      >
        <div className="sheet-handle" aria-hidden="true" />
        {children}
      </aside>
    </div>
  );
}
