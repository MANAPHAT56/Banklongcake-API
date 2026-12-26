import { randomUUID } from 'node:crypto';
import { LATE_PAYMENT_MS } from '../config/orders.js';
import { prisma } from '../lib/prisma.js';
import { logWebhookEvent } from './loggingService.js';
import { publishOpenDoorByCustomer } from './mqttService.js';
import { broadcastMachineStatus } from '../routes/machineStream.js'; // หรือ sseAdmin.js แล้วแต่ path
import { notifyOrder } from './paymentEventService.js';
import { createError } from '../utils/errors.js';
import { retryOnDeadlock } from '../utils/retryOnDeadlock.js';
import { handleOutOfStock, handleUnfulfilledPayment } from './notificationService.js';
import { lockSlot } from './slotStatusService.js';
import { applyProductAnalyticsOnSuccess } from './productAnalyticsService.js';
import { sendPayoutNotificationEmail } from './emailService.js';

/** จ่ายสินค้าเฉพาะรายการที่ยังรอชำระอยู่และเงินเข้าทันเวลา นอกนั้นบันทึกยอดไว้แล้วให้แอดมินจัดการ */
function refuseToDispense(order, slot) {
  if (order.paymentStatus !== 'PENDING') return 'LATE_PAYMENT';
  if (Date.now() - order.createdAt.getTime() > LATE_PAYMENT_MS) return 'LATE_PAYMENT';
  if (!slot || slot.status === 'UNAVAILABLE') return 'SLOT_UNAVAILABLE';
  if (slot.stockQuantity < 1) return 'OUT_OF_STOCK';
  return null;
}

async function findOrderForIntent(paymentIntent) {
  const transactionId = Number.parseInt(paymentIntent.metadata?.transaction_id, 10);
  const order = (transactionId && await prisma.transaction.findUnique({ where: { id: transactionId } }))
    || await prisma.transaction.findFirst({ where: { stripePaymentIntentId: paymentIntent.id } });

  if (!order) {
    logWebhookEvent('warn', 'webhook.transaction_not_found', 'No transaction matched PaymentIntent', {
      payment_intent_id: paymentIntent.id,
      metadata: paymentIntent.metadata,
    });
    throw createError('Transaction not found for PaymentIntent', 404, 'TRANSACTION_NOT_FOUND');
  }
  return order;
}

/** บันทึกเงินเข้าและตัด stock ใน transaction เดียว คืน null ถ้า webhook นี้เคยประมวลผลแล้ว */
async function recordPayment(tx, { id, machineId, slotNumber }, paymentIntentId) {
  // ล็อกช่องก่อนเสมอ (ลำดับเดียวกับการสั่งซื้อ) การปิดช่องกับการตัด stock จึงเกิดพร้อมกันไม่ได้
  const slot = await lockSlot(tx, machineId, slotNumber);
  const order = await tx.transaction.findUniqueOrThrow({ where: { id } });
  if (order.paymentStatus === 'SUCCEEDED') return null;

  const refusal = refuseToDispense(order, slot);
  const commandId = refusal ? null : randomUUID();
  const { count } = await tx.transaction.updateMany({
    where: { id, paymentStatus: order.paymentStatus },
    data: {
      paymentStatus: 'SUCCEEDED',
      stripePaymentIntentId: paymentIntentId,
      ...(refusal ? { dispenseStatus: 'NOT_DISPENSED', dispenseCode: refusal } : { dispenseCommandId: commandId }),
    },
  });
  if (count === 0) {
    // มีคำสั่งอื่นเปลี่ยนรายการนี้ไประหว่างทาง: เริ่มใหม่แล้วตัดสินจากสถานะล่าสุด
    // ต้องเป็น 5xx เพราะ 4xx ทำให้ Stripe ไม่ส่งซ้ำ
    throw createError('Transaction changed during payment', 503, 'TRANSACTION_CONFLICT');
  }

  if (!refusal) await tx.slot.update({ where: { id: slot.id }, data: { stockQuantity: { decrement: 1 } } });
  await applyProductAnalyticsOnSuccess(tx, { productId: order.productId, amount: order.amount, quantity: order.quantity });
  await tx.machine.update({
    where: { id: machineId },
    data: {
      salesCount: { increment: order.quantity ?? 1 },
      totalRevenue: { increment: order.amount },
      lastTransactionAt: new Date(),
    },
  });
  return { refusal, commandId };
}

/** คืนเหตุผลที่ไม่ได้จ่ายสินค้า หรือ null ถ้าส่งคำสั่งแล้ว */
async function openDoor(order, commandId) {
  const context = { transaction_id: order.id, machine_id: order.machineId, slot_number: order.slotNumber, command_id: commandId };
  let failure = null;
  try {
    const { topic } = await publishOpenDoorByCustomer(order.machineId, order.slotNumber, commandId);
    logWebhookEvent('info', 'webhook.mqtt_command_sent', 'Open door MQTT command published', { ...context, topic });
  } catch (err) {
    failure = err.code ?? 'MQTT_PUBLISH_ERROR';
    logWebhookEvent('error', 'webhook.mqtt_command_failed', 'Payment succeeded but MQTT publish failed', { ...context, error: err.message, code: failure });
  }
  // ผลจากตู้อาจมาถึงก่อนบรรทัดนี้ ต้องไม่เขียนทับ
  await prisma.transaction.updateMany({
    where: { id: order.id, dispenseStatus: null },
    data: { dispenseStatus: failure ? 'NOT_DISPENSED' : 'COMMAND_SENT', dispenseCode: failure },
  });
  const { dispenseCode } = await prisma.transaction.findUniqueOrThrow({ where: { id: order.id }, select: { dispenseCode: true } });
  return dispenseCode;
}

async function broadcastSale({ machineId, slotNumber }, dispensedStock) {
  const [slot, machine] = await Promise.all([
    prisma.slot.findUnique({
      where: { machineId_slotNumber: { machineId, slotNumber } },
      select: { id: true, stockQuantity: true, productId: true, product: { select: { name: true } } },
    }),
    prisma.machine.findUnique({
      where: { id: machineId },
      select: { salesCount: true, totalRevenue: true, lastTransactionAt: true },
    }),
  ]);

  await broadcastMachineStatus(machineId, {
    type: 'sales_metrics_update',
    sales_count: machine?.salesCount ?? 0,
    total_revenue: Number(machine?.totalRevenue ?? 0),
    last_transaction_at: machine?.lastTransactionAt ?? null,
  });
  if (!dispensedStock) return;

  await broadcastMachineStatus(machineId, {
    type: 'stock_update', slotNumber, slotId: slot?.id ?? null, stock: slot?.stockQuantity ?? 0,
  });
  if (slot?.stockQuantity === 0) {
    await handleOutOfStock({ machineId, slotNumber, productId: slot.productId, productName: slot.product?.name ?? null });
  }
}

export async function handlePaymentIntentSucceeded(paymentIntent) {
  const order = await findOrderForIntent(paymentIntent);
  const { id, machineId, slotNumber } = order;

  const recorded = await retryOnDeadlock(() => prisma.$transaction((tx) => recordPayment(tx, order, paymentIntent.id)));
  if (!recorded) {
    logWebhookEvent('info', 'webhook.duplicate', 'Payment already processed (idempotent skip)', {
      transaction_id: id, payment_intent_id: paymentIntent.id,
    });
    return { transaction_id: id, already_processed: true };
  }

  const code = recorded.refusal ?? await openDoor(order, recorded.commandId);
  const dispenseStatus = code ? 'NOT_DISPENSED' : 'COMMAND_SENT';
  logWebhookEvent(code ? 'error' : 'info', 'webhook.payment_recorded', 'PromptPay payment recorded', {
    transaction_id: id, payment_intent_id: paymentIntent.id, machine_id: machineId, slot_number: slotNumber, dispense_status: dispenseStatus, code,
  });
  await notifyOrder(id, { payment_status: 'SUCCEEDED', dispense_status: dispenseStatus });

  // เงินและผลการจ่ายสินค้าบันทึกแล้ว การแจ้งแอดมินที่ล้มเหลวต้องไม่ทำให้ Stripe ส่งซ้ำ
  const followUps = await Promise.allSettled([
    broadcastSale(order, !recorded.refusal),
    code ? handleUnfulfilledPayment({ machineId, slotNumber, transactionId: id, code }) : null,
  ]);
  for (const { status, reason } of followUps) {
    if (status === 'rejected') {
      logWebhookEvent('error', 'webhook.follow_up_failed', 'Payment recorded but an admin update failed', { transaction_id: id, error: reason.message });
    }
  }

  return { transaction_id: id, already_processed: false, dispense_status: dispenseStatus, dispense_code: code };
}

export async function upsertPayoutFromWebhook(payoutObj, eventType) {
  const stripePayoutId = payoutObj.id;
  const amount = payoutObj.amount / 100;
  const currency = payoutObj.currency;
  const arrivalDate = new Date(payoutObj.arrival_date * 1000);
  const status = payoutObj.status;
  const method = payoutObj.method;
  const createdAtStripe = new Date(payoutObj.created * 1000);
  const failureMessage = payoutObj.failure_message;

  try {
    const existing = await prisma.stripePayout.findUnique({
      where: { stripePayoutId }
    });

    const isNew = !existing;
    const isStatusChanged = existing && existing.status !== status;

    await prisma.stripePayout.upsert({
      where: { stripePayoutId },
      update: {
        amount,
        currency,
        arrivalDate,
        status,
        method,
        syncedAt: new Date()
      },
      create: {
        stripePayoutId,
        amount,
        currency,
        arrivalDate,
        status,
        method,
        createdAtStripe
      }
    });

    logWebhookEvent('info', 'webhook.payout_upserted', 'Payout upserted from webhook', {
      stripe_payout_id: stripePayoutId,
      status,
      event_type: eventType
    });

    // Send email notifications
    if (eventType === 'payout.paid' || eventType === 'payout.failed') {
      if (isNew || isStatusChanged) {
        await sendPayoutNotificationEmail(eventType, {
          payoutId: stripePayoutId,
          amount,
          currency,
          arrivalDate,
          status,
          method,
          failureMessage
        });
      } else {
        logWebhookEvent('info', 'webhook.payout_email_skipped', 'Skipped email because status has not changed', {
          stripe_payout_id: stripePayoutId,
          status
        });
      }
    }

    return { handled: true, type: eventType, stripe_payout_id: stripePayoutId };
  } catch (err) {
    logWebhookEvent('error', 'webhook.payout_upsert_failed', 'Failed to upsert payout', {
      stripe_payout_id: stripePayoutId,
      error: err.message
    });
    throw err;
  }
}

export async function processStripeEvent(event) {
  const obj = event.data?.object;
  if (obj?.metadata?.owner && obj.metadata.owner !== 'bankloncake') {
    logWebhookEvent('info', 'webhook.ignored', 'Ignored event not belonging to bankloncake', { type: event.type, owner: obj.metadata.owner });
    return { handled: true, type: event.type, reason: 'ignored_not_bankloncake' };
  }

  switch (event.type) {
    case 'payment_intent.succeeded': {
      return handlePaymentIntentSucceeded(obj);
    }

    case 'payment_intent.payment_failed': {
      const transactionIdRaw = obj.metadata?.transaction_id;
      const parsedId = transactionIdRaw ? Number.parseInt(transactionIdRaw, 10) : null;

      if (parsedId) {
        const { count } = await prisma.transaction.updateMany({
          where: { id: parsedId, paymentStatus: 'PENDING' },
          data: { paymentStatus: 'FAILED' },
        });
        if (count > 0) await notifyOrder(parsedId, { payment_status: 'FAILED' });
      }

      logWebhookEvent('warn', 'webhook.payment_failed', 'PaymentIntent failed', {
        payment_intent_id: obj.id,
        transaction_id: transactionIdRaw ?? null,
      });
      return { handled: true, type: event.type };
    }

    case 'payout.created':
    case 'payout.updated':
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled': {
      return upsertPayoutFromWebhook(obj, event.type);
    }

    default:
      logWebhookEvent('info', 'webhook.ignored', 'Unhandled Stripe event type', { type: event.type });
      return { handled: false, type: event.type };
  }
}
