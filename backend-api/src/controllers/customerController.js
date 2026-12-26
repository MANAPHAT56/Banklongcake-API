import * as adminService from '../services/adminService.js';
import { cancelOrder, createOrder, formatOrder, getOrderByToken, getOrderWithPayment, isMockPaymentEnabled } from '../services/orderService.js';
import { getCustomerMachine } from '../services/slotService.js';
import { handlePaymentIntentSucceeded } from '../services/webhookService.js';
import { success } from '../utils/apiResponse.js';
import { createError } from '../utils/errors.js';
import { resolveMachineRef } from '../utils/resolveMachine.js';

const handler = (run) => async (req, res, next) => {
  try {
    await run(req, res);
  } catch (err) {
    next(err);
  }
};

const readToken = (req) => req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? null;

/** หน้านี้เปิดสาธารณะ จึงเลือกส่งเฉพาะข้อมูลที่ใช้หาตู้ ไม่มียอดขายและ telemetry */
const PUBLIC_MACHINE_FIELDS = [
  'machineUuid', 'machine_uuid', 'name', 'location', 'province', 'latitude', 'longitude',
  'service_status', 'serviceStatus', 'connection_status', 'connectionStatus',
];

export const listMachines = handler(async (req, res) => {
  const { page, limit, search, province, status } = req.query;
  const { data: rows, pagination } = await adminService.listMachines({
    page, limit, search, province, status,
    connectionStatus: req.query.connectionStatus ?? req.query.connection_status,
  });
  const data = rows.map((machine) => Object.fromEntries(PUBLIC_MACHINE_FIELDS.map((field) => [field, machine[field]])));
  success(res, { data, machines: data, pagination });
});

export const getMachine = handler(async (req, res) => {
  const { id } = await resolveMachineRef(req.params.machineRef);
  success(res, await getCustomerMachine(id));
});

export const postOrder = handler(async (req, res) => {
  const { id: machineId } = await resolveMachineRef(req.params.machineRef);
  success(res, await createOrder({
    machineId,
    slotNumber: Number(req.body?.slot_number),
    previousToken: readToken(req),
  }), 201);
});

export const getCurrentOrder = handler(async (req, res) => {
  const order = await getOrderByToken(readToken(req));
  // การถามสถานะซ้ำทุกไม่กี่วินาทีไม่ต้องเรียก Stripe
  success(res, { order: req.query.payment === 'true' ? await getOrderWithPayment(order) : await formatOrder(order) });
});

export const cancelCurrentOrder = handler(async (req, res) => {
  const token = readToken(req);
  await cancelOrder(await getOrderByToken(token));
  success(res, { order: await formatOrder(await getOrderByToken(token)) });
});

/** สำหรับทดสอบเท่านั้น: ผ่านขั้นตอนเดียวกับ webhook จริง */
export const mockPayCurrentOrder = handler(async (req, res) => {
  if (!isMockPaymentEnabled()) throw createError('Mock payments are disabled', 403, 'MOCK_PAYMENTS_DISABLED');
  const token = readToken(req);
  const order = await getOrderByToken(token);
  await handlePaymentIntentSucceeded({
    id: order.stripePaymentIntentId ?? `pi_mock_${order.id}`,
    metadata: { transaction_id: String(order.id) },
  });
  success(res, { order: await formatOrder(await getOrderByToken(token)) });
});
