import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import {
  findSlot, getRedisClient, placeOrder, prisma, request, resetFixtures, startApp, stopApp, stripe, userCookie,
} from './helpers/app.js';
import { updateSlotStatus } from '../src/services/slotStatusService.js';
import { handlePaymentIntentSucceeded } from '../src/services/webhookService.js';
import { handleMachineError, resolveMachineError } from '../src/services/notificationService.js';

let fx;
before(startApp);
after(stopApp);
beforeEach(async () => { fx = await resetFixtures(); });

const statusPath = (machine, slot) => `/api/admin/machines/${machine.uuid}/slots/${slot}/status`;
const setStatus = (status, { machine = fx.machineA, slot = 1, cookie = userCookie(fx.admin), ...extra } = {}) =>
  request('PATCH', statusPath(machine, slot), { cookie, body: { status, ...extra } });
const slotLogs = () => prisma.adminLog.findMany({ where: { action: 'SLOT_UPDATED' } });

const order = async (slotNumber) => {
  const res = await placeOrder(fx.machineA, slotNumber);
  assert.equal(res.status, 201);
  const { token, order: { order_number: transactionId } } = res.body.data;
  return { token, transactionId };
};
const findOrder = (id) => prisma.transaction.findUnique({ where: { id } });

test('SLOT-001 admin disables a slot and the database keeps it', async () => {
  const res = await setStatus('UNAVAILABLE', { reason: ' มอเตอร์ติด ' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.changed, true);
  assert.equal(res.body.data.slot.status, 'UNAVAILABLE');

  const row = await findSlot(fx.machineA, 1);
  assert.equal(row.status, 'UNAVAILABLE');
  assert.equal(row.statusReason, 'มอเตอร์ติด');
  assert.ok(row.statusUpdatedAt);
  assert.equal(row.stockQuantity, 5);

  const [log, ...rest] = await slotLogs();
  assert.equal(rest.length, 0);
  assert.equal(log.userId, fx.admin.id);
  assert.deepEqual(log.details.changes, { status: { from: 'AVAILABLE', to: 'UNAVAILABLE' } });

  const reloaded = await request('GET', `/api/admin/machines/${fx.machineA.uuid}/slots`, { cookie: userCookie(fx.admin) });
  assert.equal(reloaded.body.data.slots[0].status, 'UNAVAILABLE');
  assert.equal(reloaded.body.data.slots[0].status_reason, 'มอเตอร์ติด');
});

test('SLOT-002 missing slot returns Not Found', async () => {
  for (const slot of [9, 13]) {
    const res = await setStatus('UNAVAILABLE', { slot });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'SLOT_NOT_FOUND');
  }
});

test('SLOT-003 a slot belonging to another machine is rejected and untouched', async () => {
  const res = await setStatus('UNAVAILABLE', { slot: 7 }); // ช่อง 7 มีเฉพาะที่ตู้ B
  assert.equal(res.status, 404);
  assert.equal((await findSlot(fx.machineB, 7)).status, 'AVAILABLE');

  await setStatus('UNAVAILABLE', { slot: 1 });
  assert.equal((await findSlot(fx.machineB, 1)).status, 'AVAILABLE');

  const ghost = await setStatus('UNAVAILABLE', { machine: { uuid: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' } });
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.error.code, 'MACHINE_NOT_FOUND');
});

test('SLOT-004 invalid input is a validation error', async () => {
  const attempts = [
    setStatus('BROKEN'),
    setStatus(undefined),
    setStatus('UNAVAILABLE', { slot: 'abc' }),
    setStatus('UNAVAILABLE', { slot: '1x' }),
    setStatus('UNAVAILABLE', { reason: 'ก'.repeat(256) }),
    setStatus('UNAVAILABLE', { reason: { a: 1 } }),
    setStatus('UNAVAILABLE', { expected_status_updated_at: 'yesterday-ish' }),
  ];
  for (const res of await Promise.all(attempts)) {
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal((await findSlot(fx.machineA, 1)).status, 'AVAILABLE');
});

test('SLOT-005 non-admin is Forbidden', async () => {
  const res = await setStatus('UNAVAILABLE', { cookie: userCookie(fx.user) });
  assert.equal(res.status, 403);
  assert.equal((await findSlot(fx.machineA, 1)).status, 'AVAILABLE');
});

test('SLOT-006 anonymous or forged session is Unauthorized', async () => {
  for (const cookie of [null, 'authToken=forged']) {
    const res = await setStatus('UNAVAILABLE', { cookie });
    assert.equal(res.status, 401);
  }
  assert.equal((await findSlot(fx.machineA, 1)).status, 'AVAILABLE');
});

test('SLOT-007 an unavailable slot cannot be ordered', async () => {
  await setStatus('UNAVAILABLE');
  const res = await placeOrder(fx.machineA, 1);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'SLOT_UNAVAILABLE');
  assert.equal(await prisma.transaction.count(), 0);
  assert.equal((await placeOrder(fx.machineA, 2)).status, 201);
});

test('SLOT-007b disabling cancels unpaid orders of that slot only', async () => {
  const closed = await order(1);
  const other = await order(2);
  const intentId = (await findOrder(closed.transactionId)).stripePaymentIntentId;

  await setStatus('UNAVAILABLE');
  assert.equal(stripe.intents.get(intentId).status, 'canceled');
  assert.equal((await findOrder(closed.transactionId)).paymentStatus, 'CANCELLED');
  assert.equal((await findOrder(other.transactionId)).paymentStatus, 'PENDING');
});

test('SLOT-007c a slot closed while Stripe is answering leaves no payable QR', async () => {
  stripe.control.beforeCreate = () => setStatus('UNAVAILABLE');
  try {
    const res = await placeOrder(fx.machineA, 1);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'SLOT_UNAVAILABLE');
  } finally {
    stripe.control.beforeCreate = null;
  }
  assert.equal([...stripe.intents.values()].at(-1).status, 'canceled');
  assert.equal(await prisma.transaction.count({ where: { paymentStatus: 'PENDING' } }), 0);
});

test('SLOT-008 a payment racing with the closing slot is recorded but never dispensed', async () => {
  const { token, transactionId } = await order(1);
  const intent = stripe.intents.get((await findOrder(transactionId)).stripePaymentIntentId);
  intent.status = 'succeeded'; // ลูกค้าจ่ายแล้วแต่ webhook ยังมาไม่ถึง
  await setStatus('UNAVAILABLE');
  assert.equal((await findOrder(transactionId)).paymentStatus, 'PENDING');

  const result = await handlePaymentIntentSucceeded(intent);
  assert.deepEqual([result.dispense_status, result.dispense_code], ['NOT_DISPENSED', 'SLOT_UNAVAILABLE']);
  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 5);
  const seen = await request('GET', '/api/customer/orders/current', { token });
  assert.deepEqual([seen.body.data.order.payment_status, seen.body.data.order.dispense_status], ['SUCCEEDED', 'NOT_DISPENSED']);

  // Stripe ส่ง webhook ซ้ำได้: ต้องไม่จ่ายของและไม่แจ้งซ้ำ
  assert.equal((await handlePaymentIntentSucceeded(intent)).already_processed, true);

  // แจ้งเตือนคืนเงินต้องไม่ถูกปิดหรือเขียนทับเมื่อเครื่อง error แล้วกลับมา IDLE
  await handleMachineError({ machineId: fx.machineA.id, errorMessage: 'motor' });
  await resolveMachineError(fx.machineA.id);
  const open = await prisma.notification.findMany({ where: { resolvedAt: null } });
  assert.equal(open.length, 1);
  assert.match(open[0].message, new RegExp(`#${transactionId}`));
});

test('SLOT-009 repeating the same request succeeds without a duplicate log', async () => {
  await setStatus('UNAVAILABLE', { reason: 'ซ่อม' });
  const before = await findSlot(fx.machineA, 1);
  const again = await setStatus('UNAVAILABLE', { reason: 'อื่น' });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.changed, false);
  assert.deepEqual(await findSlot(fx.machineA, 1), before);
  assert.equal((await slotLogs()).length, 1);
});

test('SLOT-010 concurrent updates do not lose data', async (t) => {
  await t.test('same request ten times', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => setStatus('UNAVAILABLE')));
    assert.ok(results.every((res) => res.status === 200));
    assert.equal(results.filter((res) => res.body.data.changed).length, 1);
    assert.equal((await slotLogs()).length, 1);
  });

  await t.test('a stale screen cannot overwrite a newer change', async () => {
    fx = await resetFixtures();
    const first = await setStatus('UNAVAILABLE', { expected_status_updated_at: null });
    const seen = first.body.data.slot.status_updated_at;
    assert.equal((await setStatus('AVAILABLE', { expected_status_updated_at: seen })).status, 200);
    const stale = await setStatus('UNAVAILABLE', { expected_status_updated_at: null });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'SLOT_STATUS_CONFLICT');
    assert.equal((await findSlot(fx.machineA, 1)).status, 'AVAILABLE');
  });

  await t.test('status change racing with stock edits and a payment', async () => {
    fx = await resetFixtures();
    const { transactionId } = await order(1);
    const intent = stripe.intents.get((await findOrder(transactionId)).stripePaymentIntentId);
    intent.status = 'succeeded';
    const [paid] = await Promise.all([
      handlePaymentIntentSucceeded(intent),
      setStatus('UNAVAILABLE', { reason: 'race' }),
    ]);
    const slot = await findSlot(fx.machineA, 1);
    assert.equal(slot.status, 'UNAVAILABLE');
    assert.equal(slot.statusReason, 'race');
    assert.equal(slot.stockQuantity, paid.dispense_code === 'SLOT_UNAVAILABLE' ? 5 : 4);

    const edit = await request('PATCH', `/api/admin/machines/${fx.machineA.uuid}/slots/1`, {
      cookie: userCookie(fx.admin), body: { product_id: fx.product.id, stock_quantity: 9 },
    });
    assert.equal(edit.status, 200);
    assert.equal(edit.body.data.slot.status, 'UNAVAILABLE');
    assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 9);
  });
});

test('SLOT-011 a database error leaves nothing half-written', async () => {
  // userId ที่ไม่มีอยู่ทำให้ INSERT ของ audit log ผิด foreign key หลังจาก UPDATE slots ทำไปแล้ว
  await assert.rejects(updateSlotStatus({
    machineId: fx.machineA.id, slotNumber: 1, status: 'UNAVAILABLE', audit: { userId: 999999 },
  }));
  const row = await findSlot(fx.machineA, 1);
  assert.equal(row.status, 'AVAILABLE');
  assert.equal(row.statusUpdatedAt, null);
  assert.equal((await slotLogs()).length, 0);
});

test('SLOT-012 re-enabling makes the slot sellable again', async (t) => {
  await t.test('normal machine', async () => {
    await setStatus('UNAVAILABLE', { reason: 'ซ่อม' });
    const res = await setStatus('AVAILABLE');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.slot.status_reason, null);
    assert.equal((await placeOrder(fx.machineA, 1)).status, 201);
    assert.equal((await slotLogs()).length, 2);
  });

  await t.test('machine reporting ERROR', async () => {
    fx = await resetFixtures();
    await setStatus('UNAVAILABLE');
    const redis = await getRedisClient();
    await redis.set(`telemetry:machine:${fx.machineA.id}`, JSON.stringify({ operationalState: 'ERROR' }));
    const res = await setStatus('AVAILABLE');
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'MACHINE_ERROR_STATE');
    assert.equal((await findSlot(fx.machineA, 1)).status, 'UNAVAILABLE');
  });
});

test('customers see the status but never the internal reason', async () => {
  await setStatus('UNAVAILABLE', { reason: 'ความลับภายใน' });
  const res = await request('GET', `/api/customer/machines/${fx.machineA.uuid}`);
  assert.equal(res.body.data.slots[0].status, 'UNAVAILABLE');
  assert.ok(!JSON.stringify(res.body).includes('ความลับภายใน'));
});
