import type { AssistantView, McpCall, McpTool } from '@keepwatch/shared';
import { useSearchParams } from 'react-router-dom';
import { actionErrorText } from '../api/actionsClient';
import { useAssistant, useHosts, useSetTool } from '../api/queries';
import { ApprovalCard } from '../components/actions/Approvals';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Shell } from '../components/Shell';
import { useAppContext } from '../context/AppContext';
import { formatTimeAgo, type IconName } from '../lib/format';
import { pendingApprovals } from '../lib/runFlow';

const RESULT: Record<McpCall['result'], { tone: string; icon: IconName }> = {
  ok: { tone: 'ok', icon: 'check' },
  error: { tone: 'crit', icon: 'x' },
  denied: { tone: 'off', icon: 'ban' },
  waiting: { tone: 'ai', icon: 'hand' },
};

/** A call in the last minute means the assistant is working right now. */
function isThinking(calls: McpCall[], nowMs = Date.now()): boolean {
  return calls.some((c) => nowMs - Date.parse(c.at) < 60_000);
}

function Overview({ view }: { view: AssistantView }) {
  const { data: hosts = [] } = useHosts();
  const pending = pendingApprovals(view.approvals);
  const decided = view.approvals.filter((a) => a.status !== 'pending');
  const mood = pending.length > 0 ? 'asking' : isThinking(view.calls) ? 'thinking' : 'idle';
  const watching = hosts.filter((h) => h.status !== 'down').length;

  return (
    <div className="asgrid">
      <div className="col">
        <div className="ashero">
          <span className="asface">
            <Hoot mood={mood} size={120} />
          </span>
          {pending[0] ? (
            <ApprovalCard approval={pending[0]} />
          ) : (
            <div className="asline">
              <b>Watching {watching} hosts</b>
              <small>
                <Icon name="plug" size={13} />
                {view.clients.length} clients
              </small>
            </div>
          )}
        </div>
        {pending.slice(1).map((a) => (
          <ApprovalCard key={a.id} approval={a} />
        ))}
        <h3 className="sec">
          <Icon name="spark" size={15} />
          Notes
        </h3>
        {view.notes.length === 0 ? (
          <div className="tile kwempty">
            <Hoot mood="sleepy" size={56} />
            <b>No notes yet</b>
          </div>
        ) : (
          <div className="finds">
            {view.notes.map((n) => (
              <div className="tile find" key={n.id}>
                <span className="fg">
                  <Icon name="spark" size={18} />
                </span>
                <b>{n.text}</b>
                <small>{formatTimeAgo(n.at)}</small>
                {n.basedOn[0] && (
                  <span className="based">
                    <Icon name="spark" size={11} />
                    {n.basedOn[0]}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <section className="col side">
        <h3 className="sec">
          <Icon name="plug" size={15} />
          Clients
        </h3>
        <div className="clients">
          {view.clients.length === 0 ? (
            <div className="tile kwempty">
              <Hoot mood="sleepy" size={48} />
              <b>No clients yet</b>
              <code>/mcp</code>
            </div>
          ) : (
            view.clients.map((c) => (
              <div className="tile client" key={c.name}>
                <span className="hg">
                  <Icon name={c.transport === 'http' ? 'globe' : 'term'} size={18} />
                </span>
                <span className="hn">
                  <b>{c.name}</b>
                  <small>
                    {c.transport} · {formatTimeAgo(c.lastCallAt)}
                  </small>
                </span>
                <span className="cn">
                  <b>{c.calls24h}</b>
                  <small>calls</small>
                </span>
              </div>
            ))
          )}
        </div>

        <h3 className="sec">
          <Icon name="clock" size={15} />
          Recent calls
        </h3>
        {view.calls.length === 0 ? (
          <div className="tile kwempty">
            <b>No calls yet</b>
          </div>
        ) : (
          <div className="tile calls">
            {view.calls.slice(0, 10).map((c) => {
              const r = RESULT[c.result];
              const write = view.tools.find((t) => t.name === c.tool)?.mode === 'write';
              return (
                <div className="call" key={c.id} title={`${c.client} · ${c.args}`}>
                  <small>{formatTimeAgo(c.at).replace(' ago', '')}</small>
                  <code className={`tool${write ? ' w' : ''}`}>{c.tool}</code>
                  <small className="cargs">{c.args}</small>
                  <small className="cdur">{c.durationMs != null ? `${c.durationMs} ms` : ''}</small>
                  <span className={`cr t-${r.tone}`}>
                    <Icon name={r.icon} size={12} />
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {decided.length > 0 && (
          <>
            <h3 className="sec">
              <Icon name="hand" size={15} />
              Approvals
            </h3>
            <div className="tile calls">
              {decided.map((a) => (
                <div className="call" key={a.id}>
                  <small>{formatTimeAgo(a.decidedAt ?? a.requestedBy.at).replace(' ago', '')}</small>
                  <code className="tool w">{a.tool ?? a.plan?.runbookId ?? a.kind}</code>
                  <small className="cargs">{a.args ?? a.plan?.hostId ?? ''}</small>
                  <span />
                  <span className={`cr t-${a.status === 'approved' ? 'ok' : 'off'}`}>
                    <Icon name={a.status === 'approved' ? 'check' : 'ban'} size={12} />
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function ToolTile({ tool }: { tool: McpTool }) {
  const setTool = useSetTool();
  const { showToast } = useAppContext();
  const on = setTool.isPending ? Boolean(setTool.variables?.enabled) : tool.enabled;
  return (
    <div className={`tile toolt${on ? '' : ' offt'}`}>
      <span className={`tg ${tool.mode}`}>
        <Icon name={tool.mode === 'read' ? 'eye' : 'hand'} size={17} />
      </span>
      <span className="hn">
        <code>{tool.name}</code>
        <small>
          {tool.needsApproval ? (
            <>
              <Icon name="lock" size={11} />
              needs approval
            </>
          ) : (
            'read'
          )}{' '}
          · {tool.calls24h}
        </small>
      </span>
      <button
        type="button"
        className={`sw${on ? ' on' : ''}`}
        role="switch"
        aria-checked={on}
        aria-label={`Allow ${tool.name}`}
        disabled={setTool.isPending}
        onClick={() =>
          setTool.mutate(
            { name: tool.name, enabled: !tool.enabled },
            { onError: (e) => showToast('alert', 'Could not switch', actionErrorText(e)) },
          )
        }
      >
        <i />
      </button>
    </div>
  );
}

function Tools({ tools }: { tools: McpTool[] }) {
  const read = tools.filter((t) => t.mode === 'read');
  const write = tools.filter((t) => t.mode === 'write');
  return (
    <>
      <h3 className="sec">
        <Icon name="eye" size={15} />
        Read
        <span className="count t-ok">{read.filter((t) => t.enabled).length}</span>
      </h3>
      <div className="tgrid4">
        {read.map((t) => (
          <ToolTile key={t.name} tool={t} />
        ))}
      </div>
      <h3 className="sec">
        <Icon name="hand" size={15} />
        Write
        <span className="count t-warn">{write.filter((t) => t.enabled).length}</span>
      </h3>
      <div className="tgrid4">
        {write.map((t) => (
          <ToolTile key={t.name} tool={t} />
        ))}
      </div>
    </>
  );
}

export function AssistantPage() {
  const { data, isLoading } = useAssistant();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'tools' ? 'tools' : 'overview';
  const tabs = (
    <nav className="seg" aria-label="Assistant tabs">
      <button type="button" className={tab === 'overview' ? 'on' : ''} onClick={() => setParams({}, { replace: true })}>
        Overview
      </button>
      <button
        type="button"
        className={tab === 'tools' ? 'on' : ''}
        onClick={() => setParams({ tab: 'tools' }, { replace: true })}
      >
        Tools
        {data && <i className="segn">{data.tools.length}</i>}
      </button>
    </nav>
  );
  return (
    <Shell title="Assistant" tabs={tabs}>
      {!data ? (
        <PageState loading={isLoading} label="the assistant" />
      ) : tab === 'tools' ? (
        <Tools tools={data.tools} />
      ) : (
        <Overview view={data} />
      )}
    </Shell>
  );
}
