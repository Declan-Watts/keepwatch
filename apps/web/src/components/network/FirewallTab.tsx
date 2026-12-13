import type { FirewallRule, NetworkView } from '@keepwatch/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { nodeDisplayName, nodeGlyph } from '../../lib/network';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { NetworkSheet } from './NetworkSheet';

function stats(rules: FirewallRule[], action: FirewallRule['action']) {
  const matches = rules.filter((r) => r.action === action);
  const known = matches.flatMap((r) => (r.hits24h == null ? [] : [r.hits24h]));
  if (!known.length) return '—';
  const total = known.reduce((sum, n) => sum + n, 0);
  return (known.length < matches.length ? '≥ ' : '') + total.toLocaleString();
}

function RuleRow({ rule, peak, endpoint }: { rule: FirewallRule; peak: number; endpoint: (id: string) => string }) {
  const denied = rule.action === 'deny';
  // Square root keeps both rare and high-volume counters legible on a shared scale.
  const fraction = rule.hits24h == null ? 0 : Math.sqrt(Math.max(0, rule.hits24h) / peak);
  return (
    <>
      <span className={`nw-stamp${denied ? ' nw-bad' : ''}`}>
        <Icon name={denied ? 'ban' : 'check'} size={17} />
      </span>
      <span className="nw-name">
        <b>
          {endpoint(rule.from)} → {endpoint(rule.to)}
        </b>
        <small>{[rule.direction, rule.port, rule.note].filter(Boolean).join(' · ')}</small>
      </span>
      <span className={`nw-rule-count${denied ? ' nw-deny' : ''}`}>
        <b>{rule.hits24h?.toLocaleString() ?? '—'}</b>
        {rule.hits24h != null && (
          <span className="nw-meter">
            <i style={{ width: `${fraction * 100}%` }} />
          </span>
        )}
      </span>
    </>
  );
}

export function FirewallTab({ network }: { network: NetworkView }) {
  const nav = useNavigate();
  const [selected, setSelected] = useState<string>();
  const rules = network.firewall;
  if (!rules.length)
    return (
      <div className="tile empty">
        <Hoot mood="sleepy" size={56} tone="light" />
        <b>No firewall rules yet</b>
        <small>Waiting for rules from a gateway, hypervisor or host.</small>
      </div>
    );
  const current = rules.find((r) => r.id === selected);
  const peak = Math.max(1, ...rules.map((r) => r.hits24h ?? 0));
  const groups = new Map<string, FirewallRule[]>();
  const device = (rule: FirewallRule) =>
    rule.hostId
      ? network.nodes.find((n) => n.hostId === rule.hostId || n.id === rule.hostId)
      : network.nodes.find((n) => n.kind === rule.where);
  const endpoint = (id: string) => {
    const node = network.nodes.find((n) => n.id === id || n.hostId === id);
    return node ? nodeDisplayName(node) : id;
  };
  const label = (rule: FirewallRule) => {
    const node = device(rule);
    return node ? nodeDisplayName(node) : (rule.hostId ?? rule.where);
  };
  for (const rule of rules) {
    const key = `${rule.where}/${rule.hostId ?? ''}`;
    const items = groups.get(key) ?? [];
    items.push(rule);
    groups.set(key, items);
  }
  const counts = [
    ['Allowed', stats(rules, 'allow')],
    ['Blocked', stats(rules, 'deny')],
    ['UPnP', network.forwards.filter((f) => f.source === 'upnp').length.toLocaleString()],
    ['Rules', rules.length.toLocaleString()],
  ];
  const policies = network.nodes.flatMap((node) => {
    if (!node.hostId || ['router', 'hypervisor'].includes(node.kind)) return [];
    const matches = rules.filter((rule) =>
      [rule.from, rule.to, rule.hostId].some((id) => id && (id === node.hostId || id === node.id || id === node.label)),
    );
    return matches.length ? [{ node, matches }] : [];
  });
  const selectedHost = current && device(current)?.hostId;
  return (
    <div className="nw-stack">
      <div className="nw-cards">
        {counts.map(([name, count]) => (
          <div className="tile nw-panel nw-stat" key={name}>
            <small>{name}</small>
            <b>{count}</b>
          </div>
        ))}
      </div>
      <div className="nw-rules">
        {[...groups].map(([key, items]) => {
          const first = items[0];
          return (
            first && (
              <section className="tile nw-panel" key={key}>
                <div className="kw-heading">
                  <h3>{label(first)}</h3>
                  <span className="nw-tag">24 h</span>
                </div>
                {items.map((rule) => (
                  <button type="button" key={rule.id} className="nw-row" onClick={() => setSelected(rule.id)}>
                    <RuleRow rule={rule} peak={peak} endpoint={endpoint} />
                    <Icon name="chev" size={14} />
                  </button>
                ))}
              </section>
            )
          );
        })}
      </div>
      {policies.length > 0 && (
        <section className="tile nw-panel nw-host-policy">
          <div className="kw-heading">
            <h3>Host policy</h3>
          </div>
          {policies.map(({ node, matches }) => (
            <button
              className="nw-row"
              key={node.id}
              type="button"
              onClick={() => nav(`/hosts/${encodeURIComponent(node.hostId ?? node.id)}?tab=connections`)}
            >
              <span className="nw-stamp">
                <Icon name={nodeGlyph(node)} size={18} />
              </span>
              <span className="nw-name">
                <b>{nodeDisplayName(node)}</b>
                <small>{[...new Set(matches.map((r) => label(r)))].join(' · ')}</small>
              </span>
              <span className="nw-tag">
                {matches.length} {matches.length === 1 ? 'rule' : 'rules'}
              </span>
              <Icon name="chev" size={14} />
            </button>
          ))}
        </section>
      )}
      {current && (
        <NetworkSheet
          title={`${current.direction === 'in' ? 'Inbound' : 'Outbound'} rule · ${label(current)}`}
          icon="shield"
          onClose={() => setSelected(undefined)}
          summary={
            <div className="nw-row">
              <RuleRow rule={current} peak={peak} endpoint={endpoint} />
            </div>
          }
          fields={[
            ['Device', label(current)],
            ['Direction', current.direction],
            ['Action', current.action],
            ['Source', endpoint(current.from)],
            ['Target', endpoint(current.to)],
            ['Port', current.port],
            ['24 h hits', current.hits24h?.toLocaleString() ?? 'Unreported'],
            ['Flag', current.flag],
          ]}
          actions={
            selectedHost && (
              <button
                type="button"
                className="btn primary"
                onClick={() => nav(`/hosts/${encodeURIComponent(selectedHost)}?tab=connections`)}
              >
                Host connections
              </button>
            )
          }
        />
      )}
    </div>
  );
}
