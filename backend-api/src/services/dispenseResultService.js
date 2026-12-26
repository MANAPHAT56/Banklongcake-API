import { prisma } from '../lib/prisma.js';
import { logMqttInfo } from './loggingService.js';
import { handleUnfulfilledPayment } from './notificationService.js';
import { notifyOrder } from './paymentEventService.js';

// IDLE คือตัดไฟกลอนแล้ว ใช้แทนได้ถ้าข้อความตอนเริ่มเปิดหาย
const OPENED_STATES = ['DOOR_OPEN_CUSTOMER', 'IDLE'];

/**
 * บันทึกผลที่ตู้รายงานลงรายการของลูกค้า ข้อความซ้ำไม่มีผล
 * @returns {Promise<boolean>} true ถ้าเป็นคำสั่งของรายการสั่งซื้อ (ไม่ใช่คำสั่งของแอดมิน)
 */
export async function recordDispenseResult(machineId, { commandId, operationalState, errorMessage }) {
  if (typeof commandId !== 'string' || !commandId) return false;
  const order = await prisma.transaction.findUnique({ where: { dispenseCommandId: commandId } });
  if (!order || order.machineId !== Number(machineId)) return false;

  const notYetOpened = { id: order.id, doorOpenedAt: null };
  if (OPENED_STATES.includes(operationalState)) {
    // ถ้า broker ไม่ยืนยันแต่ตู้เปิดจริง ให้เชื่อตู้
    const { count } = await prisma.transaction.updateMany({
      where: notYetOpened,
      data: { doorOpenedAt: new Date(), dispenseStatus: 'COMMAND_SENT', dispenseCode: null },
    });
    if (count > 0) await finish(order, 'COMMAND_SENT', 'opened');
  } else if (operationalState === 'ERROR') {
    const { count } = await prisma.transaction.updateMany({
      where: {
        ...notYetOpened,
        OR: [{ dispenseStatus: null }, { dispenseStatus: 'COMMAND_SENT' }, { dispenseCode: 'MQTT_UNCONFIRMED' }],
      },
      data: { dispenseStatus: 'NOT_DISPENSED', dispenseCode: 'MACHINE_REJECTED' },
    });
    if (count > 0) {
      await finish(order, 'NOT_DISPENSED', errorMessage ?? 'rejected');
      await handleUnfulfilledPayment({
        machineId, slotNumber: order.slotNumber, transactionId: order.id, code: 'MACHINE_REJECTED',
      });
    }
  }
  return true;
}

async function finish(order, dispenseStatus, result) {
  logMqttInfo('mqtt.dispense_result', 'Machine reported the result of a paid order', {
    machineId: order.machineId, transaction_id: order.id, command_id: order.dispenseCommandId, result,
  });
  await notifyOrder(order.id, { payment_status: order.paymentStatus, dispense_status: dispenseStatus });
}
