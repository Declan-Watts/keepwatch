import { expect, test } from 'bun:test';
import { createGuestExec, NO_CONTAINER_EXEC, tail } from '../src/actions/guest-exec';
import { type GuestTarget, UnknownStateError } from '../src/actions/types';
import type { Fetch } from '../src/collectors/http';
import { parseConfig } from '../src/config';

const source = parseConfig(`
  collectors:
    proxmox:
      enabled: true
      url: https://orbit.example.test:8006/api2/json
      token_file: env:KEEPWATCH_FAKE_PVE_EXEC
`).collectors.proxmox;
if (!source.enabled) throw new Error('Invalid fixture config');
const proxmox = source;
process.env.KEEPWATCH_FAKE_PVE_EXEC = 'example@pve!exec=fixture-placeholder';

const vm: GuestTarget = { node: 'orbit', kind: 'qemu', vmid: 701, hostId: 'pve:qemu:701', name: 'alpha' };
const ct: GuestTarget = { node: 'orbit', kind: 'lxc', vmid: 702, hostId: 'pve:lxc:702', name: 'beta' };

function fake(handler: (method: string, path: string, body: unknown) => Response, graceMs = 0) {
  const calls: string[] = [];
  const fetcher: Fetch = async (target, options) => {
    const url = new URL(target);
    const path = url.pathname.slice('/api2/json'.length) + url.search;
    const method = options?.method ?? 'GET';
    calls.push(`${method} ${path}`);
    return handler(method, path, options?.body ? JSON.parse(String(options.body)) : undefined);
  };
  return { calls, exec: createGuestExec(proxmox, fetcher, { pollMs: 1, graceMs, settleMs: 200 }) };
}

test('available pings the QEMU agent; containers have no exec', async () => {
  const { calls, exec } = fake(() => Response.json({ data: {} }));
  expect(await exec.available(vm)).toBe(true);
  expect(await exec.available(ct)).toBe(false);
  expect(calls).toEqual(['POST /nodes/orbit/qemu/701/agent/ping']);

  const down = fake(() => new Response('agent not running', { status: 500 }));
  expect(await down.exec.available(vm)).toBe(false);
  await expect(down.exec.run(ct, ['true'], 1000)).rejects.toThrow(NO_CONTAINER_EXEC);
});

test('run sends argv, polls exec-status and returns output', async () => {
  let polls = 0;
  let sent: unknown;
  const { calls, exec } = fake((method, _path, body) => {
    if (method === 'POST') {
      sent = body;
      return Response.json({ data: { pid: 4242 } });
    }
    polls++;
    return Response.json({
      data: polls < 2 ? { exited: 0 } : { exited: 1, exitcode: 0, 'out-data': 'Filesystem  Size\n/dev/sda1 1T\n' },
    });
  });
  const result = await exec.run(vm, ['df', '-h', '/'], 5000);
  // The guest kills it at the deadline itself.
  expect(sent).toEqual({ command: ['timeout', '-k', '10', '5s', 'df', '-h', '/'] });
  expect(calls).toEqual([
    'POST /nodes/orbit/qemu/701/agent/exec',
    'GET /nodes/orbit/qemu/701/agent/exec-status?pid=4242',
    'GET /nodes/orbit/qemu/701/agent/exec-status?pid=4242',
  ]);
  expect(result).toEqual({ exitCode: 0, stdout: 'Filesystem  Size\n/dev/sda1 1T', stderr: '', truncated: false });
});

test('run is bounded: killed at the deadline it times out; still running after the grace it is unknown', async () => {
  const killed = fake((method) =>
    Response.json({ data: method === 'POST' ? { pid: 1 } : { exited: 1, exitcode: 124 } }),
  );
  await expect(killed.exec.run(vm, ['sleep', '999'], 1000)).rejects.toThrow('Command timed out after 1 s');
  await expect(killed.exec.run(vm, [], 20)).rejects.toThrow('Invalid command');

  // Never exits within deadline + grace: the step can't say what state the guest is in.
  let exitedAfter = Number.POSITIVE_INFINITY;
  let polls = 0;
  const stuck = fake((method) => {
    if (method === 'POST') return Response.json({ data: { pid: 2 } });
    polls++;
    return Response.json({ data: polls >= exitedAfter ? { exited: 1, exitcode: 0 } : { exited: 0 } });
  }, -1000);
  const error = await stuck.exec.run(vm, ['sleep', '999'], 20).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UnknownStateError);
  expect((error as Error).message).toBe('State unknown: check the guest');
  // Settles once the guest finally reports the command exited.
  exitedAfter = polls + 3;
  await (error as UnknownStateError).settled;
  expect(polls).toBeGreaterThanOrEqual(exitedAfter);
});

test('a lost exec reply is an unknown state; a 4xx means the command never started', async () => {
  let stopped = false;
  const reply = (post: () => Response) =>
    fake((method, path) => {
      if (method === 'POST') return post();
      if (path.endsWith('/status/current')) return Response.json({ data: { status: stopped ? 'stopped' : 'running' } });
      return Response.json({ data: { exited: 0 } });
    });
  const lost = reply(() => {
    throw new Error('connection reset');
  });
  const error = await lost.exec.run(vm, ['apt-get', 'upgrade'], 1000).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UnknownStateError);
  // Settles once Proxmox shows the guest stopped (nothing can still run).
  stopped = true;
  await (error as UnknownStateError).settled;
  expect(lost.calls).toContain('GET /nodes/orbit/qemu/701/status/current');

  // "unknown" (or anything but an explicit "stopped") proves nothing: the host stays locked until the cap.
  let status = 'unknown';
  const unsure = fake((method, path) => {
    if (method === 'POST') throw new Error('connection reset');
    if (path.endsWith('/status/current')) return Response.json({ data: { status } });
    return Response.json({ data: { exited: 0 } });
  });
  const unknown = (await unsure.exec.run(vm, ['true'], 1000).catch((e: unknown) => e)) as UnknownStateError;
  const started = Date.now();
  await unknown.settled;
  expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  status = 'stopped';

  stopped = false;
  const busy = reply(() => new Response('proxy error', { status: 502 }));
  expect(await busy.exec.run(vm, ['true'], 1000).catch((e: unknown) => e)).toBeInstanceOf(UnknownStateError);

  const refused = reply(() => new Response('no such agent', { status: 400 }));
  const plain = await refused.exec.run(vm, ['true'], 1000).catch((e: unknown) => e);
  expect(plain).toBeInstanceOf(Error);
  expect(plain).not.toBeInstanceOf(UnknownStateError);
});

test('long output keeps its tail and says it was cut', () => {
  expect(tail('a\nb\n', 10)).toEqual({ text: 'a\nb', cut: false });
  expect(tail('0123456789abc', 4)).toEqual({ text: '9abc', cut: true });
});
