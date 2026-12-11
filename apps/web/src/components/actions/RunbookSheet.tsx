import type { ActionPlan, ActionRun, HostSummary, Runbook, RunbookParam, ServiceSummary } from '@keepwatch/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { actionErrorText } from '../../api/actionsClient';
import { useHosts, usePlanAction, useRun, useRunControl, useRunPlan, useServices } from '../../api/queries';
import { formatBytes, formatDuration, hostDisplayName, hostGlyph } from '../../lib/format';
import {
  canRollBack,
  currentStepIndex,
  formatCountdown,
  liveLine,
  type ParamValues,
  paramDefaults,
  paramError,
  planParams,
  RISK_LABEL,
  RISK_TONE,
  RUN_STATUS,
  runBlockedReason,
  runbookIcon,
  secondsLeft,
  WHERE_ICON,
} from '../../lib/runFlow';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { ScheduleDays } from './ScheduleDays';

export interface SheetTarget {
  runbookId: Runbook['id'];
  hostId?: string;
  /** Open straight on an existing run (history, live progress). */
  runId?: string;
  /** Preset param values (over the runbook defaults). */
  params?: ParamValues;
  /** Skip the form: plan at once and open on the preview. Back closes the sheet. */
  autoPlan?: boolean;
}

interface RunbookSheetProps {
  target: SheetTarget | null;
  runbooks: Runbook[];
  enabled: boolean;
  onClose: () => void;
}

/** Ticks once a second while mounted (plan expiry countdown). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

export function RunbookSheet({ target, runbooks, enabled, onClose }: RunbookSheetProps) {
  const runbook = target ? runbooks.find((r) => r.id === target.runbookId) : undefined;
  return (
    <Sheet
      open={Boolean(target && runbook)}
      onClose={onClose}
      ariaLabel={runbook?.name ?? 'Runbook'}
      className="rbsheet"
    >
      {target && runbook && (
        <Flow
          key={`${target.runbookId}:${target.hostId ?? ''}:${target.runId ?? ''}:${JSON.stringify(target.params ?? {})}`}
          {...{ target, runbook, enabled, onClose }}
        />
      )}
    </Sheet>
  );
}

type Stage =
  | { kind: 'form' }
  | { kind: 'planning' }
  | { kind: 'plan'; plan: ActionPlan }
  | { kind: 'run'; runId: string };

function Flow({
  target,
  runbook,
  enabled,
  onClose,
}: {
  target: SheetTarget;
  runbook: Runbook;
  enabled: boolean;
  onClose: () => void;
}) {
  const { data: hosts = [] } = useHosts();
  const { data: services = [] } = useServices();
  const [stage, setStage] = useState<Stage>(() =>
    target.runId ? { kind: 'run', runId: target.runId } : target.autoPlan ? { kind: 'planning' } : { kind: 'form' },
  );
  const [hostId, setHostId] = useState(target.hostId ?? runbook.targets[0] ?? '');
  const [values, setValues] = useState<ParamValues>(() => ({
    ...paramDefaults(runbook, target.hostId),
    ...target.params,
  }));
  const planner = usePlanAction();
  const runner = useRunPlan();
  const plan = () =>
    planner.mutate(
      { runbookId: runbook.id, hostId, params: planParams(runbook.params, values) },
      {
        onSuccess: (p) => setStage({ kind: 'plan', plan: p }),
        // A failed auto plan falls back to the form, which shows the error.
        onError: () => setStage((s) => (s.kind === 'planning' ? { kind: 'form' } : s)),
      },
    );
  // Auto plan once on open (the ref keeps StrictMode's double effect from planning twice).
  const autoPlanned = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: plans once, on open
  useEffect(() => {
    if (stage.kind !== 'planning' || autoPlanned.current) return;
    autoPlanned.current = true;
    plan();
  }, []);
  const { data: run } = useRun(stage.kind === 'run' ? stage.runId : null);
  const nameOf = (id: string) =>
    hostDisplayName(
      hosts.find((h) => h.id === id),
      id,
    );

  const runningMood = !run
    ? 'thinking'
    : run.status === 'running'
      ? 'backing-up'
      : run.status === 'awaiting-approval'
        ? 'asking'
        : run.status === 'done'
          ? 'proud'
          : 'concerned';
  const face =
    stage.kind === 'run' ? (
      <span className="rbface">
        <Hoot mood={runningMood} size={48} progress={run?.status === 'running' ? run.progress : null} />
      </span>
    ) : (
      <span className="rbi">
        <Icon name={runbookIcon(runbook.icon)} size={22} />
      </span>
    );
  const subtitle = stage.kind === 'run' ? nameOf(run?.hostId ?? hostId) : runbook.why;

  return (
    <>
      <header className="shead">
        {face}
        <div>
          <h2>{runbook.name}</h2>
          <small>{subtitle}</small>
        </div>
        <button type="button" className="xbtn" onClick={onClose} aria-label="Close">
          <Icon name="x" size={16} />
        </button>
      </header>

      {stage.kind === 'form' && (
        <FormStage
          runbook={runbook}
          hosts={hosts}
          services={services}
          hostId={hostId}
          setHostId={setHostId}
          values={values}
          setValues={setValues}
          busy={planner.isPending}
          error={planner.error ? actionErrorText(planner.error) : null}
          onClose={onClose}
          onPlan={plan}
        />
      )}

      {stage.kind === 'planning' && (
        <div className="kwempty">
          <span className="spin" />
        </div>
      )}

      {stage.kind === 'plan' && (
        <PlanStage
          plan={stage.plan}
          hostName={nameOf(stage.plan.hostId)}
          enabled={enabled}
          busy={runner.isPending}
          error={runner.error ? actionErrorText(runner.error) : null}
          backLabel={target.autoPlan ? 'Cancel' : 'Back'}
          onBack={target.autoPlan ? onClose : () => setStage({ kind: 'form' })}
          onRun={() => runner.mutate(stage.plan.id, { onSuccess: (r) => setStage({ kind: 'run', runId: r.id }) })}
        />
      )}

      {stage.kind === 'run' && <RunStage run={run} onClose={onClose} />}
    </>
  );
}

/* ------------------------------------------------------------------ form */

function FormStage({
  runbook,
  hosts,
  services,
  hostId,
  setHostId,
  values,
  setValues,
  busy,
  error,
  onClose,
  onPlan,
}: {
  runbook: Runbook;
  hosts: HostSummary[];
  services: ServiceSummary[];
  hostId: string;
  setHostId: (id: string) => void;
  values: ParamValues;
  setValues: (v: ParamValues) => void;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onPlan: () => void;
}) {
  const multiHost = runbook.params.some((p) => p.kind === 'hosts');
  const problem = (!multiHost && !hostId ? 'Pick a host' : null) ?? paramError(runbook.params, values);
  const set = (key: string, v: string | number | string[]) => setValues({ ...values, [key]: v });
  const host = (id: string) => hosts.find((h) => h.id === id);

  return (
    <>
      <Facts risk={runbook.risk} snapshot={runbook.snapshot} />
      <div className="rbform">
        {!multiHost && (
          <div className="field">
            <span className="flabel">Host</span>
            <div className="hpick">
              {runbook.targets.map((id) => (
                <button key={id} type="button" className={id === hostId ? 'on' : ''} onClick={() => setHostId(id)}>
                  <Icon name={hostGlyph(host(id))} size={16} />
                  {hostDisplayName(host(id), id)}
                </button>
              ))}
            </div>
          </div>
        )}
        {runbook.params.map((p) => (
          <ParamField
            key={p.key}
            param={p}
            value={values[p.key]}
            onChange={(v) => set(p.key, v)}
            targets={runbook.targets}
            hostName={(id) => hostDisplayName(host(id), id)}
            containers={services.filter((s) => s.hostId === hostId).map((s) => s.name)}
          />
        ))}
      </div>
      {(problem || error) && (
        <span className="ferr">
          <Icon name="alert" size={14} />
          {error ?? problem}
        </span>
      )}
      <div className="sact">
        <button type="button" className="btn soft" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary wide" disabled={Boolean(problem) || busy} onClick={onPlan}>
          <Icon name="eye" size={17} />
          {busy ? 'Planning…' : 'Preview'}
        </button>
      </div>
    </>
  );
}

function Facts({ risk, snapshot, estimate }: { risk: Runbook['risk']; snapshot: boolean; estimate?: number }) {
  return (
    <div className="rbfacts">
      <div className={`t-${RISK_TONE[risk]}`}>
        <small>
          <Icon name="alert" size={12} />
          Risk
        </small>
        <b>{RISK_LABEL[risk]}</b>
      </div>
      <div>
        <small>
          <Icon name="clock" size={12} />
          Time
        </small>
        <b>{estimate ? `~${formatDuration(estimate)}` : '—'}</b>
      </div>
      <div>
        <small>
          <Icon name="refresh" size={12} />
          Undo
        </small>
        <b>{snapshot ? 'Snapshot' : '—'}</b>
      </div>
    </div>
  );
}

function ParamField({
  param,
  value,
  onChange,
  targets,
  hostName,
  containers,
}: {
  param: RunbookParam;
  value: ParamValues[string] | undefined;
  onChange: (v: string | number | string[]) => void;
  targets: string[];
  hostName: (id: string) => string;
  containers: string[];
}) {
  const id = `rbp-${param.key}`;
  const str = Array.isArray(value) ? '' : String(value ?? '');
  let input: ReactNode;
  if (param.kind === 'hosts') {
    const picked = Array.isArray(value) ? value : [];
    input = (
      <div className="hpick">
        {targets.map((t) => {
          const on = picked.includes(t);
          return (
            <button
              key={t}
              type="button"
              className={on ? 'on' : ''}
              aria-pressed={on}
              onClick={() => onChange(on ? picked.filter((x) => x !== t) : [...picked, t])}
            >
              {on && <Icon name="check" size={14} />}
              {hostName(t)}
            </button>
          );
        })}
      </div>
    );
  } else if (param.kind === 'select' || param.kind === 'container') {
    const options =
      param.kind === 'container' && !param.options
        ? containers.map((c) => ({ value: c, label: c }))
        : (param.options ?? []);
    input = (
      <select id={id} value={str} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (param.kind === 'days') {
    input = <ScheduleDays value={Array.isArray(value) ? value : str.split(',').filter(Boolean)} onChange={onChange} />;
  } else if (param.kind === 'text') {
    input = <textarea id={id} value={str} spellCheck={false} onChange={(e) => onChange(e.target.value)} />;
  } else {
    input = (
      <span className="unitf">
        <input
          id={id}
          type={param.kind === 'time' ? 'time' : 'number'}
          inputMode={param.kind === 'time' ? undefined : 'decimal'}
          min={param.min}
          max={param.max}
          value={str}
          onChange={(e) => onChange(e.target.value)}
        />
        {param.unit && <small>{param.unit}</small>}
      </span>
    );
  }
  return (
    <div className="field">
      {param.kind === 'hosts' || param.kind === 'days' ? (
        <span className="flabel">{param.label}</span>
      ) : (
        <label htmlFor={id}>{param.label}</label>
      )}
      {input}
    </div>
  );
}

/* ------------------------------------------------------------------ plan */

function PlanStage({
  plan,
  hostName,
  enabled,
  busy,
  error,
  backLabel,
  onBack,
  onRun,
}: {
  plan: ActionPlan;
  hostName: string;
  enabled: boolean;
  busy: boolean;
  error: string | null;
  backLabel: string;
  onBack: () => void;
  onRun: () => void;
}) {
  const now = useNow(true);
  const left = secondsLeft(plan, now);
  const blocked = runBlockedReason(enabled, plan, now);
  const maxBytes = Math.max(1, ...(plan.dryRun ?? []).map((d) => d.bytes ?? 0));
  const totalBytes = (plan.dryRun ?? []).reduce((n, d) => n + (d.bytes ?? 0), 0);

  return (
    <>
      <span className="chip big">
        <Icon name="server" size={14} />
        {hostName}
      </span>
      <Facts risk={plan.risk} snapshot={plan.snapshot} estimate={plan.estimate} />
      {plan.blockers && plan.blockers.length > 0 && (
        <div className="blockers">
          {plan.blockers.map((b) => (
            <span key={b}>
              <Icon name="ban" size={15} />
              {b}
            </span>
          ))}
        </div>
      )}
      {plan.dryRun && plan.dryRun.length > 0 && (
        <div className="rbx dry">
          <span className="sl">
            <Icon name="eye" size={13} />
            Dry run
          </span>
          {plan.dryRun.map((d) => (
            <span className="dr" key={d.label}>
              <b>{d.label}</b>
              <small>{d.count != null ? compactCount(d.count) : ''}</small>
              <span className="drb">
                <i style={{ width: `${((d.bytes ?? 0) / maxBytes) * 100}%` }} />
              </span>
              <code>{d.bytes != null ? formatBytes(d.bytes) : ''}</code>
            </span>
          ))}
          {totalBytes > 0 && (
            <span className="dr tot">
              <b>Total</b>
              <code>{formatBytes(totalBytes)}</code>
            </span>
          )}
        </div>
      )}
      <ol className="rsteps">
        {plan.steps.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plan steps are positional
          <li key={i}>
            <i>{i + 1}</i>
            {s.label}
            <span className={`where w-${s.where}`}>
              <Icon name={WHERE_ICON[s.where]} size={11} />
              {s.where}
            </span>
            {s.command && <code>{s.command}</code>}
          </li>
        ))}
      </ol>
      <span className={`expiry${left < 60 ? ' t-warn' : ''}`}>
        <Icon name="clock" size={13} />
        {left > 0 ? `Plan valid ${formatCountdown(left)}` : 'Plan expired'}
      </span>
      {(error || (blocked && left > 0)) && (
        <span className="why-off">
          <Icon name="lock" size={13} />
          {error ?? blocked}
        </span>
      )}
      <div className="sact">
        <button type="button" className="btn soft" onClick={onBack}>
          {backLabel}
        </button>
        <button type="button" className="btn primary wide" disabled={Boolean(blocked) || busy} onClick={onRun}>
          <Icon name="check" size={17} />
          {busy ? 'Starting…' : 'Approve & run'}
        </button>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------- run */

function RunStage({ run, onClose }: { run: ActionRun | undefined; onClose: () => void }) {
  const control = useRunControl();
  if (!run) {
    return (
      <div className="kwempty">
        <span className="spin" />
      </div>
    );
  }
  const status = RUN_STATUS[run.status];
  const pct = Math.round(run.progress * 100);
  const n = run.steps.length;
  const at = currentStepIndex(run.steps);
  const steps = (
    <ol className="rsteps">
      {run.steps.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: run steps are positional
        <li key={i} className={s.state === 'running' ? 'now' : s.state}>
          <i>
            {s.state === 'done' ? (
              <Icon name="check" size={12} />
            ) : s.state === 'failed' ? (
              <Icon name="x" size={12} />
            ) : s.state === 'running' ? (
              <span className="spin" />
            ) : (
              i + 1
            )}
          </i>
          {s.label}
        </li>
      ))}
    </ol>
  );

  if (run.status === 'running' || run.status === 'awaiting-approval') {
    const waiting = run.status === 'awaiting-approval';
    return (
      <div className="s-running" style={{ display: 'contents' }}>
        <div className="rprog">
          <span className="rpn">
            <b>{pct}</b>
            <small>%</small>
            <span className={`chip t-${status.tone}`}>
              <Icon name={status.icon} size={12} />
              {waiting ? status.label : `${Math.min(at + 1, Math.max(n, 1))} / ${Math.max(n, 1)}`}
            </span>
          </span>
          <span className="rpbar">
            <i style={{ width: `${Math.max(pct, 4)}%` }} />
          </span>
          {!waiting && (
            <code className="rlive">
              <Icon name="term" size={13} />
              <span>{liveLine(run)}</span>
              <i className="caret" />
            </code>
          )}
        </div>
        {steps}
        <div className="sact">
          <button
            type="button"
            className="btn danger"
            disabled={control.isPending}
            onClick={() => control.mutate({ id: run.id, verb: 'cancel' })}
          >
            Cancel
          </button>
          <button type="button" className="btn soft wide" onClick={onClose}>
            <Icon name="eye" size={16} />
            Background
          </button>
        </div>
      </div>
    );
  }

  const rollable = canRollBack(run);
  return (
    <div className="s-done" style={{ display: 'contents' }}>
      <div className={`rres t-${status.tone === 'ai' || status.tone === 'sky' ? 'ok' : status.tone}`}>
        <span className="rdone">
          <Icon name={status.icon} size={40} />
        </span>
        <span className="rrt">
          <b>{run.result ?? status.label}</b>
          {run.result && <small>{status.label}</small>}
        </span>
      </div>
      {(run.rollback?.snapshot || run.status === 'rolled-back') && (
        <div className="rsnap">
          <Icon name="shield" size={16} />
          <b>{run.status === 'rolled-back' ? 'Rolled back' : rollable ? 'Snapshot kept' : 'Snapshot gone'}</b>
          {rollable && (
            <button
              type="button"
              className="btn soft sm"
              disabled={control.isPending}
              onClick={() => control.mutate({ id: run.id, verb: 'rollback' })}
            >
              <Icon name="refresh" size={15} />
              Roll back
            </button>
          )}
        </div>
      )}
      {control.error && (
        <span className="ferr">
          <Icon name="alert" size={14} />
          {actionErrorText(control.error)}
        </span>
      )}
      {steps}
      <div className="sact">
        <button type="button" className="btn primary wide" onClick={onClose}>
          <Icon name="check" size={17} />
          Done
        </button>
      </div>
    </div>
  );
}

/** "6800" → "6.8k", so big dry-run counts don't crowd the bar. */
function compactCount(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}
