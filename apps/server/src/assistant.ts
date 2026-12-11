/**
 * Assistant view: MCP clients, tools (+ on/off), recent calls, approvals, notes. Owner: Builder J. Phase-3 stub:
 * demo mode serves fixtures; live mode lists the read tools with no call history yet.
 */

import type { DemoSet } from '@keepwatch/fixtures';
import { assistant as demoAssistant } from '@keepwatch/fixtures/actions';
import type { Approval, AssistantView } from '@keepwatch/shared';
import type { Config } from './config';

export function assistantView(config: Config, set: DemoSet, approvals: Approval[]): AssistantView {
  if (config.mode === 'demo') return demoAssistant(set);
  return { notes: [], clients: [], tools: [], calls: [], approvals };
}
