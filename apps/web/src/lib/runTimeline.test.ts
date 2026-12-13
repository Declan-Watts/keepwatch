import { expect, test } from 'bun:test';
import type { AgentRun } from '@keepwatch/shared';
import { runTimeline } from './runTimeline';

const start = Date.UTC(2026, 5, 10, 23, 59);
function session(n: number, status: AgentRun['status'] = 'done', seconds?: number): AgentRun {
  return {
    agent: 'Example',
    id: String(n),
    startedAt: new Date(start + n * 1000).toISOString(),
    trigger: 'manual',
    status,
    durationSeconds: seconds,
  };
}
test('overlapping sessions use a common clock, including across midnight', () => {
  const chart = runTimeline([session(0, 'done', 100), session(75, 'running', 5)], start + 150000);
  expect(chart?.rows[0]?.left).toBe(50);
  expect(chart?.rows[0]?.width).toBe(50);
  expect(chart?.rows[1]?.width).toBeCloseTo(66.67, 2);
});
test('demo charts use the recorded duration and keep long running sessions in view', () => {
  const chart = runTimeline([...Array.from({ length: 8 }, (_, i) => session(i + 1)), session(0, 'running', 100)]);
  expect(chart?.rows).toHaveLength(5);
  expect(chart?.rows[0]?.width).toBe(100);
  expect(chart?.rows[1]?.width).toBeUndefined();
  expect(runTimeline([{ ...session(1), startedAt: 'unknown' }])).toBeNull();
  expect(runTimeline([session(0)])?.rows[0]?.left).toBe(0);
});
