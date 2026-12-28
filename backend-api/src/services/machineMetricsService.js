// สถิติของบอร์ด: รวม heartbeat เป็นแถวละ 1 ชั่วโมงต่อตู้ แล้วสรุปเป็นรายวันหลังเที่ยงคืนเวลาไทย
import { prisma } from '../lib/prisma.js';
import { createError } from '../utils/errors.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BANGKOK_OFFSET = 7 * HOUR;
export const HOURLY_RETENTION_DAYS = 90;

const RANGES = {
  '24h': { period: 'HOUR', length: DAY },
  '7d': { period: 'HOUR', length: 7 * DAY },
  '90d': { period: 'DAY', length: 90 * DAY },
  '1y': { period: 'DAY', length: 365 * DAY },
};

const hourStart = (ms) => Math.floor(ms / HOUR) * HOUR;
const bangkokDayStart = (ms) => Math.floor((ms + BANGKOK_OFFSET) / DAY) * DAY - BANGKOK_OFFSET;

/** ค่ามาจากบอร์ด จึงรับเฉพาะตัวเลขที่อยู่ในช่วงที่เป็นไปได้ */
function numberIn(value, min, max) {
  return typeof value === 'number' && value >= min && value <= max ? value : null;
}

const bytes = (value) => {
  const n = numberIn(value, 0, 2_000_000_000);
  return n === null ? null : Math.trunc(n);
};

export async function recordMetrics(machineId, payload, receivedAt = new Date()) {
  const id = Number(machineId);
  const freeHeap = bytes(payload.freeHeap);
  const rssi = numberIn(payload.rssi, -130, 0);
  if (!Number.isInteger(id) || id < 1 || freeHeap === null || rssi === null) return false;

  const cpu = Array.isArray(payload.cpuUsagePercent) && payload.cpuUsagePercent.length === 2
    ? payload.cpuUsagePercent.map((value) => numberIn(value, 0, 100))
    : [null, null];
  const [cpu0, cpu1] = cpu.includes(null) ? [null, null] : cpu;

  // เฟิร์มแวร์เดิมไม่ส่งค่า CPU และ heap ละเอียด คอลัมน์เหล่านั้นจึงเป็น NULL ได้
  await prisma.$executeRaw`
    INSERT INTO machine_metrics (
      machine_id, period, starts_at, samples, free_heap_sum, free_heap_min, lowest_free_heap, largest_block_min,
      total_heap, cpu_samples, cpu0_sum, cpu0_max, cpu1_sum, cpu1_max, rssi_sum, rssi_min, restart_count, uptime_max
    ) VALUES (
      ${id}, 'HOUR', ${new Date(hourStart(receivedAt.getTime()))}, 1, ${freeHeap}, ${freeHeap},
      ${bytes(payload.minFreeHeap)}, ${bytes(payload.largestFreeBlock)}, ${bytes(payload.totalHeap)},
      ${cpu0 === null ? 0 : 1}, ${cpu0 ?? 0}, ${cpu0}, ${cpu1 ?? 0}, ${cpu1},
      ${rssi}, ${Math.trunc(rssi)}, ${bytes(payload.restartCount) ?? 0}, ${bytes(payload.uptimeSeconds) ?? 0}
    ) AS incoming ON DUPLICATE KEY UPDATE
      samples = machine_metrics.samples + 1,
      free_heap_sum = machine_metrics.free_heap_sum + incoming.free_heap_sum,
      free_heap_min = LEAST(machine_metrics.free_heap_min, incoming.free_heap_min),
      lowest_free_heap = COALESCE(LEAST(machine_metrics.lowest_free_heap, incoming.lowest_free_heap), machine_metrics.lowest_free_heap, incoming.lowest_free_heap),
      largest_block_min = COALESCE(LEAST(machine_metrics.largest_block_min, incoming.largest_block_min), machine_metrics.largest_block_min, incoming.largest_block_min),
      total_heap = COALESCE(incoming.total_heap, machine_metrics.total_heap),
      cpu_samples = machine_metrics.cpu_samples + incoming.cpu_samples,
      cpu0_sum = machine_metrics.cpu0_sum + incoming.cpu0_sum,
      cpu0_max = COALESCE(GREATEST(machine_metrics.cpu0_max, incoming.cpu0_max), machine_metrics.cpu0_max, incoming.cpu0_max),
      cpu1_sum = machine_metrics.cpu1_sum + incoming.cpu1_sum,
      cpu1_max = COALESCE(GREATEST(machine_metrics.cpu1_max, incoming.cpu1_max), machine_metrics.cpu1_max, incoming.cpu1_max),
      rssi_sum = machine_metrics.rssi_sum + incoming.rssi_sum,
      rssi_min = LEAST(machine_metrics.rssi_min, incoming.rssi_min),
      restart_count = GREATEST(machine_metrics.restart_count, incoming.restart_count),
      uptime_max = GREATEST(machine_metrics.uptime_max, incoming.uptime_max)`;
  return true;
}

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const pick = (rows, key, choose) => {
  const values = rows.map((row) => row[key]).filter((value) => value !== null);
  return values.length > 0 ? choose(...values) : null;
};

function mergeRows(rows, startsAt) {
  return {
    machineId: rows[0].machineId,
    period: 'DAY',
    startsAt: new Date(startsAt),
    samples: sum(rows, 'samples'),
    freeHeapSum: sum(rows, 'freeHeapSum'),
    freeHeapMin: pick(rows, 'freeHeapMin', Math.min),
    lowestFreeHeap: pick(rows, 'lowestFreeHeap', Math.min),
    largestBlockMin: pick(rows, 'largestBlockMin', Math.min),
    totalHeap: pick(rows, 'totalHeap', Math.max),
    cpuSamples: sum(rows, 'cpuSamples'),
    cpu0Sum: sum(rows, 'cpu0Sum'),
    cpu0Max: pick(rows, 'cpu0Max', Math.max),
    cpu1Sum: sum(rows, 'cpu1Sum'),
    cpu1Max: pick(rows, 'cpu1Max', Math.max),
    rssiSum: sum(rows, 'rssiSum'),
    rssiMin: pick(rows, 'rssiMin', Math.min),
    restartCount: pick(rows, 'restartCount', Math.max),
    uptimeMax: pick(rows, 'uptimeMax', Math.max),
  };
}

function groupByDay(hours) {
  const days = Map.groupBy(hours, (row) => bangkokDayStart(row.startsAt.getTime()));
  return [...days].map(([startsAt, rows]) => mergeRows(rows, startsAt));
}

/** ชั่วโมงที่ยังไม่มีแถวสรุปรายวันของตู้นั้น */
async function hoursAfterLastDay(machineId, before) {
  const lastDay = await prisma.machineMetric.findFirst({
    where: { machineId, period: 'DAY' }, orderBy: { startsAt: 'desc' }, select: { startsAt: true },
  });
  return prisma.machineMetric.findMany({
    where: {
      machineId,
      period: 'HOUR',
      startsAt: { lt: before, ...(lastDay && { gte: new Date(lastDay.startsAt.getTime() + DAY) }) },
    },
    orderBy: { startsAt: 'asc' },
  });
}

/** สรุปทุกวันที่จบแล้วและยังไม่ได้สรุป จึงตามเก็บวันที่เซิร์ฟเวอร์ปิดตอนเที่ยงคืนได้ */
export async function rollUpDailyMetrics(now = new Date()) {
  const today = bangkokDayStart(now.getTime());
  const machines = await prisma.machineMetric.findMany({
    where: { period: 'HOUR' }, distinct: ['machineId'], select: { machineId: true },
  });

  let days = 0;
  for (const { machineId } of machines) {
    const data = groupByDay(await hoursAfterLastDay(machineId, new Date(today)));
    if (data.length > 0) days += (await prisma.machineMetric.createMany({ data, skipDuplicates: true })).count;
  }

  const { count: deleted } = await prisma.machineMetric.deleteMany({
    where: { period: 'HOUR', startsAt: { lt: new Date(today - HOURLY_RETENTION_DAYS * DAY) } },
  });
  return { days, deleted };
}

const round = (value, digits = 1) => (value === null ? null : Number(value.toFixed(digits)));

function toPoint(row, previous) {
  const freeHeap = row.freeHeapSum / row.samples;
  const cpu = (total) => (row.cpuSamples > 0 ? round(total / row.cpuSamples) : null);
  return {
    starts_at: row.startsAt,
    samples: row.samples,
    free_heap_avg: Math.round(freeHeap),
    free_heap_min: row.freeHeapMin,
    lowest_free_heap: row.lowestFreeHeap,
    largest_block_min: row.largestBlockMin,
    total_heap: row.totalHeap,
    heap_used_percent: row.totalHeap ? round(((row.totalHeap - freeHeap) / row.totalHeap) * 100) : null,
    cpu0_avg: cpu(row.cpu0Sum),
    cpu0_max: round(row.cpu0Max),
    cpu1_avg: cpu(row.cpu1Sum),
    cpu1_max: round(row.cpu1Max),
    rssi_avg: round(row.rssiSum / row.samples),
    rssi_min: row.rssiMin,
    // ตัวนับบนบอร์ดเริ่มใหม่ได้เมื่อล้างหน่วยความจำ จึงไม่ให้ติดลบ
    restarts: previous ? Math.max(0, row.restartCount - previous.restartCount) : 0,
    uptime_max: row.uptimeMax,
  };
}

export async function getMachineMetrics(machineId, range = '24h', now = new Date()) {
  if (!Object.hasOwn(RANGES, range)) throw createError('range must be 24h, 7d, 90d or 1y', 400, 'VALIDATION_ERROR');
  const { period, length } = RANGES[range];
  const start = period === 'HOUR'
    ? hourStart(now.getTime()) - length + HOUR
    : bangkokDayStart(now.getTime()) - length + DAY;

  const [stored, previous] = await Promise.all([
    prisma.machineMetric.findMany({
      where: { machineId, period, startsAt: { gte: new Date(start) } }, orderBy: { startsAt: 'asc' },
    }),
    prisma.machineMetric.findFirst({
      where: { machineId, period, startsAt: { lt: new Date(start) } }, orderBy: { startsAt: 'desc' },
    }),
  ]);
  // วันนี้ยังไม่มีแถวสรุป จึงรวมจากรายชั่วโมงให้
  const rows = period === 'DAY'
    ? [...stored, ...groupByDay(await hoursAfterLastDay(machineId, now)).filter((row) => row.startsAt.getTime() >= start)]
    : stored;

  return {
    range,
    period,
    starts_at: new Date(start),
    ends_at: now,
    points: rows.map((row, index) => toPoint(row, rows[index - 1] ?? previous)),
  };
}
