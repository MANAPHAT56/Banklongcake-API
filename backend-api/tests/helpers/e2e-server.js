// Backend สำหรับทดสอบหน้าจอ: ใช้ฐานทดสอบและ Stripe จำลอง ไม่มี MQTT และรับเฉพาะเครื่องตัวเอง
// npm run e2e:server (ตั้ง TEST_DATABASE_URL และ TEST_REDIS_URL ก่อน) ข้อมูลในฐานทดสอบถูกสร้างใหม่ทุกครั้ง
import net from 'node:net';
import bcrypt from 'bcryptjs';
import { getRedisClient, prisma, resetFixtures } from './app.js';
import { getMachineOrderUrl } from '../../src/config/orders.js';
import { installFakeStripe } from './fakeStripe.js';

const PORT = process.env.E2E_PORT || '3000';
export const E2E_ADMIN = { email: 'admin@example.test', password: 'e2e-only-password' };

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function listenLocally(port, ...rest) {
  return listen.call(this, port, '127.0.0.1', ...rest);
};

async function seed() {
  const { admin, user, machineA, machineB } = await resetFixtures();
  const password = await bcrypt.hash(E2E_ADMIN.password, 10);
  await prisma.user.updateMany({ where: { id: { in: [admin.id, user.id] } }, data: { password } });

  const names = [['ชีสเค้กบลูเบอร์รี', 89], ['เค้กช็อกโกแลตลาวา', 95], ['เครปเค้กมัทฉะ', 110], ['บราวนี่นมสด', 65]];
  const products = [];
  for (const [name, price] of names) {
    products.push(await prisma.product.create({ data: { name, price, description: `${name} อบสดทุกเช้า` } }));
  }

  // ตู้ A ครบทุกสถานะ: ช่อง 1 ถึง 10 มีสินค้า ช่อง 4 หมด ช่อง 11 ถึง 12 ยังไม่ตั้งค่า
  await prisma.slot.deleteMany({ where: { machineId: machineA.id } });
  await prisma.slot.createMany({
    data: Array.from({ length: 10 }, (_, i) => ({
      machineId: machineA.id, slotNumber: i + 1, productId: products[i % 4].id, stockQuantity: i === 3 ? 0 : 3 + (i % 4),
    })),
  });
  await prisma.machine.update({
    where: { id: machineA.id },
    data: { name: 'อาคาร A ชั้น 1', location: 'หน้าลิฟต์', province: 'กรุงเทพมหานคร', lastSeenAt: new Date(), firmwareVersion: '1.4.2', rssi: -67, uptimeSeconds: 183600, carrier: 'AIS', signalType: 'LTE' },
  });
  await prisma.machine.update({
    where: { id: machineB.id },
    data: { name: 'โรงอาหารกลาง', location: 'ประตู 2', province: 'ปทุมธานี', connectionStatus: 'OFFLINE', lastSeenAt: new Date(Date.now() - 7_200_000) },
  });
  await prisma.machine.createMany({
    data: Array.from({ length: 13 }, (_, i) => ({ name: `ตู้สำรอง ${i + 1}`, location: `คลัง ${i + 1}`, province: 'นนทบุรี', status: i % 3 ? 'INACTIVE' : 'MAINTENANCE' })),
  });

  const orders = [4, 7, 3, 9, 6, 11, 5];
  await prisma.transaction.createMany({
    data: orders.flatMap((count, index) => Array.from({ length: count }, (_, i) => {
      const product = products[i % 4];
      return {
        machineId: machineA.id, slotNumber: (i % 4) + 1, productId: product.id, amount: product.price, unitPrice: product.price,
        productName: product.name, paymentStatus: 'SUCCEEDED', createdAt: new Date(Date.now() - (6 - index) * 86_400_000),
      };
    })),
  });
  await prisma.notification.create({
    data: {
      type: 'OUT_OF_STOCK', machineId: machineA.id, activeDedupKey: `e2e:${machineA.id}`, title: 'สินค้าหมด', message: 'ช่อง 4 สินค้าหมด',
      items: { create: [{ slotNumber: 4, productId: products[3].id, productName: products[3].name }] },
    },
  });
  return { machineA, machineB };
}

await getRedisClient();
const { machineA, machineB } = await seed();
installFakeStripe();

process.env.PORT = PORT;
console.log(`หน้าลูกค้า ตู้ A: ${getMachineOrderUrl(machineA.uuid)}\nหน้าลูกค้า ตู้ B (ออฟไลน์): ${getMachineOrderUrl(machineB.uuid)}`);
await import('../../src/index.js');
