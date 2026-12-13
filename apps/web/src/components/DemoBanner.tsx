import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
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
  const { pathname } = useLocation();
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
    <div role="note" className="kw-demo-banner">
      <span className="kw-demo-label">
        <Icon name="spark" size={16} />
        Keepwatch demo
      </span>
      <span className="kw-demo-info">
        Sample data only.{' '}
        {pathname === '/' ? (
          <Link to="/security">Explore a daily security scan</Link>
        ) : (
          'No real machines are connected.'
        )}
      </span>
      <a href={REPO_URL}>
        Get Keepwatch <Icon name="ext" size={16} />
      </a>
      <button type="button" onClick={dismiss} aria-label="Hide demo banner">
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}
