import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { openEventStream, prisma, request, resetFixtures, startApp, stopApp, userCookie } from './helpers/app.js';
import { handleMachineError, handleMachineOffline, handleOutOfStock } from '../src/services/notificationService.js';

let fx;
let second;
before(() => startApp());
after(stopApp);
beforeEach(async () => {
  fx = await resetFixtures();
  second = await prisma.user.create({ data: { email: 'second@example.test', password: 'x', role: 'ADMIN' } });
});

const read = (id, user) => request('PATCH', `/api/notifications/${id}/read`, { cookie: userCookie(user) });
const list = async () => (await request('GET', '/api/notifications', { cookie: userCookie(fx.admin) })).body.data;

test('READ-001 the list names the first admin who read a notification', async () => {
  const { id } = await handleMachineError({ machineId: fx.machineA.id, errorMessage: 'jam' });
  assert.equal((await list())[0].readBy, null);

  const first = await read(id, second);
  assert.deepEqual([first.status, first.body.data.isRead, first.body.data.readBy.email], [200, true, second.email]);
  const again = await read(id, fx.admin);
  assert.equal(again.body.data.readBy.email, second.email);

  const [row] = await list();
  assert.deepEqual([row.readBy.email, row.readAt], [second.email, first.body.data.readAt]);
  assert.equal(JSON.stringify(row).includes('password'), false);
  assert.equal((await read(id + 1000, fx.admin)).status, 404);
});

test('READ-002 other admins hear about new and read notifications', async () => {
  const stream = await openEventStream('/api/admin/stream', userCookie(fx.admin));
  const { id } = await handleMachineError({ machineId: fx.machineA.id, errorMessage: 'jam' });
  const created = await stream.next();
  assert.deepEqual([created.type, created.notification.id, created.notification.isRead], ['notification.updated', id, false]);

  await read(id, second);
  const seen = await stream.next();
  assert.deepEqual([seen.eventKind, seen.notification.readBy.email], ['notification.read', second.email]);
  stream.close();
});

test('READ-003 read-all records the reader and leaves stock items to be acknowledged per slot', async () => {
  await handleMachineError({ machineId: fx.machineA.id, errorMessage: 'jam' });
  await handleMachineOffline({ machineId: fx.machineB.id });
  const stock = await handleOutOfStock({ machineId: fx.machineA.id, slotNumber: 1, productName: 'เค้ก' });
  assert.equal((await read(stock.id, second)).body.data.isRead, false);

  const res = await request('PATCH', '/api/notifications/read-all', { cookie: userCookie(second) });
  assert.equal(res.body.count, 2);
  for (const row of await list()) {
    assert.equal(row.readBy?.email, row.type === 'OUT_OF_STOCK' ? undefined : second.email);
  }

  const path = `/api/notifications/${stock.id}/items/${stock.items[0].id}/read`;
  const ack = await request('PATCH', path, { cookie: userCookie(second) });
  assert.equal(ack.body.data.items[0].acknowledgedBy.email, second.email);
});
