import type { HostSummary } from '@keepwatch/shared';
import { useNavigate } from 'react-router-dom';
import { useHosts } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { MiniRing, type RingTone, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import { formatUsageParts, hostDisplayName, hostGlyph, hostKindLabel, pct, statusToTone } from '../lib/format';

function hostRingMetric(h: HostSummary): { frac: number; num: number; label: string; tone: RingTone } | null {
  if (h.status === 'down') return { frac: 0, num: 0, label: 'cpu', tone: 'crit' };
  if (h.disk && pct(h.disk.used, h.disk.total) >= 85) {
    const p = pct(h.disk.used, h.disk.total);
    return { frac: p / 100, num: p, label: 'disk', tone: p >= 95 ? 'crit' : 'warn' };
  }
  if (h.kind === 'nas' && h.disk) {
    const p = pct(h.disk.used, h.disk.total);
    return { frac: p / 100, num: p, label: 'vol', tone: 'sky' };
  }
  if (h.cpuPct != null) {
    const c = Math.round(h.cpuPct);
    return { frac: c / 100, num: c, label: 'cpu', tone: 'sky' };
  }
  return null;
}

export function HostsPage() {
  const navigate = useNavigate();
  const { data: hosts = [], isLoading } = useHosts();

  if (isLoading) {
    return (
      <Shell title="Hosts">
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading hosts…</b>
        </div>
      </Shell>
    );
  }

  const total = hosts.length;
  const up = hosts.filter((h) => h.status !== 'down' && h.status !== 'unknown').length;
  const hypervisor = hosts.find((h) => h.kind === 'hypervisor');
  const guests = hypervisor
    ? hosts.filter((h) => h.parentId === hypervisor.id)
    : hosts.filter((h) => h.kind === 'vm' || h.kind === 'lxc');
  const storageHosts = hosts.filter((h) => h.kind === 'nas');
  const networkHosts = hosts.filter((h) => h.kind === 'router' || h.kind === 'device');
  const otherHosts = hosts.filter(
    (h) =>
      h.id !== hypervisor?.id &&
      !guests.some((g) => g.id === h.id) &&
      !storageHosts.some((s) => s.id === h.id) &&
      !networkHosts.some((n) => n.id === h.id),
  );

  const hvRam = hypervisor?.memory ? formatUsageParts(hypervisor.memory.used, hypervisor.memory.total) : null;

  const renderTile = (h: HostSummary) => {
    const m = hostRingMetric(h);
    const tone = h.status === 'down' ? 'down' : statusToTone(h.status);
    const badgeTone = tone === 'down' ? 'crit' : tone;
    return (
      <button key={h.id} type="button" className={`stile t-${tone} hover`} onClick={() => navigate(`/hosts/${h.id}`)}>
        <span className="stop">
          <span className="hg">
            <Icon name={hostGlyph(h)} size={21} />
            {tone === 'down' && (
              <i className="hx">
                <Icon name="x" size={11} />
              </i>
            )}
          </span>
          {m ? (
            <span className="sm">
              <MiniRing frac={m.frac} tone={m.tone} label={m.num} size={50} />
              <small>{m.label}</small>
            </span>
          ) : (
            <span className={`sm big t-${h.kind === 'device' ? 'ok' : badgeTone}`}>
              <Icon name={h.kind === 'device' ? 'shield' : 'check'} size={20} />
            </span>
          )}
        </span>
        <span className="sname">
          <b>{hostDisplayName(h)}</b>
          <StatusIcon tone={badgeTone} size={10} />
        </span>
        <span className="skind">
          {hostKindLabel(h.kind)}
          {h.vmid != null ? ` ${h.vmid}` : ''}
        </span>
      </button>
    );
  };

  const computeGroup = hypervisor ? [hypervisor, ...guests] : guests;

  return (
    <Shell title="Hosts">
      {/* Top strip */}
      <div className="hstrip">
        <div className="tile hstat">
          <MiniRing frac={total ? up / total : 0} tone={up < total ? 'crit' : 'ok'} size={46} />
          <div>
            <b>
              {up}
              <small>/{total}</small>
            </b>
            <span>Up</span>
          </div>
        </div>

        <div className="tile hstat">
          <span className="hsg">
            <Icon name="cube" size={20} />
          </span>
          <div>
            <b>{guests.length}</b>
            <span>Guests</span>
          </div>
        </div>

        <div className="tile hstat">
          <MiniRing frac={(hypervisor?.cpuPct ?? 0) / 100} tone="sky" size={46} />
          <div>
            <b>
              {hypervisor?.cpuPct != null ? Math.round(hypervisor.cpuPct) : '—'}
              <small>%</small>
            </b>
            <span>{hypervisor ? `${hostDisplayName(hypervisor)} cpu` : 'CPU'}</span>
          </div>
        </div>

        <div className="tile hstat">
          <MiniRing
            frac={hypervisor?.memory ? hypervisor.memory.used / hypervisor.memory.total : 0}
            tone="sky"
            size={46}
          />
          <div>
            <b>
              {hvRam ? hvRam.used : '—'}
              {hvRam && (
                <small>
                  /{hvRam.total} {hvRam.unit}
                </small>
              )}
            </b>
            <span>{hypervisor ? `${hostDisplayName(hypervisor)} ram` : 'RAM'}</span>
          </div>
        </div>
      </div>

      {/* Compute room */}
      {computeGroup.length > 0 && (
        <div className="tray">
          <div className="trayhead">
            <Icon name="server" size={16} />
            <b>{hypervisor ? hostDisplayName(hypervisor) : 'compute'}</b>
            <span className="mini">{computeGroup.length}</span>
          </div>
          <div className="sgrid c4">{computeGroup.map(renderTile)}</div>
        </div>
      )}

      {/* Storage + Network row */}
      {(storageHosts.length > 0 || networkHosts.length > 0) && (
        <div className="tray-row">
          {storageHosts.length > 0 && (
            <div className="tray">
              <div className="trayhead">
                <Icon name="nas" size={16} />
                <b>storage</b>
              </div>
              <div className={`sgrid ${storageHosts.length === 1 ? 'c1' : 'c2'}`}>{storageHosts.map(renderTile)}</div>
            </div>
          )}
          {networkHosts.length > 0 && (
            <div className="tray">
              <div className="trayhead">
                <Icon name="router" size={16} />
                <b>network</b>
              </div>
              <div className={`sgrid ${networkHosts.length === 1 ? 'c1' : 'c2'}`}>{networkHosts.map(renderTile)}</div>
            </div>
          )}
        </div>
      )}

      {otherHosts.length > 0 && (
        <div className="tray" style={{ marginTop: 20 }}>
          <div className="trayhead">
            <Icon name="server" size={16} />
            <b>other</b>
            <span className="mini">{otherHosts.length}</span>
          </div>
          <div className="sgrid c4">{otherHosts.map(renderTile)}</div>
        </div>
      )}
    </Shell>
  );
}
