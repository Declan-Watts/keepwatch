/**
 * Action engine: plans, runs, approvals, rollback, progress events. Owner: Builder G. Phase-3 stub from the lead's
 * skeleton: demo mode serves the fixtures; live mode refuses until G builds it. Keep the public method names; the
 * routes in api.ts call them.
 */

import type { DemoSet } from '@keepwatch/fixtures';
import { actions as demoActions, plan as demoPlan } from '@keepwatch/fixtures/actions';
import type { ActionPlan, ActionRun, ActionsView, Approval, RunbookId } from '@keepwatch/shared';
import type { Config } from '../config';

export class ActionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 501 = 400,
  ) {
    super(message);
  }
}

export interface PlanInput {
  runbookId: RunbookId;
  hostId: string;
  params: Record<string, string | number | string[]>;
}

export class ActionEngine {
  constructor(
    private readonly config: Config,
    private readonly demoSet: () => DemoSet,
  ) {}

  private live() {
    if (this.config.mode === 'demo') return false;
    throw new ActionError('Actions are not built yet', 501);
  }

  view(): ActionsView {
    if (this.config.mode === 'demo') return demoActions(this.demoSet());
    return { runbooks: [], pending: [], runs: [], enabled: this.config.actions.enabled };
  }

  async plan(input: PlanInput): Promise<ActionPlan> {
    if (!this.live()) return demoPlan(input.runbookId, input.hostId, this.demoSet());
    throw new ActionError('Actions are not built yet', 501);
  }

  async run(_planId: string, _requestedBy: ActionRun['requestedBy'] = 'owner'): Promise<ActionRun> {
    this.live();
    throw new ActionError('Running actions is not built yet', 501);
  }

  get(_runId: string): ActionRun | undefined {
    return undefined;
  }

  async rollback(_runId: string): Promise<ActionRun> {
    throw new ActionError('Rollback is not built yet', 501);
  }

  async cancel(_runId: string): Promise<ActionRun> {
    throw new ActionError('Cancel is not built yet', 501);
  }

  approvals(): Approval[] {
    return [];
  }

  async decide(_approvalId: string, _decision: 'approve' | 'deny'): Promise<Approval> {
    throw new ActionError('Approvals are not built yet', 501);
  }

  close() {}
}
