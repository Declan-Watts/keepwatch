import type { Approval } from '@keepwatch/shared';
import { useNavigate } from 'react-router-dom';
import { pendingApprovals } from '../../lib/runFlow';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { displaySummary } from '../settings/metadata';

/** Every entry point opens the same request, including blockers and the single-use decision. */
export function ApprovalRow({ approval: a, close }: { approval: Approval; close?: () => void }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="kw-list-row"
      onClick={() => {
        close?.();
        navigate(`/assistant?approval=${encodeURIComponent(a.id)}`);
      }}
    >
      <Hoot mood="asking" size={38} />
      <span>
        <b>{a.kind === 'mcp-tool' ? 'MCP approval' : 'Action approval'}</b>
        <small>
          {[a.tool ?? a.plan?.runbookId, displaySummary(a.args) ?? a.plan?.hostId].filter(Boolean).join(' · ')}
        </small>
      </span>
      <span className="kw-text">
        Review <Icon name="chev" size={14} />
      </span>
    </button>
  );
}
export function ApprovalStrip({ approvals }: { approvals: Approval[] | undefined }) {
  const pending = pendingApprovals(approvals);
  if (!pending.length) return null;
  return (
    <section className="kw-panel">
      <h2>Needs you</h2>
      {pending.map((a) => (
        <ApprovalRow key={a.id} approval={a} />
      ))}
    </section>
  );
}
