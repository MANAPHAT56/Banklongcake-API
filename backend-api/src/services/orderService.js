import crypto from 'node:crypto';
import { ORDER_ACCESS_MS, orderExpiresAt } from '../config/orders.js';
import { getStripe } from '../config/stripe.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { createError } from '../utils/errors.js';
import { buildPublicImageUrl } from '../utils/imageUrl.js';
import { retryOnDeadlock } from '../utils/retryOnDeadlock.js';
import { buildTransactionSnapshot } from '../utils/transactionSnapshot.js';
import { notifyOrder } from './paymentEventService.js';
import { qrPng } from './qrService.js';
import { lockSlot } from './slotStatusService.js';
import { isUpdatingFirmware } from './firmwareService.js';

const MIN_SLOT = 1;
const MAX_SLOT = 12;
const MIN_AMOUNT_SATANG = 100;
/** ถ้ายังไม่มีผลการจ่ายสินค้าหลังจากนี้ ถือว่าเซิร์ฟเวอร์หยุดกลางทาง ลูกค้าต้องติดต่อเจ้าหน้าที่ */
const DISPENSE_RESULT_TIMEOUT_MS = 30_000;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export const isMockPaymentEnabled = () =>
  process.env.ENABLE_MOCK_PAYMENTS === 'true' && process.env.NODE_ENV !== 'production';

// ─── อ่านรายการ ───────────────────────────────────────────────────────────────

/** token คือสิทธิ์เดียวที่ใช้ดูหรือยกเลิกรายการ เลขที่รายการเดาได้จึงใช้แทนไม่ได้ */
export async function getOrderByToken(token) {
  if (!token) throw createError('Order token is required', 401, 'ORDER_TOKEN_MISSING');

  const session = await prisma.orderSession.findUnique({ where: { secret: hashToken(token) } });
  if (!session) throw createError('Order not found', 404, 'ORDER_NOT_FOUND');
  if (session.expiresAt <= new Date()) throw createError('Order access has expired', 410, 'ORDER_ACCESS_EXPIRED');

  const order = await prisma.transaction.findUnique({
    where: { id: session.transactionId },
    include: { machine: { select: { uuid: true } } },
  });
  if (!order) throw createError('Order not found', 404, 'ORDER_NOT_FOUND');
  return order;
}

function customerDispenseStatus(order) {
  if (order.paymentStatus !== 'SUCCEEDED' || order.dispenseStatus) return order.dispenseStatus;
  return Date.now() - order.updatedAt.getTime() > DISPENSE_RESULT_TIMEOUT_MS ? 'NOT_DISPENSED' : null;
}

export async function formatOrder(order, paymentIntent = null) {
  const qr = paymentIntent?.next_action?.promptpay_display_qr_code;
  return {
    order_number: order.id,
    machine_uuid: order.machine.uuid,
    slot_number: order.slotNumber,
    amount: Number(order.amount),
    product: { name: order.productName, image_url: buildPublicImageUrl(order.productImageUrl) },
    payment_status: order.paymentStatus,
    dispense_status: customerDispenseStatus(order),
    door_opened: order.doorOpenedAt !== null,
    created_at: order.createdAt.toISOString(),
    expires_at: orderExpiresAt(order.createdAt).toISOString(),
    // สร้างรูปเองจากข้อมูลพร้อมเพย์ เพื่อให้ลูกค้าบันทึกลงเครื่องแล้วเปิดในแอปธนาคารได้
    payment_qr: qr ? (qr.data ? await qrPng(qr.data, 640) : qr.image_url_png ?? null) : null,
    mock_payment: isMockPaymentEnabled(),
  };
}

export async function getOrderWithPayment(order) {
  if (order.paymentStatus !== 'PENDING' || !order.stripePaymentIntentId) return formatOrder(order);
  try {
    return await formatOrder(order, await getStripe().paymentIntents.retrieve(order.stripePaymentIntentId));
  } catch (err) {
    logger.error('order.payment_lookup_failed', 'Could not load the payment QR', { transaction_id: order.id, message: err.message });
    throw createError('Payment provider is unavailable', 502, 'PAYMENT_PROVIDER_ERROR');
  }
}

// ─── สต็อกที่จองไว้ ────────────────────────────────────────────────────────────

/** รายการที่รอชำระถือว่าจองสินค้าไว้ 1 ชิ้น จนกว่าจะจ่าย ยกเลิก หรือหมดเวลา */
export async function getReservedBySlot(machineId) {
  const rows = await prisma.transaction.groupBy({
    by: ['slotNumber'],
    where: { machineId, paymentStatus: 'PENDING' },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.slotNumber, row._count._all]));
}

async function reserve(tx, machineId, slotNumber, token) {
  // ต้องล็อกช่องเป็นคำสั่งแรก การนับด้านล่างจึงเห็นรายการของคนก่อนหน้าครบ
  const locked = await lockSlot(tx, machineId, slotNumber);
  const machine = await tx.machine.findUniqueOrThrow({
    where: { id: machineId },
    select: { status: true, connectionStatus: true },
  });
  if (machine.status !== 'ACTIVE') throw createError('Machine is not in service', 409, 'MACHINE_UNAVAILABLE');
  if (machine.connectionStatus !== 'ONLINE') throw createError('Machine is offline', 409, 'MACHINE_OFFLINE');
  if (await isUpdatingFirmware(tx, machineId)) throw createError('Machine is updating', 409, 'MACHINE_UNAVAILABLE');
  if (!locked) throw createError(`Slot ${slotNumber} is not configured`, 404, 'SLOT_NOT_FOUND');
  if (locked.status === 'UNAVAILABLE') throw createError(`Slot ${slotNumber} is unavailable`, 409, 'SLOT_UNAVAILABLE');

  const { product } = await tx.slot.findUniqueOrThrow({ where: { id: locked.id }, include: { product: true } });
  if (!product || product.isDeleted) throw createError(`Slot ${slotNumber} has no product`, 409, 'SLOT_EMPTY');
  if (Math.round(Number(product.price) * 100) < MIN_AMOUNT_SATANG) {
    throw createError('Product price is below the payment minimum', 409, 'INVALID_PRICE');
  }

  const reserved = await tx.transaction.count({ where: { machineId, slotNumber, paymentStatus: 'PENDING' } });
  if (locked.stockQuantity <= 0) throw createError(`Slot ${slotNumber} is out of stock`, 409, 'OUT_OF_STOCK');
  if (locked.stockQuantity - reserved <= 0) {
    throw createError(`Slot ${slotNumber} is reserved by other orders`, 409, 'SLOT_RESERVED');
  }

  const order = await tx.transaction.create({
    data: {
      machineId,
      slotNumber,
      productId: product.id,
      amount: product.price,
      ...buildTransactionSnapshot(product, 1),
    },
    include: { machine: { select: { uuid: true } } },
  });
  await tx.orderSession.create({
    data: {
      secret: hashToken(token),
      machineId,
      transactionId: order.id,
      expiresAt: new Date(Date.now() + ORDER_ACCESS_MS),
    },
  });
  return order;
}

// ─── สร้างรายการพร้อม QR ชำระเงิน ──────────────────────────────────────────────

async function createPromptPayIntent(order) {
  const params = {
    amount: Math.round(Number(order.amount) * 100),
    currency: 'thb',
    payment_method_types: ['promptpay'],
    payment_method_data: {
      type: 'promptpay',
      billing_details: {
        email: process.env.STRIPE_PROMPTPAY_BILLING_EMAIL?.trim() || `machine-${order.machineId}@no-reply.vending.local`,
      },
    },
    confirm: true,
    metadata: {
      transaction_id: String(order.id),
      machine_id: String(order.machineId),
      slot_number: String(order.slotNumber),
      product_id: String(order.productId),
      owner: 'bankloncake',
    },
  };
  if (process.env.STRIPE_RETURN_URL) params.return_url = process.env.STRIPE_RETURN_URL;
  return getStripe().paymentIntents.create(params, { idempotencyKey: `order-${order.id}-${order.createdAt.getTime()}` });
}

export async function createOrder({ machineId, slotNumber, previousToken }) {
  if (!Number.isInteger(slotNumber) || slotNumber < MIN_SLOT || slotNumber > MAX_SLOT) {
    throw createError(`slot_number must be between ${MIN_SLOT} and ${MAX_SLOT}`, 400, 'VALIDATION_ERROR');
  }

  // หนึ่งเครื่องมีรายการรอชำระได้ทีละรายการ ไม่อย่างนั้นการกลับไปเลือกใหม่จะจองสินค้าค้างไว้
  if (previousToken) {
    const previous = await getOrderByToken(previousToken).catch((err) => {
      if (err.statusCode === 404 || err.statusCode === 410) return null;
      throw err;
    });
    if (previous) await cancelOrder(previous);
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const order = await retryOnDeadlock(() => prisma.$transaction((tx) => reserve(tx, machineId, slotNumber, token)));

  let intent;
  try {
    intent = await createPromptPayIntent(order);
  } catch (err) {
    await prisma.transaction.updateMany({ where: { id: order.id, paymentStatus: 'PENDING' }, data: { paymentStatus: 'FAILED' } });
    logger.error('order.payment_failed', 'Could not create the PromptPay payment', {
      transaction_id: order.id, stripe_type: err.type ?? null, stripe_code: err.code ?? null, message: err.message,
    });
    throw createError('Payment provider is unavailable', 502, 'PAYMENT_PROVIDER_ERROR');
  }

  const saved = await prisma.transaction.updateMany({
    where: { id: order.id, paymentStatus: 'PENDING' },
    data: { stripePaymentIntentId: intent.id },
  });
  if (saved.count === 0) {
    // แอดมินปิดช่องระหว่างที่รอ Stripe ตอบ
    await cancelIntent(intent.id);
    throw createError(`Slot ${slotNumber} is unavailable`, 409, 'SLOT_UNAVAILABLE');
  }

  logger.info('order.created', 'Order created with PromptPay QR', {
    transaction_id: order.id, machine_id: machineId, slot_number: slotNumber, payment_intent_id: intent.id,
  });
  return { token, order: await formatOrder(order, intent) };
}

// ─── ปล่อยรายการที่ยังไม่จ่าย ──────────────────────────────────────────────────

/** คืน intent ถ้าลูกค้าจ่ายไปแล้วหรือธนาคารกำลังดำเนินการ, null ถ้า QR ใช้ไม่ได้แล้วแน่นอน */
async function cancelIntent(intentId) {
  const { paymentIntents } = getStripe();
  try {
    await paymentIntents.cancel(intentId);
    return null;
  } catch (cancelError) {
    if (cancelError.code === 'resource_missing') return null;
    const intent = await paymentIntents.retrieve(intentId);
    if (intent.status === 'canceled') return null;
    if (intent.status === 'succeeded' || intent.status === 'processing') return intent;
    throw cancelError;
  }
}

/**
 * ยกเลิก QR ที่ Stripe ก่อนคืนสินค้าที่จองเสมอ ไม่อย่างนั้นลูกค้ายังจ่าย QR เดิมได้
 * @returns {Promise<{ released: boolean, paidIntent: object | null }>}
 */
export async function releaseOrder(order, paymentStatus, reason = null) {
  if (order.stripePaymentIntentId) {
    const paidIntent = await cancelIntent(order.stripePaymentIntentId);
    if (paidIntent) return { released: false, paidIntent };
  }
  const { count } = await prisma.transaction.updateMany({
    where: { id: order.id, paymentStatus: 'PENDING', stripePaymentIntentId: order.stripePaymentIntentId },
    data: { paymentStatus },
  });
  if (count > 0) {
    await notifyOrder(order.id, { payment_status: paymentStatus, reason });
    return { released: true, paidIntent: null };
  }
  // QR เพิ่งถูกผูกกับรายการหลังจากที่อ่านมา ต้องยกเลิก QR นั้นด้วย
  const latest = await prisma.transaction.findUnique({ where: { id: order.id } });
  if (latest?.paymentStatus === 'PENDING' && latest.stripePaymentIntentId !== order.stripePaymentIntentId) {
    return releaseOrder(latest, paymentStatus, reason);
  }
  return { released: false, paidIntent: null };
}

export async function cancelOrder(order) {
  if (order.paymentStatus === 'PENDING') {
    let result;
    try {
      result = await releaseOrder(order, 'CANCELLED');
    } catch (err) {
      logger.error('order.cancel_failed', 'Could not cancel the payment', { transaction_id: order.id, message: err.message });
      throw createError('Payment provider is unavailable', 502, 'PAYMENT_PROVIDER_ERROR');
    }
    if (result.paidIntent) throw createError('Payment was already received', 409, 'ORDER_ALREADY_PAID');
    return;
  }
  // จ่ายแล้วแต่ยังไม่รู้ผลการจ่ายสินค้า ต้องให้ลูกค้าเห็นผลก่อนเริ่มรายการใหม่
  if (order.paymentStatus === 'SUCCEEDED' && !customerDispenseStatus(order)) {
    throw createError('Payment was already received', 409, 'ORDER_ALREADY_PAID');
  }
}

/** ปล่อยทุกรายการที่ยังไม่จ่ายของช่องที่เพิ่งปิด */
export async function releaseSlotOrders(machineId, slotNumber) {
  const orders = await prisma.transaction.findMany({ where: { machineId, slotNumber, paymentStatus: 'PENDING' } });
  await Promise.all(orders.map(async (order) => {
    try {
      await releaseOrder(order, 'CANCELLED', 'SLOT_UNAVAILABLE');
    } catch (err) {
      // รายการยังรอชำระ ถ้าเงินเข้ามา webhook จะไม่จ่ายสินค้าและแจ้งแอดมิน
      logger.warn('order.release_failed', 'Could not cancel the payment of a closed slot', { transaction_id: order.id, message: err.message });
    }
  }));
}
