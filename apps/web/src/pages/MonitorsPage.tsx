import type { Monitor } from '@keepwatch/shared';
import { useNavigate } from 'react-router-dom';
import { useFindings, useHosts, useMonitors } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { Bars90, type RingTone, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import { Trend } from '../components/Trend';
import { driftShortLabel, hostGlyph, type IconName, statusToTone } from '../lib/format';

const KIND_ICON: Record<Monitor['kind'], IconName> = {
  http: 'globe',
  tcp: 'port',
  ping: 'radar',
};

export function MonitorsPage() {
  const navigate = useNavigate();
  const { data, isLoading } = useMonitors();
  const { data: hosts = [] } = useHosts();
  const { data: findings = [] } = useFindings();

  const monitors = data?.monitors ?? [];
  const drifts = data?.drifts ?? [];
  const hasCrit = findings.some((f) => f.severity === 'crit');
  const hostMap = new Map(hosts.map((h) => [h.id, h]));

  return (
    <Shell title="Monitors">
      {isLoading ? (
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading monitors…</b>
        </div>
      ) : (
        <div className="mongrid">
          <div className="mons">
            {monitors.map((m) => {
              const tone = statusToTone(m.status);
              const isDown = (m.status === 'crit' || m.status === 'down') && m.responseMs == null;
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`tile mon t-${tone} hover`}
                  title={m.target}
                  onClick={() => {
                    if (m.hostId) {
                      const targetId = m.hostId === 'gateway' ? 'router' : m.hostId;
                      navigate(`/hosts/${targetId}?tab=metrics`);
                    }
                  }}
                >
                  <span className="monh">
                    <StatusIcon tone={tone} size={11} />
                    <b>{m.name}</b>
                    <span className="mk">
                      <Icon name={KIND_ICON[m.kind]} size={13} />
                    </span>
                  </span>
                  <span className="monn">
                    <b>
                      {m.uptime30d != null ? m.uptime30d : '—'}
                      <small>%</small>
                    </b>
                    <span className={`ms${isDown ? ' t-crit' : ''}`}>
                      {isDown ? (
                        <>
                          <Icon name="x" size={12} />
                          down
                        </>
                      ) : m.responseMs != null ? (
                        <>
                          {m.responseMs}
                          <small> ms</small>
                        </>
                      ) : (
                        '—'
                      )}
                    </span>
                  </span>
                  <Bars90 days={m.days} />
                </button>
              );
            })}
          </div>

          <section className="col side">
            <h3 className="sec">
              <Hoot mood={hasCrit ? 'alert' : 'concerned'} size={24} />
              Drifting
            </h3>
            <div className="drifts1">
              {drifts.length === 0 ? (
                <div className="allgood">
                  <StatusIcon tone="ok" size={12} />
                  <b>No active drifts</b>
                </div>
              ) : (
                drifts.map((d) => {
                  const better = d.direction === 'better';
                  const dtone: RingTone = better ? 'ok' : hasCrit && d.id.includes('disk2') ? 'crit' : 'warn';
                  const host = hostMap.get(d.hostId);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className="tile drift wide hover"
                      onClick={() => navigate(`/hosts/${d.hostId}?tab=metrics`)}
                    >
                      <span className="dl">
                        <Icon name={better ? 'down' : 'up'} size={15} className={`t-${dtone}`} />
                        {driftShortLabel(d)}
                        <span className="dico">
                          {d.etaDays != null && <span className="chip t-warn">~{d.etaDays} d</span>}
                          <Icon name={hostGlyph(host)} size={13} />
                        </span>
                      </span>
                      <span className="dv">
                        <b>{d.now}</b>
                        <small>{d.unit || ' bad'}</small>
                      </span>
                      <Trend
                        values={d.series.values}
                        width={290}
                        height={62}
                        tone={dtone}
                        base={d.series.values[0] ?? null}
                      />
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
    </Shell>
  );
}
