import type { AgentRun, AgentsView, SecretMeta } from '@keepwatch/shared';
import { useSearchParams } from 'react-router-dom';
import { useAgents } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Ring, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import { formatDuration, type IconName } from '../lib/format';

const RUN_TONE: Record<AgentRun['status'], 'sky' | 'ok' | 'crit'> = { running: 'sky', done: 'ok', failed: 'crit' };
const STORE_ICON: Record<SecretMeta['store'], IconName> = {
  'env file': 'file',
  keychain: 'lock',
  file: 'folder',
  vault: 'shield',
  other: 'key',
};
const FLAG: Record<SecretMeta['flags'][number], { icon: IconName; label: string }> = {
  old: { icon: 'clock', label: 'Old' },
  unused: { icon: 'pause', label: 'Unused' },
  wide: { icon: 'eye', label: 'Wide' },
};

const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
};

function ActivityBars({ values }: { values: (number | null)[] }) {
  const W = 700;
  const H = 176;
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const bw = W / Math.max(values.length, 1);
  return (
    <svg className="abars" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {values.map((v, i) => {
        const h = Math.max(4, ((v ?? 0) / max) * (H - 6));
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: hourly buckets are positional
            key={i}
            className={i === values.length - 1 ? 'now' : ''}
            x={(i * bw + 4).toFixed(1)}
            y={(H - h).toFixed(1)}
            width={Math.max(1, bw - 8).toFixed(1)}
            height={h.toFixed(1)}
            rx={Math.min(7, (bw - 8) / 2).toFixed(1)}
          />
        );
      })}
    </svg>
  );
}

function RunTile({ run }: { run: AgentRun }) {
  const tone = RUN_TONE[run.status];
  return (
    <div className={`tile run t-${tone}`} title={`${run.trigger} · ${run.status}`}>
      <span className="rg">
        {run.status === 'running' && <Ring size={40} stroke={3.5} frac={0.3} tone="sky" />}
        <Icon name="bot" size={18} />
      </span>
      <b>{run.agent}</b>
      <span className="rmeta">
        {run.model && <span className={`chip m-${run.model.toLowerCase()}`}>{run.model}</span>}
        <small>{formatDuration(run.durationSeconds)}</small>
      </span>
      <span className="rmeta">
        <small>
          {clock(run.startedAt)}
          {run.toolCalls != null && ` · ${run.toolCalls} tools`}
        </small>
      </span>
      <span className="rmeta">
        <small>
          {run.project ?? '—'} · {run.trigger}
        </small>
      </span>
      {run.status !== 'running' && <StatusIcon tone={run.status === 'done' ? 'ok' : 'crit'} size={10} />}
    </div>
  );
}

function Activity({ view, onSecrets }: { view: AgentsView; onSecrets: () => void }) {
  const running = view.runs.filter((r) => r.status === 'running').length;
  const failed = view.runs.filter((r) => r.status === 'failed').length;
  const today = view.activity.values.reduce<number>((n, v) => n + (v ?? 0), 0);
  return (
    <div className="aggrid">
      <div className="col">
        <div className="tile achart">
          <div className="anums">
            <span>
              <b>{running}</b>
              <small>
                <i className="dotp" />
                running
              </small>
            </span>
            <span>
              <b>{today}</b>
              <small>24 h</small>
            </span>
            <span className={failed > 0 ? 't-crit' : ''}>
              <b>{failed}</b>
              <small>
                <Icon name="x" size={11} />
                failed
              </small>
            </span>
          </div>
          <ActivityBars values={view.activity.values} />
          <div className="ticks">
            <span>-24 h</span>
            <span>-18</span>
            <span>-12</span>
            <span>-6</span>
            <span>now</span>
          </div>
        </div>
        {view.runs.length === 0 ? (
          <div className="tile kwempty">
            <Hoot mood="sleepy" size={56} />
            <b>No runs yet</b>
          </div>
        ) : (
          <div className="runs">
            {view.runs.map((r) => (
              <RunTile key={r.id} run={r} />
            ))}
          </div>
        )}
      </div>
      <section className="col side">
        <h3 className="sec">
          <Icon name="clock" size={15} />
          Bots
        </h3>
        {view.bots.map((b) => (
          <div className={`tile bot t-${b.last === 'failed' ? 'crit' : b.last === 'ok' ? 'ok' : 'off'}`} key={b.name}>
            <span className="hg">
              <Icon name="bot" size={18} />
            </span>
            <span className="hn">
              <b>{b.name}</b>
              <small>
                {b.every}
                {b.next && ` · next ${b.next}`}
              </small>
            </span>
            <StatusIcon tone={b.last === 'failed' ? 'crit' : b.last === 'ok' ? 'ok' : 'off'} size={11} />
          </div>
        ))}
        <button type="button" className="tile keys hover" onClick={onSecrets}>
          <span className="sg">
            <Icon name="key" size={20} />
          </span>
          <span className="hn">
            <b>{view.secrets.length} secrets</b>
            <small>names only</small>
          </span>
          <Icon name="chev" size={16} className="chev" />
        </button>
      </section>
    </div>
  );
}

/** Secrets: names and metadata only. There is no value field in the contract and none is ever rendered. */
function Secrets({ secrets }: { secrets: SecretMeta[] }) {
  const count = (flag: SecretMeta['flags'][number]) => secrets.filter((s) => s.flags.includes(flag)).length;
  const stats: [IconName, number, string, string][] = [
    ['key', secrets.length, 'Secrets', ''],
    ['clock', count('old'), 'Old', 't-warn'],
    ['pause', count('unused'), 'Unused', 't-warn'],
    ['eye', count('wide'), 'Wide', 't-warn'],
  ];
  return (
    <>
      <div className="sectop">
        {stats.map(([icon, n, label, tone]) => (
          <div className={`tile sstat ${n > 0 ? tone : ''}`} key={label}>
            <span className="sg">
              <Icon name={icon} size={20} />
            </span>
            <b>{n}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {secrets.length === 0 ? (
        <div className="tile kwempty">
          <Hoot mood="idle" size={56} />
          <b>No secrets found</b>
          <code>collectors.agents.secret_dirs</code>
        </div>
      ) : (
        <div className="tile secrows">
          {secrets.map((s) => (
            <div
              className={`secrow${s.flags.length > 0 ? ' t-warn' : ''}`}
              key={`${s.store}:${s.scope ?? ''}:${s.name}`}
            >
              <span className="kg">
                <Icon name="key" size={15} />
              </span>
              <span className="hn">
                <b className="kn">{s.name}</b>
                {s.scope && <small>{s.scope}</small>}
              </span>
              <span className="chip">
                <Icon name={STORE_ICON[s.store]} size={12} />
                {s.store}
              </span>
              <span className="used" title={s.usedBy.join(', ') || 'nobody'}>
                {s.usedBy.slice(0, 3).map((u) => (
                  <i key={u}>
                    <Icon name="bot" size={11} />
                  </i>
                ))}
                <small>{s.usedBy.length}</small>
              </span>
              <span className={`chip${s.flags.includes('old') ? ' t-warn' : ''}`}>
                {s.ageDays != null ? `${s.ageDays} d` : '—'}
              </span>
              <small className="lu">
                <Icon name="clock" size={12} />
                {s.lastUsed ?? '—'}
              </small>
              <span className="pchips">
                {s.flags.map((f) => (
                  <span className="chip flag t-warn" key={f}>
                    <Icon name={FLAG[f].icon} size={11} />
                    {FLAG[f].label}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function CollectorOff() {
  return (
    <div className="tile kwempty">
      <Hoot mood="sleepy" size={84} />
      <b>Agents collector is off</b>
      <code>collectors.agents.enabled: true</code>
    </div>
  );
}

export function AgentsPage() {
  const { data, isLoading } = useAgents();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'secrets' ? 'secrets' : 'activity';
  // Older servers don't send `enabled`: fall back to "nothing collected".
  const empty =
    data?.enabled === false ||
    (data &&
      data.enabled === undefined &&
      data.runs.length === 0 &&
      data.bots.length === 0 &&
      data.secrets.length === 0 &&
      !data.activity.values.some(Boolean));
  const tabs = (
    <nav className="seg" aria-label="Agents tabs">
      <button type="button" className={tab === 'activity' ? 'on' : ''} onClick={() => setParams({}, { replace: true })}>
        Activity
      </button>
      <button
        type="button"
        className={tab === 'secrets' ? 'on' : ''}
        onClick={() => setParams({ tab: 'secrets' }, { replace: true })}
      >
        Secrets
        {data && data.secrets.length > 0 && <i className="segn">{data.secrets.length}</i>}
      </button>
    </nav>
  );
  return (
    <Shell title="Agents" tabs={tabs}>
      {!data ? (
        <PageState loading={isLoading} label="agents" />
      ) : empty ? (
        <CollectorOff />
      ) : tab === 'secrets' ? (
        <Secrets secrets={data.secrets} />
      ) : (
        <Activity view={data} onSecrets={() => setParams({ tab: 'secrets' }, { replace: true })} />
      )}
    </Shell>
  );
}
