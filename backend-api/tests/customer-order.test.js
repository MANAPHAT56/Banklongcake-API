import './helpers/env.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, beforeEach, test } from 'node:test';
import WebSocket from 'ws';
import {
  findSlot, placeOrder, prisma, request, resetFixtures, startApp, stopApp, stripe, userCookie, websocketUrl,
} from './helpers/app.js';
import { handlePaymentIntentSucceeded, processStripeEvent } from '../src/services/webhookService.js';
import { recordDispenseResult } from '../src/services/dispenseResultService.js';
import { handleUnfulfilledPayment } from '../src/services/notificationService.js';
import { expireTransactions } from '../src/workers/expireTransactionsWorker.js';

let fx;
before(() => startApp({ websocket: true }));
after(stopApp);
beforeEach(async () => { fx = await resetFixtures(); });

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000);
const current = (token, query = '') => request('GET', `/api/customer/orders/current${query}`, { token });
const cancel = (token) => request('POST', '/api/customer/orders/current/cancel', { token });
const setStock = (slotNumber, stockQuantity) =>
  prisma.slot.updateMany({ where: { machineId: fx.machineA.id, slotNumber }, data: { stockQuantity } });
const shownStock = async (slotNumber) =>
  (await request('GET', `/api/customer/machines/${fx.machineA.uuid}`)).body.data.slots[slotNumber - 1].stock_quantity;

async function order(slotNumber = 1) {
  const res = await placeOrder(fx.machineA, slotNumber);
  assert.equal(res.status, 201);
  const { token, order: { order_number: id } } = res.body.data;
  const row = await prisma.transaction.findUnique({ where: { id } });
  return { token, id, intent: stripe.intents.get(row.stripePaymentIntentId) };
}

test('QR-001 admin gets a permanent QR that points at the machine page', async () => {
  const path = `/api/admin/machines/${fx.machineA.uuid}/qr`;
  const res = await request('GET', path, { cookie: userCookie(fx.admin) });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.url, `http://localhost:5173/m/${fx.machineA.uuid}`);
  assert.match(res.body.data.image_png, /^data:image\/png;base64,/);
  assert.match(res.body.data.image_svg, /<svg/);
  assert.equal((await request('GET', path)).status, 401);
  assert.equal((await request('GET', path, { cookie: userCookie(fx.user) })).status, 403);
});

test('QR-002 a missing web address is an error, not a guessed URL', async () => {
  const saved = process.env.CUSTOMER_WEB_URL;
  process.env.CUSTOMER_WEB_URL = '';
  try {
    const res = await request('GET', `/api/admin/machines/${fx.machineA.uuid}/qr`, { cookie: userCookie(fx.admin) });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'CUSTOMER_WEB_URL_NOT_CONFIGURED');
  } finally {
    process.env.CUSTOMER_WEB_URL = saved;
  }
});

test('ORDER-001 scan, order and pay without any kiosk', async () => {
  const machine = await request('GET', `/api/customer/machines/${fx.machineA.uuid}`);
  assert.equal(machine.status, 200);
  assert.equal(machine.body.data.slots.length, 12);
  assert.equal(await prisma.transaction.count(), 0); // แค่เปิดหน้าไม่สร้างรายการ

  const res = await placeOrder(fx.machineA, 1);
  assert.equal(res.status, 201);
  assert.equal(res.body.data.order.payment_status, 'PENDING');
  assert.match(res.body.data.order.payment_qr, /^data:image\/png/);

  const { token } = res.body.data;
  assert.equal((await current(token)).body.data.order.payment_qr, null);
  assert.match((await current(token, '?payment=true')).body.data.order.payment_qr, /^data:image\/png/); // รีเฟรชหน้าแล้วจ่ายต่อได้

  await request('POST', '/api/customer/orders/current/mock-pay', { token });
  const paid = (await current(token)).body.data.order;
  assert.deepEqual([paid.payment_status, paid.dispense_status], ['SUCCEEDED', 'NOT_DISPENSED']); // test ไม่มี MQTT
  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 4);
  const row = await prisma.transaction.findFirst();
  assert.equal(row.dispenseCode, 'MQTT_NOT_CONFIGURED');
  assert.equal(await prisma.notification.count({ where: { resolvedAt: null } }), 1); // แอดมินต้องรู้ว่าลูกค้าไม่ได้ของ
});

test('ORDER-002 only the token opens an order, and it is not stored in clear', async () => {
  const { token, id } = await order();
  assert.equal((await current()).status, 401);
  assert.equal((await current(String(id))).status, 404);
  assert.equal((await current('x'.repeat(43))).status, 404);
  assert.equal((await cancel('x'.repeat(43))).status, 404);
  const session = await prisma.orderSession.findFirst();
  assert.notEqual(session.secret, token);
  await prisma.orderSession.update({ where: { id: session.id }, data: { expiresAt: minutesAgo(1) } });
  assert.equal((await current(token)).status, 410);
});

test('ORDER-003 the last item cannot be sold twice', async () => {
  await setStock(1, 1);
  const results = await Promise.all(Array.from({ length: 6 }, () => placeOrder(fx.machineA, 1)));
  assert.equal(results.filter((res) => res.status === 201).length, 1);
  for (const res of results.filter(({ status }) => status !== 201)) assert.equal(res.body.error.code, 'SLOT_RESERVED');
  assert.equal(await shownStock(1), 0);
  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 1);
});

test('ORDER-004 customers at the same machine do not disturb each other', async () => {
  const [a, b] = await Promise.all([order(1), order(2)]);
  assert.notEqual(a.id, b.id);
  await cancel(a.token);
  assert.equal((await current(b.token)).body.data.order.payment_status, 'PENDING');
});

test('ORDER-005 cancelling frees the item and kills the QR', async () => {
  await setStock(1, 1);
  const { token, intent } = await order();
  const res = await cancel(token);
  assert.equal(res.body.data.order.payment_status, 'CANCELLED');
  assert.equal(intent.status, 'canceled');
  assert.equal(await shownStock(1), 1);
  assert.equal((await cancel(token)).status, 200);
});

test('ORDER-006 choosing again on the same phone replaces the previous order', async () => {
  const first = await order(1);
  const second = await placeOrder(fx.machineA, 2, first.token);
  assert.equal(second.status, 201);
  assert.equal((await current(first.token)).body.data.order.payment_status, 'CANCELLED');
  assert.equal((await placeOrder(fx.machineA, 1, 'unknown-token')).status, 201);
});

test('ORDER-007 an order that was just paid cannot be cancelled or replaced', async () => {
  const { token, intent } = await order();
  intent.status = 'succeeded';
  for (const res of [await cancel(token), await placeOrder(fx.machineA, 2, token)]) {
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'ORDER_ALREADY_PAID');
  }
  assert.equal((await current(token)).body.data.order.payment_status, 'PENDING');
});

test('ORDER-008 expired orders release the item, paid ones are recovered', async () => {
  await setStock(1, 2);
  const unpaid = await order(1);
  const paid = await order(1);
  const fresh = await order(2);
  paid.intent.status = 'succeeded'; // webhook หาย
  await prisma.transaction.updateMany({ where: { id: { in: [unpaid.id, paid.id] } }, data: { createdAt: minutesAgo(11) } });

  await expireTransactions();
  const status = async (token) => (await current(token)).body.data.order.payment_status;
  assert.equal(await status(unpaid.token), 'EXPIRED');
  assert.equal(unpaid.intent.status, 'canceled');
  assert.equal(await status(paid.token), 'SUCCEEDED');
  assert.equal(await status(fresh.token), 'PENDING');
  assert.equal(await shownStock(1), 1);
});

test('ORDER-009 a late payment is recorded for refund but does not open the door', async () => {
  const late = await order(1);
  await prisma.transaction.update({ where: { id: late.id }, data: { createdAt: minutesAgo(30) } });
  assert.equal((await handlePaymentIntentSucceeded(late.intent)).dispense_code, 'LATE_PAYMENT');

  const cancelled = await order(2);
  await cancel(cancelled.token);
  assert.equal((await handlePaymentIntentSucceeded(cancelled.intent)).dispense_code, 'LATE_PAYMENT');

  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 5);
  assert.equal(await prisma.transaction.count({ where: { paymentStatus: 'SUCCEEDED' } }), 2);
  assert.equal(await prisma.notification.count({ where: { resolvedAt: null } }), 2);
});

test('ORDER-010 paying after stock was removed records the money instead of losing it', async () => {
  const { intent } = await order();
  await setStock(1, 0);
  assert.equal((await handlePaymentIntentSucceeded(intent)).dispense_code, 'OUT_OF_STOCK');
  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 0);
});

test('ORDER-011 duplicate webhooks count the sale once', async () => {
  const { intent } = await order();
  const results = await Promise.all(Array.from({ length: 5 }, () => handlePaymentIntentSucceeded(intent)));
  assert.equal(results.filter((result) => !result.already_processed).length, 1);
  assert.equal((await findSlot(fx.machineA, 1)).stockQuantity, 4);
  assert.equal((await prisma.machine.findUnique({ where: { id: fx.machineA.id } })).salesCount, 1);
});

test('ORDER-012 orders are refused when they cannot be fulfilled', async () => {
  const code = async (slot) => (await placeOrder(fx.machineA, slot)).body.error.code;
  await setStock(2, 0);
  assert.equal(await code(2), 'OUT_OF_STOCK');
  assert.equal(await code(9), 'SLOT_NOT_FOUND');
  assert.equal(await code('abc'), 'VALIDATION_ERROR');
  assert.equal(await code(1.5), 'VALIDATION_ERROR');
  await prisma.machine.update({ where: { id: fx.machineA.id }, data: { connectionStatus: 'OFFLINE' } });
  assert.equal(await code(1), 'MACHINE_OFFLINE');
  await prisma.machine.update({ where: { id: fx.machineA.id }, data: { connectionStatus: 'ONLINE', status: 'MAINTENANCE' } });
  assert.equal(await code(1), 'MACHINE_UNAVAILABLE');
  await prisma.machine.update({ where: { id: fx.machineA.id }, data: { isDeleted: true } });
  assert.equal(await code(1), 'MACHINE_NOT_FOUND');
  assert.equal(await prisma.transaction.count(), 0);
});

test('ORDER-013 a payment provider failure releases the item', async () => {
  await setStock(1, 1);
  stripe.control.failCreate = true;
  const failed = await placeOrder(fx.machineA, 1);
  stripe.control.failCreate = false;
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.code, 'PAYMENT_PROVIDER_ERROR');
  assert.equal((await placeOrder(fx.machineA, 1)).status, 201);
});

test('ORDER-014 a failed payment releases the item', async () => {
  const { token, intent } = await order();
  await processStripeEvent({ type: 'payment_intent.payment_failed', data: { object: intent } });
  assert.equal((await current(token)).body.data.order.payment_status, 'FAILED');
  assert.equal(await shownStock(1), 5);
});

test('ORDER-015 ordering is rate limited per customer', async () => {
  const statuses = [];
  for (let i = 0; i < 11; i += 1) statuses.push((await placeOrder(fx.machineA, 9)).status);
  assert.deepEqual([statuses[9], statuses[10]], [404, 429]);
  assert.equal((await placeOrder(fx.machineB, 1)).status, 201);
});

test('ORDER-016 public machine data has no revenue or telemetry', async () => {
  const list = await request('GET', '/api/customer/machines');
  assert.equal(list.body.data.data.length, 2);
  const text = JSON.stringify([list.body, (await request('GET', `/api/customer/machines/${fx.machineA.uuid}`)).body]);
  assert.doesNotMatch(text, /revenue|sales|telemetry|firmware|secret/i);
});

test('ORDER-017 live updates reach the order owner only', async () => {
  const mine = await order(1);
  const other = await order(2);
  const open = async (message) => {
    const ws = new WebSocket(websocketUrl());
    const received = [];
    ws.on('message', (raw) => received.push(JSON.parse(raw)));
    await once(ws, 'open');
    ws.send(JSON.stringify(message));
    await once(ws, 'message');
    return { ws, received };
  };
  const a = await open({ action: 'subscribe', order_token: mine.token });
  const b = await open({ action: 'subscribe', order_token: other.token, machine_uuid: fx.machineA.uuid });
  const guess = await open({ action: 'subscribe', order_token: String(mine.id) });
  assert.equal(guess.received[0].type, 'error');

  const update = once(a.ws, 'message');
  await handlePaymentIntentSucceeded(mine.intent);
  await update;
  assert.equal(a.received.at(-1).payment_status, 'SUCCEEDED');
  assert.equal(a.received.at(-1).dispense_status, 'NOT_DISPENSED');

  const closed = once(b.ws, 'message');
  await request('PATCH', `/api/admin/machines/${fx.machineA.uuid}/slots/3/status`, {
    cookie: userCookie(fx.admin), body: { status: 'UNAVAILABLE' },
  });
  await closed;
  assert.deepEqual(b.received.map(({ type }) => type), ['subscribed', 'SLOT_STATUS_UPDATED']);
  for (const { ws } of [a, b, guess]) ws.close();
});

// ─── ผลที่ตู้ส่งกลับ ───────────────────────────────────────────────────────────

/** รายการที่จ่ายแล้วและส่งคำสั่งไปที่ broker แล้ว รอผลจากตู้ */
async function paidAndSent(slotNumber = 1) {
  const placed = await order(slotNumber);
  await handlePaymentIntentSucceeded(placed.intent); // test ไม่มี MQTT จึงตั้งผลการส่งเอง
  await prisma.notification.deleteMany();
  const row = await prisma.transaction.update({
    where: { id: placed.id }, data: { dispenseStatus: 'COMMAND_SENT', dispenseCode: null },
  });
  return { ...placed, commandId: row.dispenseCommandId };
}
const view = async (token) => {
  const { dispense_status: status, door_opened: opened } = (await current(token)).body.data.order;
  return [status, opened];
};
const report = (machine, commandId, operationalState) => recordDispenseResult(String(machine.id), { commandId, operationalState });

test('DOOR-001 the machine confirms the door and a late refusal changes nothing', async () => {
  const { token, commandId } = await paidAndSent();
  assert.deepEqual(await view(token), ['COMMAND_SENT', false]);
  assert.equal(await report(fx.machineA, commandId, 'DOOR_OPEN_CUSTOMER'), true);
  assert.deepEqual(await view(token), ['COMMAND_SENT', true]);
  const { doorOpenedAt } = await prisma.transaction.findFirst();
  await report(fx.machineA, commandId, 'IDLE');
  await report(fx.machineA, commandId, 'ERROR');
  assert.deepEqual(await view(token), ['COMMAND_SENT', true]);
  assert.deepEqual((await prisma.transaction.findFirst()).doorOpenedAt, doorOpenedAt);
  assert.equal(await prisma.notification.count(), 0);
});

test('DOOR-002 a refusal by the machine tells the customer and the admin once', async () => {
  const { token, id, commandId } = await paidAndSent();
  await report(fx.machineA, commandId, 'ERROR');
  await report(fx.machineA, commandId, 'ERROR');
  assert.deepEqual(await view(token), ['NOT_DISPENSED', false]);
  assert.equal((await prisma.transaction.findUnique({ where: { id } })).dispenseCode, 'MACHINE_REJECTED');
  const notes = await prisma.notification.findMany();
  assert.equal(notes.length, 1);
  assert.match(notes[0].message, new RegExp(`#${id} .*ตู้ไม่ได้เปิดช่อง`));
});

test('DOOR-003 the machine settles an order the broker did not confirm', async () => {
  const unconfirmed = async (slotNumber) => {
    const paid = await paidAndSent(slotNumber);
    await prisma.transaction.update({ where: { id: paid.id }, data: { dispenseStatus: 'NOT_DISPENSED', dispenseCode: 'MQTT_UNCONFIRMED' } });
    await handleUnfulfilledPayment({ machineId: fx.machineA.id, slotNumber, transactionId: paid.id, code: 'MQTT_UNCONFIRMED' });
    return paid;
  };
  const opened = await unconfirmed(1);
  await report(fx.machineA, opened.commandId, 'DOOR_OPEN_CUSTOMER');
  assert.deepEqual(await view(opened.token), ['COMMAND_SENT', true]);

  const refused = await unconfirmed(2);
  await report(fx.machineA, refused.commandId, 'ERROR');
  assert.deepEqual(await view(refused.token), ['NOT_DISPENSED', false]);
  const note = await prisma.notification.findFirst({ where: { message: { contains: `#${refused.id} ` } } });
  assert.match(note.message, /ตู้ไม่ได้เปิดช่อง/);
});

test('DOOR-004 results from another machine, admin commands and refused payments are ignored', async () => {
  const { token, commandId } = await paidAndSent();
  assert.equal(await report(fx.machineB, commandId, 'ERROR'), false);
  assert.equal(await report(fx.machineA, 'an-admin-command', 'ERROR'), false);
  assert.equal(await report(fx.machineA, undefined, 'IDLE'), false);
  assert.deepEqual(await view(token), ['COMMAND_SENT', false]);

  const late = await order(2);
  await setStock(2, 0);
  await handlePaymentIntentSucceeded(late.intent);
  assert.equal((await prisma.transaction.findUnique({ where: { id: late.id } })).dispenseCommandId, null);
});
