import type { BackupItem, HostDetail, ServiceSummary } from '@keepwatch/shared';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useActions, useFindings, useHostDetail, useHosts, useLogs, useMonitors, useNetwork } from '../api/queries';
import { ActionsBoard } from '../components/actions/ActionsBoard';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { LogList } from '../components/logs/LogList';
import { NetworkMap } from '../components/network/NetworkMap';
import { Ring, type RingTone, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import { Trend } from '../components/Trend';
import {
  driftShortLabel,
  formatBytes,
  formatDuration,
  formatUsageParts,
  hostDisplayName,
  hostGlyph,
  hostKindLabel,
  type IconName,
  pct,
  statusToTone,
} from '../lib/format';
import { nodeDisplayName, nodeGlyph } from '../lib/network';
import { runbooksForHost } from '../lib/runFlow';

type HostTab = 'overview' | 'actions' | 'containers' | 'metrics' | 'logs' | 'backups' | 'connections';

function BigMetricRing({
  frac,
  tone,
  num,
  unit,
  icon,
  label,
}: {
  frac: number;
  tone: RingTone;
  num: string | number;
  unit: string;
  icon: IconName;
  label: string;
}) {
  return (
    <div className="hring">
      <div className="rwell">
        <Ring size={150} stroke={13} frac={frac} tone={tone} />
        <div className="rnum">
          <b>{num}</b>
          <small>{unit}</small>
        </div>
      </div>
      <span className="rlab">
        <Icon name={icon} size={15} />
        {label}
      </span>
    </div>
  );
}

function ContainerCard({ svc }: { svc: ServiceSummary }) {
  const tone = svc.state === 'running' ? (svc.restarts && svc.restarts > 0 ? 'warn' : 'ok') : 'off';
  return (
    <div className={`ctile t-${tone}`}>
      <span className="hg">
        <Icon name="cube" size={18} />
      </span>
      <b>{svc.name}</b>
      <span className="pchips">
        {svc.ports.map((p) => (
          <code key={`${p.port}-${p.protocol}`} className={p.public ? 'pub t-ok' : undefined}>
            {p.public && <Icon name="globe" size={11} />}
            {p.port}
          </code>
        ))}
      </span>
      <span className="cmeta">
        {svc.state === 'running' ? (
          <>
            {svc.cpuPct != null && (
              <span>
                <Icon name="server" size={12} />
                {svc.cpuPct}%
              </span>
            )}
            {svc.memoryBytes != null && (
              <span>
                <Icon name="cube" size={12} />
                {formatBytes(svc.memoryBytes)}
              </span>
            )}
            {svc.restarts != null && svc.restarts > 0 && (
              <span>
                <Icon name="refresh" size={12} />
                {svc.restarts} restarts
              </span>
            )}
          </>
        ) : (
          <span>
            <Icon name="pause" size={12} />
            {svc.state}
          </span>
        )}
      </span>
    </div>
  );
}

function HostBackupCard({ item }: { item: BackupItem }) {
  const local = item.localCopies.length > 0;
  const tone = item.status === 'ok' ? 'ok' : item.status === 'unknown' ? 'off' : 'warn';
  return (
    <div className={`btile t-${tone}`}>
      <div className="btop">
        <span className="hg">
          <Icon name={item.group === 'NAS shares' ? 'folder' : 'cube'} size={19} />
        </span>
        <span className="hn">
          <b>{item.name === 'homeassistant' ? 'home' : item.name}</b>
          <small>{formatBytes(item.sizeBytes)}</small>
        </span>
        <span className="sw-wrap" title="Cloud backup isn't set up yet">
          <button
            type="button"
            className={`sw${item.cloud ? ' on' : ''}`}
            role="switch"
            aria-checked={item.cloud}
            aria-label={`Cloud backup for ${item.name} (not set up)`}
            disabled
          >
            <i />
          </button>
          <span className="sw-hint">Not set up</span>
        </span>
      </div>
      <div className="bbot">
        <span className={`pip${local ? ' on' : ''}`} title="Local copy">
          <Icon name="disk" size={15} />
          <i />
        </span>
        <span className={`pip${item.cloud ? ' on' : ''}`} title="Cloud copy">
          <Icon name="cloud" size={15} />
          <i />
        </span>
        <span className="nights" title="Last 14 nights">
          {[...item.nights].map((n, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 14 sequential night slots
            <i key={idx} className={n === '1' ? 'y' : ''} />
          ))}
        </span>
      </div>
    </div>
  );
}

export function HostDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const activeTab: HostTab =
    tabParam === 'actions' ||
    tabParam === 'containers' ||
    tabParam === 'metrics' ||
    tabParam === 'logs' ||
    tabParam === 'backups' ||
    tabParam === 'connections'
      ? tabParam
      : 'overview';

  const { data: host, isLoading, isError } = useHostDetail(id);
  const { data: allHosts = [] } = useHosts();
  const { data: actionsView } = useActions();
  const { data: allFindings = [] } = useFindings();
  const { data: monitorsData } = useMonitors();
  const { data: networkRes } = useNetwork();
  const { data: logsRes } = useLogs({ host: id, limit: 200 }, { enabled: Boolean(id) });

  const networkData = networkRes?.status === 'ready' ? networkRes.data : null;
  const { data: pveDetail } = useHostDetail(networkData?.nodes.find((n) => n.kind === 'hypervisor')?.hostId);
  const { data: nasDetail } = useHostDetail(networkData?.nodes.find((n) => n.kind === 'nas')?.hostId);
  const hostLogs = logsRes?.status === 'ready' ? logsRes.data : null;

  const setTab = (next: HostTab) => {
    setSearchParams(next === 'overview' ? {} : { tab: next }, { replace: true });
  };

  if (isLoading) {
    return (
      <Shell title="Host">
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading host…</b>
        </div>
      </Shell>
    );
  }

  if (isError || !host) {
    return (
      <Shell title="Host">
        <div className="tile empty">
          <Hoot mood="curious" size={64} />
          <b>Host not found</b>
          <button type="button" className="btn soft sm" onClick={() => navigate('/hosts')}>
            <Icon name="chevL" size={16} />
            All hosts
          </button>
        </div>
      </Shell>
    );
  }

  const tone = host.status === 'down' ? 'down' : statusToTone(host.status);
  const isDown = host.status === 'down';
  const hostServices = host.services ?? [];
  const hostBackups = host.backups ?? [];
  const hostFindings = allFindings.filter((f) => f.hostId === host.id);
  const childHosts = allHosts.filter((h) => h.parentId === host.id);
  const hostDrift = monitorsData?.drifts.find((d) => d.hostId === host.id && !(isDown && d.hostId === host.id));

  const titleNode = (
    <>
      <button type="button" className="backb" onClick={() => navigate('/hosts')} aria-label="All hosts">
        <Icon name="chevL" size={18} />
      </button>
      <span className={`sg sm t-${tone}`}>
        <Icon name={hostGlyph(host)} size={19} />
      </span>
      <h1>{hostDisplayName(host)}</h1>
      <span className="chip">
        {hostKindLabel(host.kind)}
        {host.vmid != null ? ` ${host.vmid}` : ''}
      </span>
    </>
  );

  const hostRunbookCount = actionsView && id ? runbooksForHost(actionsView.runbooks, id).length : 0;

  const tabsNode = (
    <nav className="seg" aria-label="Host tabs">
      <button type="button" className={activeTab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>
        Overview
      </button>
      <button type="button" className={activeTab === 'actions' ? 'on' : ''} onClick={() => setTab('actions')}>
        Actions
        {hostRunbookCount > 0 && <i className="segn">{hostRunbookCount}</i>}
      </button>
      <button type="button" className={activeTab === 'containers' ? 'on' : ''} onClick={() => setTab('containers')}>
        Containers
        {hostServices.length > 0 && <i className="segn">{hostServices.length}</i>}
      </button>
      <button type="button" className={activeTab === 'metrics' ? 'on' : ''} onClick={() => setTab('metrics')}>
        Metrics
      </button>
      <button type="button" className={activeTab === 'logs' ? 'on' : ''} onClick={() => setTab('logs')}>
        Logs
        {hostLogs && hostLogs.lines.length > 0 && <i className="segn">{hostLogs.lines.length}</i>}
      </button>
      <button type="button" className={activeTab === 'backups' ? 'on' : ''} onClick={() => setTab('backups')}>
        Backups
        {hostBackups.length > 0 && <i className="segn">{hostBackups.length}</i>}
      </button>
      <button type="button" className={activeTab === 'connections' ? 'on' : ''} onClick={() => setTab('connections')}>
        Connections
      </button>
    </nav>
  );

  const renderOverviewTab = (h: HostDetail) => {
    const ram = h.memory ? formatUsageParts(isDown ? 0 : h.memory.used, h.memory.total) : null;
    const primaryVol = h.volumes?.[0];
    const primaryPool = h.pools?.[1] ?? h.pools?.[0];

    let thirdRing: {
      frac: number;
      tone: RingTone;
      num: string | number;
      unit: string;
      icon: IconName;
      label: string;
    } | null = null;
    if (primaryVol) {
      const volParts = formatUsageParts(primaryVol.usage.used, primaryVol.usage.total);
      thirdRing = {
        frac: primaryVol.usage.used / primaryVol.usage.total,
        tone: 'sky',
        num: volParts.used,
        unit: ` ${volParts.unit}`,
        icon: 'nas',
        label: 'volume',
      };
    } else if (primaryPool) {
      const p = pct(primaryPool.usage.used, primaryPool.usage.total);
      thirdRing = {
        frac: p / 100,
        tone: p > 85 ? 'warn' : 'sky',
        num: p,
        unit: '%',
        icon: 'db',
        label: primaryPool.name,
      };
    } else if (h.disk) {
      const p = pct(h.disk.used, h.disk.total);
      thirdRing = {
        frac: p / 100,
        tone: p > 85 ? 'warn' : 'sky',
        num: p,
        unit: '%',
        icon: 'disk',
        label: 'disk',
      };
    }

    const facts: [IconName, string][] = [];
    if (h.ip) facts.push(['globe', h.ip]);
    if (h.os || h.model) facts.push(['file', h.os ?? h.model ?? '']);
    if (h.uptimeSeconds != null) facts.push(['clock', formatDuration(h.uptimeSeconds)]);

    const trendSeries = hostDrift ? hostDrift.series.values : h.history?.cpu?.values;
    const trendTone: RingTone = hostDrift
      ? hostDrift.direction === 'better'
        ? 'ok'
        : h.status === 'crit'
          ? 'crit'
          : 'warn'
      : 'sky';
    const lastTrendVal = trendSeries ? [...trendSeries].reverse().find((v): v is number => v !== null) : undefined;

    return (
      <div className="hgrid">
        {/* Rings or simple online state */}
        {ram ? (
          <div className="tile hrings">
            <BigMetricRing
              frac={(h.cpuPct ?? 0) / 100}
              tone={isDown ? 'crit' : 'sky'}
              num={h.cpuPct != null ? Math.round(h.cpuPct) : 0}
              unit="%"
              icon="server"
              label="CPU"
            />
            <BigMetricRing
              frac={isDown || !h.memory ? 0 : h.memory.used / h.memory.total}
              tone="sky"
              num={ram.used}
              unit={`/${ram.total}`}
              icon="cube"
              label={`RAM ${ram.unit}`}
            />
            {thirdRing && (
              <BigMetricRing
                frac={thirdRing.frac}
                tone={thirdRing.tone}
                num={thirdRing.num}
                unit={thirdRing.unit}
                icon={thirdRing.icon}
                label={thirdRing.label}
              />
            )}
          </div>
        ) : (
          <div className="tile hrings one">
            <div className={`bigstate t-${isDown ? 'crit' : 'ok'}`}>
              <Icon name={h.kind === 'device' ? 'shield' : isDown ? 'x' : 'check'} size={30} />
              <b>{isDown ? 'Offline' : 'Online'}</b>
              {h.uptimeSeconds != null && <small>{formatDuration(h.uptimeSeconds)} up</small>}
            </div>
          </div>
        )}

        {/* Right contextual card: NAS bays + RAID badge, hypervisor guests, or 24h CPU */}
        {h.disks && h.disks.length > 0 ? (
          <div className="tile hside">
            <div className="bays">
              {h.disks.map((d) =>
                d.empty ? (
                  <div key={d.id} className="bay empty">
                    <i className="bpill">
                      <Icon name="plus" size={16} />
                    </i>
                    <b>{d.slot?.replace(/^Bay\s*/i, '') ?? d.id}</b>
                    <small>empty</small>
                  </div>
                ) : (
                  <div key={d.id} className={`bay t-${statusToTone(d.status)}`}>
                    <i className="bpill">
                      <i className="led" />
                      {d.badSectors != null && d.badSectors > 0 && <em>{d.badSectors}</em>}
                    </i>
                    <b>{d.slot?.replace(/^Bay\s*/i, '') ?? d.id}</b>
                    <small>{formatBytes(d.sizeBytes, 0)}</small>
                  </div>
                ),
              )}
            </div>
            {primaryVol && (
              <button
                type="button"
                className={`raidbadge t-${!primaryVol.redundancy ? (h.status === 'crit' ? 'crit' : 'warn') : 'ok'}`}
                onClick={() => navigate('/backups')}
              >
                <Icon name={!primaryVol.redundancy ? 'alert' : 'check'} size={18} />
                <div>
                  <b>{primaryVol.layout || primaryVol.name}</b>
                  <small>{primaryVol.redundancy ? 'Redundant' : 'No redundancy'}</small>
                </div>
                <Icon name="chev" size={16} className="chev" />
              </button>
            )}
          </div>
        ) : childHosts.length > 0 ? (
          <div className="tile hside">
            <span className="sl">
              <Icon name="cube" size={14} />
              Guests
            </span>
            <div className="gmini">
              {childHosts.map((child) => {
                const ct = child.status === 'down' ? 'crit' : statusToTone(child.status);
                return (
                  <button
                    key={child.id}
                    type="button"
                    className={`gm t-${ct} hover`}
                    onClick={() => navigate(`/hosts/${child.id}`)}
                  >
                    <span className="hg">
                      <Icon name={hostGlyph(child)} size={16} />
                    </span>
                    <b>{hostDisplayName(child)}</b>
                    <StatusIcon tone={ct} size={9} />
                  </button>
                );
              })}
            </div>
          </div>
        ) : h.cpu24h && h.cpu24h.values.length > 1 ? (
          <div className="tile hside">
            <span className="sl">
              <Icon name="clock" size={14} />
              24 h cpu
            </span>
            <Trend values={h.cpu24h.values} width={470} height={170} tone={isDown ? 'crit' : 'sky'} min={0} />
            <div className="ticks">
              <span>24 h ago</span>
              <span>now</span>
            </div>
          </div>
        ) : (
          <div className="tile hside" style={{ justifyContent: 'center', alignItems: 'center' }}>
            <Icon name={hostGlyph(h)} size={32} className="t-sky" />
            <span className="sl">{hostKindLabel(h.kind)}</span>
          </div>
        )}

        {/* Pending hypervisor changes */}
        {h.pending && h.pending.length > 0 && (
          <div className="tile pending-card">
            <span className="sl">
              <Icon name="refresh" size={15} />
              Pending changes ({h.pending.length})
            </span>
            {h.pending.map((p) => (
              <span key={`${p.key}-${p.label}`} className="chip t-warn">
                {p.label}
              </span>
            ))}
          </div>
        )}

        {/* Facts */}
        <div className="tile hfacts">
          {facts.map(([ic, val]) => (
            <span key={`${ic}-${val}`} className="fact">
              <Icon name={ic} size={15} />
              {val}
            </span>
          ))}
        </div>

        {/* Host findings */}
        <div className="hneeds">
          {hostFindings.length > 0 ? (
            hostFindings.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`need t-${f.severity === 'crit' ? 'crit' : 'warn'} hover`}
                onClick={() => {
                  if (f.link?.page === 'backups') navigate('/backups');
                  else if (f.link?.page === 'monitors') navigate('/monitors');
                  else navigate('/');
                }}
              >
                <span className="ng">
                  <Icon name="alert" size={18} />
                </span>
                <b>{f.title}</b>
                <Icon name="chev" size={16} />
              </button>
            ))
          ) : (
            <div className="allgood">
              <StatusIcon tone="ok" size={12} />
              <b>Nothing needs you</b>
            </div>
          )}
        </div>

        {/* 30-day trend */}
        {trendSeries && trendSeries.length > 1 && (
          <div className="tile htrend">
            <div className="mhead">
              <span className="sl">
                <Icon
                  name={hostDrift ? (hostDrift.direction === 'better' ? 'down' : 'up') : 'server'}
                  size={14}
                  className={hostDrift ? `t-${trendTone}` : ''}
                />
                {hostDrift ? driftShortLabel(hostDrift) : 'CPU · 30 d'}
              </span>
              <b>
                {hostDrift ? hostDrift.now : Math.round(lastTrendVal ?? 0)}
                <small>{hostDrift ? hostDrift.unit || ' bad' : '%'}</small>
              </b>
            </div>
            <Trend
              values={trendSeries}
              width={1080}
              height={120}
              tone={trendTone}
              base={trendSeries[0] ?? null}
              min={hostDrift ? null : 0}
            />
          </div>
        )}
      </div>
    );
  };

  const renderContainersTab = () => {
    if (hostServices.length === 0) {
      return (
        <div className="tile empty">
          <Icon name="cube" size={30} />
          <b>No containers here</b>
        </div>
      );
    }
    return (
      <div className="cgrid">
        {hostServices.map((svc) => (
          <ContainerCard key={svc.id} svc={svc} />
        ))}
      </div>
    );
  };

  const renderMetricsTab = () => {
    const hist = host.history;
    if (!hist || (!hist.cpu && !hist.memoryPct && !hist.diskPct)) {
      return (
        <div className="tile empty">
          <Icon name="pulse" size={30} />
          <b>No history for this host</b>
        </div>
      );
    }

    const chartCard = (
      key: string,
      icon: IconName,
      label: string,
      values: (number | null)[] | undefined,
      chartTone: RingTone,
      width: number,
      height: number,
    ) => {
      if (!values || values.length < 2) return null;
      const latest = [...values].reverse().find((v): v is number => v !== null) ?? 0;
      return (
        <div key={key} className="tile mchart">
          <div className="mhead">
            <span className="sl">
              <Icon name={icon} size={14} />
              {label}
            </span>
            <b>
              {Math.round(latest)}
              <small>%</small>
            </b>
          </div>
          <Trend
            values={values}
            width={width}
            height={height}
            tone={chartTone}
            min={0}
            max={100}
            base={values[0] ?? null}
          />
          <div className="ticks">
            <span>30 d</span>
            <span>today</span>
          </div>
        </div>
      );
    };

    const diskLatest = hist.diskPct?.values
      ? ([...hist.diskPct.values].reverse().find((v): v is number => v !== null) ?? 0)
      : 0;

    return (
      <div className="mgrid">
        {chartCard('cpu', 'server', 'CPU', hist.cpu?.values, isDown ? 'crit' : 'sky', 1080, 160)}
        {chartCard('ram', 'cube', 'RAM', hist.memoryPct?.values, 'sky', 520, 145)}
        {chartCard(
          'disk',
          'disk',
          host.kind === 'nas' ? 'Volume' : 'Disk',
          hist.diskPct?.values,
          diskLatest >= 85 ? 'warn' : 'sky',
          520,
          145,
        )}
      </div>
    );
  };

  const renderBackupsTab = () => {
    if (hostBackups.length === 0 && (!host.snapshots || host.snapshots.length === 0)) {
      return (
        <div className="tile empty">
          <Icon name="cloud" size={30} />
          <b>No backups for this host</b>
        </div>
      );
    }
    return (
      <>
        {hostBackups.length > 0 && (
          <div className="bgrid c4">
            {hostBackups.map((item) => (
              <HostBackupCard key={item.id} item={item} />
            ))}
          </div>
        )}
        {host.snapshots && host.snapshots.length > 0 && (
          <div className="tile jrows">
            {host.snapshots.map((snap) => (
              <div key={`${snap.name}-${snap.time}`} className="jrow">
                <StatusIcon tone="ok" size={11} />
                <small className="jt">{snap.time}</small>
                <span className="jw">
                  <Icon name="clock" size={14} />
                  <b>{snap.name}</b>
                  {snap.description && <span>{snap.description}</span>}
                </span>
                <span />
              </div>
            ))}
          </div>
        )}
      </>
    );
  };

  const renderLogsTab = () => {
    if (!hostLogs) {
      return (
        <div className="tile empty">
          <Hoot mood="sleepy" size={64} tone="light" />
          <b>Collecting logs</b>
        </div>
      );
    }
    if (hostLogs.lines.length === 0) {
      return (
        <div className="tile empty">
          <Icon name="logs" size={30} />
          <b>No logs from this host</b>
        </div>
      );
    }
    return <LogList lines={hostLogs.lines} hideHostChip />;
  };

  const renderConnectionsTab = (h: HostDetail) => {
    if (!networkData) {
      return (
        <div className="tile empty">
          <Hoot mood="sleepy" size={64} tone="light" />
          <b>Collecting connections</b>
        </div>
      );
    }
    const nodeMap = new Map(networkData.nodes.map((n) => [n.id, n]));
    const isRouter = h.kind === 'router' || h.id === 'router';

    const linkRows = isRouter
      ? networkData.forwards.map((f) => {
          const targetNode = f.targetHostId ? nodeMap.get(f.targetHostId) : undefined;
          const t = statusToTone(f.risk);
          return (
            <button
              key={f.id}
              type="button"
              className={`crow t-${t} hover`}
              onClick={() => navigate(`/network?tab=exposure&forward=${f.id}`)}
            >
              <span className="cdir in">
                <Icon name="arrDown" size={14} />
              </span>
              <span className="peer">
                <Icon name={targetNode ? nodeGlyph(targetNode) : 'server'} size={15} />
                {targetNode ? nodeDisplayName(targetNode) : (f.targetHostId ?? f.targetIp ?? '')}
              </span>
              <code>{f.externalPort}</code>
              <span className="cv">
                <Icon name={f.risk === 'ok' ? 'lock' : 'unlock'} size={14} />
              </span>
            </button>
          );
        })
      : networkData.edges
          .filter((e) => e.from === h.id || e.to === h.id)
          .map((e) => {
            const out = e.from === h.id;
            const peerId = out ? e.to : e.from;
            const peerNode = nodeMap.get(peerId);
            const blk = !e.allowed;
            const firstPort = e.ports.split(',')[0]?.trim() ?? e.ports;
            return (
              <div key={e.id} className={`crow${blk ? ' blk' : ''}${e.down ? ' cut' : ''}`}>
                <span className={`cdir ${out ? 'out' : 'in'}`}>
                  <Icon name={out ? 'arrUp' : 'arrDown'} size={14} />
                </span>
                <span className="peer">
                  <Icon name={peerNode ? nodeGlyph(peerNode) : 'globe'} size={15} />
                  {peerNode ? nodeDisplayName(peerNode) : peerId}
                </span>
                <code>{firstPort}</code>
                <span className="cv">
                  {blk ? (
                    <>
                      <Icon name="ban" size={14} />
                      {e.attempts24h ?? ''}
                    </>
                  ) : e.down ? (
                    <Icon name="x" size={14} />
                  ) : e.bytes24h != null ? (
                    formatBytes(e.bytes24h, 0)
                  ) : (
                    '—'
                  )}
                </span>
              </div>
            );
          });

    return (
      <div className="conn">
        <div className="cmap-wrap">
          <NetworkMap
            network={networkData}
            hosts={allHosts}
            pveDetail={pveDetail}
            nasDetail={nasDetail}
            focusNodeId={h.id}
            compact
          />
        </div>
        <div className="tile clist">
          <span className="sl">
            <Icon name="route" size={14} />
            {linkRows.length} links
          </span>
          {linkRows.length > 0 ? linkRows : <div className="allgood">No links</div>}
          <button type="button" className="btn soft sm" onClick={() => navigate('/network')}>
            <Icon name="route" size={16} />
            Open map
          </button>
        </div>
      </div>
    );
  };

  return (
    <Shell title={titleNode} tabs={tabsNode}>
      {activeTab === 'overview' && renderOverviewTab(host)}
      {activeTab === 'actions' &&
        (actionsView ? (
          <ActionsBoard view={actionsView} hostId={host.id} />
        ) : (
          <div className="tile empty">
            <Hoot mood="thinking" size={56} />
          </div>
        ))}
      {activeTab === 'containers' && renderContainersTab()}
      {activeTab === 'metrics' && renderMetricsTab()}
      {activeTab === 'logs' && renderLogsTab()}
      {activeTab === 'backups' && renderBackupsTab()}
      {activeTab === 'connections' && renderConnectionsTab(host)}
    </Shell>
  );
}
