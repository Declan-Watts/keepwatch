import type { Approval, AssistantView, McpCall, McpTool } from '@keepwatch/shared';
import { useSearchParams } from 'react-router-dom';
import { actionErrorText } from '../api/actionsClient';
import { useAssistant, useHosts, useSetTool } from '../api/queries';
import { Grove } from '../components/Grove';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Shell } from '../components/Shell';
import {
  Count,
  clock,
  Details,
  dateTime,
  Entry,
  Facts,
  ManagementTabs,
  Panel,
  Stamp,
  Toggle,
} from '../components/settings/Management';
import { displaySummary } from '../components/settings/metadata';
import { RequestDetails, requester, requestName } from '../components/settings/RequestDetails';
import { useAppContext } from '../context/AppContext';
import type { IconName } from '../lib/format';
import { pendingApprovals } from '../lib/runFlow';

const tabs = [
  ['notes', 'Notes'],
  ['tools', 'Tools'],
  ['calls', 'Calls'],
] as const;
type Detail = 'approval' | 'note' | 'client' | 'call';
type Open = (kind: Detail, id: string) => void;
const RESULT: Record<McpCall['result'], { tone: string; icon: IconName }> = {
  ok: { tone: 'ok', icon: 'check' },
  error: { tone: 'crit', icon: 'x' },
  denied: { tone: 'off', icon: 'ban' },
  waiting: { tone: 'ai', icon: 'hand' },
};

function CallStatus({ call }: { call: McpCall }) {
  const r = RESULT[call.result];
  return (
    <span title={call.result} className={`sti t-${r.tone}`}>
      <Icon name={r.icon} size={12} />
    </span>
  );
}
const duration = (c: McpCall) => (c.durationMs != null ? `${c.durationMs} ms` : '—');
const countCalls = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`;

function Calls({ calls, open, all }: { calls: McpCall[]; open: Open; all?: () => void }) {
  return (
    <Panel
      title="Recent calls"
      action={
        all ? (
          <button type="button" className="kw-text" onClick={all}>
            All calls
            <Icon name="chev" size={15} />
          </button>
        ) : (
          <Count>MCP</Count>
        )
      }
    >
      {!calls.length && <p className="kw-muted">No calls yet.</p>}
      {(all ? calls.slice(0, 5) : calls).map((c) => (
        <Entry
          key={c.id}
          title={c.tool}
          lead={<CallStatus call={c} />}
          sub={all ? c.client : [c.client, displaySummary(c.args)].filter(Boolean).join(' · ')}
          end={
            <>
              {!all && <b>{duration(c)}</b>}
              <small>{clock(c.at)}</small>
            </>
          }
          open={() => open('call', c.id)}
        />
      ))}
    </Panel>
  );
}

function RequestRows({ list, open, title }: { list: Approval[]; open: Open; title: string }) {
  if (!list.length) return null;
  return (
    <Panel title={title} action={<Count>{list.length}</Count>}>
      {list.map((a) => (
        <Entry
          key={a.id}
          title={requestName(a)}
          sub={[requester(a), displaySummary(a.args) ?? a.plan?.hostId].filter(Boolean).join(' · ')}
          lead={<Stamp icon={a.status === 'approved' ? 'check' : a.status === 'pending' ? 'hand' : 'ban'} accent />}
          end={
            <>
              <b>{a.status}</b>
              <small>{clock(a.decidedAt ?? a.requestedBy.at)}</small>
            </>
          }
          open={() => open('approval', a.id)}
        />
      ))}
    </Panel>
  );
}

function Notes({ view, open, all }: { view: AssistantView; open: Open; all: () => void }) {
  const { data: hosts } = useHosts();
  const pending = pendingApprovals(view.approvals);
  const decided = view.approvals.filter((a) => a.status !== 'pending');
  const first = pending[0];
  const recent = view.calls.some((c) => {
    const age = Date.now() - Date.parse(c.at);
    return age >= 0 && age < 60000;
  });
  const watching = hosts?.filter((h) => h.status !== 'down').length;
  const heading = first
    ? pending.length === 1
      ? 'One request'
      : `${pending.length} requests`
    : watching == null
      ? 'No requests'
      : `Watching ${watching} ${watching === 1 ? 'host' : 'hosts'}`;
  return (
    <div className="kw-management-split">
      <div className="kw-management-stack">
        <section className="kw-priority">
          <Grove mood={first ? 'asking' : recent ? 'thinking' : 'idle'} />
          <div>
            <small>Hoot · Assistant</small>
            <h2>{heading}</h2>
            <small>
              {first
                ? `${requester(first)} · ${first.requestedBy.by === 'schedule' ? 'Schedule' : 'MCP'}`
                : `${view.clients.length} MCP ${view.clients.length === 1 ? 'client' : 'clients'}`}
            </small>
            <button type="button" className="btn primary" onClick={() => (first ? open('approval', first.id) : all())}>
              <Icon name={first ? 'arrRight' : 'logs'} size={16} />
              {first ? 'Review request' : 'Call history'}
            </button>
          </div>
        </section>
        {pending.length > 1 && <RequestRows list={pending} title="Waiting for you" open={open} />}
        <Panel title="Notes">
          {!view.notes.length && <p className="kw-muted">No notes yet.</p>}
          {view.notes.map((n) => (
            <Entry
              key={n.id}
              title={displaySummary(n.basedOn[0]) ?? n.client ?? 'Assistant'}
              sub={displaySummary(n.text)}
              lead={<Stamp icon="file" accent />}
              end={<small>{clock(n.at)}</small>}
              open={() => open('note', n.id)}
            />
          ))}
        </Panel>
        <RequestRows list={decided} title="Approval history" open={open} />
      </div>
      <div className="kw-management-stack">
        <Panel title="MCP clients">
          {!view.clients.length && <p className="kw-muted">No clients yet.</p>}
          {view.clients.map((c) => (
            <Entry
              key={c.name}
              title={c.name}
              lead={<Stamp icon="plug" />}
              sub={[c.transport, c.connectedSince ? `since ${clock(c.connectedSince)}` : '']
                .filter(Boolean)
                .join(' · ')}
              end={
                <>
                  <b>{countCalls(c.calls24h)}</b>
                  <small>{clock(c.lastCallAt)}</small>
                </>
              }
              open={() => open('client', c.name)}
            />
          ))}
        </Panel>
        <Calls calls={view.calls} open={open} all={all} />
      </div>
    </div>
  );
}

function Tool({ tool }: { tool: McpTool }) {
  const setTool = useSetTool();
  const { showToast } = useAppContext();
  const on = setTool.isPending ? Boolean(setTool.variables?.enabled) : tool.enabled;
  return (
    <Entry
      title={tool.name}
      sub={[countCalls(tool.calls24h), tool.needsApproval ? 'Approval required' : ''].filter(Boolean).join(' · ')}
      lead={<Stamp icon={tool.mode === 'read' ? 'eye' : 'hand'} />}
      end={
        <Toggle
          label={`Allow ${tool.name}`}
          on={on}
          disabled={setTool.isPending}
          onChange={(enabled) =>
            setTool.mutate(
              { name: tool.name, enabled },
              { onError: (e) => showToast('alert', 'Could not switch', displaySummary(actionErrorText(e))) },
            )
          }
        />
      }
    />
  );
}

function Tools({ tools }: { tools: McpTool[] }) {
  return (
    <div className="kw-management-grid">
      {(['read', 'write'] as const).map((mode) => {
        const list = tools.filter((t) => t.mode === mode);
        return (
          <Panel
            key={mode}
            title={mode === 'read' ? 'Read tools' : 'Write tools'}
            action={
              <Count>
                {list.filter((t) => t.enabled).length} / {list.length} on
              </Count>
            }
          >
            {!list.length && <p className="kw-muted">No {mode} tools available.</p>}
            {list.map((t) => (
              <Tool key={t.name} tool={t} />
            ))}
          </Panel>
        );
      })}
    </div>
  );
}

function AssistantDetail({
  view,
  params,
  open,
  close,
}: {
  view: AssistantView;
  params: URLSearchParams;
  open: Open;
  close: () => void;
}) {
  const approval = view.approvals.find((a) => a.id === params.get('approval'));
  if (approval) return <RequestDetails key={approval.id} request={approval} close={close} />;
  const note = view.notes.find((n) => n.id === params.get('note'));
  if (note)
    return (
      <Details title="Assistant note" close={close}>
        <Entry title={note.client ?? 'Assistant'} sub={dateTime(note.at)} lead={<Stamp icon="file" accent />} />
        <p className="kw-management-note">{displaySummary(note.text)}</p>
        {!!note.basedOn.length && <Facts rows={[['Based on', note.basedOn.map(displaySummary).join(' · ')]]} />}
      </Details>
    );
  const call = view.calls.find((c) => c.id === params.get('call'));
  if (call) {
    const tool = view.tools.find((t) => t.name === call.tool);
    return (
      <Details title={call.tool} close={close}>
        <Entry title={call.client} sub={dateTime(call.at)} lead={<CallStatus call={call} />} />
        <Facts
          rows={[
            ['Mode', tool?.mode],
            ['Result', call.result],
            ['Duration', duration(call)],
            ['Arguments', displaySummary(call.args) || '—'],
          ]}
        />
      </Details>
    );
  }
  const client = view.clients.find((c) => c.name === params.get('client'));
  if (client)
    return (
      <Details title={client.name} close={close}>
        <Facts
          rows={[
            ['Transport', client.transport],
            ['Connected', dateTime(client.connectedSince)],
            ['Calls in 24 hours', client.calls24h],
            ['Last call', dateTime(client.lastCallAt)],
          ]}
        />
        <Calls calls={view.calls.filter((c) => c.client === client.name)} open={open} />
      </Details>
    );
  return null;
}

export function AssistantPage() {
  const { data, isLoading } = useAssistant();
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(([id]) => id === params.get('tab'))?.[0] ?? 'notes';
  const select = (value: typeof tab) => setParams(value === 'notes' ? {} : { tab: value }, { replace: true });
  const open: Open = (kind, id) => setParams({ tab, [kind]: id }, { replace: true });
  return (
    <Shell
      title="Assistant"
      tabs={<ManagementTabs tabs={tabs} active={tab} onSelect={select} label="Assistant tabs" />}
    >
      {data ? (
        <div className="kw-management">
          {tab === 'tools' ? (
            <Tools tools={data.tools} />
          ) : tab === 'calls' ? (
            <Calls calls={data.calls} open={open} />
          ) : (
            <Notes view={data} open={open} all={() => select('calls')} />
          )}
          <AssistantDetail view={data} params={params} open={open} close={() => select(tab)} />
        </div>
      ) : (
        <PageState loading={isLoading} label="the assistant" />
      )}
    </Shell>
  );
}
