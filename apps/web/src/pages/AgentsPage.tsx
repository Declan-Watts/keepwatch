import type { AgentRun, AgentsView, Bot } from '@keepwatch/shared';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAgents } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { StatusIcon } from '../components/Ring';
import { SecretMatrix } from '../components/SecretMatrix';
import { Sheet } from '../components/Sheet';
import { Shell } from '../components/Shell';
import { useAppContext } from '../context/AppContext';
import { formatDuration } from '../lib/format';
import { runTimeline } from '../lib/runTimeline';

const tone = (run: AgentRun) => (run.status === 'failed' ? 'crit' : run.status === 'running' ? 'sky' : 'ok');
const tools = (r: AgentRun) => (r.toolCalls == null ? '—' : `${r.toolCalls} tool${r.toolCalls === 1 ? '' : 's'}`);
const time = (ms: number) =>
  Number.isFinite(ms)
    ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : '—';
const title = (r: AgentRun) => [r.agent, r.model].filter(Boolean).join(' · ');

function ConcurrentRuns({ runs, select }: { runs: AgentRun[]; select: (run: AgentRun) => void }) {
  const { mode } = useAppContext();
  const chart = runTimeline(runs, mode === 'demo' ? undefined : Date.now());
  if (!chart) return null;
  const { rows, start, end, span } = chart;
  return (
    <section className="kw-panel kw-concurrent">
      <div className="kw-heading">
        <h2>Concurrent runs</h2>
        <span className="kw-note t-ok">{rows.filter((s) => s.run.status === 'running').length} active</span>
      </div>
      <div className="kw-session kw-session-head">
        <span>Session</span>
        <span className="kw-meta">
          {[0, 1, 2, 3].map((i) => (
            <span key={i}>{time(start + (span * i) / 3)}</span>
          ))}
        </span>
        <span>Time</span>
      </div>
      {rows.map(({ run, start, end, left, width }) => (
        <button
          type="button"
          className="kw-session"
          key={run.id}
          onClick={() => select(run)}
          title={`${time(start)} · ${run.status}`}
        >
          <span>
            <b>{run.agent}</b>
            <small className="kw-muted">{[run.project, run.model].filter(Boolean).join(' · ')}</small>
          </span>
          <span className="kw-window" role="img" data-state={run.status} aria-label={run.status}>
            <i style={{ left: `${left}%`, width: width == null ? '2px' : `${width}%` }} />
          </span>
          <span>
            <b>{formatDuration(end == null ? undefined : (end - start) / 1000)}</b>
            <small className="kw-muted">{tools(run)}</small>
          </span>
          <StatusIcon tone={tone(run)} />
        </button>
      ))}
      <div className="kw-meta kw-key">
        <span className="kw-inline">
          <i />
          Running
          <i />
          Finished
        </span>
        <span>
          {formatDuration(span / 1000)} · ends {time(end)}
        </span>
      </div>
    </section>
  );
}
function Hourly({ values }: { values: (number | null)[] }) {
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const total = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  return (
    <section className="kw-panel">
      <div className="kw-heading">
        <h2>Activity</h2>
      </div>
      <strong className="kw-reading">{values.some((n) => n != null) ? total : '—'}</strong> runs in 24 h
      <div className="kw-hours">
        {values.map((n, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: each bucket is a fixed hour on the axis
            key={i}
            title={`${values.length - i} h ago · ${n == null ? 'No sample' : `${n} runs`}`}
            data-missing={n == null}
            style={{ height: `${((n ?? 0) / max) * 100}%` }}
          />
        ))}
      </div>
      <div className="kw-meta kw-key">
        <span>24 hours ago</span>
        <span>12 hours</span>
        <span>Now</span>
      </div>
    </section>
  );
}
function Bots({ bots, runs, select }: { bots: Bot[]; runs: AgentRun[]; select: (run: AgentRun) => void }) {
  const [name, setName] = useState<string>();
  const current = bots.find((b) => b.name === name);
  const close = () => setName(undefined);
  const sessions = runs.filter((r) => r.agent === current?.name);
  return (
    <section className="kw-panel">
      <div className="kw-heading">
        <h2>Scheduled bots</h2>
      </div>
      {bots.map((b) => (
        <button type="button" className="kw-list-row" key={b.name} onClick={() => setName(b.name)}>
          <StatusIcon tone={b.last === 'ok' ? 'ok' : b.last === 'failed' ? 'crit' : 'off'} />
          <span>
            <b>{b.name}</b>
            <small>{b.every}</small>
          </span>
          <small className="kw-muted">{b.next}</small>
          <Icon name="chev" size={14} />
        </button>
      ))}
      {!bots.length && <p>No scheduled bots reported.</p>}
      <Sheet open={!!current} onClose={close} ariaLabel="Bot details" className="fit">
        {current && (
          <>
            <div className="shead">
              <h2>{current.name}</h2>
              <button type="button" className="xbtn" aria-label="Close" onClick={close}>
                <Icon name="x" />
              </button>
            </div>
            <dl className="kw-facts">
              <div>
                <dt>Schedule</dt>
                <dd>{current.every}</dd>
              </div>
              <div>
                <dt>Next</dt>
                <dd>{current.next ?? '—'}</dd>
              </div>
              <div>
                <dt>Last result</dt>
                <dd>{current.last}</dd>
              </div>
            </dl>
            <h3>Recent sessions</h3>
            {sessions.length
              ? sessions.map((r) => (
                  <button
                    className="kw-list-row"
                    type="button"
                    key={r.id}
                    onClick={() => {
                      close();
                      select(r);
                    }}
                  >
                    <StatusIcon tone={tone(r)} />
                    <span>
                      {title(r)}
                      <small>{time(Date.parse(r.startedAt))}</small>
                    </span>
                    <Icon name="chev" />
                  </button>
                ))
              : 'No recent sessions.'}
          </>
        )}
      </Sheet>
    </section>
  );
}
function Runs({ view, bots, access }: { view: AgentsView; bots: boolean; access: () => void }) {
  const [id, setId] = useState<string>();
  const close = () => setId(undefined);
  const run = view.runs.find((r) => r.id === id);
  const select = (r: AgentRun) => setId(r.id);
  const runs = bots
    ? view.runs.filter((r) => r.trigger === 'schedule' || view.bots.some((b) => b.name === r.agent))
    : view.runs;
  const failed = runs.filter((r) => r.status === 'failed').length;
  const schedules = <Bots bots={view.bots} runs={view.runs} select={select} />;
  return (
    <div className="kw-split kw-runs">
      <div className="kw-stack">
        {bots ? schedules : <ConcurrentRuns runs={runs} select={select} />}
        <section className="kw-panel">
          <div className="kw-heading">
            <h2>{bots ? 'Scheduled runs' : 'Recent sessions'}</h2>
            {!!failed && <span className="kw-note t-warn">{failed} failed</span>}
          </div>
          {!runs.length && <p>No runs reported.</p>}
          {runs.map((r) => (
            <button type="button" className="kw-list-row" key={r.id} onClick={() => select(r)}>
              <StatusIcon tone={tone(r)} />
              <span>
                <b>{title(r)}</b>
                <small>{[r.project, r.trigger, tools(r)].filter(Boolean).join(' · ')}</small>
              </span>
              <span>
                <b>{formatDuration(r.durationSeconds)}</b>
                <small>{time(Date.parse(r.startedAt))}</small>
              </span>
              <Icon name="chev" size={14} />
            </button>
          ))}
        </section>
      </div>
      <div className="kw-stack">
        <Hourly values={view.activity.values} />
        {!bots && schedules}
        <section className="kw-panel">
          <h2>Access</h2>
          <button type="button" className="kw-list-row" onClick={access}>
            <Icon name="key" />
            <span>
              <b>
                {view.secrets.length} secret {view.secrets.length === 1 ? 'name' : 'names'}
              </b>
              <small>Review access and age</small>
            </span>
            <Icon name="chev" />
          </button>
        </section>
      </div>
      <Sheet open={!!run} onClose={close} ariaLabel="Session details" className="fit">
        {run && (
          <>
            <div className="shead">
              <h2>{run.agent}</h2>
              <button type="button" className="xbtn" aria-label="Close" onClick={close}>
                <Icon name="x" />
              </button>
            </div>
            <div className={`kw-note t-${tone(run)}`}>
              <Icon name="bot" />
              {run.status}
            </div>
            <dl className="kw-facts">
              {Object.entries({
                Model: run.model,
                Project: run.project,
                Trigger: run.trigger,
                Started: Number.isFinite(Date.parse(run.startedAt))
                  ? new Date(run.startedAt).toLocaleString()
                  : run.startedAt,
                Duration: formatDuration(run.durationSeconds),
                'Tool calls': run.toolCalls,
              }).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v ?? '—'}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </Sheet>
    </div>
  );
}
export function AgentsPage() {
  const { data, isLoading } = useAgents();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const change = (v: string) => setParams(v === 'runs' ? {} : { tab: v }, { replace: true });
  const empty =
    data &&
    (data.enabled === false ||
      (data.enabled === undefined &&
        !data.bots.length &&
        !data.runs.length &&
        !data.secrets.length &&
        !data.activity.values.some(Boolean)));
  const views = [
    ['runs', 'Runs'],
    ['bots', 'Bots'],
    ['secrets', 'Secrets'],
  ] as const;
  const active = views.find(([id]) => id === tab)?.[0] ?? 'runs';
  const tabs = (
    <nav className="seg" aria-label="Agents tabs">
      {views.map(([id, label]) => (
        <button
          key={id}
          type="button"
          className={id === active ? 'on' : ''}
          aria-current={id === active ? 'page' : undefined}
          onClick={() => change(id)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
  return (
    <Shell title="Agents" tabs={tabs}>
      {!data ? (
        <PageState loading={isLoading} label="agents" />
      ) : empty ? (
        <div className="tile empty">
          <Hoot mood="sleepy" size={80} />
          <b>Agents collector is off</b>
          <small>Enable collectors.agents.enabled in the lab configuration to collect activity.</small>
        </div>
      ) : active === 'secrets' ? (
        <SecretMatrix secrets={data.secrets} />
      ) : (
        <Runs view={data} bots={active === 'bots'} access={() => change('secrets')} />
      )}
    </Shell>
  );
}
