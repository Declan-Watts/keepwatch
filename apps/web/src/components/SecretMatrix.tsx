import type { SecretMeta } from '@keepwatch/shared';
import { useState } from 'react';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

type Flag = SecretMeta['flags'][number];
const filters: Record<Flag | 'all', string> = { all: 'All names', old: 'Old', wide: 'Wide access', unused: 'Unused' };
const keys = Object.keys(filters) as (keyof typeof filters)[];
const id = (s: SecretMeta) => JSON.stringify([s.store, s.scope, s.name]);
const age = (s: SecretMeta) => (s.ageDays != null ? `${s.ageDays} d` : '—');
export function SecretMatrix({ secrets }: { secrets: SecretMeta[] }) {
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [selected, setSelected] = useState<string>();
  const consumers = [...new Set(secrets.flatMap((s) => s.usedBy))];
  const matches = (key: typeof filter) => (key === 'all' ? secrets : secrets.filter((s) => s.flags.includes(key)));
  const rows = matches(filter);
  const item = secrets.find((s) => id(s) === selected);
  const close = () => setSelected(undefined);
  const compact = consumers.length > 14 || !consumers.length;
  return (
    <section className="kw-panel kw-access" data-compact={compact}>
      <div className="kw-heading">
        <h2>Access by name</h2>
        <span className="kw-note t-sky">
          <Icon name="key" size={14} />
          Names only
        </span>
      </div>
      <div className="kw-mode">
        {keys.map((k) => (
          <button type="button" key={k} aria-pressed={k === filter} onClick={() => setFilter(k)}>
            {filters[k]} · {matches(k).length}
          </button>
        ))}
      </div>
      <div
        className="kw-matrix"
        style={{
          gridTemplateColumns: `minmax(180px,1.25fr) ${compact ? '1.6fr' : `repeat(${consumers.length},minmax(22px,.25fr))`} minmax(70px,.45fr) minmax(80px,.5fr)`,
        }}
      >
        <div className="kw-key-row kw-key-heading">
          <span>Name &amp; store</span>
          {!compact &&
            consumers.map((c) => (
              <span className="kw-user" key={c}>
                {c}
              </span>
            ))}
          <span className="kw-used-by">Used by</span>
          <span>Age</span>
          <span>Last used</span>
        </div>
        {rows.map((s) => (
          <button
            type="button"
            className="kw-key-row"
            aria-label={[
              s.name,
              s.store,
              s.scope,
              age(s),
              s.flags.map((f) => filters[f]).join(', '),
              s.usedBy.length ? `Used by ${s.usedBy.join(', ')}` : 'No recorded users',
            ]
              .filter(Boolean)
              .join(' · ')}
            key={id(s)}
            onClick={() => setSelected(id(s))}
          >
            <span>
              <b>{s.name}</b>
              <small className="kw-muted">{[s.scope, s.store].filter(Boolean).join(' · ')}</small>
            </span>
            {!compact &&
              consumers.map((c) => (
                <span className="kw-access-cell" key={c} data-uses={s.usedBy.includes(c)} title={c}>
                  {s.usedBy.includes(c) && <Icon name="check" size={14} />}
                </span>
              ))}
            <span className="kw-used-by">{s.usedBy.join(', ') || 'No recorded users'}</span>
            <span>
              <b>{age(s)}</b>
              <small className="kw-muted kw-pressure">{s.flags.map((f) => filters[f]).join(' · ')}</small>
            </span>
            <span>{s.lastUsed ?? '—'}</span>
          </button>
        ))}
      </div>
      {!rows.length && (
        <div className="tile empty">{secrets.length ? 'No names with this flag.' : 'No secret names reported.'}</div>
      )}
      <Sheet open={!!item} onClose={close} ariaLabel="Secret metadata" className="fit">
        {item && (
          <>
            <div className="shead">
              <h2>Secret metadata</h2>
              <button type="button" className="xbtn" aria-label="Close" onClick={close}>
                <Icon name="x" />
              </button>
            </div>
            <b className="kw-note">
              <Icon name="key" />
              {item.name}
            </b>
            <dl className="kw-facts">
              {Object.entries({
                Store: item.store,
                Scope: item.scope,
                Age: age(item),
                'Last used': item.lastUsed,
                Flags: item.flags.map((f) => filters[f]).join(', ') || 'None reported',
              }).map(([label, v]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{v ?? '—'}</dd>
                </div>
              ))}
            </dl>
            <h3>Used by</h3>
            {item.usedBy.length
              ? item.usedBy.map((c) => (
                  <div key={c} className="kw-inline">
                    <Icon name="bot" size={16} />
                    {c}
                  </div>
                ))
              : 'No recorded users.'}
            <small className="kw-muted">Keepwatch collects names and access metadata only.</small>
          </>
        )}
      </Sheet>
    </section>
  );
}
