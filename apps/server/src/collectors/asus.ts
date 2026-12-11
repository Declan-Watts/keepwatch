/** ASUS router collector. Owner: Builder B (router). Phase-2 stub from the lead's skeleton: replace the body, keep the export. */
import type { Config } from '../config';
import { type Collector, CollectorError } from './types';

export type AsusConfig = Extract<Config['collectors']['asus'], { enabled: true }>;

export function asusCollector(config: AsusConfig): Collector {
  return {
    id: 'asus',
    name: 'ASUS router',
    kind: 'asus',
    intervalSeconds: config.interval,
    async run() {
      throw new CollectorError('ASUS router collector is not built yet');
    },
  };
}
