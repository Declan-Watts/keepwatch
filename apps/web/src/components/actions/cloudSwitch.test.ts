import { describe, expect, it } from 'bun:test';
import type { Runbook } from '@keepwatch/shared';
import { cloudRunner, cloudSheetTarget, cloudSwitchState, switchMode } from './cloudSwitch';

const runbook = (over: Partial<Runbook> = {}): Runbook => ({
  id: 'cloud-backup',
  name: 'Cloud backup',
  icon: 'cloud',
  why: 'Off-site copy via rclone',
  risk: 'low',
  targets: ['runner-vm'],
  params: [],
  snapshot: false,
  ...over,
});

describe('cloud switch', () => {
  it('finds the runner from the runbook targets, or says why not', () => {
    expect(cloudRunner([runbook()])).toEqual({ runner: 'runner-vm' });
    expect(cloudRunner([])).toEqual({ reason: 'Cloud backup not set up' });
    expect(cloudRunner([runbook({ unavailable: 'Runner not running' })])).toEqual({ reason: 'Runner not running' });
    expect(cloudRunner([runbook({ targets: [] })])).toEqual({ reason: 'No runner host' });
  });

  it('is usable only for a ready item with a runner', () => {
    const ok = { runner: 'runner-vm' };
    expect(cloudSwitchState({ cloud: false, cloudReady: false }, ok)).toMatchObject({
      usable: false,
      hint: 'Not set up',
    });
    expect(cloudSwitchState({ cloud: false }, ok).usable).toBe(false);
    expect(cloudSwitchState({ cloud: false, cloudReady: true }, { reason: 'Runner not running' })).toEqual({
      usable: false,
      hint: 'Unavailable',
      title: 'Runner not running',
    });
    expect(cloudSwitchState({ cloud: true, cloudSync: false, cloudReady: true }, ok).title).toBe(
      'Turn cloud backup on',
    );
    expect(cloudSwitchState({ cloud: null, cloudSync: true, cloudReady: true }, ok).title).toBe(
      'Turn cloud backup off',
    );
    expect(cloudSwitchState({ cloud: true, cloudReady: true }, ok)).toEqual({
      usable: true,
      title: 'Turn cloud backup off',
    });
  });

  it('opens the plan preview with the opposite mode, never a direct sync', () => {
    expect(switchMode(false)).toBe('enable');
    expect(switchMode(true)).toBe('disable');
    expect(cloudSheetTarget('runner-vm', 'b-photos', 'enable')).toEqual({
      runbookId: 'cloud-backup',
      hostId: 'runner-vm',
      params: { item: 'b-photos', mode: 'enable' },
      autoPlan: true,
    });
  });
});
