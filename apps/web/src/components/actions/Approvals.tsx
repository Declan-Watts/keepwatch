import type { Approval } from '@keepwatch/shared';
import { useNavigate } from 'react-router-dom';
import { actionErrorText } from '../../api/actionsClient';
import { useDecideApproval } from '../../api/queries';
import { useAppContext } from '../../context/AppContext';
import { formatTimeAgo } from '../../lib/format';
import { pendingApprovals } from '../../lib/runFlow';
import { Icon } from '../Icon';

/** What the request would do, as a tool name + a short target. */
function requestOf(a: Approval): { tool: string; target: string } {
  if (a.kind === 'action' && a.plan) {
    return { tool: a.plan.runbookId, target: a.plan.hostId };
  }
  return { tool: a.tool ?? 'tool', target: a.args ?? '' };
}

function useDecide() {
  const decide = useDecideApproval();
  const { showToast } = useAppContext();
  const run = (a: Approval, decision: 'approve' | 'deny') =>
    decide.mutate(
      { id: a.id, decision },
      {
        onSuccess: () =>
          showToast(decision === 'approve' ? 'check' : 'ban', decision === 'approve' ? 'Approved' : 'Denied'),
        onError: (e) => showToast('alert', 'Could not decide', actionErrorText(e)),
      },
    );
  return { run, busy: decide.isPending };
}

/** The big approval card (Assistant page and the Actions page): tool → target, then Deny / Approve. */
export function ApprovalCard({ approval }: { approval: Approval }) {
  const { run, busy } = useDecide();
  const { tool, target } = requestOf(approval);
  const st = approval.status;
  const head = st === 'pending' ? 'Needs you' : st === 'approved' ? 'Approved' : st === 'denied' ? 'Denied' : 'Expired';
  return (
    <div className={`tile approve s-${st}`}>
      <span className="aphead">
        <span className="aig">
          <Icon name={st === 'pending' ? 'hand' : st === 'approved' ? 'check' : 'ban'} size={16} />
        </span>
        {head}
        <span className="chip">
          <Icon name={approval.requestedBy.by === 'schedule' ? 'clock' : 'spark'} size={12} />
          {approval.requestedBy.client ?? approval.requestedBy.by}
        </span>
      </span>
      <div className="apbody">
        <code className="tool w">
          <Icon name="hand" size={13} />
          {tool}
        </code>
        <Icon name="arrRight" size={16} />
        {target && <span className="chip big">{target}</span>}
      </div>
      {approval.plan && approval.plan.steps.length > 0 && (
        <ol className="rsteps">
          {approval.plan.steps.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: plan steps are positional
            <li key={i}>
              <i>{i + 1}</i>
              {s.label}
              <span />
              {s.command && <code>{s.command}</code>}
            </li>
          ))}
        </ol>
      )}
      {st === 'pending' ? (
        <div className="apbtns">
          <button type="button" className="btn soft" disabled={busy} onClick={() => run(approval, 'deny')}>
            Deny
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => run(approval, 'approve')}>
            <Icon name="check" size={17} />
            Approve
          </button>
        </div>
      ) : (
        <div className={`apdone t-${st === 'approved' ? 'ok' : 'off'}`}>
          <Icon name={st === 'approved' ? 'check' : 'ban'} size={18} />
          <b>{st === 'approved' ? 'Running' : 'Nothing ran'}</b>
        </div>
      )}
    </div>
  );
}

/** Slim "Needs you" strip for Overview and Actions: the newest pending request with inline decide buttons. */
export function ApprovalStrip({ approvals }: { approvals: Approval[] | undefined }) {
  const navigate = useNavigate();
  const { run, busy } = useDecide();
  const pending = pendingApprovals(approvals);
  const first = pending[0];
  if (!first) return null;
  const { tool, target } = requestOf(first);
  return (
    <div className="tile apstrip">
      <span className="rbi ai">
        <Icon name="hand" size={20} />
      </span>
      <button type="button" className="hn" onClick={() => navigate('/assistant')}>
        <b>Needs you {pending.length > 1 && <span className="chip count">{pending.length}</span>}</b>
        <small>
          <code className="tool w">{tool}</code>
          {target}
          {' · '}
          {formatTimeAgo(first.requestedBy.at)}
        </small>
      </button>
      <div className="apbtns">
        <button type="button" className="btn soft sm" disabled={busy} onClick={() => run(first, 'deny')}>
          Deny
        </button>
        <button type="button" className="btn primary sm" disabled={busy} onClick={() => run(first, 'approve')}>
          <Icon name="check" size={15} />
          Approve
        </button>
      </div>
    </div>
  );
}
