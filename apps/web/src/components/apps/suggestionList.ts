import type { AppSuggestion } from '@keepwatch/shared';

/** Where a suggestion lives: its host, or the source that found it. */
export function placeOf(s: AppSuggestion, hostNames: Record<string, string>): string {
  return s.hostId ? (hostNames[s.hostId] ?? s.hostId) : s.source;
}

/** Suggestions whose name, place, port or URL contain `query`. */
export function filterSuggestions(
  list: AppSuggestion[],
  query: string,
  hostNames: Record<string, string>,
): AppSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((s) =>
    [s.name, placeOf(s, hostNames), s.port != null ? String(s.port) : '', s.url ?? ''].some((v) =>
      v.toLowerCase().includes(q),
    ),
  );
}

/** Suggestions grouped by place, places in name order, apps in name order. */
export function groupSuggestions(
  list: AppSuggestion[],
  hostNames: Record<string, string>,
): [string, AppSuggestion[]][] {
  const groups = new Map<string, AppSuggestion[]>();
  for (const s of list) {
    const key = placeOf(s, hostNames);
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, [...v].sort((a, b) => a.name.localeCompare(b.name))]);
}
