import type { FirewallRule, NetworkView } from '@keepwatch/shared';
import { useMemo } from 'react';
import type { IconName } from '../../lib/format';
import { formatCompactCount, nodeDisplayName, nodeGlyph } from '../../lib/network';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';

interface FirewallTabProps {
  network: NetworkView;
}

export function FirewallTab({ network }: FirewallTabProps) {
  const rules = network.firewall;
  const nodeMap = useMemo(() => new Map(network.nodes.map((n) => [n.id, n])), [network.nodes]);

  const maxHits = useMemo(() => Math.max(1, ...rules.map((r) => r.hits24h ?? 0)), [rules]);
  const allowedHits = useMemo(
    () => rules.filter((r) => r.action === 'allow').reduce((s, r) => s + (r.hits24h ?? 0), 0),
    [rules],
  );
  const blockedHits = useMemo(
    () => rules.filter((r) => r.action === 'deny').reduce((s, r) => s + (r.hits24h ?? 0), 0),
    [rules],
  );
  const flaggedCount = useMemo(() => rules.filter((r) => Boolean(r.flag)).length, [rules]);

  const groups = useMemo(() => {
    const order: Array<{ key: FirewallRule['where']; label: string; icon: IconName }> = [
      { key: 'router', label: 'gateway', icon: 'router' },
      { key: 'hypervisor', label: 'pve', icon: 'server' },
      { key: 'host', label: 'host', icon: 'cube' },
    ];
    return order
      .map((g) => ({
        ...g,
        items: rules.filter((r) => r.where === g.key),
      }))
      .filter((g) => g.items.length > 0);
  }, [rules]);

  const resolveEndpoint = (id: string): { icon: IconName; label: string } => {
    if (id === 'any' || id === 'internet') return { icon: 'globe', label: id };
    if (id === 'lan') return { icon: 'home', label: 'LAN' };
    const node = nodeMap.get(id);
    if (node) return { icon: nodeGlyph(node), label: nodeDisplayName(node) };
    return { icon: 'server', label: id };
  };

  if (rules.length === 0) {
    return (
      <div className="tile empty">
        <Hoot mood="sleepy" size={56} tone="light" />
        <b>No firewall rules yet</b>
        <small>Rules show up once the router or hypervisor reports them.</small>
      </div>
    );
  }

  return (
    <>
      <div className="fwtop">
        <div className="tile sstat t-ok">
          <span className="sg">
            <Icon name="check" size={20} />
          </span>
          <b>{formatCompactCount(allowedHits)}</b>
          <span>Allowed</span>
        </div>
        <div className="tile sstat">
          <span className="sg">
            <Icon name="ban" size={20} />
          </span>
          <b>{formatCompactCount(blockedHits)}</b>
          <span>Blocked</span>
        </div>
        <div className="tile sstat t-warn">
          <span className="sg">
            <Icon name="alert" size={20} />
          </span>
          <b>{flaggedCount}</b>
          <span>Not yours</span>
        </div>
        <div className="tile sstat">
          <span className="sg">
            <Icon name="shield" size={20} />
          </span>
          <b>{rules.length}</b>
          <span>Rules</span>
        </div>
      </div>

      <div className="fwcols">
        {groups.map((group) => (
          <div key={group.key} className="tray fw">
            <div className="trayhead">
              <Icon name={group.icon} size={16} />
              <b>{group.label}</b>
              <span className="mini">{group.items.length}</span>
            </div>

            {group.items.map((r) => {
              const allow = r.action === 'allow';
              const from = resolveEndpoint(r.from);
              const to = resolveEndpoint(r.to);
              const hits = r.hits24h ?? 0;
              const frac = hits > 0 ? Math.max(0.05, Math.log10(hits + 1) / Math.log10(maxHits + 1)) : 0;
              const portLabel = r.port.split(',')[0]?.trim() ?? r.port;
              const isUpnp = r.flag != null || r.note?.toLowerCase().includes('upnp');
              return (
                <div key={r.id} className={`fwrow${r.flag ? ` t-${r.flag}` : ''}`} title={r.note ?? undefined}>
                  <span className={`fa ${allow ? 'allow' : 'deny'}`}>
                    <Icon name={allow ? 'check' : 'ban'} size={14} />
                  </span>
                  <span className="fp">
                    <Icon name={from.icon} size={15} />
                    <b>{from.label}</b>
                    <i>
                      <Icon name="arrRight" size={12} />
                    </i>
                    <Icon name={to.icon} size={15} />
                    <b>{to.label}</b>
                  </span>
                  <code>{portLabel}</code>
                  <span className="fhit">
                    <i style={{ width: `${Math.round(frac * 100)}%` }} />
                    <b>{formatCompactCount(hits)}</b>
                  </span>
                  <span className="fflag">
                    {isUpnp ? (
                      <span className="chip t-warn">
                        <Icon name="alert" size={11} />
                        {r.note || 'Check'}
                      </span>
                    ) : r.direction === 'out' ? (
                      <span className="chip">
                        <Icon name="arrUp" size={11} />
                        out
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
