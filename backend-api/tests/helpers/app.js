import './env.js';
import jwt from 'jsonwebtoken';
import app from '../../src/app.js';
import { prisma } from '../../src/lib/prisma.js';
import { disconnectRedis, getRedisClient } from '../../src/lib/redis.js';
import { attachPaymentWebSocket } from '../../src/websocket/paymentWebSocket.js';
import { installFakeStripe } from './fakeStripe.js';

export { prisma, getRedisClient };

let server;
let baseUrl;
export let stripe;

export async function startApp({ websocket = false } = {}) {
  stripe = installFakeStripe();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  if (websocket) attachPaymentWebSocket(server);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}

export async function stopApp() {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
  await disconnectRedis();
  await prisma.$disconnect();
  // auth middleware สร้าง PrismaClient ของตัวเองซึ่งปิดจากภายนอกไม่ได้
  setImmediate(() => process.exit());
}

export async function request(method, path, { cookie, token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    cookies: response.headers.getSetCookie().map((value) => value.split(';')[0]),
  };
}

export const userCookie = (user) =>
  `authToken=${jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;
export const appUrl = () => baseUrl;
export const websocketUrl = () => `${baseUrl.replace('http', 'ws')}/api/payments/ws`;

export const placeOrder = (machine, slotNumber, token) => request('POST', `/api/customer/machines/${machine.uuid}/orders`, {
  token, body: { slot_number: slotNumber },
});

/** ล้างฐานทดสอบ (ชื่อฐานถูกตรวจใน env.js แล้ว) และสร้างข้อมูลเล็กที่สุดที่ทุก test ใช้ร่วมกัน */
export async function resetFixtures() {
  const redis = await getRedisClient();
  await redis.flushDb();

  await prisma.adminLog.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.orderSession.deleteMany();
  await prisma.transaction.deleteMany();
  await prisma.slot.deleteMany();
  await prisma.machine.deleteMany();
  await prisma.product.deleteMany();
  await prisma.machineRegistrationRequest.deleteMany();
  await prisma.machineRegistrationCode.deleteMany();
  await prisma.user.deleteMany();

  const [admin, user] = await Promise.all([
    prisma.user.create({ data: { email: 'admin@example.test', password: 'x', role: 'ADMIN' } }),
    prisma.user.create({ data: { email: 'user@example.test', password: 'x', role: 'USER' } }),
  ]);
  const product = await prisma.product.create({ data: { name: 'เค้กทดสอบ', price: 89 } });

  const createMachine = (name, slotNumbers) => prisma.machine.create({
    data: {
      name,
      location: 'ห้องทดสอบ',
      status: 'ACTIVE',
      connectionStatus: 'ONLINE',
      slots: { create: slotNumbers.map((slotNumber) => ({ slotNumber, productId: product.id, stockQuantity: 5 })) },
    },
  });
  const machineA = await createMachine('TEST-A', [1, 2, 3]);
  const machineB = await createMachine('TEST-B', [1, 7]);

  return { admin, user, product, machineA, machineB };
}

export const findSlot = (machine, slotNumber) => prisma.slot.findUnique({
  where: { machineId_slotNumber: { machineId: machine.id, slotNumber } },
});

/** เปิด Server-Sent Events แล้วอ่านเหตุการณ์ทีละรายการ */
export async function openEventStream(path, cookie) {
  const abort = new AbortController();
  const response = await fetch(`${baseUrl}${path}`, { headers: { Cookie: cookie }, signal: abort.signal });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    async next() {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith('data: ')) return JSON.parse(block.slice(6));
        } else {
          buffer += (await reader.read()).value;
        }
      }
    },
    close: () => abort.abort(),
  };
}
