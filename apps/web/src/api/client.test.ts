import { afterAll, describe, expect, it } from 'bun:test';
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
