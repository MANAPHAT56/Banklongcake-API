import { prisma } from '../lib/prisma.js';

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SALES_DAYS = 7;
const RECENT_LIMIT = 6;

/** เที่ยงคืนตามเวลาไทยของวันนี้ (คืนค่าเป็น UTC Date) */
function startOfBangkokDay(now = new Date()) {
  const local = now.getTime() + BANGKOK_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - BANGKOK_OFFSET_MS);
}

function bangkokDateKey(date) {
  return new Date(date.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

async function getSlotCounts() {
  // แต่ละช่องนับในกลุ่มเดียว: ปิดใช้งาน > ไม่มีสินค้า > สินค้าหมด > พร้อมขาย
  const [row] = await prisma.$queryRaw`
    SELECT COUNT(*) AS total,
           SUM(s.status = 'UNAVAILABLE') AS unavailable,
           SUM(s.status = 'AVAILABLE' AND (p.id IS NULL OR p.is_deleted = 1)) AS empty_slots,
           SUM(s.status = 'AVAILABLE' AND p.id IS NOT NULL AND p.is_deleted = 0 AND s.stock_quantity < 1) AS out_of_stock,
           SUM(s.status = 'AVAILABLE' AND p.id IS NOT NULL AND p.is_deleted = 0 AND s.stock_quantity > 0) AS available
    FROM slots s
    JOIN machines m ON m.id = s.machine_id AND m.is_deleted = 0
    LEFT JOIN products p ON p.id = s.product_id`;

  return {
    total: Number(row.total ?? 0),
    available: Number(row.available ?? 0),
    unavailable: Number(row.unavailable ?? 0),
    out_of_stock: Number(row.out_of_stock ?? 0),
    empty: Number(row.empty_slots ?? 0),
  };
}

async function getSales() {
  const today = startOfBangkokDay();
  const from = new Date(today.getTime() - (SALES_DAYS - 1) * DAY_MS);

  const rows = await prisma.$queryRaw`
    SELECT DATE_FORMAT(DATE_ADD(created_at, INTERVAL 7 HOUR), '%Y-%m-%d') AS day,
           COUNT(*) AS orders,
           SUM(amount) AS revenue
    FROM transactions
    WHERE payment_status = 'SUCCEEDED' AND created_at >= ${from}
    GROUP BY day`;
  const byDay = new Map(rows.map((row) => [row.day, row]));

  const daily = Array.from({ length: SALES_DAYS }, (_, index) => {
    const date = bangkokDateKey(new Date(from.getTime() + index * DAY_MS));
    const row = byDay.get(date);
    return { date, orders: Number(row?.orders ?? 0), revenue: Number(row?.revenue ?? 0) };
  });

  return { today: daily[daily.length - 1], daily };
}

export async function getDashboardSummary() {
  const machineWhere = { isDeleted: false };

  const [connections, services, slots, sales, issues, unavailableSlots] = await Promise.all([
    prisma.machine.groupBy({ by: ['connectionStatus'], where: machineWhere, _count: { _all: true } }),
    prisma.machine.groupBy({ by: ['status'], where: machineWhere, _count: { _all: true } }),
    getSlotCounts(),
    getSales(),
    prisma.notification.findMany({
      where: { resolvedAt: null, machine: { isDeleted: false } },
      orderBy: { updatedAt: 'desc' },
      take: RECENT_LIMIT,
      select: {
        id: true,
        type: true,
        title: true,
        message: true,
        updatedAt: true,
        machine: { select: { uuid: true, name: true } },
      },
    }),
    prisma.slot.findMany({
      where: { status: 'UNAVAILABLE', machine: { isDeleted: false } },
      orderBy: { statusUpdatedAt: 'desc' },
      take: RECENT_LIMIT,
      select: {
        slotNumber: true,
        statusReason: true,
        statusUpdatedAt: true,
        machine: { select: { uuid: true, name: true } },
      },
    }),
  ]);

  const connection = Object.fromEntries(connections.map((row) => [row.connectionStatus, row._count._all]));
  const service = Object.fromEntries(services.map((row) => [row.status, row._count._all]));

  return {
    generated_at: new Date().toISOString(),
    machines: {
      total: connections.reduce((sum, row) => sum + row._count._all, 0),
      online: connection.ONLINE ?? 0,
      stale: connection.STALE ?? 0,
      offline: connection.OFFLINE ?? 0,
      active: service.ACTIVE ?? 0,
      maintenance: service.MAINTENANCE ?? 0,
      inactive: service.INACTIVE ?? 0,
    },
    slots,
    sales,
    recent_issues: issues.map((issue) => ({
      id: issue.id,
      type: issue.type,
      title: issue.title,
      message: issue.message,
      updated_at: issue.updatedAt,
      machine: { machine_uuid: issue.machine.uuid, name: issue.machine.name },
    })),
    unavailable_slots: unavailableSlots.map((slot) => ({
      slot_number: slot.slotNumber,
      reason: slot.statusReason,
      updated_at: slot.statusUpdatedAt,
      machine: { machine_uuid: slot.machine.uuid, name: slot.machine.name },
    })),
  };
}
