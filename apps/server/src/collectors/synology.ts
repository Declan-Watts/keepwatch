/** Synology DSM collector. Owner: Builder A (NAS). Phase-2 stub from the lead's skeleton: replace the body, keep the export. */
import type { Config } from '../config';
import { type Collector, CollectorError } from './types';

export type SynologyConfig = Extract<Config['collectors']['synology'], { enabled: true }>;

export function synologyCollector(config: SynologyConfig): Collector {
  return {
    id: 'synology',
    name: 'Synology DSM',
    kind: 'synology',
    intervalSeconds: config.interval,
    async run() {
      throw new CollectorError('Synology DSM collector is not built yet');
    },
  };
}
