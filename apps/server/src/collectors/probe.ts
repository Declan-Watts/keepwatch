/** Outside probe collector. Owner: Builder E (probe). Phase-2 stub from the lead's skeleton: replace the body, keep the export. */
import type { Config } from '../config';
import { type Collector, CollectorError } from './types';

export type ProbeConfig = Extract<Config['collectors']['probe'], { enabled: true }>;

export function probeCollector(config: ProbeConfig): Collector {
  return {
    id: 'probe',
    name: 'Outside probe',
    kind: 'probe',
    intervalSeconds: config.interval,
    async run() {
      throw new CollectorError('Outside probe collector is not built yet');
    },
  };
}
