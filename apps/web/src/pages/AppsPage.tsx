import type { App, AppSuggestion, AppUrlKind } from '@keepwatch/shared';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useAcceptSuggestion,
  useApps,
  useCreateApp,
  useHosts,
  useIgnoreSuggestion,
  usePatchApp,
  useServices,
} from '../api/queries';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';
import { MiniRing } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { Shell } from '../components/Shell';
import { useAppContext } from '../context/AppContext';
import {
  appGlyph,
  appMonogram,
  filterApps,
  hostDisplayName,
  hostGlyph,
  type IconName,
  isLightHex,
  primaryAppUrl,
  shortUrl,
} from '../lib/format';

const GROUP_ORDER = ['Media', 'Home', 'Games', 'Infrastructure', 'Sites', 'Dev'];

const GROUP_ICON: Record<string, IconName> = {
  Media: 'play',
  Home: 'home',
  Infrastructure: 'server',
  Games: 'game',
  Sites: 'globe',
  Dev: 'code',
};

const URL_META: Record<AppUrlKind, { label: string; icon: IconName }> = {
  lan: { label: 'LAN', icon: 'home' },
  tailnet: { label: 'Tailnet', icon: 'lock' },
  public: { label: 'Public', icon: 'globe' },
};

const SOURCE_META: Record<string, { icon: IconName; label: string }> = {
  nginx: { icon: 'route', label: 'nginx' },
  docker: { icon: 'cube', label: 'docker' },
  dns: { icon: 'globe', label: 'DNS' },
  builder: { icon: 'grid', label: 'site builder' },
  proxmox: { icon: 'server', label: 'proxmox' },
  config: { icon: 'plug', label: 'config' },
  demo: { icon: 'spark', label: 'demo' },
};

function highlightMatch(text: string, query: string): ReactNode {
  const q = query.trim().toLowerCase();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

function isFlagged(app: App): boolean {
  return Boolean(app.flag && app.urls.some((u) => u.kind === 'public'));
}

function AppTileIcon({ app, size }: { app: App; size: number }) {
  const tint = app.tint ?? '#6C8EE6';
  const glyph = appGlyph(app);
  const down = app.status === 'down' || app.status === 'crit';
  return (
    <span
      className={`aic${isLightHex(tint) ? ' lt' : ''}${down ? ' dn' : ''}`}
      style={{ '--tint': tint, '--s': `${size}px` } as React.CSSProperties}
    >
      {glyph ? <Icon name={glyph} size={Math.round(size * 0.5)} /> : <b>{appMonogram(app.name)}</b>}
      {down && (
        <i className="hx">
          <Icon name="x" size={11} />
        </i>
      )}
    </span>
  );
}

export function AppsPage() {
  const navigate = useNavigate();
  const { showToast } = useAppContext();
  const { data, isLoading } = useApps();
  const { data: hosts = [] } = useHosts();
  const { data: services = [] } = useServices();
  const patchApp = usePatchApp();
  const createApp = useCreateApp();
  const acceptSuggestion = useAcceptSuggestion();
  const ignoreSuggestion = useIgnoreSuggestion();

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  // Add app form fields
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formGroup, setFormGroup] = useState('Infrastructure');
  const [formHostId, setFormHostId] = useState('');
  const [formPinned, setFormPinned] = useState(false);

  const searchRef = useRef<HTMLInputElement | null>(null);

  const apps = data?.apps ?? [];
  const suggestions = data?.suggestions ?? [];

  const hostNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const h of hosts) {
      map[h.id] = hostDisplayName(h);
    }
    return map;
  }, [hosts]);

  const filtered = useMemo(() => filterApps(apps, query, hostNames), [apps, query, hostNames]);
  const selectedApp = useMemo(() => apps.find((a) => a.id === selectedId) ?? null, [apps, selectedId]);

  // Global "/" shortcut focuses search; Enter opens first match; Esc clears search.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inSearch = target === searchRef.current;

      if (e.key === 'Escape' && inSearch && query) {
        e.preventDefault();
        setQuery('');
        return;
      }
      if (e.key === 'Enter' && inSearch && query.trim() && filtered[0]) {
        e.preventDefault();
        setSelectedId(filtered[0].id);
        return;
      }
      if (
        e.key === '/' &&
        !selectedId &&
        !addOpen &&
        target &&
        !/INPUT|TEXTAREA|SELECT/.test(target.tagName) &&
        !target.isContentEditable
      ) {
        e.preventDefault();
        searchRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [query, filtered, selectedId, addOpen]);

  const copyUrl = (url: string) => {
    void navigator.clipboard?.writeText(url).catch(() => {});
    showToast('copy', 'Copied', shortUrl(url));
  };

  const openUrl = (url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
    showToast('ext', 'Opening', shortUrl(url));
  };

  const handleTogglePin = (app: App) => {
    patchApp.mutate(
      { id: app.id, patch: { pinned: !app.pinned } },
      {
        onSuccess: (updated) => {
          showToast('star', updated.pinned ? 'Pinned' : 'Unpinned', updated.name);
        },
      },
    );
  };

  const handleAcceptSuggestion = (sugg: AppSuggestion) => {
    acceptSuggestion.mutate(sugg.id, {
      onSuccess: () => showToast('plus', 'Added', sugg.name),
    });
  };

  const handleIgnoreSuggestion = (sugg: AppSuggestion) => {
    ignoreSuggestion.mutate(sugg.id, {
      onSuccess: () => showToast('x', 'Ignored', sugg.name),
    });
  };

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formUrl.trim()) return;
    let url = formUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    let parsedPort: number | undefined;
    try {
      const u = new URL(url);
      if (u.port) parsedPort = Number(u.port);
    } catch {
      // Keep port undefined
    }
    createApp.mutate(
      {
        name: formName.trim(),
        url,
        group: formGroup,
        hostId: formHostId || undefined,
        port: parsedPort,
        pinned: formPinned,
      },
      {
        onSuccess: (created) => {
          setAddOpen(false);
          setFormName('');
          setFormUrl('');
          setFormHostId('');
          setFormPinned(false);
          showToast('plus', 'Added', created.name);
        },
      },
    );
  };

  const renderUrlRow = (app: App, kind: AppUrlKind, url: string, big = false, highlight = '') => {
    const meta = URL_META[kind];
    const warn = kind === 'public' && isFlagged(app);
    return (
      <span key={`${kind}-${url}`} className={`urow${warn ? ' t-warn' : ''}${big ? ' big' : ''}`}>
        <span className="uk">
          <Icon name={warn ? 'unlock' : meta.icon} size={big ? 14 : 12} />
          {meta.label}
        </span>
        <code title={url}>{highlight ? highlightMatch(shortUrl(url), highlight) : shortUrl(url)}</code>
        <button
          type="button"
          className="ub"
          onClick={(e) => {
            e.stopPropagation();
            openUrl(url);
          }}
          aria-label={`Open ${meta.label}`}
        >
          <Icon name="ext" size={big ? 16 : 14} />
        </button>
        <button
          type="button"
          className="ub"
          onClick={(e) => {
            e.stopPropagation();
            copyUrl(url);
          }}
          aria-label={`Copy ${meta.label}`}
        >
          <Icon name="copy" size={big ? 16 : 14} />
        </button>
      </span>
    );
  };

  const renderChips = (app: App) => (
    <span className="uchips">
      {app.urls.map((u) => {
        const meta = URL_META[u.kind];
        const warn = u.kind === 'public' && isFlagged(app);
        return (
          <button
            key={`${u.kind}-${u.url}`}
            type="button"
            className={`uchip u-${u.kind}${warn ? ' t-warn' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              copyUrl(u.url);
            }}
            title={`Copy ${meta.label} URL`}
          >
            <Icon name={warn ? 'unlock' : meta.icon} size={11} />
            {meta.label}
          </button>
        );
      })}
    </span>
  );

  const appStateClass = (app: App) =>
    app.status === 'down' || app.status === 'crit' ? ' t-down' : isFlagged(app) ? ' t-warn' : '';

  const renderGroupTray = (group: string, groupApps: App[], cols: 2 | 5 = 5) => {
    const down = groupApps.filter((a) => a.status === 'down' || a.status === 'crit').length;
    return (
      <div key={group} className="tray atray">
        <div className="trayhead">
          <Icon name={GROUP_ICON[group] ?? 'grid'} size={16} />
          <b>{group}</b>
          {down > 0 && (
            <span className="chip t-crit">
              <Icon name="x" size={11} />
              {down} down
            </span>
          )}
          <span className="mini">{groupApps.length}</span>
        </div>
        <div className={`agrid c${cols}`}>
          {groupApps.map((app) => (
            <div key={app.id} className={`atile hover${appStateClass(app)}`}>
              <button
                type="button"
                className="abody"
                onClick={() => setSelectedId(app.id)}
                aria-label={`${app.name} details`}
              />
              <AppTileIcon app={app} size={40} />
              <span className="ameta">
                <span className="aname">
                  <b>{app.name}</b>
                  <i className={`adot ${app.status === 'down' || app.status === 'crit' ? 'dn' : 'up'}`} />
                </span>
                {renderChips(app)}
              </span>
              {app.urls.length > 0 && (
                <span className="upop">{app.urls.map((u) => renderUrlRow(app, u.kind, u.url))}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const pinnedApps = apps.filter((a) => a.pinned);
  const groupedMap = useMemo(() => {
    const map = new Map<string, App[]>();
    for (const app of apps) {
      const list = map.get(app.group) ?? [];
      list.push(app);
      map.set(app.group, list);
    }
    return map;
  }, [apps]);

  const orderedGroups = useMemo(() => {
    const known = GROUP_ORDER.filter((g) => groupedMap.has(g));
    const extras = [...groupedMap.keys()].filter((g) => !GROUP_ORDER.includes(g));
    return [...known, ...extras];
  }, [groupedMap]);

  const hasHomeAndGames = groupedMap.has('Home') && groupedMap.has('Games');
  const trimmedQuery = query.trim();

  const detailHost = selectedApp?.hostId ? hosts.find((h) => h.id === selectedApp.hostId) : undefined;
  const detailContainer = selectedApp
    ? services.find(
        (s) =>
          s.hostId === selectedApp.hostId &&
          selectedApp.port != null &&
          s.ports.some((p) => p.port === selectedApp.port),
      )
    : undefined;
  const siblingApps = selectedApp?.hostId
    ? apps.filter((a) => a.hostId === selectedApp.hostId && a.id !== selectedApp.id).slice(0, 6)
    : [];

  return (
    <Shell title="Apps">
      <div className="apage">
        {/* Search bar (sticky on phone) */}
        <div className="asearch-wrap">
          <label className="asearch">
            <Icon name="search" size={22} />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find an app, URL or port"
              autoComplete="off"
              spellCheck={false}
              aria-label="Find an app"
            />
            {query ? (
              <button
                type="button"
                className="aclear"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
              >
                <Icon name="x" size={14} />
              </button>
            ) : (
              <>
                <span className="acount">{apps.length} apps</span>
                <kbd>/</kbd>
              </>
            )}
          </label>
        </div>

        {isLoading ? (
          <div className="tile empty">
            <Hoot mood="thinking" size={56} />
            <b>Loading apps…</b>
          </div>
        ) : trimmedQuery ? (
          <>
            <div className="ahits">
              <span className="sl">
                <Icon name="search" size={14} />
                {filtered.length} {filtered.length === 1 ? 'match' : 'matches'}
              </span>
            </div>

            {filtered.length > 0 ? (
              <div className="aresults">
                {filtered.slice(0, 12).map((app, i) => (
                  <div key={app.id} className={`tile ares${i === 0 ? ' hit' : ''}${appStateClass(app)}`}>
                    <button type="button" className="ahead" onClick={() => setSelectedId(app.id)}>
                      <AppTileIcon app={app} size={48} />
                      <span className="hn">
                        <b>
                          {highlightMatch(app.name, trimmedQuery)}
                          <i className={`adot ${app.status === 'down' || app.status === 'crit' ? 'dn' : 'up'}`} />
                        </b>
                        <small>
                          {app.hostId ? highlightMatch(hostNames[app.hostId] ?? app.hostId, trimmedQuery) : app.group}
                          {app.port != null && <> · {highlightMatch(String(app.port), trimmedQuery)}</>}
                        </small>
                      </span>
                      {i === 0 ? <kbd>↵</kbd> : <Icon name="chev" size={16} className="chev" />}
                    </button>
                    <span className="aurls">
                      {app.urls.map((u) => renderUrlRow(app, u.kind, u.url, false, trimmedQuery))}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="tile empty">
                <Hoot mood="curious" size={64} />
                <b>No app called “{trimmedQuery}”</b>
                <button
                  type="button"
                  className="btn soft sm"
                  onClick={() => {
                    setFormName(trimmedQuery);
                    setAddOpen(true);
                  }}
                >
                  <Icon name="plus" size={16} />
                  Add app
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {/* Pinned tiles */}
            {pinnedApps.length > 0 && (
              <>
                <h3 className="sec">
                  <Icon name="star" size={15} />
                  Pinned
                </h3>
                <div className="apins">
                  {pinnedApps.map((app) => {
                    const href = primaryAppUrl(app);
                    return (
                      <div key={app.id} className={`apin hover${appStateClass(app)}`}>
                        <button
                          type="button"
                          className="abody"
                          onClick={() => setSelectedId(app.id)}
                          aria-label={`${app.name} details`}
                        />
                        <span className="atop">
                          <AppTileIcon app={app} size={56} />
                          {href && (
                            <button
                              type="button"
                              className="aopen"
                              onClick={(e) => {
                                e.stopPropagation();
                                openUrl(href);
                              }}
                              aria-label={`Open ${app.name}`}
                            >
                              <Icon name="ext" size={15} />
                            </button>
                          )}
                        </span>
                        <span className="aname">
                          <b>{app.name}</b>
                          <i className={`adot ${app.status === 'down' || app.status === 'crit' ? 'dn' : 'up'}`} />
                        </span>
                        {renderChips(app)}
                        {app.urls.length > 0 && (
                          <span className="upop">{app.urls.map((u) => renderUrlRow(app, u.kind, u.url))}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Suggestions bar */}
            {suggestions.length > 0 && (
              <div className="tile asugg">
                <span className="sgh">
                  <span className="sgi">
                    <Icon name="radar" size={18} />
                  </span>
                  <b>{suggestions.length} new found</b>
                </span>
                <span className="sgl">
                  {suggestions.map((sugg) => {
                    const src = SOURCE_META[sugg.source] ?? SOURCE_META.config;
                    return (
                      <span key={sugg.id} className="sgx" title={sugg.why}>
                        <span className="sgsrc">
                          <Icon name={src?.icon ?? 'plug'} size={13} />
                        </span>
                        <b>{sugg.name}</b>
                        <small>
                          {sugg.hostId ? (hostNames[sugg.hostId] ?? sugg.hostId) : sugg.source}
                          {sugg.port ? `:${sugg.port}` : ''}
                        </small>
                        <button
                          type="button"
                          className="sgb no"
                          onClick={() => handleIgnoreSuggestion(sugg)}
                          aria-label={`Ignore ${sugg.name}`}
                        >
                          <Icon name="x" size={13} />
                        </button>
                        <button
                          type="button"
                          className="sgb yes"
                          onClick={() => handleAcceptSuggestion(sugg)}
                          aria-label={`Add ${sugg.name}`}
                        >
                          <Icon name="plus" size={14} />
                          Add
                        </button>
                      </span>
                    );
                  })}
                </span>
              </div>
            )}

            {/* Grouped trays */}
            {orderedGroups.map((group) => {
              if (hasHomeAndGames && group === 'Games') return null;
              if (hasHomeAndGames && group === 'Home') {
                return (
                  <div key="row-home-games" className="arow">
                    {renderGroupTray('Home', groupedMap.get('Home') ?? [], 2)}
                    {renderGroupTray('Games', groupedMap.get('Games') ?? [], 2)}
                    <button type="button" className="aadd hover" onClick={() => setAddOpen(true)}>
                      <span className="aplus">
                        <Icon name="plus" size={22} />
                      </span>
                      <b>Add app</b>
                    </button>
                  </div>
                );
              }
              return renderGroupTray(group, groupedMap.get(group) ?? [], 5);
            })}

            {!hasHomeAndGames && (
              <button type="button" className="aadd hover" style={{ width: '100%' }} onClick={() => setAddOpen(true)}>
                <span className="aplus">
                  <Icon name="plus" size={22} />
                </span>
                <b>Add app</b>
              </button>
            )}
          </>
        )}
      </div>

      {/* App detail sheet */}
      <Sheet
        open={Boolean(selectedApp)}
        onClose={() => setSelectedId(null)}
        ariaLabel={selectedApp?.name ?? 'App detail'}
        className="appsheet"
      >
        {selectedApp && (
          <>
            <header className="shead">
              <AppTileIcon app={selectedApp} size={52} />
              <div>
                <h2>{selectedApp.name}</h2>
                <small>
                  {selectedApp.group}
                  {selectedApp.note ? ` · ${selectedApp.note}` : ''}
                </small>
              </div>
              <button type="button" className="xbtn" onClick={() => setSelectedId(null)} aria-label="Close">
                <Icon name="x" size={16} />
              </button>
            </header>

            <div className="astate">
              <span
                className={`chip t-${selectedApp.status === 'down' || selectedApp.status === 'crit' ? 'crit' : 'ok'}`}
              >
                <Icon name={selectedApp.status === 'down' || selectedApp.status === 'crit' ? 'x' : 'check'} size={12} />
                {selectedApp.status === 'down' || selectedApp.status === 'crit' ? 'Down' : 'Up'}
              </span>
              {selectedApp.responseMs != null && (
                <span className="chip">
                  <Icon name="clock" size={12} />
                  {selectedApp.responseMs} ms
                </span>
              )}
              <span
                className={`chip${
                  selectedApp.auth === 'none' ? ' t-warn' : selectedApp.auth === 'login' ? ' t-ok' : ''
                }`}
              >
                <Icon
                  name={
                    selectedApp.auth === 'none'
                      ? 'unlock'
                      : selectedApp.auth === 'public'
                        ? 'globe'
                        : selectedApp.auth === 'whitelist'
                          ? 'shield'
                          : 'lock'
                  }
                  size={12}
                />
                {selectedApp.auth === 'none'
                  ? 'No login'
                  : selectedApp.auth === 'public'
                    ? 'Public site'
                    : selectedApp.auth === 'whitelist'
                      ? 'Whitelist'
                      : 'Login'}
              </span>
            </div>

            {isFlagged(selectedApp) && (
              <div className="aflag">
                <Icon name="unlock" size={18} />
                <b>{selectedApp.flag}</b>
              </div>
            )}

            <div className="aurls big">
              {selectedApp.urls.map((u) => renderUrlRow(selectedApp, u.kind, u.url, true))}
            </div>

            <div className="afacts">
              <button
                type="button"
                className="af"
                disabled={!selectedApp.hostId}
                onClick={() => {
                  if (selectedApp.hostId) {
                    setSelectedId(null);
                    navigate(`/hosts/${selectedApp.hostId}`);
                  }
                }}
              >
                <span className="sl">
                  <Icon name={hostGlyph(detailHost)} size={13} />
                  Host
                </span>
                <b>{selectedApp.hostId ? (hostNames[selectedApp.hostId] ?? selectedApp.hostId) : '—'}</b>
                <small>
                  {detailContainer ? detailContainer.name : 'service'}
                  {selectedApp.port ? ` · ${selectedApp.port}` : ''}
                </small>
              </button>

              <div className="af">
                <span className="sl">
                  <Icon name="lock" size={13} />
                  TLS
                </span>
                {selectedApp.certDays != null ? (
                  <span className="afc">
                    <MiniRing
                      frac={Math.min(selectedApp.certDays / 90, 1)}
                      tone={selectedApp.certDays < 30 ? 'warn' : 'ok'}
                      label={selectedApp.certDays}
                      size={40}
                    />
                    <small>days left</small>
                  </span>
                ) : (
                  <>
                    <b>—</b>
                    <small>no cert</small>
                  </>
                )}
              </div>

              <div className="af">
                <span className="sl">
                  <Icon name={(SOURCE_META[selectedApp.source] ?? SOURCE_META.config)?.icon ?? 'plug'} size={13} />
                  Found via
                </span>
                <b>{(SOURCE_META[selectedApp.source] ?? SOURCE_META.config)?.label ?? selectedApp.source}</b>
                <small>auto</small>
              </div>
            </div>

            {siblingApps.length > 0 && selectedApp.hostId && (
              <div className="asib">
                <span className="sl">
                  <Icon name={hostGlyph(detailHost)} size={13} />
                  Also on {hostNames[selectedApp.hostId] ?? selectedApp.hostId}
                </span>
                <span className="asibl">
                  {siblingApps.map((sib) => (
                    <button
                      key={sib.id}
                      type="button"
                      className="asb"
                      onClick={() => setSelectedId(sib.id)}
                      title={sib.name}
                    >
                      <AppTileIcon app={sib} size={40} />
                      <small>{sib.name}</small>
                    </button>
                  ))}
                </span>
              </div>
            )}

            <div className="sact">
              <button type="button" className="btn soft" onClick={() => handleTogglePin(selectedApp)}>
                <Icon name="star" size={17} />
                {selectedApp.pinned ? 'Unpin' : 'Pin'}
              </button>
              {primaryAppUrl(selectedApp) && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const u = primaryAppUrl(selectedApp);
                    if (u) openUrl(u);
                  }}
                >
                  <Icon name="ext" size={17} />
                  Open
                </button>
              )}
            </div>
          </>
        )}
      </Sheet>

      {/* Add App Sheet */}
      <Sheet open={addOpen} onClose={() => setAddOpen(false)} ariaLabel="Add app">
        <header className="shead">
          <span className="sg">
            <Icon name="plus" size={20} />
          </span>
          <div>
            <h2>Add app</h2>
            <small>Manual launcher entry</small>
          </div>
          <button type="button" className="xbtn" onClick={() => setAddOpen(false)} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </header>

        <form onSubmit={handleCreateSubmit} style={{ display: 'grid', gap: 14 }}>
          <div className="field">
            <label htmlFor="app-name">Name</label>
            <input
              id="app-name"
              type="text"
              required
              placeholder="Grafana"
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="app-url">URL</label>
            <input
              id="app-url"
              type="text"
              required
              placeholder="http://192.168.20.20:3000"
              value={formUrl}
              onChange={(e) => setFormUrl(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="app-group">Group</label>
            <select id="app-group" value={formGroup} onChange={(e) => setFormGroup(e.target.value)}>
              {GROUP_ORDER.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="app-host">Host (optional)</label>
            <select id="app-host" value={formHostId} onChange={(e) => setFormHostId(e.target.value)}>
              <option value="">None</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {hostDisplayName(h)}
                </option>
              ))}
            </select>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 500 }}>
            <input type="checkbox" checked={formPinned} onChange={(e) => setFormPinned(e.target.checked)} />
            Pin to top
          </label>

          <div className="sact">
            <button type="button" className="btn soft" onClick={() => setAddOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={createApp.isPending}>
              <Icon name="plus" size={16} />
              Add
            </button>
          </div>
        </form>
      </Sheet>
    </Shell>
  );
}
