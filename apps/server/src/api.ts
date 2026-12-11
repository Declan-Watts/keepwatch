import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiRoutes, KeepwatchEvent } from '@keepwatch/shared';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { serveStatic } from 'hono/bun';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import metadata from '../package.json';
import { appInput, appPatch } from './config';
import { handleMcpHttp } from './mcp';
import type { Keepwatch } from './store/snapshot';

const devOrigins = ['http://localhost:8763', 'http://127.0.0.1:8763', 'http://[::1]:8763'];
const demoInput = z.object({ set: z.enum(['typical', 'incident']) });
const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const notFound = { error: 'Not found' };
const invalid = { error: 'Invalid request body' };

async function json(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return;
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

export function createApi(watch: Keepwatch, dist = webRoot) {
  const api = new Hono();
  const checkOrigin = (request: Request) => {
    const origin = request.headers.get('origin');
    return !origin || devOrigins.includes(origin) || origin === new URL(request.url).origin;
  };
  const checkHost = (request: Request) => localHost.test(request.headers.get('host') ?? new URL(request.url).host);
  api.use('/api/*', cors({ origin: devOrigins, allowMethods: ['GET', 'POST', 'PATCH', 'OPTIONS'] }));
  api.use('/api/*', async (c, next) => {
    const request = c.req.raw;
    if (!checkHost(request) || !checkOrigin(request)) return c.json({ error: 'Request origin is not allowed' }, 403);
    await next();
  });
  api.use('/api/*', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'Request is too large' }, 413) }));

  api.get('/api/health', (c) =>
    c.json({
      ok: true,
      version: metadata.version,
      mode: watch.config.mode,
    } satisfies ApiRoutes['GET /api/health']),
  );
  api.get('/api/overview', (c) => c.json(watch.read().overview));
  api.get('/api/hosts', (c) => c.json(watch.read().hosts));
  api.get('/api/hosts/:id', (c) => {
    const host = watch.host(c.req.param('id'));
    return host ? c.json(host) : c.json(notFound, 404);
  });
  api.get('/api/services', (c) => c.json(watch.read().services));
  api.get('/api/apps', (c) => c.json(watch.read().apps));
  api.post('/api/apps', async (c) => {
    const body = appInput.safeParse(await json(c.req.raw));
    return body.success ? c.json(watch.addApp(body.data), 201) : c.json(invalid, 400);
  });
  api.patch('/api/apps/:id', async (c) => {
    const body = appPatch.safeParse(await json(c.req.raw));
    if (!body.success) return c.json(invalid, 400);
    const app = watch.patchApp(c.req.param('id'), body.data);
    return app ? c.json(app) : c.json(notFound, 404);
  });
  api.post('/api/apps/suggestions/:id/accept', (c) => {
    const app = watch.accept(c.req.param('id'));
    return app ? c.json(app) : c.json(notFound, 404);
  });
  api.post('/api/apps/suggestions/:id/ignore', (c) =>
    watch.ignore(c.req.param('id'))
      ? c.json({ ok: true } satisfies ApiRoutes['POST /api/apps/suggestions/:id/ignore'])
      : c.json(notFound, 404),
  );
  api.post('/api/demo', async (c) => {
    if (watch.config.mode !== 'demo') return c.json(notFound, 404);
    const body = demoInput.safeParse(await json(c.req.raw));
    if (!body.success) return c.json(invalid, 400);
    watch.switchDemo(body.data.set);
    return c.json({ ok: true, set: body.data.set });
  });
  api.get('/api/monitors', (c) => c.json(watch.read().monitors));
  api.get('/api/backups', (c) => c.json(watch.read().backups));
  api.get('/api/findings', (c) => c.json(watch.read().findings));
  api.get('/api/collectors', (c) => c.json(watch.read().collectors));
  api.get('/api/events', (c) => {
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const send = (event: KeepwatchEvent) => stream.writeSSE({ data: JSON.stringify(event) });
      const unsubscribe = watch.subscribe((event) => {
        void send(event).catch(() => stream.abort());
      });
      const heartbeat = setInterval(() => {
        void stream.write(': keepalive\n\n').catch(() => stream.abort());
      }, 15_000);
      try {
        await new Promise<void>((resolve) => {
          stream.onAbort(resolve);
          void stream.write(': connected\n\n').catch(() => stream.abort());
        });
      } finally {
        clearInterval(heartbeat);
        unsubscribe();
      }
    });
  });
  api.all('/api/*', (c) => c.json(notFound, 404));
  api.all(watch.config.mcp.http_path, bodyLimit({ maxSize: 256 * 1024 }), (c) => {
    if (!watch.config.mcp.enabled) return c.json(notFound, 404);
    if (!checkHost(c.req.raw) || !checkOrigin(c.req.raw))
      return c.json({ error: 'Request origin is not allowed' }, 403);
    return handleMcpHttp(watch, c.req.raw);
  });
  if (existsSync(join(dist, 'index.html'))) {
    api.get('*', serveStatic({ root: dist }));
    api.get('*', async (c) => {
      if (c.req.header('accept')?.includes('text/html')) {
        return c.html(await Bun.file(join(dist, 'index.html')).text());
      }
      return c.notFound();
    });
  }
  api.onError((_error, c) => c.json({ error: 'Keepwatch request failed' }, 500));
  return api;
}
