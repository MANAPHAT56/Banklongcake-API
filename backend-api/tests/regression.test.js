import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import bcrypt from 'bcryptjs';
import {
  prisma, request, resetFixtures, startApp, stopApp, userCookie,
} from './helpers/app.js';

let fx;
let cookie;
before(startApp);
after(stopApp);
beforeEach(async () => {
  fx = await resetFixtures();
  cookie = userCookie(fx.admin);
});

test('login, verify and logout', async () => {
  await prisma.user.update({ where: { id: fx.admin.id }, data: { password: await bcrypt.hash('test-password', 4) } });

  const wrong = await request('POST', '/api/auth/login', { body: { email: fx.admin.email, password: 'nope' } });
  assert.equal(wrong.status, 401);

  const login = await request('POST', '/api/auth/login', { body: { email: fx.admin.email, password: 'test-password' } });
  assert.equal(login.status, 200);
  const session = login.cookies.join('; ');
  assert.equal((await request('GET', '/api/auth/verify', { cookie: session })).status, 200);
  assert.equal((await request('POST', '/api/auth/logout', { cookie: session })).status, 200);
  assert.equal((await request('GET', '/api/auth/verify')).status, 401);
});

test('public registration always creates a USER, whatever role is sent', async () => {
  for (const [index, role] of ['ADMIN', 'admin', ['ADMIN'], undefined].entries()) {
    const email = `new-${index}@example.test`;
    const res = await request('POST', '/api/auth/register', { body: { email, password: 'test-password', role } });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'USER');
    assert.equal((await prisma.user.findUnique({ where: { email } })).role, 'USER');
    assert.equal((await request('GET', '/api/admin/dashboard', { cookie: res.cookies.join('; ') })).status, 403);
  }
});

const setRole = (user, role, as = cookie) => request('PATCH', `/api/admin/users/${user.id}/role`, { cookie: as, body: { role } });

test('an admin can grant and revoke admin access, and each change is logged', async () => {
  const promoted = userCookie(fx.user);
  assert.equal((await request('GET', '/api/admin/dashboard', { cookie: promoted })).status, 403);

  const granted = await setRole(fx.user, 'ADMIN');
  assert.equal(granted.status, 200);
  assert.deepEqual(granted.body.data, { changed: true, user: { id: fx.user.id, email: fx.user.email, role: 'ADMIN' } });
  assert.equal((await request('GET', '/api/admin/dashboard', { cookie: promoted })).status, 200);

  assert.equal((await setRole(fx.user, 'ADMIN')).body.data.changed, false);
  assert.equal((await setRole(fx.user, 'USER')).status, 200);
  assert.equal((await request('GET', '/api/admin/dashboard', { cookie: promoted })).status, 403);

  const logs = await prisma.adminLog.findMany({ where: { action: 'USER_ROLE_UPDATED' }, orderBy: { id: 'asc' } });
  assert.deepEqual(logs.map((log) => [log.userId, log.targetId, log.details.changes.role]), [
    [fx.admin.id, fx.user.id, { from: 'USER', to: 'ADMIN' }],
    [fx.admin.id, fx.user.id, { from: 'ADMIN', to: 'USER' }],
  ]);
});

test('admins can list, search and filter users without seeing passwords', async () => {
  const list = (query, as = cookie) => request('GET', `/api/admin/users${query}`, { cookie: as });

  const all = await list('?limit=1');
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.data.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });
  assert.deepEqual(Object.keys(all.body.data.users[0]).sort(), ['created_at', 'email', 'id', 'role']);

  const emails = async (query) => (await list(query)).body.data.users.map((user) => user.email);
  assert.deepEqual(await emails('?role=ADMIN'), [fx.admin.email]);
  assert.deepEqual(await emails('?search=USER@'), [fx.user.email]);
  assert.deepEqual(await emails('?search=nobody'), []);

  assert.equal((await list('?role=OWNER')).status, 400);
  assert.equal((await list('', null)).status, 401);
  assert.equal((await list('', userCookie(fx.user))).status, 403);
});

test('role changes reject non-admins, bad input and unknown users', async () => {
  assert.equal((await setRole(fx.user, 'ADMIN', null)).status, 401);
  assert.equal((await setRole(fx.user, 'ADMIN', userCookie(fx.user))).status, 403);
  for (const role of ['admin', 'OWNER', ['ADMIN'], undefined]) assert.equal((await setRole(fx.user, role)).status, 400);
  for (const id of ['abc', '0', '-1', '9999999999']) assert.equal((await setRole({ id }, 'ADMIN')).status, 400);
  assert.equal((await request('PATCH', `/api/admin/users/${fx.user.id}/role`, { cookie })).status, 400);
  assert.equal((await setRole({ id: 2147483647 }, 'ADMIN')).status, 404);
  assert.equal((await prisma.user.findUnique({ where: { id: fx.user.id } })).role, 'USER');
  assert.equal(await prisma.adminLog.count(), 0);
});

test('the last admin can never be removed, even by simultaneous requests', async () => {
  const last = await setRole(fx.admin, 'USER');
  assert.equal(last.status, 409);

  await setRole(fx.user, 'ADMIN');
  const results = await Promise.all([
    setRole(fx.user, 'USER', cookie),
    setRole(fx.admin, 'USER', userCookie(fx.user)),
  ]);
  assert.equal(results.filter((res) => res.status === 200).length, 1);
  assert.equal(await prisma.user.count({ where: { role: 'ADMIN' } }), 1);
});

test('dashboard numbers come from the database', async () => {
  await prisma.slot.updateMany({ where: { machineId: fx.machineB.id, slotNumber: 1 }, data: { stockQuantity: 0 } });
  await prisma.slot.updateMany({ where: { machineId: fx.machineB.id, slotNumber: 7 }, data: { productId: null } });
  await prisma.slot.updateMany({ where: { machineId: fx.machineA.id, slotNumber: 1 }, data: { status: 'UNAVAILABLE' } });
  await prisma.machine.update({ where: { id: fx.machineB.id }, data: { connectionStatus: 'OFFLINE' } });
  const sale = (paymentStatus, createdAt) => prisma.transaction.create({
    data: {
      machineId: fx.machineA.id, slotNumber: 2, productId: fx.product.id, amount: 89, unitPrice: 89, productName: 'x', paymentStatus, createdAt,
    },
  });
  await sale('SUCCEEDED', new Date());
  await sale('FAILED', new Date());
  await sale('SUCCEEDED', new Date(Date.now() - 30 * 86400e3));

  const res = await request('GET', '/api/admin/dashboard', { cookie });
  assert.equal(res.status, 200);
  const { machines, slots, sales, unavailable_slots: closed } = res.body.data;
  assert.deepEqual([machines.total, machines.online, machines.offline], [2, 1, 1]);
  assert.deepEqual(slots, { total: 5, available: 2, unavailable: 1, out_of_stock: 1, empty: 1 });
  assert.equal(sales.daily.length, 7);
  assert.deepEqual([sales.today.orders, sales.today.revenue], [1, 89]);
  assert.equal(closed.length, 1);

  assert.equal((await request('GET', '/api/admin/dashboard')).status, 401);
  assert.equal((await request('GET', '/api/admin/dashboard', { cookie: userCookie(fx.user) })).status, 403);
});

test('admin read endpoints still answer', async () => {
  const paths = [
    '/api/admin/machines', `/api/admin/machines/${fx.machineA.uuid}`, `/api/admin/machines/${fx.machineA.uuid}/slots`,
    '/api/admin/products', '/api/admin/logs', '/api/products', '/api/transactions', '/api/notifications', '/api/health',
  ];
  for (const path of paths) {
    assert.equal((await request('GET', path, { cookie })).status, 200, path);
  }
});

test('machine create, edit, delete and restore', async () => {
  const created = await request('POST', '/api/admin/machines', { cookie, body: { name: 'NEW', location: 'here' } });
  assert.equal(created.status, 201);
  const path = `/api/admin/machines/${created.body.data.machine.machine_uuid}`;
  assert.equal((await request('PATCH', path, { cookie, body: { name: 'NEW-2' } })).body.data.machine.name, 'NEW-2');
  assert.equal((await request('DELETE', path, { cookie })).status, 200);
  assert.equal((await request('GET', path, { cookie })).status, 404);
  assert.equal((await request('POST', `${path}/restore`, { cookie })).status, 200);
});

test('kiosk endpoints are gone', async () => {
  const gone = [
    ['POST', '/api/checkout'], ['POST', '/api/mobile'], ['GET', '/api/mobile/checkout/current'], ['GET', '/api/machines'],
    ['POST', '/api/kiosk-login'], ['POST', '/api/registration-requests'], ['GET', '/api/admin/registration-codes'],
  ];
  for (const [method, path] of gone) {
    const res = await request(method, path, { cookie, ...(method === 'POST' ? { body: {} } : {}) });
    assert.equal(res.status, 404, path);
  }
});

test('manual open door reports the missing broker instead of claiming success', async () => {
  const res = await request('POST', `/api/admin/machines/${fx.machineA.uuid}/open-slot`, { cookie, body: { slot: 1 } });
  assert.equal(res.status, 500);
  assert.equal(await prisma.adminLog.count({ where: { action: 'SLOT_OPENED' } }), 0);
});
