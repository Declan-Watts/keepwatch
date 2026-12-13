import type { CollectorStatus } from '@keepwatch/shared';
import { useMutation } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiClient, redirectToLogin } from '../api/client';
import { useCollectors, useHealth, useHosts, useSession } from '../api/queries';
import { Icon } from '../components/Icon';
import { PageState } from '../components/PageState';
import { Ring, StatusIcon } from '../components/Ring';
import { Shell } from '../components/Shell';
import {
  Count,
  Details,
  dateTime,
  Entry,
  Facts,
  ManagementTabs,
  Panel,
  Stamp,
  Toggle,
} from '../components/settings/Management';
import { displaySummary, intervalLabel, targetLabel } from '../components/settings/metadata';
import { NotifyCard, useNotifyView } from '../components/settings/NotifyCard';
import { useAppContext } from '../context/AppContext';
import { formatTimeAgo, hostDisplayName, hostGlyph, hostKindLabel, statusToTone } from '../lib/format';

const tabs = [
  ['collectors', 'Collectors'],
  ['notifications', 'Notifications'],
  ['sources', 'Host agents'],
  ['lab', 'Lab'],
] as const;
type SettingsTab = (typeof tabs)[number][0];

function useModeLabel() {
  const { demoSource, mode } = useAppContext();
  return demoSource === 'browser' ? 'Browser demo' : mode === 'demo' ? 'Server demo' : 'Live';
}

function Lab() {
  const { mode, demoSource, demoSet, setDemoSet, showToast, dark, setDark, reduced, setReduced } = useAppContext();
  const { data: health, isError } = useHealth();
  const modeLabel = useModeLabel();
  const { data: session } = useSession();
  const logout = useMutation({
    mutationFn: apiClient.logout,
    onSuccess: () => redirectToLogin(false),
    onError: () => showToast('alert', 'Could not sign out'),
  });
  return (
    <div className="kw-management-grid">
      <Panel title="Lab mode">
        <Facts
          rows={[
            ['Server', modeLabel],
            [
              mode === 'demo' ? 'Dataset' : 'Owner login',
              mode === 'demo'
                ? demoSet === 'typical'
                  ? 'Typical'
                  : 'Incident'
                : session?.configured
                  ? 'Configured'
                  : 'Not configured',
            ],
            ['Version', health?.version ?? (isError ? 'Unavailable' : 'Checking…')],
          ]}
        />
        {mode === 'demo' && (
          <nav className="kw-management-buttons" aria-label="Demo scenario">
            {(['typical', 'incident'] as const).map((id) => (
              <button
                type="button"
                key={id}
                className={`btn ${id === demoSet ? 'primary' : 'soft'}`}
                aria-pressed={id === demoSet}
                onClick={() => setDemoSet(id)}
              >
                {id === 'typical' ? 'Typical' : 'Incident'}
              </button>
            ))}
          </nav>
        )}
        {demoSource === 'browser' && <small>Changes stay in this browser session.</small>}
      </Panel>
      <Panel title="Appearance">
        <Entry title="Dark mode" end={<Toggle label="Dark mode" on={dark} onChange={setDark} />} />
        <Entry title="Reduce motion" end={<Toggle label="Reduce motion" on={reduced} onChange={setReduced} />} />
        {session?.configured && (
          <button
            className="btn soft settings-logout"
            type="button"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
          >
            <Icon name="lock" size={16} />
            {logout.isPending ? 'Signing out…' : 'Sign out'}
          </button>
        )}
      </Panel>
    </div>
  );
}

function Configuration({ close }: { close: () => void }) {
  const modeLabel = useModeLabel();
  return (
    <Details
      title="keepwatch.yaml"
      close={close}
      footer={
        <button className="btn primary" type="button" onClick={close}>
          Done
        </button>
      }
    >
      <Entry title="Server configuration" sub={modeLabel} lead={<Stamp icon="file" />} />
      <p>
        Keepwatch reads <code>keepwatch.yaml</code> at startup. Use <code>keepwatch.example.yaml</code> for the
        available options.
      </p>
      <Facts
        rows={[
          ['Collectors', 'collectors'],
          ['Host agents', 'collectors.keepwatch_agent'],
          ['Daily security scans', 'collectors.security'],
          ['Notifications', 'notify'],
          ['Time zone', 'lab.timezone'],
        ]}
      />
      <p>
        Add a source under <code>collectors</code>, set its connection details and interval, then enable it. Store
        credentials in a separate file or environment variable.
      </p>
      <p>Restart Keepwatch to load changes.</p>
    </Details>
  );
}

const statusLabel: Record<CollectorStatus['status'], string> = {
  ok: 'Healthy',
  warn: 'Warning',
  error: 'Error',
  disabled: 'Disabled',
};
function CollectorSheet({
  source,
  close,
  configure,
}: {
  source: CollectorStatus;
  close: () => void;
  configure: () => void;
}) {
  return (
    <Details
      title={source.name}
      close={close}
      footer={
        <button type="button" className="btn primary" onClick={configure}>
          <Icon name="file" size={16} />
          Configuration
        </button>
      }
    >
      <Entry
        lead={<StatusIcon tone={statusToTone(source.status)} size={13} />}
        title={source.kind}
        sub={displaySummary(source.items)}
      />
      <Facts
        rows={[
          ['Status', statusLabel[source.status]],
          ['Target', targetLabel(source.target)],
          ['Interval', intervalLabel(source)],
          ['Last run', dateTime(source.lastRunAt)],
          ['Duration', source.lastDurationMs != null ? `${source.lastDurationMs} ms` : undefined],
          ['Error', displaySummary(source.error) ?? 'None'],
        ]}
      />
    </Details>
  );
}

function CollectorList({
  sources,
  open,
  select,
  configure,
}: {
  sources: CollectorStatus[];
  open: (id: string) => void;
  select: (tab: SettingsTab) => void;
  configure: () => void;
}) {
  const modeLabel = useModeLabel();
  const ok = sources.filter((c) => c.status === 'ok').length;
  const { data: notify } = useNotifyView();
  const { data: hosts = [] } = useHosts();
  const reports = hosts.filter((h) => h.agentStatus).length;
  return (
    <div className="kw-management-split">
      <Panel
        title="Collectors"
        action={
          <Count>
            {sources.length} {sources.length === 1 ? 'source' : 'sources'}
          </Count>
        }
      >
        {!sources.length && <p className="kw-muted">No collectors reported yet.</p>}
        {sources.map((c) => (
          <Entry
            key={c.id}
            title={c.name}
            sub={displaySummary(c.error ?? c.items)}
            lead={<StatusIcon tone={statusToTone(c.status)} size={12} />}
            end={
              <>
                <b>{c.lastRunAt && c.status === 'ok' ? formatTimeAgo(c.lastRunAt) : statusLabel[c.status]}</b>
                <small>
                  {c.kind} · {intervalLabel(c)}
                </small>
              </>
            }
            open={() => open(c.id)}
          />
        ))}
      </Panel>
      <div className="kw-management-stack">
        <Panel title="Reporting">
          <div className="kw-source-meter">
            <span>
              <Ring
                size={96}
                stroke={8}
                segs={sources.map((c) =>
                  c.status === 'ok' ? 'ok' : c.status === 'error' ? 'crit' : c.status === 'warn' ? 'warn' : null,
                )}
              />
              <b>
                {ok}/{sources.length}
              </b>
            </span>
            <div>
              <b>{!sources.length ? 'No sources' : ok === sources.length ? 'Sources healthy' : 'Check sources'}</b>
              <small>{modeLabel}</small>
            </div>
          </div>
        </Panel>
        <Panel title="Configuration">
          <Entry title="keepwatch.yaml" sub="Add a collector" lead={<Stamp icon="file" />} open={configure} />
          <Entry
            title="Host agents"
            sub={`${reports} ${reports === 1 ? 'report' : 'reports'}`}
            lead={<Stamp icon="server" />}
            open={() => select('sources')}
          />
          <Entry
            title="Notifications"
            sub={
              notify
                ? `${notify.channels.length} ${notify.channels.length === 1 ? 'channel' : 'channels'}`
                : 'Delivery rules'
            }
            lead={<Stamp icon="bell" />}
            open={() => select('notifications')}
          />
          <Entry title="Lab settings" sub="Mode and session" lead={<Stamp icon="gear" />} open={() => select('lab')} />
        </Panel>
      </div>
    </div>
  );
}

function HostAgents({ configure }: { configure: () => void }) {
  const { data: hosts, isLoading } = useHosts();
  const { data: sources = [] } = useCollectors();
  const navigate = useNavigate();
  const collector = sources.find(
    (c) => c.kind === 'agent' && (c.id === 'agent' || c.name.toLowerCase().includes('keepwatch')),
  );
  if (!hosts) return <PageState loading={isLoading} label="host reports" />;
  const reporting = hosts.filter((h) => h.agentStatus);
  return (
    <div className="kw-management-split">
      <Panel title="Reporting hosts" action={<Count>{reporting.length}</Count>}>
        {!reporting.length && <p className="kw-muted">No host reports available.</p>}
        {reporting.map((h) => (
          <Entry
            key={h.id}
            title={hostDisplayName(h)}
            sub={[hostKindLabel(h.kind), h.vmid ?? h.id].join(' · ')}
            lead={<Stamp icon={hostGlyph(h)} />}
            end={<Count>{h.agentStatus === 'ok' ? 'Reporting' : 'Stale'}</Count>}
            open={() => navigate(`/hosts/${encodeURIComponent(h.id)}?tab=agent`)}
          />
        ))}
      </Panel>
      <Panel title="keepwatch-agent">
        <Facts
          rows={[
            ['Mode', 'Read only'],
            ['Collector', collector ? statusLabel[collector.status] : 'Not reported'],
            ['Collection interval', collector && intervalLabel(collector)],
            ['Last run', dateTime(collector?.lastRunAt)],
            ['Inventory', displaySummary(collector?.items)],
          ]}
        />
        {collector?.error && <p className="kw-management-error">{displaySummary(collector.error)}</p>}
        <button type="button" className="kw-text" onClick={configure}>
          Configuration
          <Icon name="chev" size={15} />
        </button>
      </Panel>
    </div>
  );
}

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(([id]) => id === params.get('tab'))?.[0] ?? 'collectors';
  const { data: sources, isLoading } = useCollectors();
  const collector = sources?.find((c) => c.id === params.get('collector'));
  const select = (value: SettingsTab) => setParams(value === 'collectors' ? {} : { tab: value }, { replace: true });
  const close = () => select(tab);
  const configure = () => setParams({ tab, config: '1' }, { replace: true });
  return (
    <Shell title="Settings" tabs={<ManagementTabs tabs={tabs} active={tab} onSelect={select} label="Settings tabs" />}>
      <div className="kw-management">
        {tab === 'lab' ? (
          <Lab />
        ) : tab === 'notifications' ? (
          <NotifyCard configure={configure} />
        ) : tab === 'sources' ? (
          <HostAgents configure={configure} />
        ) : sources ? (
          <CollectorList
            sources={sources}
            open={(id) => setParams({ collector: id }, { replace: true })}
            configure={configure}
            select={select}
          />
        ) : (
          <PageState loading={isLoading} label="collectors" />
        )}
        {params.get('config') === '1' ? (
          <Configuration close={close} />
        ) : (
          collector && <CollectorSheet source={collector} close={close} configure={configure} />
        )}
      </div>
    </Shell>
  );
}
