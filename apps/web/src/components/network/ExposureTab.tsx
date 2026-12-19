import type { NetworkView, PortForward, VirtualHost } from '@keepwatch/shared';
import { Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { siteDirectories } from '../../lib/exposure';
import { formatTimeAgo, statusToTone } from '../../lib/format';
import { nodeGlyph, shortSiteName } from '../../lib/network';
import { doorId, type TraceGraph } from '../../lib/networkTrace';
import { Hoot } from '../Hoot';
import { Icon } from '../Icon';
import { PagedList } from '../PagedList';
import { StatusIcon } from '../Ring';
import { NetworkSheet } from './NetworkSheet';

interface ExposureTabProps {
  network: NetworkView;
  graph: TraceGraph;
  selectedForwardId: string | null;
  onSelectForward: (forward: PortForward) => void;
  onTrace: (key: string) => void;
  scanning: boolean;
  probeDone: boolean;
  onRunProbe: () => void;
}

function listener(graph: TraceGraph, forward: PortForward) {
  const route = graph.outgoing.get(doorId(forward))?.[0];
  const target = route && graph.nodes.get(route.to);
  const host = target?.label ?? forward.targetIp ?? forward.targetHostId;
  return { target, label: host ? `${host}:${forward.targetPort}` : 'Target unknown' };
}

function result(forward: PortForward) {
  const probe = forward.probe;
  if (forward.protocol === 'udp') return 'UDP is not checked by the TCP probe';
  if (!probe) return 'No outside result yet';
  const state = probe.state.replace('-', ' ');
  return (
    'Probe ' +
    formatTimeAgo(probe.at) +
    ' · ' +
    (probe.state === 'open' && probe.detail.length ? '' : `${state} `) +
    probe.detail.join(', ')
  );
}

function access(site: VirtualHost) {
  return site.login ? 'Login' : site.publicOk ? 'Public' : 'No login';
}

function SiteRow({ site, onClick }: { site: VirtualHost; onClick: () => void }) {
  return (
    <button type="button" className="nw-row" onClick={onClick} title={`Trace ${site.host}`}>
      <span className="nw-stamp">
        <Icon name={site.login ? 'lock' : 'globe'} size={18} />
      </span>
      <span className="nw-name">
        <b>{site.host}</b>
        <small>{site.upstream}</small>
      </span>
      <span className={`nw-tag ${site.login ? 'nw-ok' : site.publicOk ? 'nw-blue' : 'nw-warn'}`}>{access(site)}</span>
      <Icon name="chev" size={14} />
    </button>
  );
}

function SiteList({
  sites,
  graph,
  forward,
  onTrace,
}: Pick<ExposureTabProps, 'graph' | 'onTrace'> & { sites: VirtualHost[]; forward: PortForward }) {
  return (
    <PagedList
      key={forward.id}
      items={sites}
      label={`sites behind ${forward.externalPort}`}
      size={8}
      search={{
        placeholder: 'Site, upstream or access',
        text: (site) => [site.host, site.upstream, access(site)].join(' '),
      }}
    >
      {(page) =>
        page.map((site) => (
          <SiteRow key={site.host} site={site} onClick={() => onTrace(graph.sites.get(site) ?? doorId(forward))} />
        ))
      }
    </PagedList>
  );
}

function SitePath({
  graph,
  site,
  forward,
  onTrace,
  onSelectForward,
}: Pick<ExposureTabProps, 'graph' | 'onTrace' | 'onSelectForward'> & { site: VirtualHost; forward: PortForward }) {
  const key = graph.sites.get(site) ?? doorId(forward);
  const socket = graph.sockets.get(key);
  const { target } = listener(graph, forward);
  const nodes = [...graph.nodes.values()];
  const path = [
    { node: nodes.find((n) => n.node?.kind === 'internet'), sub: forward.externalPort },
    { node: nodes.find((n) => n.node?.kind === 'router'), sub: forward.externalPort },
    { node: target, sub: forward.targetPort },
    { node: socket?.node, sub: socket?.port },
  ];
  const login = access(site);
  return (
    <section className="tile nw-panel">
      <div className="kw-heading">
        <h3>Route to {shortSiteName(site.host)}</h3>
      </div>
      <div className="nw-path">
        {path
          .filter((step) => step.node)
          .map(
            ({ node, sub }, index) =>
              node && (
                <Fragment key={node.id}>
                  {index > 0 && <Icon name="arrRight" size={15} />}
                  <button type="button" title={`Trace ${node.label}`} onClick={() => onTrace(node.id)}>
                    <span className="nw-stamp">
                      <Icon name={node.node ? nodeGlyph(node.node) : 'route'} size={18} />
                    </span>
                    <b>{node.label}</b>
                    <small>{sub}</small>
                  </button>
                </Fragment>
              ),
          )}
      </div>
      <button
        className={`nw-note ${site.login || site.publicOk ? 'nw-ok' : 'nw-warn'}`}
        type="button"
        onClick={() => onTrace(key)}
      >
        <Icon name={site.login ? 'lock' : site.publicOk ? 'globe' : 'alert'} size={16} />
        {shortSiteName(site.host)} · {login}
        <Icon name="chev" size={14} />
      </button>
      <button className="kw-text" type="button" onClick={() => onSelectForward(forward)}>
        Check port {forward.externalPort}
        <Icon name="chev" size={14} />
      </button>
    </section>
  );
}

export function ExposureTab({
  network,
  graph,
  selectedForwardId,
  onSelectForward,
  onTrace,
  scanning,
  probeDone,
  onRunProbe,
}: ExposureTabProps) {
  const { forwards, probe } = network;
  const results = forwards.filter((f) => f.probe);
  const replies = results.filter((f) => f.probe?.state === 'open').length;
  const behind = siteDirectories(forwards);
  const sites = behind.flatMap(({ forward }) => forward.vhosts?.map((site) => ({ site, forward })) ?? []);
  const featured = sites.find((s) => !s.site.login && !s.site.publicOk) ?? sites[0];
  const isolation = graph.links.filter((l) => l.source?.allowed === false);
  const running = scanning || probe?.running;
  const ready = probe?.lastRunAt ? formatTimeAgo(probe.lastRunAt) : 'No probe yet';
  const counts = results.length
    ? `${replies} ${replies === 1 ? 'reply' : 'replies'} / ${results.length} checked`
    : `${forwards.length} ${forwards.length === 1 ? 'forward' : 'forwards'}`;
  return (
    <div className="nw-stack">
      <div className="nw-probe">
        <div className="nw-name">
          <b>Outside probe</b>
          <small>
            {ready} · {counts}
          </small>
        </div>
        <button type="button" className="btn primary" onClick={onRunProbe} disabled={running || !forwards.length}>
          <Icon name={running ? 'refresh' : probeDone ? 'check' : 'radar'} size={16} />
          {running ? 'Checking…' : probeDone ? 'Requested' : results.length ? 'Check again' : 'Check now'}
        </button>
      </div>
      {!forwards.length && (
        <div className="tile empty">
          <Hoot mood="sleepy" size={56} />
          <b>No port forwards reported</b>
        </div>
      )}
      <PagedList
        items={forwards}
        size={8}
        label="forwards"
        search={{
          placeholder: 'Port, protocol, service or destination',
          text: (f) =>
            [
              `${f.externalPort}/${f.protocol}`,
              f.service,
              f.targetIp,
              listener(graph, f).label,
              f.source,
              f.probe?.state,
              ...(f.vhosts?.map((site) => site.host) ?? []),
            ].join(' '),
        }}
      >
        {(page) => (
          <div className="nw-cards">
            {page.map((f) => {
              const tone = statusToTone(f.risk);
              return (
                <button
                  type="button"
                  className="tile nw-panel nw-forward-card"
                  key={f.id}
                  onClick={() => onSelectForward(f)}
                  aria-expanded={f.id === selectedForwardId}
                >
                  <span className="kw-meta">
                    <span
                      className={
                        'nw-stamp ' +
                        (tone === 'ok'
                          ? 'nw-ok'
                          : tone === 'crit'
                            ? 'nw-bad'
                            : tone === 'off'
                              ? 'nw-neutral'
                              : 'nw-warn')
                      }
                    >
                      <Icon name="door" size={19} />
                    </span>
                    <StatusIcon tone={tone} />
                  </span>
                  <b className="nw-external">
                    {f.externalPort}/{f.protocol}
                  </b>
                  <span className="nw-name">
                    <b>{listener(graph, f).label}</b>
                    <small>{f.service}</small>
                  </span>
                  <small>{result(f)}</small>
                  <span className={`nw-tag${f.source === 'upnp' ? ' nw-warn' : ''}`}>
                    {f.source === 'upnp' ? 'UPnP' : f.source === 'config' ? 'Config' : 'Manual'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </PagedList>
      <div className="nw-split">
        {behind.length > 0 && (
          <div className="nw-stack">
            {behind.map(({ forward: f, protocols }) => (
              <section className="tile nw-panel" key={f.id}>
                <div className="kw-heading">
                  <h3>
                    Behind {f.externalPort} · {[...protocols].sort().join(' + ')}
                  </h3>
                  <span className="nw-tag">
                    {f.vhosts?.length} {f.vhosts?.length === 1 ? 'site' : 'sites'}
                  </span>
                </div>
                <SiteList sites={f.vhosts ?? []} forward={f} graph={graph} onTrace={onTrace} />
              </section>
            ))}
          </div>
        )}
        <div className="nw-stack">
          {featured && <SitePath graph={graph} {...featured} onTrace={onTrace} onSelectForward={onSelectForward} />}
          {isolation.length > 0 && (
            <section className="tile nw-panel">
              <div className="kw-heading">
                <h3>Isolation</h3>
              </div>
              {isolation.map((l) => (
                <button type="button" className="nw-row" key={l.id} onClick={() => onTrace(l.id)}>
                  <span className="nw-stamp">
                    <Icon name="shield" size={18} />
                  </span>
                  <span className="nw-name">
                    <b>
                      {graph.names.get(l.from)} → {graph.names.get(l.source?.to ?? l.to)}
                    </b>
                    <small>{l.via ?? 'Blocked'}</small>
                  </span>
                  {l.source?.attempts24h != null && (
                    <span className="nw-tag">{l.source.attempts24h.toLocaleString()} blocked</span>
                  )}
                  <Icon name="chev" size={14} />
                </button>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

interface ForwardDetailSheetProps {
  forward: PortForward | null;
  graph: TraceGraph;
  onClose: () => void;
  onTrace: (key: string) => void;
  onRunProbe: () => void;
  scanning: boolean;
}

export function ForwardDetailSheet({
  forward,
  graph,
  onClose,
  onTrace,
  onRunProbe,
  scanning,
}: ForwardDetailSheetProps) {
  const nav = useNavigate();
  if (!forward) return null;
  const { target, label } = listener(graph, forward);
  const host = target?.node?.hostId;
  const tone = statusToTone(forward.risk);
  const sites = [...(forward.vhosts ?? [])].sort(
    (a, b) => Number(a.login || Boolean(a.publicOk)) - Number(b.login || Boolean(b.publicOk)),
  );
  const auth = new Set(sites.map(access));
  const siteAccess = auth.size > 1 ? 'Mixed' : sites[0] ? access(sites[0]) : (forward.auth ?? 'Unknown');
  const summary = (
    <>
      <Hoot mood={scanning ? 'scanning' : tone === 'ok' ? 'idle' : 'curious'} size={42} />
      <span className="nw-name">
        <b>{forward.service ?? 'Forward'}</b>
        <small>{label}</small>
      </span>
      <StatusIcon tone={tone} />
    </>
  );
  return (
    <NetworkSheet
      title={`Port ${forward.externalPort}/${forward.protocol}`}
      icon="door"
      onClose={onClose}
      summary={
        host ? (
          <button
            type="button"
            title="Open host"
            className="nw-row"
            onClick={() => nav(`/hosts/${encodeURIComponent(host)}?tab=connections`)}
          >
            {summary}
            <Icon name="chev" size={14} />
          </button>
        ) : (
          <div className="nw-row">{summary}</div>
        )
      }
      fields={[
        ['Forward', forward.addedBy ?? forward.source],
        ['Listener', label],
        ['Access', siteAccess],
        ['Probe', forward.probe?.state.replace('-', ' ') ?? 'Not checked'],
      ]}
      actions={
        <>
          <button className="btn soft" type="button" onClick={() => onTrace(doorId(forward))}>
            <Icon name="route" size={16} />
            Trace
          </button>
          <button className="btn primary" type="button" onClick={onRunProbe} disabled={scanning}>
            <Icon name="radar" size={16} />
            {scanning ? 'Checking…' : 'Probe again'}
          </button>
        </>
      }
    >
      <div className={`nw-note ${!forward.probe ? 'nw-neutral' : tone === 'ok' ? 'nw-ok' : 'nw-warn'}`}>
        <Icon name={tone === 'ok' ? 'radar' : 'alert'} size={16} />
        {result(forward)}
      </div>
      {sites.length > 0 && (
        <>
          <h3>Sites · {sites.length}</h3>
          <SiteList sites={sites} forward={forward} graph={graph} onTrace={onTrace} />
        </>
      )}
    </NetworkSheet>
  );
}
