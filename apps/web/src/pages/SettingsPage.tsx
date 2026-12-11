import type { CollectorStatus } from '@keepwatch/shared';
import { useMutation } from '@tanstack/react-query';
import { apiClient, redirectToLogin } from '../api/client';
import { useCollectors, useHealth, useSession } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { Ring, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import { NotifyCard } from '../components/settings/NotifyCard';
import { useAppContext } from '../context/AppContext';
import { formatInterval, formatTimeAgo, type IconName, statusToTone } from '../lib/format';

function collectorIcon(c: CollectorStatus): IconName {
  const key = `${c.id} ${c.name} ${c.kind}`.toLowerCase();
  if (key.includes('proxmox') || key.includes('pve')) return 'server';
  if (key.includes('synology') || key.includes('nas')) return 'nas';
  if (key.includes('router') || key.includes('upnp')) return 'router';
  if (key.includes('agent') || key.includes('beszel')) return 'cube';
  if (key.includes('probe')) return 'radar';
  if (key.includes('rclone') || key.includes('backup')) return 'sync';
  if (key.includes('check') || key.includes('uptime')) return 'pulse';
  if (key.includes('log')) return 'logs';
  if (key.includes('home')) return 'home';
  if (key.includes('nginx')) return 'route';
  return 'plug';
}

export function SettingsPage() {
  const { mode, demoSource, demoSet, setDemoSet, showToast } = useAppContext();
  const { data: collectors = [], isLoading } = useCollectors();
  const { data: health } = useHealth();
  const modeLabel = demoSource === 'browser' ? 'Browser demo' : mode === 'demo' ? 'Server demo' : 'Live';
  const { data: session } = useSession();
  const logout = useMutation({
    mutationFn: apiClient.logout,
    onSuccess: () => redirectToLogin(false),
    onError: () => showToast('alert', 'Could not sign out'),
  });

  const okCount = collectors.filter((c) => c.status === 'ok').length;

  return (
    <Shell title="Settings">
      {isLoading ? (
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading collectors…</b>
        </div>
      ) : (
        <div className="stgrid">
          <div className="colls">
            {collectors.map((c) => {
              const tone = statusToTone(c.status);
              const lastLabel = c.lastRunAt ? formatTimeAgo(c.lastRunAt) : formatInterval(c.intervalSeconds);
              return (
                <div key={c.id} className={`tile coll t-${tone}`}>
                  <span className="ctop">
                    <span className="hg">
                      <Icon name={collectorIcon(c)} size={19} />
                    </span>
                    <StatusIcon tone={tone} size={11} />
                  </span>
                  <div>
                    <b>{c.name}</b>
                    {c.items && <div className="coll-sub">{c.items}</div>}
                  </div>
                  {c.error && <div className="coll-err">{c.error}</div>}
                  <span className="cmeta">
                    <span className="chip">{c.kind}</span>
                    <small title={`Interval: ${formatInterval(c.intervalSeconds)}`}>
                      <Icon name="clock" size={12} />
                      {lastLabel}
                      {c.lastDurationMs != null ? ` · ${c.lastDurationMs} ms` : ''}
                    </small>
                  </span>
                </div>
              );
            })}
          </div>

          <section className="col side">
            {session?.configured && (
              <button
                className="btn soft settings-logout"
                type="button"
                disabled={logout.isPending}
                onClick={() => logout.mutate()}
              >
                {logout.isPending ? 'Signing out…' : 'Sign out'}
              </button>
            )}
            <div className="tile healthy">
              <div className="rwell">
                <Ring
                  size={150}
                  stroke={13}
                  segs={collectors.map((c) =>
                    c.status === 'ok' ? 'ok' : c.status === 'error' ? 'crit' : c.status === 'warn' ? 'warn' : null,
                  )}
                />
                <div className="rnum">
                  <b>{okCount}</b>
                  <small>/{collectors.length}</small>
                </div>
              </div>
              <span className="rlab">
                <Icon name="plug" size={15} />
                Collecting
              </span>
            </div>

            <div className={`tile srvmode m-${mode}`}>
              <span className="sg">
                <Icon name={mode === 'live' ? 'pulse' : 'spark'} size={18} />
              </span>
              <div>
                <b>{modeLabel}</b>
                <small>
                  {demoSource === 'browser' ? 'No server answering' : health ? `Server ${health.version}` : 'Checking…'}
                </small>
              </div>
              <span className="chip">{mode}</span>
            </div>

            <NotifyCard />

            {mode === 'demo' && (
              <div className="tile yaml">
                <span className="sl">
                  <Icon name="spark" size={14} />
                  {demoSource === 'server' ? 'Server dataset' : 'Demo dataset'}
                </span>
                <nav className="seg" aria-label="Demo scenario">
                  <button
                    type="button"
                    className={demoSet === 'typical' ? 'on' : ''}
                    onClick={() => setDemoSet('typical')}
                    style={{ flex: 1, justifyContent: 'center' }}
                  >
                    Typical
                  </button>
                  <button
                    type="button"
                    className={demoSet === 'incident' ? 'on' : ''}
                    onClick={() => setDemoSet('incident')}
                    style={{ flex: 1, justifyContent: 'center' }}
                  >
                    Incident
                  </button>
                </nav>
              </div>
            )}

            <div className="tile yaml">
              <span className="sl">
                <Icon name="file" size={14} />
                keepwatch.yaml
              </span>
              <pre>
                <b>mode:</b> {mode}
                {'\n'}
                <b>collectors:</b>
                {'\n  - kind: proxmox\n    token: '}
                <i>env:PROXMOX_TOKEN</i>
                {'\n  - kind: beszel\n  - kind: nginx\n  '}
                <em># config-driven, read-only</em>
              </pre>
            </div>
          </section>
        </div>
      )}
    </Shell>
  );
}
