/**
 * Agents collector: agent runs, scheduled bots and secrets as NAMES ONLY (never values). Owner: Builder K. Phase-3/4
 * stub from the lead's skeleton: replace the body, keep the export.
 */
import type { Config } from '../config';
import { type Collector, CollectorError } from './types';

export type AgentsConfig = Extract<Config['collectors']['agents'], { enabled: true }>;

export function agentsCollector(config: AgentsConfig): Collector {
  return {
    id: 'agents',
    name: 'Agents',
    kind: 'agents',
    intervalSeconds: config.interval,
    async run() {
      throw new CollectorError('Agents collector is not built yet');
    },
  };
}
