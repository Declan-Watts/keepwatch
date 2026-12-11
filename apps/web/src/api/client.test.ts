import { afterAll, describe, expect, it } from 'bun:test';
import { actionErrorText, actionsApi } from './actionsClient';
import { apiClient, getDemoSet, getDemoSource, getRuntimeMode, isBrowserDemo, setDemoSet } from './client';

const realFetch = globalThis.fetch;
const calls: { url: string; method: string; body?: string }[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
  if (url === '/api/health') return json({ ok: true, version: '9.9.9', mode: 'demo' });
  if (url === '/api/demo') return json({ ok: true, set: 'incident' });
  if (url === '/api/actions/plan') return json({ id: 'plan-1', steps: [] });
  if (url === '/api/actions/run') return json({ error: 'Actions are off' }, 403);
  if (url === '/api/actions/runs/r%2F1/cancel') return json({ id: 'r/1', status: 'cancelled' });
  if (url === '/api/approvals/appr-1') return json({ id: 'appr-1', status: 'approved' });
  if (url === '/api/assistant/tools/vm.start') return json({ name: 'vm.start', enabled: false });
  return json({ error: 'Not found' }, 404);
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('server demo mode', () => {
  it('reads the mode from /api/health', async () => {
    expect(getDemoSource()).toBeNull();
    await apiClient.getHealth();
    expect(getRuntimeMode()).toBe('demo');
    expect(getDemoSource()).toBe('server');
    expect(isBrowserDemo()).toBe(false);
  });

  it('switches the scenario on the server', async () => {
    await setDemoSet('incident');
    const post = calls.find((c) => c.url === '/api/demo');
    expect(post?.method).toBe('POST');
    expect(JSON.parse(post?.body ?? '{}')).toEqual({ set: 'incident' });
    expect(getDemoSet()).toBe('incident');
  });

  it('keeps server errors real instead of swapping in browser fixtures', async () => {
    await expect(apiClient.getHostDetail('nas:missing')).rejects.toThrow('API 404');
    expect(isBrowserDemo()).toBe(false);
    expect(getDemoSource()).toBe('server');
  });
});

describe('actions api', () => {
  const last = () => calls.at(-1);

  it('posts a plan request as JSON', async () => {
    await actionsApi.plan({ runbookId: 'grow-disk', hostId: 'devbox', params: { size: 1000 } });
    expect(last()?.method).toBe('POST');
    expect(JSON.parse(last()?.body ?? '{}')).toEqual({
      runbookId: 'grow-disk',
      hostId: 'devbox',
      params: { size: 1000 },
    });
  });

  it('surfaces the server reason when running is refused, without falling back to demo data', async () => {
    const err = await actionsApi.run('plan-1').catch((e: unknown) => e);
    expect(actionErrorText(err)).toBe('Actions are off');
    expect(JSON.parse(last()?.body ?? '{}')).toEqual({ planId: 'plan-1' });
    expect(isBrowserDemo()).toBe(false);
  });

  it('encodes run ids and sends cancel, decide and tool switch calls', async () => {
    expect((await actionsApi.cancel('r/1')).status).toBe('cancelled');
    expect(last()?.method).toBe('POST');

    await actionsApi.decide('appr-1', 'approve');
    expect(JSON.parse(last()?.body ?? '{}')).toEqual({ decision: 'approve' });

    await actionsApi.setTool('vm.start', false);
    expect(last()?.method).toBe('PATCH');
    expect(JSON.parse(last()?.body ?? '{}')).toEqual({ enabled: false });
  });
});
