import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { prisma, request, resetFixtures, startApp, stopApp, userCookie } from './helpers/app.js';
import { getMachineMetrics, recordMetrics, rollUpDailyMetrics } from '../src/services/machineMetricsService.js';

let fx;
before(() => startApp());
after(stopApp);
beforeEach(async () => { fx = await resetFixtures(); });

const HEARTBEAT = {
  freeHeap: 160000, minFreeHeap: 140000, largestFreeBlock: 110000, totalHeap: 320000,
  cpuUsagePercent: [10, 30], rssi: -50, restartCount: 3, uptimeSeconds: 100,
};
const record = (at, values = {}, machine = fx.machineA) => recordMetrics(machine.id, { ...HEARTBEAT, ...values }, new Date(at));
const rows = (period) => prisma.machineMetric.findMany({ where: { period }, orderBy: { startsAt: 'asc' } });

test('METRIC-001 heartbeats of one hour become one row with average and extremes', async () => {
  await record('2026-12-28T03:00:00Z');
  await Promise.all([
    record('2026-12-28T03:20:00Z', { freeHeap: 100000, minFreeHeap: 90000, cpuUsagePercent: [30, 90], rssi: -70 }),
    record('2026-12-28T03:59:59Z', { freeHeap: 130000, cpuUsagePercent: undefined, restartCount: 5, uptimeSeconds: 20 }),
  ]);
  await record('2026-12-28T04:00:00Z', { restartCount: 6 });

  const { points, period } = await getMachineMetrics(fx.machineA.id, '24h', new Date('2026-12-28T04:10:00Z'));
  assert.deepEqual([period, points.length], ['HOUR', 2]);
  assert.deepEqual(points[0], {
    starts_at: new Date('2026-12-28T03:00:00Z'), samples: 3,
    free_heap_avg: 130000, free_heap_min: 100000, lowest_free_heap: 90000, largest_block_min: 110000,
    total_heap: 320000, heap_used_percent: 59.4,
    cpu0_avg: 20, cpu0_max: 30, cpu1_avg: 60, cpu1_max: 90,
    rssi_avg: -56.7, rssi_min: -70, restarts: 0, uptime_max: 100,
  });
  assert.equal(points[1].restarts, 1);
});

test('METRIC-002 the previous firmware has no CPU values and bad numbers are not stored', async () => {
  await recordMetrics(fx.machineA.id, { freeHeap: 150000, rssi: -40, restartCount: 1, uptimeSeconds: 5 }, new Date('2026-12-28T03:00:00Z'));
  const { points: [point] } = await getMachineMetrics(fx.machineA.id, '24h', new Date('2026-12-28T03:10:00Z'));
  assert.deepEqual([point.cpu0_avg, point.cpu1_max, point.heap_used_percent, point.lowest_free_heap], [null, null, null, null]);

  for (const bad of [{ freeHeap: '1; DROP' }, { freeHeap: -1 }, { rssi: 500 }, { freeHeap: undefined }]) {
    assert.equal(await record('2026-12-28T03:01:00Z', bad), false);
  }
  await record('2026-12-28T03:02:00Z', { cpuUsagePercent: [10, 900] });
  const [row] = await rows('HOUR');
  assert.deepEqual([row.samples, row.cpuSamples, row.cpu1Max, row.lowestFreeHeap], [2, 0, null, 140000]);
});

test('METRIC-003 finished Bangkok days are summarized once, including missed nights', async () => {
  await record('2026-12-25T16:59:00Z'); // 25 ธ.ค. 23:59 ตามเวลาไทย
  await record('2026-12-25T17:00:00Z', { freeHeap: 100000, restartCount: 4 }); // 26 ธ.ค. 00:00
  await record('2026-12-26T05:00:00Z', { restartCount: 6 });
  await record('2026-12-26T17:30:00Z', { restartCount: 7 }); // 27 ธ.ค.
  await record('2026-12-25T18:00:00Z', {}, fx.machineB);

  const now = new Date('2026-12-26T17:35:00Z');
  assert.deepEqual(await rollUpDailyMetrics(now), { days: 3, deleted: 0 });
  assert.deepEqual(await rollUpDailyMetrics(now), { days: 0, deleted: 0 });

  const { points, period } = await getMachineMetrics(fx.machineA.id, '90d', now);
  assert.equal(period, 'DAY');
  assert.deepEqual(
    points.map((point) => [point.starts_at.toISOString(), point.samples, point.free_heap_avg, point.restarts]),
    [
      ['2026-12-24T17:00:00.000Z', 1, 160000, 0],
      ['2026-12-25T17:00:00.000Z', 2, 130000, 3],
      ['2026-12-26T17:00:00.000Z', 1, 160000, 1], // วันนี้รวมจากรายชั่วโมง
    ],
  );
});

test('METRIC-004 hourly rows are deleted after 90 days and daily rows stay', async () => {
  await record('2026-09-01T03:00:00Z');
  await record('2026-12-27T03:00:00Z');
  assert.deepEqual(await rollUpDailyMetrics(new Date('2026-12-28T00:00:00Z')), { days: 2, deleted: 1 });
  assert.deepEqual([(await rows('HOUR')).length, (await rows('DAY')).length], [1, 2]);
});

test('METRIC-005 only admins can read metrics', async () => {
  await record(new Date());
  const path = `/api/admin/machines/${fx.machineA.uuid}/metrics`;
  assert.equal((await request('GET', path)).status, 401);
  assert.equal((await request('GET', path, { cookie: userCookie(fx.user) })).status, 403);

  const cookie = userCookie(fx.admin);
  const ok = await request('GET', `${path}?range=7d`, { cookie });
  assert.deepEqual([ok.status, ok.body.data.points.length, ok.body.data.points[0].free_heap_avg], [200, 1, 160000]);
  assert.equal((await request('GET', `${path}?range=constructor`, { cookie })).status, 400);
  assert.equal((await request('GET', `/api/admin/machines/${crypto.randomUUID()}/metrics`, { cookie })).status, 404);
});
