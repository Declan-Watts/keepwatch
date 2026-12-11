import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { connect, isIP } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { App, Monitor, Status } from '@keepwatch/shared';
import { stableKey } from '../apps';
import { type Config, httpUrl } from '../config';
import type { CheckSample } from '../store/db';
import { calendarDay, DAY, epoch } from '../time';
import { batch } from './http';
import type { CheckResult, Collector } from './types';

type Spec = Pick<Monitor, 'id' | 'name' | 'kind' | 'target' | 'hostId'> & { appId?: string };
type Probe = { status: Status; responseMs?: number; certDays?: number };

function appSpecs(app: App): Spec[] {
  return [...new Set(app.urls.map(({ url }) => url))].map((target) => ({
    id: `check-${stableKey(JSON.stringify([app.id, target]))}`,
    name: app.name,
    kind: 'http',
    target,
    hostId: app.hostId,
    appId: app.id,
  }));
}

function checkHttp(target: string, signal: AbortSignal, now: Date): Promise<Probe> {
  const parsed = httpUrl.safeParse(target);
  if (!parsed.success) return Promise.resolve({ status: 'unknown' });
  return new Promise((resolve) => {
    const start = performance.now();
    const secure = new URL(target).protocol === 'https:';
    const request = (secure ? https : http)(
      target,
      {
        method: 'GET',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        agent: false,
      },
      (response) => {
        const certificate = secure ? (response.socket as TLSSocket).getPeerCertificate() : undefined;
        const expiry = Date.parse(certificate?.valid_to ?? '');
        const certDays = Number.isFinite(expiry) ? Math.floor((expiry - now.getTime()) / (DAY * 1000)) : undefined;
        const code = response.statusCode ?? 0;
        const responseMs = Math.round(performance.now() - start);
        const status =
          code < 200 || code >= 500
            ? 'down'
            : (code >= 400 && code !== 401 && code !== 403) || (certDays !== undefined && certDays < 14)
              ? 'warn'
              : 'ok';
        resolve({ status, responseMs, certDays });
        // Uptime and latency only need the headers. Avoid downloading the response body.
        response.destroy();
      },
    );
    request.on('error', () => resolve({ status: 'down' }));
    request.end();
  });
}

function checkTcp(target: string, signal: AbortSignal): Promise<Probe> {
  const match = /^(\[[0-9a-f:.]+\]|[a-zA-Z0-9._-]+):(\d+)$/.exec(target);
  const port = Number(match?.[2]);
  if (!match?.[1] || port < 1 || port > 65535) return Promise.resolve({ status: 'unknown' });
  const host = match[1].replace(/^\[|\]$/g, '');
  if (signal.aborted) return Promise.resolve({ status: 'unknown' });
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = connect({ host, port });
    const finish = (result: Probe) => {
      signal.removeEventListener('abort', abort);
      socket.destroy();
      resolve(result);
    };
    const abort = () => finish({ status: 'unknown' });
    signal.addEventListener('abort', abort, { once: true });
    socket.setTimeout(5000);
    socket.once('timeout', () => finish({ status: 'down' }));
    socket.once('error', () => finish({ status: 'down' }));
    socket.once('connect', () => finish({ status: 'ok', responseMs: Math.round(performance.now() - start) }));
  });
}

async function checkPing(target: string, signal: AbortSignal, ping: string | null): Promise<Probe> {
  if (!ping || (!isIP(target) && !/^[a-z0-9][a-z0-9.-]*$/i.test(target))) return { status: 'unknown' };
  try {
    const proc = Bun.spawn([ping, '-c1', '-W2', target], {
      stdout: 'pipe',
      stderr: 'ignore',
      signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      env: { ...process.env, LC_ALL: 'C' },
    });
    const result = await new Response(proc.stdout).text();
    const exit = await proc.exited;
    if (exit !== 0) return { status: 'down' };
    const response = /time[=<]([0-9.]+)\s*ms/.exec(result)?.[1];
    return { status: 'ok', responseMs: response ? Number(response) : undefined };
  } catch {
    return { status: 'unknown' };
  }
}

export function checksCollector(config: Config['collectors']['checks'], timeZone: string): Collector {
  const extra = config.extra.map(
    (spec): Spec => ({
      ...spec,
      id: `check-${stableKey(JSON.stringify([spec.name, spec.kind, spec.target]))}`,
    }),
  );
  return {
    id: 'checks',
    name: 'Uptime checks',
    kind: 'checks',
    intervalSeconds: config.interval,
    async run(ctx) {
      const specs = [...new Map([...ctx.apps().flatMap(appSpecs), ...extra].map((spec) => [spec.id, spec])).values()];
      const ping = specs.some(({ kind }) => kind === 'ping') ? Bun.which('ping') : null;
      const checks = await batch(specs, 12, async (spec): Promise<CheckResult> => {
        const result = await (spec.kind === 'http'
          ? checkHttp(spec.target, ctx.signal, ctx.now)
          : spec.kind === 'tcp'
            ? checkTcp(spec.target, ctx.signal)
            : checkPing(spec.target, ctx.signal, ping));
        return { ...spec, ...result, days: '', responseMs: result.responseMs ?? null };
      });
      const ts = epoch(ctx.now);
      const day = calendarDay(ctx.now, timeZone);
      return {
        checks,
        metrics: checks.flatMap(({ id, responseMs }) =>
          responseMs == null ? [] : [{ hostId: id, metric: 'latencyMs', ts, value: responseMs }],
        ),
        checkSamples: checks.flatMap(({ id, status }): CheckSample[] =>
          status === 'unknown' ? [] : [{ id, day, state: status === 'ok' ? 'u' : status === 'warn' ? 'd' : 'x' }],
        ),
        warning: specs.some(({ kind }) => kind === 'ping') && !ping ? 'Ping is unavailable' : undefined,
        items: `${checks.length} checks`,
      };
    },
  };
}
