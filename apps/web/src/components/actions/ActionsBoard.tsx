import type { ActionRun, ActionsView, PendingChange, Runbook } from '@keepwatch/shared';
import { type CSSProperties, useState } from 'react';
import { useApprovals, useHosts } from '../../api/queries';
import { formatTimeAgo, hostDisplayName, hostGlyph } from '../../lib/format';
import { isRunActive, RISK_LABEL, RISK_TONE, RUN_STATUS, runbookIcon, runbooksForHost } from '../../lib/runFlow';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { ApprovalStrip } from './Approvals';
import { RunbookSheet, type SheetTarget } from './RunbookSheet';
import { ScheduleList } from './ScheduleList';

function RunbookTile({ runbook, run, onOpen }: { runbook: Runbook; run?: ActionRun; onOpen: () => void }) {
  const off = Boolean(runbook.unavailable);
  return (
    <button
      type="button"
      className={`tile rbt${off ? ' unav' : ' hover'}`}
      onClick={off ? undefined : onOpen}
      aria-disabled={off}
      title={runbook.unavailable}
    >
      <span className="rbtop">
        <span className={`rbi${off ? ' off' : ''}`}>
          <Icon name={runbookIcon(runbook.icon)} size={20} />
        </span>
        {run && isRunActive(run) ? (
          <span className="rbrun">
            <i style={{ '--p': `${Math.round(run.progress * 100)}%` } as CSSProperties} />
            {Math.round(run.progress * 100)}%
          </span>
        ) : (
          !off && <span className={`chip t-${RISK_TONE[runbook.risk]}`}>{RISK_LABEL[runbook.risk]}</span>
        )}
      </span>
      <b>{runbook.name}</b>
      <small className="rbwhy">{runbook.unavailable ?? runbook.why}</small>
    </button>
  );
}

function PendingCard({
  pending,
  onApply,
  off,
}: {
  pending: PendingChange[];
  onApply?: () => void;
  /** Actions are switched off: Apply stays visible but can't be pressed. */
  off?: boolean;
}) {
  const { data: hosts = [] } = useHosts();
  if (pending.length === 0) return null;
  const byHost = new Map<string, PendingChange[]>();
  for (const p of pending) byHost.set(p.hostId, [...(byHost.get(p.hostId) ?? []), p]);
  return (
    <div className="tile waitc">
      <span className="waith">
        <span className="rbi warm">
          <Icon name="refresh" size={18} />
        </span>
        <b>Waiting to apply</b>
        <span className="count">{byHost.size}</span>
      </span>
      <div className="waitrow">
        {[...byHost].map(([hostId, changes]) => {
          const host = hosts.find((h) => h.id === hostId);
          return (
            <span className="pvm" key={hostId}>
              <span className="hg">
                <Icon name={hostGlyph(host)} size={17} />
              </span>
              <span className="hn">
                <b>{hostDisplayName(host, hostId)}</b>
              </span>
              <span className="pch">
                {changes
                  .flatMap((c) => c.label.split(' · '))
                  .map((label) => (
                    <code key={label}>{label}</code>
                  ))}
              </span>
            </span>
          );
        })}
        {onApply && (
          <button
            type="button"
            className="btn primary sm"
            onClick={onApply}
            disabled={off}
            title={off ? 'Actions are off' : undefined}
          >
            <Icon name="bolt" size={16} />
            Apply
          </button>
        )}
      </div>
    </div>
  );
}

function RunHistory({
  runs,
  runbooks,
  onOpen,
}: {
  runs: ActionRun[];
  runbooks: Runbook[];
  onOpen: (r: ActionRun) => void;
}) {
  const { data: hosts = [] } = useHosts();
  if (runs.length === 0) {
    return (
      <div className="tile kwempty">
        <Hoot mood="sleepy" size={56} />
        <b>No runs yet</b>
      </div>
    );
  }
  return (
    <div className="tile hist">
      {runs.slice(0, 12).map((r) => {
        const st = RUN_STATUS[r.status];
        const rb = runbooks.find((x) => x.id === r.runbookId);
        return (
          <button
            type="button"
            className="hrow2"
            key={r.id}
            disabled={r.steps.length === 0 && !isRunActive(r)}
            onClick={() => onOpen(r)}
          >
            <span className={`hres t-${st.tone}`}>
              <Icon name={st.icon} size={13} />
            </span>
            <span className="hn">
              <b>{rb?.name ?? r.runbookId}</b>
              <small>
                {hostDisplayName(
                  hosts.find((h) => h.id === r.hostId),
                  r.hostId,
                )}{' '}
                · {r.requestedBy === 'assistant' ? (r.client ?? 'assistant') : r.requestedBy}
              </small>
            </span>
            <span className="hr">
              <small>{formatTimeAgo(r.finishedAt ?? r.startedAt ?? r.createdAt)}</small>
              <span className={`chip${r.status === 'done' ? '' : ` t-${st.tone}`}`}>
                {r.status === 'done' && r.result ? r.result : st.label}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** "Actions are off" hint with the config line that turns them on. */
function ActionsOff() {
  return (
    <div className="tile acoff">
      <Hoot mood="sleepy" size={48} />
      <span className="hn">
        <b>Actions are off</b>
        <small>
          Set <code>actions.enabled: true</code>
        </small>
      </span>
    </div>
  );
}

/**
 * The Actions page body, also used (with `hostId`) as host detail's Actions tab: approvals strip, pending changes,
 * runbook tiles, run history, and the runbook sheet.
 */
export function ActionsBoard({ view, hostId }: { view: ActionsView; hostId?: string }) {
  const [target, setTarget] = useState<SheetTarget | null>(null);
  const { data: approvals } = useApprovals();
  const runbooks = hostId ? runbooksForHost(view.runbooks, hostId) : view.runbooks;
  const pending = hostId ? view.pending.filter((p) => p.hostId === hostId) : view.pending;
  const runs = hostId ? view.runs.filter((r) => r.hostId === hostId) : view.runs;
  const tiles = runbooks.filter((r) => r.id !== 'apply-pending' || pending.length === 0);
  const activeFor = (id: Runbook['id']) => runs.find((r) => r.runbookId === id && isRunActive(r));
  const applyable = view.runbooks.some((r) => r.id === 'apply-pending' && !r.unavailable);
  const firstPendingHost = pending[0]?.hostId;

  return (
    <div className={hostId ? '' : 'acgrid'}>
      <div className="col">
        {!view.enabled && <ActionsOff />}
        {!hostId && <ApprovalStrip approvals={approvals} />}
        <PendingCard
          pending={pending}
          off={!view.enabled}
          onApply={
            applyable && firstPendingHost
              ? () => setTarget({ runbookId: 'apply-pending', hostId: hostId ?? firstPendingHost })
              : undefined
          }
        />
        <h3 className="sec">
          <Icon name="bolt" size={15} />
          Runbooks
          <span className="count">{tiles.length}</span>
        </h3>
        {tiles.length === 0 ? (
          <div className="tile kwempty">
            <Hoot mood="idle" size={56} />
            <b>Nothing fits here</b>
          </div>
        ) : (
          <div className="rbgrid">
            {tiles.map((r) => (
              <RunbookTile
                key={r.id}
                runbook={r}
                run={activeFor(r.id)}
                onOpen={() => setTarget({ runbookId: r.id, hostId })}
              />
            ))}
          </div>
        )}
      </div>
      <section className="col side">
        <ScheduleList schedules={view.schedules} hostId={hostId} />
        <h3 className="sec">
          <Icon name="clock" size={15} />
          History
        </h3>
        <RunHistory
          runs={runs}
          runbooks={view.runbooks}
          onOpen={(r) => setTarget({ runbookId: r.runbookId, hostId: r.hostId, runId: r.id })}
        />
      </section>
      <RunbookSheet target={target} runbooks={view.runbooks} enabled={view.enabled} onClose={() => setTarget(null)} />
    </div>
  );
}
