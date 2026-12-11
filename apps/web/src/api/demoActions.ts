/**
 * Browser-demo handlers for actions, approvals, the assistant and agents (no server). Runs are simulated client-side
 * from their start time (see simulateRun), so nothing keeps timers alive. Invented data only.
 */
import type { DemoSet } from '@keepwatch/fixtures';
import * as fixtures from '@keepwatch/fixtures/actions';
import type {
  ActionPlan,
  ActionRun,
  ActionsView,
  AgentsView,
  Approval,
  AssistantView,
  McpTool,
  RunbookId,
} from '@keepwatch/shared';
import { simulateRun } from '../lib/runFlow';
import { demoCloudPlan, demoCloudRunbook, finishDemoCloud } from './demoCloud';

/** What each demo step would run, shown mono in the plan preview. Invented ids and paths. */
const DEMO_COMMANDS: Partial<Record<RunbookId, string[]>> = {
  'apply-pending': [
    'qm snapshot 104 kw-pre-apply',
    'qm shutdown 104 --timeout 120',
    'qm start 104',
    'fstrim -av',
    'curl -sf :32400/identity',
  ],
  'grow-disk': [
    'qm snapshot 122 kw-pre-grow',
    'qm resize 122 scsi0 1000G',
    'growpart /dev/sda 3',
    'pvresize /dev/sda3',
    'lvextend -l +100%FREE ubuntu-vg/root',
    'resize2fs /dev/ubuntu-vg/root',
  ],
  'free-space': [
    'docker system df',
    'docker image prune -af --filter until=168h',
    'docker builder prune -af',
    'journalctl --vacuum-time=14d',
    'apt-get clean',
  ],
  'update-containers': [
    'qm snapshot 104 kw-pre-update',
    'docker compose -p media pull',
    'docker compose -p media up -d',
    'docker ps --filter health=healthy',
  ],
  'restart-container': ['docker restart plex'],
  'run-command': ['sh -c "apt update && apt upgrade -y"'],
  'start-guest': ['qm set 104 --memory 12288', 'qm start 104'],
};

interface DemoRun {
  run: ActionRun;
  plan: ActionPlan;
  startedMs: number;
  /** Set once the run's demo side effects (cloud switch, job row) were applied. */
  settled?: boolean;
}

interface DemoActionsState {
  plans: Map<string, ActionPlan>;
  runs: Map<string, DemoRun>;
  decisions: Map<string, Approval['status']>;
  tools: Map<string, boolean>;
  seq: number;
}

const fresh = (): DemoActionsState => ({
  plans: new Map(),
  runs: new Map(),
  decisions: new Map(),
  tools: new Map(),
  seq: 0,
});
const state: Record<DemoSet, DemoActionsState> = { typical: fresh(), incident: fresh() };

export class DemoActionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function current(set: DemoSet, id: string, nowMs: number): ActionRun | undefined {
  const r = state[set].runs.get(id);
  if (!r) return undefined;
  r.run = simulateRun(r.run, r.plan, r.startedMs, nowMs);
  if (!r.settled && r.run.status === 'done' && r.plan.runbookId === 'cloud-backup') {
    r.settled = true;
    const result = finishDemoCloud(set, r.plan, r.run);
    if (result) r.run = { ...r.run, result };
  }
  return r.run;
}

export function getDemoActions(set: DemoSet, nowMs = Date.now()): ActionsView {
  const view = fixtures.actions(set);
  const mine = [...state[set].runs.keys()].reverse().flatMap((id) => current(set, id, nowMs) ?? []);
  const runbooks = view.runbooks.some((r) => r.id === 'cloud-backup')
    ? view.runbooks
    : [...view.runbooks, demoCloudRunbook(set)];
  return { ...view, runbooks, runs: [...mine, ...view.runs] };
}

export function planDemoAction(
  set: DemoSet,
  input: { runbookId: RunbookId; hostId: string; params: ActionPlan['params'] },
  nowMs = Date.now(),
): ActionPlan {
  const s = state[set];
  s.seq += 1;
  const expiresAt = new Date(nowMs + 10 * 60_000).toISOString();
  const id = `plan-${input.runbookId}-${input.hostId}-${s.seq}`;
  let plan: ActionPlan;
  if (input.runbookId === 'cloud-backup') {
    plan = { ...demoCloudPlan(set, input.hostId, input.params), id, expiresAt };
  } else {
    const base = fixtures.plan(input.runbookId, input.hostId, set, input.params);
    const cmds = DEMO_COMMANDS[input.runbookId] ?? [];
    plan = {
      ...base,
      id,
      params: input.runbookId === 'power-schedule' ? base.params : input.params,
      steps: base.steps.map((step, i) => ({ ...step, command: cmds[i] ?? step.command })),
      expiresAt,
    };
  }
  s.plans.set(plan.id, plan);
  return plan;
}

export function runDemoPlan(set: DemoSet, planId: string, nowMs = Date.now()): ActionRun {
  const s = state[set];
  const plan = s.plans.get(planId);
  if (!plan) throw new DemoActionError('Unknown plan', 404);
  if (Date.parse(plan.expiresAt) <= nowMs) throw new DemoActionError('Plan expired', 409);
  if (plan.blockers?.length) throw new DemoActionError(plan.blockers[0] ?? 'Blocked', 409);
  s.plans.delete(planId);
  const run: ActionRun = {
    id: `demo-run-${s.seq}-${s.runs.size + 1}`,
    planId,
    runbookId: plan.runbookId,
    hostId: plan.hostId,
    status: 'running',
    requestedBy: 'owner',
    createdAt: new Date(nowMs).toISOString(),
    startedAt: new Date(nowMs).toISOString(),
    steps: [],
    progress: 0,
  };
  s.runs.set(run.id, { run, plan, startedMs: nowMs });
  return current(set, run.id, nowMs) ?? run;
}

export function getDemoRun(set: DemoSet, id: string, nowMs = Date.now()): ActionRun {
  const run = current(set, id, nowMs);
  if (!run) throw new DemoActionError('Unknown run', 404);
  return run;
}

export function cancelDemoRun(set: DemoSet, id: string, nowMs = Date.now()): ActionRun {
  const run = getDemoRun(set, id, nowMs);
  if (run.status !== 'running') throw new DemoActionError('Not running', 409);
  const entry = state[set].runs.get(id);
  if (!entry) throw new DemoActionError('Unknown run', 404);
  entry.run = {
    ...run,
    status: 'cancelled',
    finishedAt: new Date(nowMs).toISOString(),
    steps: run.steps.map((st) => (st.state === 'running' || st.state === 'pending' ? { ...st, state: 'skipped' } : st)),
  };
  return entry.run;
}

export function rollbackDemoRun(set: DemoSet, id: string, nowMs = Date.now()): ActionRun {
  const run = getDemoRun(set, id, nowMs);
  const entry = state[set].runs.get(id);
  if (!entry || run.status !== 'done' || !run.rollback?.available)
    throw new DemoActionError('Nothing to roll back', 409);
  entry.run = { ...run, status: 'rolled-back', result: 'Rolled back', rollback: { ...run.rollback, available: false } };
  return entry.run;
}

function approvals(set: DemoSet): Approval[] {
  return fixtures.assistant(set).approvals.map((a) => {
    const status = state[set].decisions.get(a.id);
    return status ? { ...a, status, decidedAt: a.requestedBy.at } : a;
  });
}

export function getDemoApprovals(set: DemoSet): Approval[] {
  return approvals(set);
}

export function decideDemoApproval(set: DemoSet, id: string, decision: 'approve' | 'deny'): Approval {
  const found = approvals(set).find((a) => a.id === id);
  if (!found) throw new DemoActionError('Unknown approval', 404);
  if (found.status !== 'pending') throw new DemoActionError('Already decided', 409);
  state[set].decisions.set(id, decision === 'approve' ? 'approved' : 'denied');
  return { ...found, status: decision === 'approve' ? 'approved' : 'denied', decidedAt: new Date().toISOString() };
}

export function getDemoAssistant(set: DemoSet): AssistantView {
  const view = fixtures.assistant(set);
  const tools = view.tools.map((t) => ({ ...t, enabled: state[set].tools.get(t.name) ?? t.enabled }));
  return { ...view, tools, approvals: approvals(set) };
}

export function setDemoTool(set: DemoSet, name: string, enabled: boolean): McpTool {
  const tool = fixtures.assistant(set).tools.find((t) => t.name === name);
  if (!tool) throw new DemoActionError('Unknown tool', 404);
  state[set].tools.set(name, enabled);
  return { ...tool, enabled };
}

export function getDemoAgents(set: DemoSet): AgentsView {
  return fixtures.agents(set);
}
