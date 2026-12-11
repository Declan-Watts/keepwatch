import type { Finding, HostSummary } from '@keepwatch/shared';
import { type CSSProperties, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApprovals, useOverview } from '../api/queries';
import { ApprovalStrip } from '../components/actions/Approvals';
import { AllFindingsSheet, FindingSheet, NeedRow } from '../components/findings/FindingSheets';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { Ring, type RingTone } from '../components/Ring';
import { Shell } from '../components/Shell';
import { Trend } from '../components/Trend';
import {
  driftShortLabel,
  formatTimeAgo,
  hostDisplayName,
  hostGlyph,
  type IconName,
  pct,
  statusToTone,
  worstTone,
} from '../lib/format';

function hostTileValue(host: HostSummary): string {
  if (host.status === 'down') return 'Down';
  if (host.kind === 'nas') {
    if (host.status === 'crit') return 'Disk 2 failing';
    if (host.reason?.toLowerCase().includes('raid')) return 'RAID 0';
  }
  if (host.disk && pct(host.disk.used, host.disk.total) >= 85) {
    return `Disk ${pct(host.disk.used, host.disk.total)}%`;
  }
  if (host.reason) {
    const short = host.reason.split(/[.:]/)[0]?.trim() ?? host.reason;
    return short.length <= 20 ? short : `${short.slice(0, 19)}…`;
  }
  if (host.kind === 'router' || host.kind === 'device') return 'Online';
  if (host.cpuPct != null) return `${Math.round(host.cpuPct)}%`;
  return 'Online';
}

/** Needs you rows shown before "View all". */
const NEEDS_SHOWN = 6;

function groupIcon(groupId: string): IconName {
  if (groupId.includes('storage') || groupId.includes('nas')) return 'nas';
  if (groupId.includes('net') || groupId.includes('router')) return 'router';
  return 'server';
}

export function OverviewPage() {
  const navigate = useNavigate();
  const { data: ov, isLoading } = useOverview();
  const { data: approvals } = useApprovals();
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
  const [allOpen, setAllOpen] = useState(false);

  if (isLoading || !ov) {
    return (
      <Shell title="Overview">
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading lab state…</b>
        </div>
      </Shell>
    );
  }

  const hostMap = new Map<string, HostSummary>(ov.hostSummaries.map((h) => [h.id, h]));
  const hostName = (id: string) => hostDisplayName(hostMap.get(id), id);

  const upSegs: (RingTone | null)[] = Array.from({ length: Math.max(ov.hosts.total, 1) }, (_, i) =>
    i < ov.hosts.up ? 'ok' : 'crit',
  );
  const offSegs: (RingTone | null)[] = Array.from({ length: Math.max(ov.offsite.total, 1) }, (_, i) =>
    i < ov.offsite.covered ? 'ok' : null,
  );
  const ports = ov.ports;
  const portSegs: (RingTone | null)[] | null = ports
    ? Array.from({ length: Math.max(ports.total, 1) }, (_, i) => (i < ports.ok ? 'ok' : 'warn'))
    : null;

  const upTone: RingTone = ov.hosts.up < ov.hosts.total ? 'crit' : 'ok';
  const offTone: RingTone = ov.offsite.covered < ov.offsite.total ? 'warn' : 'ok';
  const portsTone: RingTone = ov.ports && ov.ports.ok < ov.ports.total ? 'warn' : 'ok';

  const primaryGroup = ov.groups[0];
  const secondaryGroups = ov.groups.slice(1);

  const visibleFindings = ov.findings.slice(0, NEEDS_SHOWN);
  const topFinding = ov.findings[0] ?? null;
  const hasCrit = ov.findings.some((f) => f.severity === 'crit');
  const needsTone = worstTone(ov.findings.map((f) => (f.severity === 'crit' ? 'crit' : 'warn')));
  const assistantMood = hasCrit ? 'alert' : ov.findings.length > 0 ? 'concerned' : 'idle';
  const topDrifts = ov.drifts.slice(0, 2);

  // Only host findings get the host's drift chart; a backup or network finding has nothing to do with it.
  const matchingDrift =
    selectedFinding?.hostId && selectedFinding.link?.page === 'host'
      ? ov.drifts.find((d) => d.hostId === selectedFinding.hostId)
      : undefined;

  const renderHostTile = (host: HostSummary) => {
    const tone = host.status === 'down' ? 'down' : statusToTone(host.status);
    return (
      <button
        key={host.id}
        type="button"
        className={`htile t-${tone} hover`}
        onClick={() => navigate(`/hosts/${host.id}`)}
      >
        <span className="hg">
          <Icon name={hostGlyph(host)} size={20} />
          {host.status === 'down' && (
            <i className="hx">
              <Icon name="x" size={11} />
            </i>
          )}
        </span>
        <span className="hn">
          <b>{hostDisplayName(host)}</b>
          <small>{hostTileValue(host)}</small>
        </span>
      </button>
    );
  };

  const renderPrimaryGroup = () => {
    if (!primaryGroup) return null;
    const groupHosts = primaryGroup.hostIds.map((id) => hostMap.get(id)).filter((h): h is HostSummary => Boolean(h));
    const headHost = groupHosts.find((h) => h.id === primaryGroup.id && h.kind === 'hypervisor');
    const bodyHosts = headHost ? groupHosts.filter((h) => h.id !== headHost.id) : groupHosts;

    return (
      <div className="tray">
        <button
          type="button"
          className="trayhead"
          onClick={() => navigate(headHost ? `/hosts/${headHost.id}` : '/hosts')}
        >
          <Icon name={groupIcon(primaryGroup.id)} size={16} />
          <b>{primaryGroup.name}</b>
          {headHost?.cpuPct != null && <span className="mini">{Math.round(headHost.cpuPct)}%</span>}
          <Icon name="chev" size={14} className="chev" />
        </button>
        <div className="tgrid fill">{bodyHosts.map(renderHostTile)}</div>
      </div>
    );
  };

  return (
    <Shell title="Overview">
      <ApprovalStrip approvals={approvals} />
      <div className="ov-grid">
        <section className="col">
          {/* Hero Rings */}
          <div className={`tile hero${ov.ports ? '' : ' two'}`}>
            <button type="button" className="rbtn" onClick={() => navigate('/hosts')}>
              <div className="rcell">
                <div className="rwell">
                  <Ring size={150} stroke={13} segs={upSegs} />
                  <div className="rnum">
                    <b>{ov.hosts.up}</b>
                    <small>/{ov.hosts.total}</small>
                  </div>
                </div>
                <div className="rlab">
                  <span className={`rst t-${upTone}`}>
                    <Icon name={upTone === 'ok' ? 'check' : 'x'} size={12} />
                  </span>
                  <Icon name="server" size={16} />
                  Up
                </div>
              </div>
            </button>

            <i className="vr" />

            <button type="button" className="rbtn" onClick={() => navigate('/backups')}>
              <div className="rcell">
                <div className="rwell">
                  <Ring size={150} stroke={13} segs={offSegs} />
                  <div className="rnum">
                    <b>{ov.offsite.covered}</b>
                    <small>/{ov.offsite.total}</small>
                  </div>
                </div>
                <div className="rlab">
                  <span className={`rst t-${offTone}`}>
                    <Icon name={offTone === 'ok' ? 'check' : 'alert'} size={12} />
                  </span>
                  <Icon name="cloud" size={16} />
                  Off-site
                </div>
              </div>
            </button>

            {ov.ports && portSegs && (
              <>
                <i className="vr" />
                <button type="button" className="rbtn" onClick={() => navigate('/network?tab=exposure')}>
                  <div className="rcell">
                    <div className="rwell">
                      <Ring size={150} stroke={13} segs={portSegs} />
                      <div className="rnum">
                        <b>{ov.ports.total}</b>
                      </div>
                    </div>
                    <div className="rlab">
                      <span className={`rst t-${portsTone}`}>
                        <Icon name={portsTone === 'ok' ? 'check' : 'alert'} size={12} />
                      </span>
                      <Icon name="door" size={16} />
                      Open ports
                    </div>
                  </div>
                </button>
              </>
            )}
          </div>

          {/* Primary room tray */}
          {renderPrimaryGroup()}

          {/* Secondary room trays */}
          {secondaryGroups.length > 0 && (
            <div className="tray-row ov-trays">
              {secondaryGroups.map((group) => {
                const items = group.hostIds.map((id) => hostMap.get(id)).filter((h): h is HostSummary => Boolean(h));
                return (
                  <div key={group.id} className="tray" style={{ '--n': Math.max(items.length, 1) } as CSSProperties}>
                    <button
                      type="button"
                      className="trayhead"
                      onClick={() => navigate(group.id === 'network' ? '/network' : '/hosts')}
                    >
                      <Icon name={groupIcon(group.id)} size={16} />
                      <b>{group.name}</b>
                      <Icon name="chev" size={14} className="chev" />
                    </button>
                    <div className="tgrid fill">{items.map(renderHostTile)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right column: Needs you, Drifting, Assistant Hoot tile */}
        <section className="col side">
          <h3 className="sec">
            Needs you
            {ov.findings.length > 0 && <span className={`count t-${needsTone}`}>{ov.findings.length}</span>}
          </h3>

          <div className="needs">
            {visibleFindings.length === 0 ? (
              <div className="allgood">
                <span className="rst t-ok">
                  <Icon name="check" size={12} />
                </span>
                <b>All clear</b>
              </div>
            ) : (
              visibleFindings.map((finding) => (
                <NeedRow
                  key={finding.id}
                  finding={finding}
                  hostName={hostName}
                  onOpen={() => setSelectedFinding(finding)}
                />
              ))
            )}
            {ov.findings.length > NEEDS_SHOWN && (
              <button type="button" className="needall hover" onClick={() => setAllOpen(true)}>
                View all <b>{ov.findings.length}</b>
                <Icon name="chev" size={14} />
              </button>
            )}
          </div>

          {topDrifts.length > 0 && (
            <>
              <h3 className="sec">
                Drifting
                <button type="button" className="more" onClick={() => navigate('/monitors')} aria-label="Open Monitors">
                  <Icon name="chev" size={14} />
                </button>
              </h3>
              <div className="drifts">
                {topDrifts.map((drift) => {
                  const dtone: RingTone =
                    drift.direction === 'better' ? 'ok' : hasCrit && drift.id.includes('disk2') ? 'crit' : 'warn';
                  return (
                    <button
                      key={drift.id}
                      type="button"
                      className="tile drift hover"
                      onClick={() => navigate(`/hosts/${drift.hostId}?tab=metrics`)}
                    >
                      <span className="dl">
                        <Icon name={drift.direction === 'better' ? 'down' : 'up'} size={15} className={`t-${dtone}`} />
                        {driftShortLabel(drift)}
                      </span>
                      <span className="dv">
                        <b>{drift.now}</b>
                        <small>{drift.unit || ' bad'}</small>
                      </span>
                      <Trend
                        values={drift.series.values}
                        width={168}
                        height={72}
                        tone={dtone}
                        base={drift.series.values[0] ?? null}
                      />
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* Assistant tile with Hoot 72px */}
          <button
            type="button"
            className="tile aitile hover"
            onClick={() => {
              if (topFinding) {
                setSelectedFinding(topFinding);
              } else {
                navigate('/assistant');
              }
            }}
          >
            <span className="aiface">
              <Hoot mood={assistantMood} size={72} tone="light" />
            </span>
            <span className="aitext">
              <span className="aihead">
                Assistant
                {topFinding?.since && <small>{formatTimeAgo(topFinding.since)}</small>}
                <Icon name="chev" size={16} className="chev" />
              </span>
              <span className="ailine">{topFinding ? topFinding.title : 'Everything looks calm.'}</span>
              {topFinding && topFinding.basedOn.length > 0 && (
                <span className="based">
                  <Icon name="spark" size={11} />
                  {topFinding.basedOn.join(' · ')}
                </span>
              )}
            </span>
          </button>
        </section>
      </div>

      <AllFindingsSheet
        open={allOpen}
        findings={ov.findings}
        hostName={hostName}
        onClose={() => setAllOpen(false)}
        onPick={(finding) => {
          setAllOpen(false);
          setSelectedFinding(finding);
        }}
      />
      <FindingSheet
        finding={selectedFinding}
        drift={matchingDrift}
        hostName={hostName}
        onClose={() => setSelectedFinding(null)}
      />
    </Shell>
  );
}
