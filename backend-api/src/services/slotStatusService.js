import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { broadcastMachineStatus } from '../routes/machineStream.js';
import { createError } from '../utils/errors.js';
import { releaseSlotOrders } from './orderService.js';
import { notifyMachine } from './paymentEventService.js';
import { getLatestTelemetry } from './telemetryService.js';

export const SLOT_STATUSES = ['AVAILABLE', 'UNAVAILABLE'];
const MAX_REASON_LENGTH = 255;

export function formatSlotStatus(slot) {
  return {
    status:            slot.status,
    status_reason:     slot.statusReason ?? null,
    status_updated_at: slot.statusUpdatedAt ?? null,
  };
}

/**
 * อ่านช่องพร้อมล็อกแถวจนจบ transaction ใช้ร่วมกันระหว่างการเปลี่ยนสถานะกับการตัด stock
 * เพื่อให้สองอย่างนี้ต่อคิวกันเสมอ
 */
export async function lockSlot(tx, machineId, slotNumber) {
  const rows = await tx.$queryRaw`
    SELECT id,
           stock_quantity    AS stockQuantity,
           status,
           status_reason     AS statusReason,
           status_updated_at AS statusUpdatedAt
    FROM slots
    WHERE machine_id = ${machineId} AND slot_number = ${slotNumber}
    FOR UPDATE`;
  return rows[0] ?? null;
}

export function parseSlotStatusInput(rawSlotNumber, body = {}) {
  if (!/^\d{1,6}$/.test(String(rawSlotNumber))) {
    throw createError('slotNumber must be a positive integer', 400, 'VALIDATION_ERROR');
  }

  const { status, reason, expected_status_updated_at: expected } = body ?? {};

  if (!SLOT_STATUSES.includes(status)) {
    throw createError(`status must be one of ${SLOT_STATUSES.join(', ')}`, 400, 'VALIDATION_ERROR');
  }

  if (reason != null && typeof reason !== 'string') {
    throw createError('reason must be a string', 400, 'VALIDATION_ERROR');
  }
  const cleanReason = reason?.trim() || null;
  if (cleanReason && cleanReason.length > MAX_REASON_LENGTH) {
    throw createError(`reason must be at most ${MAX_REASON_LENGTH} characters`, 400, 'VALIDATION_ERROR');
  }

  // undefined = ผู้เรียกไม่ตรวจข้อมูลเก่า, null = ช่องที่เห็นยังไม่เคยถูกเปลี่ยนสถานะ
  let expectedStatusUpdatedAt;
  if (expected !== undefined) {
    expectedStatusUpdatedAt = expected === null ? null : new Date(expected);
    if (expectedStatusUpdatedAt && Number.isNaN(expectedStatusUpdatedAt.getTime())) {
      throw createError('expected_status_updated_at must be an ISO date or null', 400, 'VALIDATION_ERROR');
    }
  }

  return {
    slotNumber: Number(rawSlotNumber),
    status,
    reason: cleanReason,
    expectedStatusUpdatedAt,
  };
}

async function assertMachineCanEnableSlot(tx, machineId) {
  const [telemetry, machine] = await Promise.all([
    getLatestTelemetry(machineId).catch(() => null),
    tx.machine.findUnique({ where: { id: machineId }, select: { operationalState: true } }),
  ]);
  const operationalState = telemetry?.operationalState ?? machine?.operationalState;

  if (operationalState === 'ERROR') {
    throw createError(
      'Machine is reporting an error. Resolve it before enabling this slot.',
      409,
      'MACHINE_ERROR_STATE',
    );
  }
}

export async function updateSlotStatus({
  machineId,
  slotNumber,
  status,
  reason = null,
  expectedStatusUpdatedAt,
  audit,
}) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await lockSlot(tx, machineId, slotNumber);
    if (!current) {
      throw createError(`Slot ${slotNumber} not found on this machine`, 404, 'SLOT_NOT_FOUND');
    }

    if (current.status === status) {
      return { changed: false, slot: current };
    }

    if (
      expectedStatusUpdatedAt !== undefined
      && (current.statusUpdatedAt?.getTime() ?? null) !== (expectedStatusUpdatedAt?.getTime() ?? null)
    ) {
      throw createError('Slot status was changed by someone else. Reload and try again.', 409, 'SLOT_STATUS_CONFLICT');
    }

    if (status === 'AVAILABLE') {
      await assertMachineCanEnableSlot(tx, machineId);
    }

    const slot = await tx.slot.update({
      where: { id: current.id },
      data: {
        status,
        statusReason: status === 'UNAVAILABLE' ? reason : null,
        statusUpdatedAt: new Date(),
      },
    });

    // อยู่ใน transaction เดียวกันโดยตั้งใจ: ถ้าบันทึก audit ไม่ได้ สถานะต้องไม่เปลี่ยน
    await tx.adminLog.create({
      data: {
        userId: audit.userId,
        machineId,
        action: 'SLOT_UPDATED',
        details: {
          machineId,
          slotNumber,
          changes: { status: { from: current.status, to: status } },
          ...(reason ? { reason } : {}),
        },
        targetType: 'SLOT',
        targetId: current.id,
        ipAddress: audit.ipAddress?.slice(0, 45),
        userAgent: audit.userAgent?.slice(0, 500),
      },
    });

    return { changed: true, slot };
  });

  const slot = {
    id: result.slot.id,
    slot_number: slotNumber,
    stock_quantity: result.slot.stockQuantity,
    ...formatSlotStatus(result.slot),
  };

  if (result.changed) {
    await announceStatusChange(machineId, slot);
  }

  return { changed: result.changed, slot };
}

// ─── หลัง commit: แจ้งผู้เกี่ยวข้อง ความล้มเหลวตรงนี้ไม่ย้อนสถานะที่บันทึกแล้ว ───────────

async function announceStatusChange(machineId, slot) {
  try {
    await broadcastMachineStatus(machineId, {
      type: 'slot_status_update',
      slotNumber: slot.slot_number,
      slotId: slot.id,
      ...slot,
    });
    await notifyMachine(machineId, {
      type: 'SLOT_STATUS_UPDATED',
      slot_number: slot.slot_number,
      status: slot.status,
    });

    if (slot.status === 'UNAVAILABLE') {
      await releaseSlotOrders(machineId, slot.slot_number);
    }
  } catch (err) {
    logger.error('slot.status_announce_failed', 'Slot status saved but follow-up failed', {
      machine_id: machineId,
      slot_number: slot.slot_number,
      message: err.message,
    });
  }
}
