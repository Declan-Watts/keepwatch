import { describe, expect, it } from 'bun:test';
import { trafficPair, wanChart } from './networkTraffic';

describe('Mirrored traffic', () => {
  it('uses the same scale for the demo GB and live bytes', () => {
    const demo = wanChart(
      { in: { stepSeconds: 3600, values: [5.8, 10.35] }, out: { stepSeconds: 3600, values: [2.2] } },
      true,
    );
    const live = wanChart(
      {
        in: { stepSeconds: 3600, values: [5.8 * 1024 ** 3, 10.35 * 1024 ** 3] },
        out: { stepSeconds: 3600, values: [2.2 * 1024 ** 3] },
      },
      false,
    );
    expect(demo).toEqual(live);
    expect(demo.maximum).toBe(11 * 1024 ** 3);
    expect(demo.bars.at(-2)?.outbound).toBeNull();
    expect(demo.bars.at(-1)?.outbound).toBe(2.2 * 1024 ** 3);
  });
  it('distinguishes absent samples and zero deltas', () => {
    expect(wanChart({}, false).hasSamples).toBe(false);
    const data = wanChart({ in: { stepSeconds: 1800, values: [null, 0, null, null, 3, 6] } }, false);
    expect(data.bars.at(-3)?.inbound).toBe(0);
    expect(data.bars.at(-2)?.inbound).toBeNull();
    expect(data.bars.at(-1)?.inbound).toBe(9);
  });
  it('keeps both sides of each host in a common unit', () => {
    expect(trafficPair(0.2 * 1024 ** 3, 11.6 * 1024 ** 3)).toEqual({
      inbound: '0.2',
      outbound: '11.6',
      total: '11.8',
      unit: 'GB',
    });
    expect(trafficPair(210, 1024 ** 3).inbound).toBe('<0.1');
  });
});
