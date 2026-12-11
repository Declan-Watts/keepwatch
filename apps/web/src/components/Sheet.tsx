import { type ReactNode, useEffect, useRef } from 'react';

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="gl-layer">
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <aside
        className={`sheet ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onTouchStart={(e) => {
          const touch = e.touches[0];
          startYRef.current = touch ? touch.clientY : null;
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
