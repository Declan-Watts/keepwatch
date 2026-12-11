import { useState } from 'react';
import { isForcedDemo } from '../api/client';
import { Icon } from './Icon';

const REPO_URL = 'https://github.com/Declan-Watts/keepwatch';
const DISMISS_KEY = 'keepwatch.demo-banner.dismissed';

function wasDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/** Slim strip on top of every page in the static demo build (`VITE_DEMO=1`). */
export function DemoBanner() {
  const [hidden, setHidden] = useState(wasDismissed);
  if (!isForcedDemo() || hidden) return null;

  const dismiss = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Private mode without storage: hide for this page view only.
    }
  };

  return (
    <div
      role="note"
      className="relative z-40 ml-[var(--rail-w)] flex min-h-8 items-center justify-center gap-2 bg-ink px-10 py-1.5 text-center text-[13px] text-white/80"
    >
      <span>
        Demo with a made-up lab ·{' '}
        <a className="font-semibold text-white underline-offset-2 hover:underline" href={REPO_URL}>
          Get Keepwatch
        </a>
      </span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Hide demo banner"
        className="absolute right-2 grid size-7 place-items-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
