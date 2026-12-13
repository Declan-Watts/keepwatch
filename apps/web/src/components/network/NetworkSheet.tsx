import type { ReactNode } from 'react';
import type { IconName } from '../../lib/format';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';

export function NetworkSheet({
  title,
  icon,
  onClose,
  fields,
  children,
  actions,
  summary,
}: {
  title: string;
  icon: IconName;
  onClose: () => void;
  fields: [string, string | undefined][];
  children?: ReactNode;
  actions?: ReactNode;
  summary?: ReactNode;
}) {
  return (
    <Sheet open onClose={onClose} className="nw-detail" ariaLabel={title}>
      <header className="shead">
        <span className="nw-stamp">
          <Icon name={icon} size={20} />
        </span>
        <h2>{title}</h2>
        <button type="button" className="xbtn" onClick={onClose} aria-label="Close">
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className="nw-detail-body">
        {summary}
        {fields.map(([label, value]) =>
          value != null ? (
            <div className="nw-field" key={label}>
              <small>{label}</small>
              <b>{value}</b>
            </div>
          ) : null,
        )}
        {children}
      </div>
      {actions && <div className="sact">{actions}</div>}
    </Sheet>
  );
}
