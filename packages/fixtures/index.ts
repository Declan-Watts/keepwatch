/**
 * Synthetic demo lab (invented names, fictional 192.168.20.0/24 subnet, example.net domains). Powers demo mode and
 * UI development without a real lab. Two sets: `typical` and `incident` (a VM down, a disk failing).
 */
import lab from './lab.json' with { type: 'json' };

export type DemoSet = 'typical' | 'incident';
export type DemoLab = (typeof lab)['typical'];
export const demoLab: Record<DemoSet, DemoLab> = lab as Record<DemoSet, DemoLab>;
