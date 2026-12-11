/**
 * Actions (phase 3): the seams every runbook and the engine share. Lead-owned; builders implement against it.
 *
 * Safety model (see packages/shared/src/actions.ts): a runbook first builds a plan and changes nothing; the plan runs
 * only after the owner approves it (their own click) or decides an Approval (assistant/schedule requests). Nothing
 * runs unless config `actions.enabled` is true. ProxmoxWriter has no generic request method on purpose.
 */
import type { ActionPlan, HostDetail, PlanStep, Runbook, RunbookId, ServiceSummary } from '@keepwatch/shared';

export interface GuestTarget {
  node: string;
  kind: 'qemu' | 'lxc';
  vmid: number;
  hostId: string;
  name: string;
}

/** The only Proxmox writes Keepwatch can make. Owner: Builder G (actions/proxmox-writer.ts). Each returns a task UPID. */
export interface ProxmoxWriter {
  start(target: GuestTarget): Promise<string>;
  shutdown(target: GuestTarget, timeoutSeconds: number): Promise<string>;
  stop(target: GuestTarget): Promise<string>;
  snapshot(target: GuestTarget, name: string, description: string): Promise<string>;
  rollback(target: GuestTarget, name: string): Promise<string>;
  deleteSnapshot(target: GuestTarget, name: string): Promise<string>;
  /** `size` like "+250G" or "1000G"; grows only, never shrinks. */
  resizeDisk(target: GuestTarget, disk: string, size: string): Promise<void>;
  /** Hardware/config keys only (memory, cores…), never network or storage moves. */
  setConfig(target: GuestTarget, changes: Record<string, string | number>): Promise<void>;
  waitTask(node: string, upid: string, timeoutMs: number): Promise<{ ok: boolean; exit?: string }>;
}

/** Runs a command inside a guest (QEMU guest agent `agent/exec`, or `pct exec` equivalent for LXC). Owner: Builder G. */
export interface GuestExec {
  available(target: GuestTarget): Promise<boolean>;
  run(
    target: GuestTarget,
    argv: string[],
    timeoutMs: number,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface ActionContext {
  proxmox: ProxmoxWriter;
  guest: GuestExec;
  hosts(): HostDetail[];
  services(): ServiceSummary[];
  /** Map a Keepwatch host id to a Proxmox guest (undefined for non-guests). */
  target(hostId: string): GuestTarget | undefined;
  now(): Date;
  signal: AbortSignal;
  /** Append a line to the running step's output. */
  log(line: string): void;
}

export interface ExecStep {
  /** ≤ 6 words. */
  label: string;
  where: PlanStep['where'];
  /** Shown in the preview. Never contains secrets. */
  command?: string;
  run(ctx: ActionContext): Promise<void>;
  /** Undo this step if a later one fails (e.g. roll back to the snapshot). */
  undo?(ctx: ActionContext): Promise<void>;
}

export interface PlannedRunbook {
  plan: Omit<ActionPlan, 'id' | 'expiresAt'>;
  steps: ExecStep[];
  /** Name of the `kw-` snapshot this run takes, so the engine can offer rollback and clean it up later. */
  snapshot?: string;
  /** ≤ 6 words for the finished run ("750 → 1000 GB"). */
  result?: (ctx: ActionContext) => Promise<string | undefined>;
}

export interface RunbookImpl {
  id: RunbookId;
  /** Static description + which hosts it can run on now (and why not, via `unavailable`). */
  describe(ctx: Pick<ActionContext, 'hosts' | 'services' | 'target'>): Runbook;
  /** Build a plan and its steps. Read-only: may inspect (incl. dry runs via GuestExec), must not change anything. */
  plan(ctx: ActionContext, hostId: string, params: Record<string, string | number | string[]>): Promise<PlannedRunbook>;
}
