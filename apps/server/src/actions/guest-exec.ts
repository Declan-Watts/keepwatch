/**
 * Runs commands inside QEMU guests through the guest agent (`agent/exec` + `agent/exec-status`). LXC has no exec API,
 * so containers report unavailable. Argv only, never a shell string. Owner: Builder G.
 */
import { z } from 'zod';
import type { Fetch } from '../collectors/http';
import type { ProxmoxConfig } from '../collectors/proxmox';
import { guestPath, type PveOptions, type PveRequest, pveRequest, sleep } from './proxmox-writer';
import type { GuestExec, GuestTarget } from './types';

export const NO_CONTAINER_EXEC = 'No exec for containers';
const MAX_LINES = 200;
const MAX_TIMEOUT_MS = 30 * 60_000;

/** Keep the last ~200 lines of output. */
export function lastLines(text: string, max = MAX_LINES) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  return lines.length > max ? lines.slice(-max).join('\n') : lines.join('\n');
}

const execStatus = z.object({
  exited: z.union([z.boolean(), z.number()]),
  exitcode: z.number().optional(),
  'out-data': z.string().optional(),
  'err-data': z.string().optional(),
});

export function guestExecFrom(request: PveRequest, options: PveOptions = {}): GuestExec {
  const pollMs = options.pollMs ?? 1000;
  return {
    async available(target) {
      if (target.kind !== 'qemu') return false;
      try {
        await request('POST', `${guestPath(target)}/agent/ping`, z.unknown());
        return true;
      } catch {
        return false;
      }
    },
    async run(target, argv, timeoutMs) {
      if (target.kind !== 'qemu') throw new Error(NO_CONTAINER_EXEC);
      if (!argv.length || argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
        throw new Error('Invalid command');
      }
      const path = `${guestPath(target)}/agent`;
      const { pid } = await request('POST', `${path}/exec`, z.object({ pid: z.number().int() }), { command: argv });
      const deadline = Date.now() + Math.min(Math.max(timeoutMs, 0), MAX_TIMEOUT_MS);
      for (;;) {
        const status = await request('GET', `${path}/exec-status?pid=${pid}`, execStatus);
        if (status.exited === true || status.exited === 1) {
          return {
            exitCode: status.exitcode ?? -1,
            stdout: lastLines(status['out-data'] ?? ''),
            stderr: lastLines(status['err-data'] ?? ''),
          };
        }
        if (Date.now() >= deadline) throw new Error(`Command timed out after ${Math.round(timeoutMs / 1000)} s`);
        await sleep(pollMs);
      }
    },
  };
}

export function createGuestExec(config: ProxmoxConfig, fetcher: Fetch = fetch, options: PveOptions = {}): GuestExec {
  return guestExecFrom(pveRequest(config, fetcher), options);
}

/** Why a guest can't run commands, for runbooks that mark a host `unavailable`. */
export function execUnavailable(target: GuestTarget | undefined) {
  if (!target) return 'Not a Proxmox guest';
  if (target.kind === 'lxc') return NO_CONTAINER_EXEC;
}
