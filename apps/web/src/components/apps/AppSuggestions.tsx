import type { AppSuggestion } from '@keepwatch/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../api/client';
import { queryKeys } from '../../api/queries';
import { useAppContext } from '../../context/AppContext';

import { appAddress } from '../../lib/appAddress';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { filterSuggestions, groupSuggestions } from './suggestionList';

interface Props {
  suggestions: AppSuggestion[];
  hostNames: Record<string, string>;
}

/**
 * New apps found by discovery: one compact tile above the launcher (Review opens a sheet to add or dismiss them in
 * bulk; Dismiss all asks once).
 */
export function AppSuggestions({ suggestions, hostNames }: Props) {
  const qc = useQueryClient();
  const { showToast } = useAppContext();
  const [open, setOpen] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [addresses, setAddresses] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const visible = useMemo(() => filterSuggestions(suggestions, query, hostNames), [suggestions, query, hostNames]);
  const groups = useMemo(() => groupSuggestions(visible, hostNames), [visible, hostNames]);
  const live = useMemo(() => new Set(suggestions.map((s) => s.id)), [suggestions]);
  const selected = [...picked].filter((id) => live.has(id));
  const missing = suggestions.filter((s) => picked.has(s.id) && !s.url);
  const needsAddress = missing.some((s) => !appAddress(addresses[s.id] ?? ''));
  const allVisiblePicked = visible.length > 0 && visible.every((s) => picked.has(s.id));

  // "Dismiss all" asks once; the question goes away after a few seconds.
  useEffect(() => {
    if (!confirmAll) return;
    const t = window.setTimeout(() => setConfirmAll(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmAll]);

  useEffect(() => {
    if (open && suggestions.length === 0) setOpen(false);
  }, [open, suggestions.length]);

  /** Adds or dismisses each id with the existing per-app APIs, then refreshes the launcher once. */
  const run = async (ids: string[], add: boolean) => {
    if (ids.length === 0 || busy) return;
    setBusy(true);
    let done = 0;
    for (const id of ids) {
      try {
        await (add
          ? apiClient.acceptSuggestion(id, appAddress(addresses[id] ?? '')?.url)
          : apiClient.ignoreSuggestion(id));
        done++;
      } catch {
        // Keep going; the toast reports how many worked.
      }
    }
    await qc.invalidateQueries({ queryKey: queryKeys.apps });
    setPicked((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    setBusy(false);
    showToast(
      add ? 'plus' : 'x',
      `${add ? 'Added' : 'Dismissed'} ${done}`,
      done < ids.length ? 'Some failed' : undefined,
    );
  };

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const s of visible) {
        if (allVisiblePicked) next.delete(s.id);
        else next.add(s.id);
      }
      return next;
    });

  if (suggestions.length === 0) return null;
  const n = suggestions.length;

  return (
    <>
      <button type="button" className="kw-utility" onClick={() => setOpen(true)} aria-label={`Review ${n} new apps`}>
        <Icon name="spark" size={16} />
        {n} found
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} ariaLabel="New apps" className="suggsheet">
        <header className="shead">
          <span className="sg">
            <Icon name="radar" size={20} />
          </span>
          <div>
            <h2>New apps</h2>
            <small>{n} found</small>
          </div>
          <button type="button" className="xbtn" onClick={() => setOpen(false)} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </header>

        <button
          type="button"
          className="btn soft sm"
          disabled={busy}
          onClick={() => {
            if (!confirmAll) return setConfirmAll(true);
            setConfirmAll(false);
            void run(
              suggestions.map((s) => s.id),
              false,
            );
          }}
        >
          {confirmAll ? `Dismiss ${n}?` : 'Dismiss all'}
        </button>
        <label className="sgsearch">
          <Icon name="search" size={16} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            autoComplete="off"
            spellCheck={false}
            aria-label="Search new apps"
          />
        </label>

        <label className="sgall">
          <input type="checkbox" checked={allVisiblePicked} onChange={toggleAll} disabled={visible.length === 0} />
          Select all
          {selected.length > 0 && <small>{selected.length}</small>}
        </label>

        <div className="sglist">
          {groups.map(([place, items]) => (
            <section key={place} className="sggroup">
              <span className="sl">
                <Icon name="server" size={13} />
                {place}
                <small>{items.length}</small>
              </span>
              {items.map((s) => (
                <label key={s.id} className={`sgrow${picked.has(s.id) ? ' on' : ''}`} title={s.why}>
                  <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
                  <b>{s.name}</b>
                  {s.port != null && <code>:{s.port}</code>}
                </label>
              ))}
            </section>
          ))}
          {missing.map((s) => (
            <label className="field" key={s.id}>
              URL for {s.name}
              <input
                type="text"
                value={addresses[s.id] ?? ''}
                onChange={(e) => setAddresses({ ...addresses, [s.id]: e.target.value })}
                placeholder="https://app.example.test"
              />
            </label>
          ))}
          {needsAddress && <small role="status">Enter a valid URL for each selected app.</small>}
          {groups.length === 0 && <div className="allgood">No match</div>}
        </div>

        <div className="sact sgfoot">
          <button
            type="button"
            className="btn soft"
            disabled={busy || selected.length === 0}
            onClick={() => void run(selected, false)}
          >
            <Icon name="x" size={16} />
            Dismiss selected
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || needsAddress || selected.length === 0}
            onClick={() => void run(selected, true)}
          >
            <Icon name="plus" size={16} />
            Add selected
          </button>
        </div>
      </Sheet>
    </>
  );
}
