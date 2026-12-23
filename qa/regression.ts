/** Browser tests against a fresh in-memory demo. Run after building apps/web. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { createApi } from '../apps/server/src/api';
import { parseConfig } from '../apps/server/src/config';
import { LogStore } from '../apps/server/src/store/logs';
import { Keepwatch } from '../apps/server/src/store/snapshot';
import type { ActionsView } from '../packages/shared/src';

function seedLogs(watch: Keepwatch) {
  const store = new LogStore('', true);
  const now = Date.parse('2026-01-02T00:00:00Z');
  const base = { hostId: 'media', source: 'fixture' };
  store.add(
    [
      ...Array.from({ length: 48 }, (_, i) => ({
        ...base,
        id: `i${i}`,
        message: `Interval ${i}`,
        level: 'info' as const,
        time: new Date(now - (48 - i) * 1_800_000).toISOString(),
      })),
      ...Array.from({ length: 205 }, (_, i) => ({
        ...base,
        id: `e${i}`,
        message: `Failure ${i}`,
        level: 'error' as const,
        time: new Date(now - 1).toISOString(),
      })),
    ],
    now,
  );
  watch.logs = (query) => store.query(query, now);
  return store;
}

async function logs(page: Page) {
  await page.clock.install();
  await page.goto('/logs');
  const bars = page.locator('.olog-bars button');
  const events = page.locator('.olog-event');
  await events.nth(199).waitFor();
  assert.equal(await bars.count(), 48);
  await page.getByRole('button', { name: 'Info 48', exact: true }).click();
  await events.filter({ hasText: 'Interval 0' }).waitFor();
  assert.equal(await events.count(), 48);
  for (let i = 0; i < 48; i++) {
    if (!i) await bars.first().click();
    else {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
    }
    await events.locator('code').getByText(`Interval ${i}`, { exact: true }).waitFor();
    assert.equal(await events.count(), 1);
    assert.equal(await bars.nth(i).getAttribute('aria-pressed'), 'true');
  }
  assert.match((await events.locator('small').first().textContent()) ?? '', /1 Jan/);
  await page.getByRole('button', { name: 'All 206', exact: true }).click();
  await page.getByRole('button', { name: 'Load more' }).click();
  await events.nth(205).waitFor();
  assert.equal(new Set(await events.locator('code').allTextContents()).size, 206);
  // Stop the clock so even a slow CI worker can attempt the click before the debounce fires.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  try {
    await page.getByRole('searchbox', { name: 'Search logs' }).fill('no-such-event');
    assert(await bars.first().isDisabled());
    await bars.first().evaluate((bar) => (bar as HTMLButtonElement).click());
    await page.clock.fastForward(201);
  } finally {
    await page.clock.resume();
  }
  await page.getByText('No matching lines', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'All 0', exact: true }).waitFor();
  assert.equal(await page.locator('.olog-bars [aria-pressed="true"]').count(), 0);
  assert(await bars.first().isEnabled());
  await page.goto('/logs?host=edge');
  await page.getByText(/No logs received from edge/).waitFor();
}

async function apps(page: Page, watch: Keepwatch, manual: boolean) {
  await page.goto('/apps');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add app', exact: true }).click();
  const add = dialog.getByRole('button', { name: 'Add', exact: true });
  await add.click();
  await dialog.getByText('Enter a name and URL.').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'app-name');
  await page.fill('#app-name', 'Test portal');
  await page.fill('#app-url', 'portal.example.test:8443');
  await page.selectOption('#app-host', 'media');
  await add.click();
  await page.getByRole('button', { name: 'Test portal details' }).click();
  await dialog.getByRole('button', { name: 'Edit app' }).click();
  await page.fill('#app-name', 'Renamed portal');
  await page.fill('#app-url', 'https://changed.example.test');
  await page.selectOption('#app-host', '');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.getByText('https://changed.example.test', { exact: true }).waitFor();
  await page.reload();
  await dialog.getByText('https://changed.example.test', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Edit app' }).click();
  assert.equal(await page.inputValue('#app-host'), '');
  assert.equal(await page.inputValue('#app-name'), 'Renamed portal');
  const suggestion = watch.read().apps.suggestions.find((item) => item.name === 'Matter server');
  assert(suggestion?.url);
  if (manual) delete suggestion.url;
  await page.goto('/apps');
  await page.getByRole('button', { name: /Review .* new apps/ }).click();
  await dialog.getByText('Matter server', { exact: true }).click();
  const accept = dialog.getByRole('button', { name: 'Add selected' });
  if (manual) {
    assert(await accept.isDisabled());
    await dialog.getByLabel('URL for Matter server').fill('https://matter.example.test');
  }
  await accept.click();
  await dialog.getByText('Matter server', { exact: true }).waitFor({ state: 'hidden' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Open Matter server', exact: true }).waitFor();
  const accepted = watch.read().apps.apps.find((app) => app.name === 'Matter server');
  assert.equal(accepted?.urls[0]?.url, manual ? 'https://matter.example.test' : suggestion.url);
}

async function actions(page: Page, _watch: Keepwatch, discover: boolean) {
  // Exercise both the prefilled demo list and on-demand discovery, including an empty second host.
  if (discover) {
    await page.route('/api/actions', async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const view = (await response.json()) as ActionsView;
      const book = view.runbooks.find((r) => r.id === 'update-containers');
      assert(book?.params[0]);
      delete book.params[0].hostOptions;
      book.targets.push('devbox');
      await route.fulfill({ response, json: view });
    });
  }
  await page.goto('/actions?runbook=update-containers&host=media');
  await page.selectOption('#rbp-project', 'requests');
  if (discover) {
    await page.locator('.hpick').getByText('devbox', { exact: true }).click();
    await page.getByText('No supported Compose projects found on this host').waitFor();
    assert(await page.getByRole('button', { name: 'Preview', exact: true }).isDisabled());
    await page.locator('.hpick').getByText('media', { exact: true }).click();
    assert.equal(await page.inputValue('#rbp-project'), '');
    await page.selectOption('#rbp-project', 'requests');
    await page.unroute('/api/actions');
  }
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByText('docker compose -p requests pull', { exact: true }).waitFor();

  await page.goto('/actions?tab=schedules');
  await page.getByRole('button', { name: 'Pause schedule' }).click();
  await page.getByRole('button', { name: 'Resume schedule' }).waitFor();
  await page.getByRole('button', { name: /Edit schedule for/ }).click();
  assert.equal(await page.inputValue('#rbp-off'), '23:30');
  await page.fill('#rbp-off', '22:15');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByText(/Stop games at 22:15/).waitFor();
  let runs = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/actions/run') runs++;
  });
  await page.getByRole('button', { name: 'Approve & run' }).evaluate((el) => {
    if (!(el instanceof HTMLButtonElement) || el.disabled) throw Error('Approval unavailable');
    el.click();
    el.click();
  });
  await page.getByRole('button', { name: 'View schedules' }).click();
  assert.equal(runs, 1);
  await page.reload();
  await page.getByText('22:15 – 07:00').waitFor();
  await page.getByRole('button', { name: 'Resume schedule' }).waitFor();
}

async function charts(page: Page) {
  for (const [host, unit] of [
    ['devbox', '%'],
    ['edge', 'ms'],
  ] as const) {
    await page.goto(`/hosts/${host}?tab=metrics`);
    const drift = page.locator('.kw-drift-history .kw-history');
    for (const [range, axis] of [
      ['24h', '24 h'],
      ['7d', '7 d'],
      ['30d', '30 d'],
      ['90d', '90 d'],
      ['1y', '364 d'],
    ] as const) {
      await page.locator('.kw-range').getByText(range, { exact: true }).click();
      await drift.getByText(`${axis} ago`, { exact: true }).waitFor();
      assert.ok((await drift.textContent())?.includes(unit));
      await drift.locator('svg').first().waitFor();
    }
  }
}

async function backups(page: Page, watch: Keepwatch) {
  // The standard demo has a configured cloud destination for every item.
  const archive = watch.read().backups.items.find((item) => item.name === 'archive');
  assert(archive);
  archive.cloudReady = false;
  await page.goto('/backups');
  await page.getByRole('button', { name: 'No copy · 3', exact: true }).click();
  assert.equal(await page.locator('.kw-backup-row').count(), 3);
  assert.equal(await page.locator('.kw-backup-row').getByText('Unknown').count(), 0);
  await page.locator('.kw-cloud-help').getByText('Set up').click();
  await page.getByText('Set up cloud backup').waitFor();
  assert.doesNotMatch((await page.getByRole('dialog').textContent()) ?? '', /\bcrit\b/);
}

async function missingTargets(base: string) {
  const dir = await mkdtemp(join(tmpdir(), 'keepwatch-verify-'));
  try {
    const config = join(dir, 'config.yaml');
    const out = join(dir, 'report.md');
    const hosts = [{ host_id: 'missing-ssh', ssh: 'unreachable.example.test' }];
    await writeFile(config, JSON.stringify({ collectors: { security: { hosts } } }));
    const command = [process.execPath, 'qa/verify-data.ts', '--base', base, '--config', config, '--out', out];
    const check = Bun.spawn([...command, '--local', 'missing-local'], { stdout: 'ignore', stderr: 'inherit' });
    assert.equal(await check.exited, 1);
    const report = await readFile(out, 'utf8');
    assert.match(report, /missing-local .*--local .*Host ID missing from API .*Skipped .*MISMATCH/);
    assert.match(report, /missing-ssh .*SSH .*Host ID missing from API .*Skipped .*note/);
    assert(!report.includes('unreachable.example.test'));
    console.log('Missing local and SSH host reporting passed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function run(browser: Browser, phone: boolean) {
  const watch = new Keepwatch(parseConfig('mode: demo'), { memory: true });
  const store = seedLogs(watch);
  const api = createApi(watch);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 60,
    fetch: (req) => api.fetch(req, { clientIp: '127.0.0.1' }),
  });
  const baseURL = server.url.origin;
  const context = await browser.newContext({
    baseURL,
    timezoneId: 'UTC',
    serviceWorkers: 'block',
    isMobile: phone,
    hasTouch: phone,
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  await context.addInitScript((dark) => {
    localStorage.setItem('keepwatch.dark', String(dark));
    localStorage.setItem('keepwatch.reduced', 'true');
  }, phone);
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (c) => {
    if (c.type() === 'error') errors.push(c.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
  });
  try {
    if (!phone) await missingTargets(baseURL);
    for (const check of [logs, apps, actions, charts, backups]) {
      await check(page, watch, phone);
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      console.log(phone ? 'phone dark' : 'desktop light', check.name, 'passed');
    }
    const host = watch.host('devbox');
    assert(host);
    for (const value of [0, 34, undefined]) {
      host.cpuPct = value;
      await page.goto('/hosts/devbox');
      const cpu = page.locator('button.kw-host-metric').filter({ hasText: 'Current load' });
      assert.equal(await cpu.locator('strong').textContent(), value == null ? '—' : `${value}%`);
    }
    if (!phone) {
      await page.getByRole('button', { name: 'Switch to dark mode' }).click();
      await page.getByRole('button', { name: 'Switch to light mode' }).click();
    }
    assert.deepEqual(errors, []);
    console.log('CPU readings and appearance passed');
  } catch (error) {
    console.error(page.url(), errors, (await page.locator('body').textContent())?.slice(-1100));
    throw error;
  } finally {
    await context.close();
    await server.stop(true);
    store.close();
    await watch.close();
  }
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await run(browser, false);
  await run(browser, true);
} finally {
  await browser.close();
}
