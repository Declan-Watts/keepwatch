import type { ReactNode } from 'react';
import type { IconName } from '../../lib/format';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';

export function ManagementTabs<T extends string>({
  label,
  tabs,
  active,
  onSelect,
}: {
  label: string;
  tabs: ReadonlyArray<readonly [T, string]>;
  active: T;
  onSelect: (tab: T) => void;
}) {
  return (
    <nav className="seg kw-management-tabs" aria-label={label}>
      {tabs.map(([id, text]) => (
        <button
          type="button"
          key={id}
          className={active === id ? 'on' : ''}
          aria-pressed={active === id}
          onClick={() => onSelect(id)}
        >
          {text}
        </button>
      ))}
    </nav>
  );
}

export function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="kw-panel kw-management-panel">
      <div className="kw-heading">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Stamp({ icon, accent = false }: { icon: IconName; accent?: boolean }) {
  return (
    <span className="kw-management-icon" data-violet={accent}>
      <Icon name={icon} size={19} />
    </span>
  );
}

export function Entry({
  title,
  sub,
  lead,
  end,
  open,
}: {
  title: ReactNode;
  sub?: ReactNode;
  lead?: ReactNode;
  end?: ReactNode;
  open?: () => void;
}) {
  const body = (
    <>
      {lead}
      <span className="kw-entry-copy">
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </span>
      {end && <span className="kw-entry-end">{end}</span>}
    </>
  );
  return open ? (
    <button type="button" className="kw-entry" onClick={open}>
      {body}
      <Icon name="chev" size={15} />
    </button>
  ) : (
    <div className="kw-entry">{body}</div>
  );
}

export function Facts({ rows }: { rows: ReadonlyArray<[string, ReactNode]> }) {
  return (
    <dl className="kw-management-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Toggle({
  label,
  on,
  disabled = false,
  onChange,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="kw-toggle"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <i />
    </button>
  );
}

export function Details({
  title,
  close,
  children,
  footer,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Sheet open onClose={close} ariaLabel={title} className="kw-management-detail">
      <header className="kw-heading">
        <h2>{title}</h2>
        <button type="button" aria-label="Close" className="xbtn" onClick={close}>
          <Icon name="x" size={18} />
        </button>
      </header>
      <div className="kw-management-body">{children}</div>
      {footer && <div className="sact">{footer}</div>}
    </Sheet>
  );
}

export function Count({ children }: { children: ReactNode }) {
  return <span className="kw-management-count">{children}</span>;
}

export function clock(time?: string) {
  if (!time) return '—';
  const date = new Date(time);
  return Number.isNaN(date.getTime())
    ? time
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
export function dateTime(time?: string) {
  if (!time) return '—';
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString();
}
