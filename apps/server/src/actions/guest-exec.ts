/**
 * Runs commands inside QEMU guests through the guest agent (`agent/exec` + `agent/exec-status`). LXC has no exec API,
 * so containers report unavailable. Argv only, never a shell string. Owner: Builder G.
 *
 * Every command runs under `timeout -k 10 <secs>s` so the guest itself kills it at the deadline. If it still hasn't
 * exited after a grace period, the step fails with UnknownStateError and we keep watching it in the background. The
 * same when the `agent/exec` request gets no definite answer (network error, timeout, 5xx): the command may be
 * running. A 4xx means it never started.
 */
import { z } from 'zod';
import { type Fetch, SourceHttpError } from '../collectors/http';
import type { ProxmoxConfig } from '../collectors/proxmox';
import { CollectorError } from '../collectors/types';
import { guestPath, type PveOptions, type PveRequest, pveRequest, sleep } from './proxmox-writer';
import { type GuestExec, type GuestTarget, UnknownStateError } from './types';

export const NO_CONTAINER_EXEC = 'No exec for containers';
/** Output kept per stream. Callers that must see everything (inventories) refuse truncated output. */
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIMEOUT_MS = 30 * 60_000;
/** `timeout -k 10` needs up to 10 s after the deadline; allow a little more for the agent to report. */
const GRACE_MS = 20_000;

export interface GuestExecOptions extends PveOptions {
  /** How long past the deadline to wait for the guest to report the command exited. */
  graceMs?: number;
  /** After that, how long to keep watching before releasing the host anyway. */
  settleMs?: number;
}

/** The last `max` characters of a stream, and whether anything was cut. */
export function tail(text: string, max = MAX_OUTPUT) {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n$/, '');
  return clean.length > max ? { text: clean.slice(-max), cut: true } : { text: clean, cut: false };
}

const execStatus = z.object({
  exited: z.union([z.boolean(), z.number()]),
  exitcode: z.number().optional(),
  'out-data': z.string().optional(),
  'err-data': z.string().optional(),
  'out-truncated': z.union([z.boolean(), z.number()]).optional(),
  'err-truncated': z.union([z.boolean(), z.number()]).optional(),
});

export function guestExecFrom(request: PveRequest, options: GuestExecOptions = {}): GuestExec {
  const pollMs = options.pollMs ?? 1000;
  const graceMs = options.graceMs ?? GRACE_MS;
  const settleMs = options.settleMs ?? MAX_TIMEOUT_MS;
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
      const seconds = Math.max(1, Math.ceil(Math.min(timeoutMs, MAX_TIMEOUT_MS) / 1000));
      const command = ['timeout', '-k', '10', `${seconds}s`, ...argv];
      const started = await request('POST', `${path}/exec`, z.object({ pid: z.number().int() }), { command }).catch(
        (error: unknown) => {
          if (!(error instanceof CollectorError) || (error instanceof SourceHttpError && error.code < 500)) throw error;
          // No pid to poll: settled once Proxmox shows the guest stopped, or at the cap.
          const stopped = () =>
            request('GET', `${guestPath(target)}/status/current`, z.object({ status: z.string() })).then(
              // Only an explicit "stopped" proves nothing runs; "unknown" or a failed read keeps the host locked.
              (current) => current.status === 'stopped' || undefined,
              () => undefined,
            );
          throw new UnknownStateError(settled(stopped, pollMs, settleMs));
        },
      );
      const { pid } = started;
      /** The exit status once the guest reports it; undefined while running or when a poll fails. */
      const poll = () =>
        request('GET', `${path}/exec-status?pid=${pid}`, execStatus).then(
          (status) => (status.exited === true || status.exited === 1 ? status : undefined),
          () => undefined,
        );
      const deadline = Date.now() + seconds * 1000 + graceMs;
      for (;;) {
        const status = await poll();
        if (status) {
          // 124: `timeout` stopped it at the deadline, so nothing is left running.
          if (status.exitcode === 124) throw new Error(`Command timed out after ${seconds} s`);
          const out = tail(status['out-data'] ?? '');
          const err = tail(status['err-data'] ?? '');
          const agentCut = Boolean(status['out-truncated']) || Boolean(status['err-truncated']);
          return {
            exitCode: status.exitcode ?? -1,
            stdout: out.text,
            stderr: err.text,
            truncated: out.cut || err.cut || agentCut,
          };
        }
        if (Date.now() >= deadline) throw new UnknownStateError(settled(poll, pollMs, settleMs));
        await sleep(pollMs);
      }
    },
  };
}

/** Resolves once the command has exited, or after `settleMs` at most. */
async function settled(poll: () => Promise<unknown>, pollMs: number, settleMs: number) {
  const until = Date.now() + settleMs;
  while (Date.now() < until && !(await poll())) await sleep(pollMs);
}

export function createGuestExec(
  config: ProxmoxConfig,
  fetcher: Fetch = fetch,
  options: GuestExecOptions = {},
): GuestExec {
  return guestExecFrom(pveRequest(config, fetcher), options);
}

/** Why a guest can't run commands, for runbooks that mark a host `unavailable`. */
export function execUnavailable(target: GuestTarget | undefined) {
  if (!target) return 'Not a Proxmox guest';
  if (target.kind === 'lxc') return NO_CONTAINER_EXEC;
}
