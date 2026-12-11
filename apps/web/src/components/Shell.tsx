import { type ReactNode, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApprovals, useApps, useFindings, useMonitors } from '../api/queries';
import { useAppContext } from '../context/AppContext';
import type { IconName } from '../lib/format';
import { pendingApprovals } from '../lib/runFlow';
import { Hoot } from './Hoot';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

export interface NavItem {
  id: string;
  path: string;
  label: string;
  icon: IconName;
  phase?: number;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', path: '/', label: 'Overview', icon: 'gauge' },
  { id: 'apps', path: '/apps', label: 'Apps', icon: 'grid' },
  { id: 'hosts', path: '/hosts', label: 'Hosts', icon: 'server' },
  { id: 'actions', path: '/actions', label: 'Actions', icon: 'bolt', phase: 3 },
  { id: 'services', path: '/services', label: 'Services', icon: 'cube' },
  { id: 'network', path: '/network', label: 'Network', icon: 'route' },
  { id: 'backups', path: '/backups', label: 'Backups', icon: 'cloud' },
  { id: 'logs', path: '/logs', label: 'Logs', icon: 'logs' },
  { id: 'monitors', path: '/monitors', label: 'Monitors', icon: 'pulse' },
  { id: 'agents', path: '/agents', label: 'Agents', icon: 'bot', phase: 4 },
  { id: 'assistant', path: '/assistant', label: 'Assistant', icon: 'spark', phase: 4 },
  { id: 'settings', path: '/settings', label: 'Settings', icon: 'gear' },
];

const MOBILE_PRIMARY_IDS = ['overview', 'apps', 'hosts', 'backups'];

interface ShellProps {
  title: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
}

export function Shell({ title, tabs, children }: ShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { mode, demoSet, toggleDemoSet, toast } = useAppContext();
  const { data: findings = [] } = useFindings();
  const { data: appsData } = useApps();
  const { data: monitorsData } = useMonitors();
  const { data: approvals } = useApprovals();
  const [moreOpen, setMoreOpen] = useState(false);

  const critCount = findings.filter((f) => f.severity === 'crit').length;
  const totalFindings = findings.length;
  const downApps = appsData?.apps.filter((a) => a.status === 'down' || a.status === 'crit').length ?? 0;
  const critMonitors = monitorsData?.monitors.filter((m) => m.status === 'crit' || m.status === 'down').length ?? 0;

  const isIncident = critCount > 0 || (mode === 'demo' && demoSet === 'incident');
  const waiting = pendingApprovals(approvals).length;
  const hootMood = critCount > 0 ? 'alert' : waiting > 0 ? 'asking' : 'idle';

  const isActive = (item: NavItem) => {
    if (item.path === '/') return location.pathname === '/';
    return location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
  };

  const badgeFor = (id: string): { count: number; tone: 'crit' | 'warn' | 'ai' } | null => {
    if (id === 'assistant' && waiting > 0) {
      return { count: waiting, tone: 'ai' };
    }
    if (id === 'overview' && totalFindings > 0) {
      return { count: totalFindings, tone: critCount > 0 ? 'crit' : 'warn' };
    }
    if (id === 'apps' && downApps > 0) {
      return { count: downApps, tone: 'crit' };
    }
    if (id === 'monitors' && critMonitors > 0) {
      return { count: critMonitors, tone: 'crit' };
    }
    return null;
  };

  const primaryItems = NAV_ITEMS.filter((i) => MOBILE_PRIMARY_IDS.includes(i.id));
  const moreItems = NAV_ITEMS.filter((i) => !MOBILE_PRIMARY_IDS.includes(i.id));
  const moreActive = moreItems.some((item) => isActive(item));

  return (
    <div className={`gl${isIncident ? ' d-incident' : ''}`} data-kw-scope>
      {/* Left rail: desktop labels (≥1024px) + tablet icon-only (640-1023px) */}
      <nav className="rail" aria-label="Primary navigation">
        <button
          type="button"
          className="rmark"
          onClick={() => navigate('/')}
          title="Keepwatch"
          aria-label="Keepwatch Overview"
        >
          <Hoot mood={hootMood} size={32} tone="dark" />
        </button>

        {NAV_ITEMS.map((item) => {
          const active = isActive(item);
          const badge = badgeFor(item.id);
          return (
            <button
              key={item.id}
              type="button"
              className={`ri${active ? ' on' : ''}`}
              onClick={() => navigate(item.path)}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              title={item.label}
            >
              <span className="rt">
                <Icon name={item.icon} size={20} />
                {badge && <em className={`rb t-${badge.tone}`}>{badge.count}</em>}
              </span>
              <small>{item.label}</small>
            </button>
          );
        })}
      </nav>

      {/* Main body */}
      <div className="gl-body">
        <header className="pbar">
          <div className="ptitle">
            <button type="button" className="mobile-logo" onClick={() => navigate('/')} aria-label="Keepwatch Overview">
              <Hoot mood={hootMood} size={28} tone="dark" />
            </button>
            {typeof title === 'string' ? <h1>{title}</h1> : title}
          </div>

          <div className="pbar-tabs-wrap">{tabs}</div>

          <div className="pbar-right">
            {mode === 'demo' && (
              <button
                type="button"
                className={`demo-pill${demoSet === 'incident' ? ' incident' : ''}`}
                onClick={toggleDemoSet}
                title="Switch synthetic demo scenario"
              >
                <Icon name={demoSet === 'incident' ? 'alert' : 'spark'} size={13} />
                {demoSet === 'incident' ? 'Incident' : 'Demo'}
              </button>
            )}
            <button
              type="button"
              className={`spill t-${critCount > 0 ? 'crit' : totalFindings > 0 ? 'warn' : 'ok'}`}
              onClick={() => navigate('/')}
              aria-label="Lab status"
            >
              {critCount > 0 ? (
                <>
                  <Icon name="x" size={13} />
                  {critCount} broken
                </>
              ) : totalFindings > 0 ? (
                <>
                  <i className="pulse" />
                  {totalFindings} need you
                </>
              ) : (
                <>
                  <Icon name="check" size={13} />
                  All clear
                </>
              )}
            </button>
          </div>
        </header>

        <main className="gl-main">{children}</main>
      </div>

      {/* Mobile bottom tab bar (< 640px) */}
      <nav className="btab" aria-label="Bottom navigation">
        {primaryItems.map((item) => {
          const active = isActive(item);
          const badge = badgeFor(item.id);
          return (
            <button
              key={item.id}
              type="button"
              className={`btab-item${active ? ' on' : ''}`}
              onClick={() => {
                setMoreOpen(false);
                navigate(item.path);
              }}
              aria-current={active ? 'page' : undefined}
            >
              <span className="rt">
                <Icon name={item.icon} size={20} />
                {badge && <em className={`rb t-${badge.tone}`}>{badge.count}</em>}
              </span>
              <small>{item.label}</small>
            </button>
          );
        })}
        <button
          type="button"
          className={`btab-item${moreActive || moreOpen ? ' on' : ''}`}
          onClick={() => setMoreOpen(true)}
          aria-expanded={moreOpen}
          aria-label="More pages"
        >
          <span className="rt">
            <Icon name="dots" size={20} />
            {critMonitors > 0 ? (
              <em className="rb t-crit">{critMonitors}</em>
            ) : (
              waiting > 0 && <em className="rb t-ai">{waiting}</em>
            )}
          </span>
          <small>More</small>
        </button>
      </nav>

      {/* Mobile "More" bottom sheet */}
      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} ariaLabel="More pages">
        <header className="shead">
          <span className="sg">
            <Icon name="grid" size={20} />
          </span>
          <div>
            <h2>More</h2>
            <small>{mode === 'demo' ? `Demo · ${demoSet}` : 'Keepwatch'}</small>
          </div>
          <button type="button" className="xbtn" onClick={() => setMoreOpen(false)} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="more-grid">
          {moreItems.map((item) => {
            const active = isActive(item);
            const badge = badgeFor(item.id);
            return (
              <button
                key={item.id}
                type="button"
                className={`more-item${active ? ' on' : ''}`}
                onClick={() => {
                  setMoreOpen(false);
                  navigate(item.path);
                }}
              >
                <Icon name={item.icon} size={18} />
                <span>{item.label}</span>
                {badge && <span className={`more-badge t-${badge.tone}`}>{badge.count}</span>}
              </button>
            );
          })}
        </div>

        {mode === 'demo' && (
          <div className="sact">
            <button
              type="button"
              className="btn soft"
              style={{ flex: 1 }}
              onClick={() => {
                toggleDemoSet();
                setMoreOpen(false);
              }}
            >
              <Icon name={demoSet === 'incident' ? 'check' : 'alert'} size={16} />
              {demoSet === 'incident' ? 'Switch to typical' : 'Simulate incident'}
            </button>
          </div>
        )}
      </Sheet>

      {/* Toast */}
      {toast && (
        <div key={toast.id} className="toast" role="status" aria-live="polite">
          <Icon name={toast.icon} size={16} />
          <b>{toast.title}</b>
          {toast.subtitle && <small>{toast.subtitle}</small>}
        </div>
      )}
    </div>
  );
}
