import { createHash } from 'node:crypto';
import type { App, AppSource, AppSuggestion, HostDetail, ServiceSummary, Status } from '@keepwatch/shared';
import { applyAppEdit } from '@keepwatch/shared';
import type { CheckResult, Discovery } from './collectors/types';
import type { AppInput } from './config';
import type { History } from './store/db';

export const stableKey = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);

export function makeApp(input: AppInput, source: AppSource = 'config', id: string = crypto.randomUUID()): App {
  return { ...input, id, status: 'unknown', source };
}

export function configApps(apps: AppInput[]) {
  const collisions = new Map<string, number>();
  return apps.map((app) => {
    const key = stableKey(JSON.stringify([app.name, app.urls.map(({ url }) => url).sort()]));
    const ordinal = collisions.get(key) ?? 0;
    collisions.set(key, ordinal + 1);
    return makeApp(app, 'config', `cfg-${key}${ordinal ? `-${ordinal}` : ''}`);
  });
}

export function acceptSuggestion(suggestion: AppSuggestion & { url: string }): App {
  return makeApp(
    {
      name: suggestion.name,
      group: 'Discovered',
      urls: [{ kind: suggestion.source === 'dns' ? 'public' : 'lan', url: suggestion.url }],
      hostId: suggestion.hostId,
      port: suggestion.port,
      auth: 'unknown',
      pinned: false,
    },
    suggestion.source,
    `accepted-${suggestion.id}`,
  );
}

const severity: Record<Status, number> = { unknown: 0, ok: 1, warn: 2, crit: 3, down: 4 };
const canonical = (value: string) => {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href;
  } catch {
    return value;
  }
};

export function mergeApps(configured: App[], fixture: App[], history: History, checks: CheckResult[]): App[] {
  const apps = new Map<string, App>();
  for (const app of [...fixture, ...configured]) {
    // In demo, a config entry may customize a fixture with the same URL.
    const match =
      app.source === 'config' && configured.includes(app)
        ? fixture.find((item) =>
            item.urls.some(({ url }) => app.urls.some((other) => canonical(url) === canonical(other.url))),
          )
        : undefined;
    apps.set(
      match?.id ?? app.id,
      match
        ? { ...app, id: match.id, status: match.status, certDays: match.certDays, responseMs: match.responseMs }
        : app,
    );
  }
  for (const { id, app, patch } of history.storedApps()) {
    const base = app ?? apps.get(id);
    if (base) apps.set(id, applyAppEdit(base, patch));
  }
  const byApp = new Map<string, CheckResult[]>();
  for (const check of checks) {
    if (!check.appId) continue;
    const list = byApp.get(check.appId) ?? [];
    list.push(check);
    byApp.set(check.appId, list);
  }
  return [...apps.values()].map((app) => {
    const relevant = (byApp.get(app.id) ?? []).filter((check) => app.urls.some(({ url }) => url === check.target));
    if (!relevant.length) return app;
    const worst = relevant.reduce((a, b) => (severity[a.status] >= severity[b.status] ? a : b));
    const publicCerts = relevant.flatMap((check) => {
      const isPublic = app.urls.some(({ kind, url }) => kind === 'public' && url === check.target);
      return isPublic && check.certDays !== undefined ? [check.certDays] : [];
    });
    return {
      ...app,
      status: worst.status,
      responseMs: worst.responseMs ?? undefined,
      certDays: publicCerts.length ? Math.min(...publicCerts) : undefined,
    };
  });
}

export function visibleSuggestions(
  candidates: Discovery[],
  apps: App[],
  ignored: Set<string>,
  hosts: HostDetail[],
  services: ServiceSummary[],
): AppSuggestion[] {
  const used = new Set(apps.flatMap((app) => app.urls.map(({ url }) => canonical(url))));
  const seen = new Set<string>();
  return candidates.flatMap(({ upstream, ...suggestion }) => {
    if (ignored.has(suggestion.id) || apps.some((app) => app.id === `accepted-${suggestion.id}`)) return [];
    const url = suggestion.url && canonical(suggestion.url);
    if (url && (used.has(url) || seen.has(url))) return [];
    if (url) seen.add(url);
    if (!upstream) return [suggestion];
    const address = upstream.toLowerCase();
    const matches = hosts.filter((host) => host.ip?.toLowerCase() === address || host.name.toLowerCase() === address);
    const matchedPort = matches.find((host) =>
      services.some(
        (service) => service.hostId === host.id && service.ports.some(({ port }) => port === suggestion.port),
      ),
    );
    return [{ ...suggestion, hostId: matchedPort?.id ?? (matches.length === 1 ? matches[0]?.id : undefined) }];
  });
}
