/**
 * UI crawler. Samples repeated views at each viewport and theme, clicks visible controls
 * (and every control inside the sheets they open), and records anything that looks broken.
 *
 *   bun qa/crawl.ts --base https://keepwatch.example.test --login /path/to/login.env
 *   bun qa/crawl.ts --base http://127.0.0.1:8790 --writes allow
 *
 * Writes are blocked in the browser unless `--writes allow` is given, and they are always blocked for any
 * target except a loopback demo. Blocked writes are logged, never sent.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:8790' },
    login: { type: 'string' },
    writes: { type: 'string', default: 'block' },
    out: { type: 'string', default: 'qa/out' },
    combos: { type: 'string', default: 'desktop-light,desktop-dark,phone-light,phone-dark' },
    'max-states': { type: 'string', default: '400' },
    'row-sample': { type: 'string', default: '0' },
    'budget-min': { type: 'string', default: '240' },
    workers: { type: 'string', default: '3' },
  },
});

const base = new URL(args.base ?? '').origin;
const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname);
const allowWrites = args.writes === 'allow';
if (allowWrites) {
  if (!loopback) throw new Error('Writes require a loopback demo');
  const health = await fetch(`${base}/api/health`, { redirect: 'error' });
  if (!health.ok || ((await health.json()) as { mode: string }).mode !== 'demo')
    throw new Error('Writes require a loopback demo');
}
const deadline = Date.now() + Number(args['budget-min']) * 60_000;
const chromiumPath = process.env.CHROMIUM_PATH;
const viewports = {
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false },
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true },
} as const;
const seedPaths = [
  '/',
  '/apps',
  '/hosts',
  '/services',
  '/network',
  '/backups',
  '/monitors',
  '/security',
  '/logs',
  '/actions',
  '/assistant',
  '/agents',
  '/settings',
];

type Issue = { kind: string; detail: string; shot?: string };
type Control = { key: string; n: number; label: string; global: boolean; row: boolean };
type Interaction = {
  combo: string;
  url: string;
  control: string;
  within?: string;
  outcome: string;
  issues: Issue[];
};

const runId = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(args.out ?? 'qa/out', `${new URL(base).hostname}-${runId}`);
const results: Interaction[] = [];
const pageIssues: { combo: string; url: string; issues: Issue[]; loadMs: number }[] = [];
const blockedWrites: { combo: string; url: string; control: string; request: string }[] = [];
const popups: { combo: string; url: string }[] = [];
/** Query parameters that pick a different view; every value is worth a visit. Other values are sampled. */
const viewParams = new Set(['tab']);
/** Per crawl (one queue per viewport and theme). */
const variants = new WeakMap<string[], Map<string, number>>();
const variantCap = 4;

/** Text that should never reach a user. */
const badText = /\b(undefined|NaN|\[object Object\]|Invalid Date|Infinity)\b|\bnull\b(?![-_])/;
const clickable = [
  'button:not([disabled])',
  'a[href]',
  '[role=button]',
  '[role=tab]',
  '[role=switch]',
  '[role=menuitem]',
  '[role=option]',
  'summary',
  'select',
  'input[type=checkbox]',
  'input[type=radio]',
].join(',');

async function password(): Promise<string | undefined> {
  if (!args.login) return;
  const env = await readFile(args.login.replace(/^~/, process.env.HOME ?? ''), 'utf8');
  const line = env.split('\n').find((l) => l.startsWith('LOGIN_PASSWORD='));
  return line?.slice('LOGIN_PASSWORD='.length).replace(/^['"]|['"]$/g, '');
}

async function newContext(browser: Browser, combo: string, secret?: string) {
  const [size, theme] = combo.split('-') as [keyof typeof viewports, string];
  const context = await browser.newContext({
    viewport: { width: viewports[size].width, height: viewports[size].height },
    isMobile: viewports[size].isMobile,
    hasTouch: viewports[size].hasTouch,
    serviceWorkers: 'block',
  });
  await context.addInitScript(
    ([dark]) => {
      localStorage.setItem('keepwatch.dark', dark);
      localStorage.setItem('keepwatch.reduced', 'true');
      localStorage.setItem('keepwatch.demo-banner.dismissed', 'true');
    },
    [String(theme === 'dark')],
  );
  // Copy buttons need the clipboard; browsers only grant it on secure or loopback origins.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }).catch(() => undefined);
  // Nothing outside Keepwatch is ever contacted: app links and new tabs to real services are aborted.
  await context.route(
    (u) => u.origin !== base && /^https?:/.test(u.protocol),
    (route) => route.abort('blockedbyclient'),
  );
  // Cover popups and early requests too, before per-page instrumentation is installed.
  if (!allowWrites)
    await context.route(`${base}/**`, (route) => {
      const req = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method()) || new URL(req.url()).pathname === '/api/auth/login')
        return route.continue();
      return route.abort('blockedbyclient');
    });
  // Tabs the app opens (window.open, target=_blank) are noted and closed; crawler pages have no opener.
  context.on('page', (p) => {
    void p.opener().then((o) => {
      if (!o) return;
      popups.push({ combo, url: p.url() });
      return p.close();
    });
  });
  if (secret) {
    const page = await context.newPage();
    await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.locator('input[type=password]').fill(secret, { timeout: 10_000 });
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15_000 });
    await page.close();
  }
  return context;
}

/** Per-page telemetry: console errors, failed requests and blocked writes since the last reset. */
function instrument(page: Page, combo: string, current: { control: string }) {
  const log = { console: [] as string[], http: [] as string[], blocked: [] as string[] };
  page.on('console', (m) => {
    if (m.type() === 'error') log.console.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => log.console.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.origin === base && r.status() >= 400 && !log.blocked.includes(`${r.request().method()} ${u.pathname}`))
      log.http.push(`${r.status()} ${r.request().method()} ${u.pathname}${u.search}`);
  });
  void page.route(`${base}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method());
    if (write && !allowWrites && u.pathname !== '/api/auth/login') {
      const request = `${req.method()} ${u.pathname}`;
      log.blocked.push(request);
      blockedWrites.push({ combo, url: page.url(), control: current.control, request });
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  return {
    take() {
      const taken = { console: [...log.console], http: [...log.http], blocked: [...log.blocked] };
      log.console.length = 0;
      log.http.length = 0;
      log.blocked.length = 0;
      return taken;
    },
  };
}

async function settle(page: Page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => undefined);
  // Give queries a moment, then wait (bounded) for spinners and skeletons to go.
  await page.waitForTimeout(250);
  await page
    .waitForFunction(() => !document.querySelector('.spin, .skeleton, [aria-busy=true]'), undefined, {
      timeout: 3_000,
    })
    .catch(() => undefined);
}

/** Lists visible controls inside `scope` with a stable key so they can be found again after reloads. */
async function controls(page: Page, scope: string): Promise<Control[]> {
  return page.evaluate(
    ([scopeSel, sel]) => {
      const root = document.querySelector(scopeSel) ?? document.body;
      const seen = new Map<string, number>();
      const out: { key: string; n: number; label: string; global: boolean; row: boolean }[] = [];
      for (const el of root.querySelectorAll<HTMLElement>(sel)) {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (r.width < 2 || r.height < 2 || style.visibility === 'hidden' || style.display === 'none') continue;
        if (scopeSel === 'body' && el.closest('[role=dialog]')) continue;
        // Links to the page already shown and the current item are expected to do nothing.
        const self = el.getAttribute('href');
        if (self && new URL(self, location.href).href.split('#')[0] === location.href.split('#')[0]) continue;
        // Never follow links out of Keepwatch (app tiles open real services). They are checked separately.
        if (self && new URL(self, location.href).origin !== location.origin) continue;
        if (['page', 'true'].includes(el.getAttribute('aria-current') ?? '')) continue;
        const text = (el.textContent || el.getAttribute('value') || '').replace(/\s+/g, ' ').trim().slice(0, 70);
        const aria = el.getAttribute('aria-label') ?? '';
        const href = el.getAttribute('href') ?? '';
        const key = `${el.tagName.toLowerCase()}|${el.getAttribute('role') ?? ''}|${aria}|${text}|${href}`;
        const n = seen.get(key) ?? 0;
        seen.set(key, n + 1);
        const global = !!el.closest('nav, header, .sidebar, .bottom-nav, .kw-shell-nav');
        // Rows: repeated list items whose label is mostly data, e.g. log lines, services, advisories.
        const row = !!el.closest('li, tr, [class*=row], [class*=event], [class*=item]') && text.length > 12;
        out.push({ key, n, label: aria || text || href || el.tagName, global, row });
      }
      return out;
    },
    [scope, clickable] as const,
  );
}

async function mark(page: Page, scope: string, c: Control) {
  return page.evaluate(
    ([scopeSel, sel, key, n]) => {
      for (const el of document.querySelectorAll('[data-qa-target]')) el.removeAttribute('data-qa-target');
      const root = document.querySelector(scopeSel) ?? document.body;
      let i = 0;
      for (const el of root.querySelectorAll<HTMLElement>(sel)) {
        if (scopeSel === 'body' && el.closest('[role=dialog]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        const text = (el.textContent || el.getAttribute('value') || '').replace(/\s+/g, ' ').trim().slice(0, 70);
        const k = `${el.tagName.toLowerCase()}|${el.getAttribute('role') ?? ''}|${el.getAttribute('aria-label') ?? ''}|${text}|${el.getAttribute('href') ?? ''}`;
        if (k !== key) continue;
        if (i++ === n) {
          el.setAttribute('data-qa-target', '1');
          return true;
        }
      }
      return false;
    },
    [scope, clickable, c.key, c.n] as const,
  );
}

/** A cheap fingerprint of what the user sees, to tell whether a click did anything. */
async function signature(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const states = [...document.querySelectorAll('[aria-expanded],[aria-pressed],[aria-selected],[aria-current]')]
      .map((e) =>
        ['aria-expanded', 'aria-pressed', 'aria-selected', 'aria-current'].map((a) => e.getAttribute(a)).join(''),
      )
      .join('|');
    // Markup, not just text: map zoom, highlights and toggles change attributes and classes.
    const text = `${document.documentElement.className}${(main as HTMLElement).innerHTML}`;
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    const inputs = [...document.querySelectorAll('input,select,textarea')]
      .map((e) => (e as HTMLInputElement).value + String((e as HTMLInputElement).checked))
      .join('|');
    return `${location.pathname}${location.search}#${h}#${states}#${inputs}#${document.querySelectorAll('[role=dialog]').length}#${document.querySelectorAll('.toast,[role=status],[role=alert]').length}`;
  });
}

async function pageChecks(page: Page) {
  return page.evaluate((badSource) => {
    const issues: { kind: string; detail: string }[] = [];
    const bad = new RegExp(badSource);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const hits = new Set<string>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent ?? '';
      const parent = n.parentElement;
      if (!parent || parent.closest('code, pre, script, style, [data-raw]')) continue;
      if (bad.test(t)) hits.add(t.trim().slice(0, 120));
    }
    for (const h of hits) issues.push({ kind: 'bad-text', detail: h });
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1)
      issues.push({ kind: 'horizontal-overflow', detail: `${doc.scrollWidth}px wide in ${doc.clientWidth}px` });
    for (const img of document.images)
      if (img.complete && img.naturalWidth === 0 && img.getBoundingClientRect().width > 0)
        issues.push({ kind: 'broken-image', detail: img.src });
    // Text clipped by its own box (ellipsis is intentional; hard overflow is not).
    for (const el of document.querySelectorAll<HTMLElement>('main button, main h1, main h2, main h3, main b')) {
      const s = getComputedStyle(el);
      if (s.overflow === 'visible' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
        const r = el.getBoundingClientRect();
        if (r.right > window.innerWidth + 1)
          issues.push({ kind: 'off-screen', detail: (el.textContent || el.tagName).slice(0, 80) });
      }
    }
    const main = document.querySelector('main') as HTMLElement | null;
    if (main && (main.textContent ?? '').trim().length < 20)
      issues.push({ kind: 'empty-page', detail: 'main has no content' });
    return issues;
  }, badText.source);
}

async function dialogChecks(page: Page) {
  return page.evaluate(() => {
    const d = [...document.querySelectorAll<HTMLElement>('[role=dialog]')].at(-1);
    if (!d) return null;
    const heading = d.querySelector('h1,h2,h3')?.textContent?.trim() ?? '';
    const body = (d.textContent ?? '').replace(heading, '').replace(/\s+/g, ' ').trim();
    const issues: { kind: string; detail: string }[] = [];
    if (body.length < 25) issues.push({ kind: 'empty-sheet', detail: `"${heading}" shows only "${body}"` });
    if (
      /something went wrong|could(?: not|n.t) (?:load|reach|find|read|start)|failed to (?:load|fetch)|not found|request failed|try again/i.test(
        body,
      )
    )
      issues.push({ kind: 'sheet-error-text', detail: `"${heading}": ${body.slice(0, 160)}` });
    const r = d.getBoundingClientRect();
    if (r.right > window.innerWidth + 1 || r.left < -1)
      issues.push({ kind: 'sheet-off-screen', detail: `"${heading}" ${Math.round(r.left)}..${Math.round(r.right)}` });
    return { label: d.getAttribute('aria-label') || heading, issues };
  });
}

async function shot(page: Page, name: string) {
  const file = join(outDir, 'shots', `${name.replace(/[^a-z0-9-]+/gi, '_').slice(0, 120)}.png`);
  await page.screenshot({ path: file, timeout: 10_000 }).catch(() => undefined);
  return file;
}

async function open(page: Page, url: string) {
  const started = Date.now();
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => null);
  await settle(page);
  return { ms: Date.now() - started, status: res?.status() ?? 0 };
}

function normal(raw: string) {
  const u = new URL(raw, base);
  if (u.origin !== base) return;
  if (u.pathname.startsWith('/api') || u.pathname === '/login') return;
  u.hash = '';
  return `${u.pathname}${u.search}`;
}

/** Queues a URL unless it is one more sample of a view already covered (e.g. the 300th `?focus=` value). */
function enqueue(queue: string[], visited: Set<string>, raw: string | undefined) {
  const path = raw && normal(raw);
  if (!path || visited.has(path) || queue.includes(path)) return;
  const u = new URL(path, base);
  const names = [...u.searchParams.keys()].sort();
  const kind = `${u.pathname}?${names.map((n) => (viewParams.has(n) ? `${n}=${u.searchParams.get(n)}` : n)).join('&')}`;
  const counts = variants.get(queue) ?? new Map<string, number>();
  variants.set(queue, counts);
  const seen = counts.get(kind) ?? 0;
  if (names.some((n) => !viewParams.has(n)) && seen >= variantCap) return;
  counts.set(kind, seen + 1);
  queue.push(path);
}

async function crawlCombo(context: BrowserContext, combo: string) {
  const shared = {
    queue: [...seedPaths],
    visited: new Set<string>(),
    doneGlobal: new Set<string>(),
    doneInner: new Set<string>(),
    states: 0,
    busy: 0,
  };
  // Host pages come from the API so every host is covered even if nothing links to it.
  const probe = await context.newPage();
  const hosts = await probe
    .goto(`${base}/api/hosts`, { timeout: 15_000 })
    .then((r) => r?.json() as Promise<{ id: string }[]>)
    .catch(() => []);
  await probe.close();
  for (const h of hosts ?? []) shared.queue.push(`/hosts/${encodeURIComponent(h.id)}`);
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(6, Number(args.workers))) }, () => worker(context, combo, shared)),
  );
}

async function worker(
  context: BrowserContext,
  combo: string,
  shared: {
    queue: string[];
    visited: Set<string>;
    doneGlobal: Set<string>;
    doneInner: Set<string>;
    states: number;
    busy: number;
  },
) {
  const page = await context.newPage();
  const current = { control: '' };
  const telemetry = instrument(page, combo, current);
  const { queue, visited } = shared;
  const sampleRows = combo !== 'desktop-light' || Number(args['row-sample']) > 0;
  const rowCap = Number(args['row-sample']) || 12;
  // Workers idle until the queue is empty and nobody can add to it any more.
  while (Date.now() < deadline && shared.states < Number(args['max-states'])) {
    const path = queue.shift();
    if (!path) {
      if (!shared.busy) break;
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (visited.has(path)) continue;
    visited.add(path);
    shared.states++;
    shared.busy++;
    try {
      await visit(page, telemetry, current, combo, path, shared, sampleRows, rowCap);
    } catch (e) {
      pageIssues.push({
        combo,
        url: path,
        issues: [{ kind: 'crawler-error', detail: String(e).slice(0, 200) }],
        loadMs: 0,
      });
    } finally {
      shared.busy--;
    }
  }
  await page.close();
}

async function visit(
  page: Page,
  telemetry: ReturnType<typeof instrument>,
  current: { control: string },
  combo: string,
  path: string,
  shared: { queue: string[]; visited: Set<string>; doneGlobal: Set<string>; doneInner: Set<string> },
  sampleRows: boolean,
  rowCap: number,
) {
  const { queue, visited, doneGlobal, doneInner } = shared;
  {
    const url = `${base}${path}`;
    const loaded = await open(page, url);
    const landed = normal(page.url());
    const first = telemetry.take();
    await page
      .waitForFunction(
        () => ((document.querySelector('main') as HTMLElement | null)?.textContent?.trim().length ?? 0) > 20,
        undefined,
        {
          timeout: 6_000,
        },
      )
      .catch(() => undefined);
    const issues: Issue[] = [...(await pageChecks(page))];
    if (loaded.ms > 3000) issues.push({ kind: 'slow-load', detail: `${loaded.ms} ms` });
    if (landed !== path && path !== '/') issues.push({ kind: 'redirected', detail: `${path} -> ${landed}` });
    for (const c of first.console) issues.push({ kind: 'console-error', detail: c });
    for (const h of first.http) issues.push({ kind: 'http-error', detail: h });
    if (issues.length) issues[0].shot = await shot(page, `${combo}-${path}-page`);
    pageIssues.push({ combo, url: path, issues, loadMs: loaded.ms });
    console.log(`[${combo}] ${path} (${loaded.ms} ms, ${issues.length} page issues)`);

    for (const raw of await page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href') ?? '')))
      enqueue(queue, visited, raw);

    // A URL that opens a sheet (e.g. ?service=…): the page behind it is covered by its own URL.
    if (await page.locator('[role=dialog]').count()) {
      const d = await dialogChecks(page);
      if (d?.issues.length)
        results.push({
          combo,
          url: path,
          control: '(opened by URL)',
          within: d.label,
          outcome: 'sheet',
          issues: d.issues,
        });
      const opener: Control = { key: '', n: 0, label: '(URL)', global: false, row: false };
      await crawlDialog(page, telemetry, current, combo, path, opener, d?.label ?? 'sheet', doneInner);
      return;
    }
    const list = await controls(page, 'body');
    const rowsSeen = new Map<string, number>();
    for (const c of list) {
      if (Date.now() > deadline) break;
      if (c.global) {
        if (doneGlobal.has(c.key)) continue;
        doneGlobal.add(c.key);
      }
      if (c.row && sampleRows) {
        const group = c.key.split('|').slice(0, 2).join('|');
        const seen = rowsSeen.get(group) ?? 0;
        rowsSeen.set(group, seen + 1);
        if (seen >= rowCap) continue;
      }
      await clickOne(page, telemetry, current, combo, path, c, queue, visited, doneInner).catch((e) =>
        results.push({
          combo,
          url: path,
          control: c.label,
          outcome: 'crawler error',
          issues: [{ kind: 'crawler-error', detail: String(e).slice(0, 200) }],
        }),
      );
    }
  }
}

async function restore(page: Page, path: string) {
  if (normal(page.url()) !== path) {
    // The app is a SPA: going back is much faster than a reload and restores the same state.
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8_000 }).catch(() => null);
    await settle(page);
  }
  if (normal(page.url()) !== path || (await page.locator('[role=dialog]').count())) await open(page, `${base}${path}`);
}

async function clickOne(
  page: Page,
  telemetry: ReturnType<typeof instrument>,
  current: { control: string },
  combo: string,
  path: string,
  c: Control,
  queue: string[],
  visited: Set<string>,
  doneInner: Set<string>,
) {
  await restore(page, path);
  current.control = c.label;
  if (!(await mark(page, 'body', c))) return; // gone after reload (live data changed)
  const before = await signature(page);
  telemetry.take();
  const issues: Issue[] = [];
  const target = page.locator('[data-qa-target]');
  const tag = await target.evaluate((e) => e.tagName.toLowerCase()).catch(() => '');
  try {
    if (tag === 'select') {
      const options = await target.evaluate((s) => [...(s as HTMLSelectElement).options].map((o) => o.value));
      for (const v of options) await target.selectOption(v, { timeout: 3_000 });
    } else {
      await target.click({ timeout: 4_000 });
    }
  } catch (e) {
    issues.push({ kind: 'click-failed', detail: String(e).split('\n')[0].slice(0, 200) });
  }
  await page.waitForTimeout(350);
  await settle(page);
  const after = await signature(page);
  const t = telemetry.take();
  const dialog = await dialogChecks(page);
  const moved = normal(page.url());
  let outcome = 'changed';
  if (t.blocked.length) outcome = `write blocked: ${t.blocked.join(', ')}`;
  else if (moved && moved !== path) outcome = `navigated ${moved}`;
  else if (dialog) outcome = `opened "${dialog.label}"`;
  else if (before === after && !issues.length) {
    outcome = 'no visible effect';
    issues.push({ kind: 'dead-click', detail: 'nothing changed on screen after clicking' });
  }
  if (moved && moved !== path) enqueue(queue, visited, moved);
  if (!t.blocked.length) {
    for (const x of t.console) issues.push({ kind: 'console-error', detail: x });
    for (const x of t.http) issues.push({ kind: 'http-error', detail: x });
  }
  if (dialog) issues.push(...dialog.issues);
  if (moved && moved !== path) {
    const landedIssues = await pageChecks(page);
    for (const i of landedIssues)
      if (i.kind === 'empty-page') issues.push({ ...i, detail: `after click: ${i.detail}` });
  }
  if (issues.length) issues[0].shot = await shot(page, `${combo}-${path}-${c.label}`);
  results.push({ combo, url: path, control: c.label, outcome, issues });

  if (dialog) {
    // Escape must close the sheet.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    if (await page.locator('[role=dialog]').count())
      results.push({
        combo,
        url: path,
        control: c.label,
        outcome: 'escape',
        issues: [{ kind: 'escape-no-close', detail: `"${dialog.label}" stayed open after Escape` }],
      });
    await crawlDialog(page, telemetry, current, combo, path, c, dialog.label, doneInner);
  }
}

/** Clicks every control inside a sheet once per sheet type, reopening the sheet each time. */
async function crawlDialog(
  page: Page,
  telemetry: ReturnType<typeof instrument>,
  current: { control: string },
  combo: string,
  path: string,
  opener: Control,
  label: string,
  doneInner: Set<string>,
) {
  const reopen = async () => {
    await open(page, `${base}${path}`);
    if (!opener.key) return (await page.locator('[role=dialog]').count()) > 0; // the URL opens the sheet
    if (!(await mark(page, 'body', opener))) return false;
    await page
      .locator('[data-qa-target]')
      .click({ timeout: 4_000 })
      .catch(() => undefined);
    await settle(page);
    return (await page.locator('[role=dialog]').count()) > 0;
  };
  if (!(await reopen())) return;
  const inner = await controls(page, '[role=dialog]:last-of-type');
  for (const c of inner) {
    const id = `${path.split('/')[1]}|${label}|${c.key.replace(/\d+/g, '#')}`;
    if (doneInner.has(id) || Date.now() > deadline) continue;
    doneInner.add(id);
    if (!(await page.locator('[role=dialog]').count()) && !(await reopen())) return;
    current.control = `${label} > ${c.label}`;
    if (!(await mark(page, '[role=dialog]:last-of-type', c))) continue;
    const before = await signature(page);
    telemetry.take();
    const issues: Issue[] = [];
    const target = page.locator('[data-qa-target]');
    const tag = await target.evaluate((e) => e.tagName.toLowerCase()).catch(() => '');
    try {
      if (tag === 'select') {
        for (const v of await target.evaluate((s) => [...(s as HTMLSelectElement).options].map((o) => o.value)))
          await target.selectOption(v, { timeout: 3_000 });
      } else await target.click({ timeout: 4_000 });
    } catch (e) {
      issues.push({ kind: 'click-failed', detail: String(e).split('\n')[0].slice(0, 200) });
    }
    await page.waitForTimeout(350);
    await settle(page);
    const t = telemetry.take();
    const after = await signature(page);
    const nested = await dialogChecks(page);
    const moved = normal(page.url());
    let outcome = 'changed';
    if (t.blocked.length) outcome = `write blocked: ${t.blocked.join(', ')}`;
    else if (moved && moved !== path) outcome = `navigated ${moved}`;
    else if (before === after && !issues.length) {
      outcome = 'no visible effect';
      issues.push({ kind: 'dead-click', detail: 'nothing changed after clicking inside the sheet' });
    }
    if (!t.blocked.length) {
      for (const x of t.console) issues.push({ kind: 'console-error', detail: x });
      for (const x of t.http) issues.push({ kind: 'http-error', detail: x });
    }
    if (nested && nested.label !== label) issues.push(...nested.issues);
    if (moved && moved !== path) {
      for (const i of await pageChecks(page))
        if (i.kind === 'empty-page') issues.push({ ...i, detail: `after click: ${i.detail}` });
    }
    if (issues.length) issues[0].shot = await shot(page, `${combo}-${path}-${label}-${c.label}`);
    results.push({ combo, url: path, control: c.label, within: label, outcome, issues });
    if (moved !== path || !(await page.locator('[role=dialog]').count())) await reopen();
  }
}

function report() {
  const all = [
    ...pageIssues.flatMap((p) => p.issues.map((i) => ({ ...i, combo: p.combo, url: p.url, control: '(page)' }))),
    ...results.flatMap((r) =>
      r.issues.map((i) => ({
        ...i,
        combo: r.combo,
        url: r.url,
        control: r.within ? `${r.within} > ${r.control}` : r.control,
      })),
    ),
  ];
  const groups = new Map<string, typeof all>();
  for (const i of all) {
    const k = `${i.kind}|${i.detail.replace(/\d+/g, '#').slice(0, 100)}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const lines = [
    `# UI crawl ${base}`,
    '',
    `Run ${runId}. Writes ${allowWrites ? 'allowed (test instance)' : 'blocked in the browser'}.`,
    '',
    `- Page states: ${pageIssues.length}`,
    `- Interactions: ${results.length} (${results.filter((r) => r.within).length} inside sheets)`,
    `- Writes blocked: ${blockedWrites.length}`,
    `- New tabs opened (closed, outside requests aborted): ${popups.length}`,
    `- Issue groups: ${groups.size}, occurrences: ${all.length}`,
    '',
    '## Issues (grouped)',
    '',
    '| Kind | Detail | Count | Example (combo, page, control) | Screenshot |',
    '|---|---|---|---|---|',
    ...[...groups.values()]
      .sort((a, b) => b.length - a.length)
      .map((g) => {
        const e = g[0];
        const s = g.find((x) => x.shot)?.shot ?? '';
        return `| ${e.kind} | ${e.detail.replace(/\|/g, '\\|').slice(0, 140)} | ${g.length} | ${e.combo} ${e.url} "${e.control.replace(/\|/g, '/').slice(0, 60)}" | ${s} |`;
      }),
    '',
    '## Coverage',
    '',
    '| Combo | Pages | Interactions | No effect | Blocked writes |',
    '|---|---|---|---|---|',
    ...[...new Set(pageIssues.map((p) => p.combo))].map((c) => {
      const r = results.filter((x) => x.combo === c);
      return `| ${c} | ${pageIssues.filter((p) => p.combo === c).length} | ${r.length} | ${r.filter((x) => x.outcome === 'no visible effect').length} | ${blockedWrites.filter((b) => b.combo === c).length} |`;
    }),
    '',
    '## Pages',
    '',
    ...[...new Set(pageIssues.map((p) => p.url))].map((u) => `- ${u}`),
  ];
  return lines.join('\n');
}

async function main() {
  await mkdir(join(outDir, 'shots'), { recursive: true });
  const secret = await password();
  const browser = await chromium.launch({ executablePath: chromiumPath });
  try {
    const combos = (args.combos ?? '').split(',').filter(Boolean);
    await Promise.all(
      combos.map(async (combo) => {
        const context = await newContext(browser, combo, secret);
        try {
          await crawlCombo(context, combo);
        } catch (e) {
          pageIssues.push({
            combo,
            url: '(crawler)',
            issues: [{ kind: 'crawler-crash', detail: String(e) }],
            loadMs: 0,
          });
        } finally {
          await context.close();
        }
      }),
    );
  } finally {
    await browser.close();
    await writeFile(
      join(outDir, 'results.json'),
      JSON.stringify({ pageIssues, results, blockedWrites, popups }, null, 1),
    );
    await writeFile(join(outDir, 'report.md'), report());
    console.log(`Report: ${join(outDir, 'report.md')}`);
  }
}

await main();
