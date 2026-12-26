// ข้อมูลเริ่มต้นสำหรับ development รันซ้ำได้: เพิ่มเฉพาะสิ่งที่ยังไม่มี ไม่ลบหรือแก้ของเดิม
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

// บัญชีสำหรับเครื่องพัฒนาเท่านั้น ห้ามใช้กับระบบจริง
const ACCOUNTS = [
  { role: 'ADMIN', email: 'admin@example.test', password: 'dev-admin-1234' },
  { role: 'USER', email: 'user@example.test', password: 'dev-user-1234' },
];

const image = (id) => `https://images.unsplash.com/photo-${id}?w=600&q=80`;
const PRODUCTS = [
  { name: 'ช็อกโกแลตฟัดจ์เค้ก', price: 89, description: 'เค้กช็อกโกแลตเข้มข้น 3 ชั้น เคลือบกานาซ', imageUrl: image('1578985545062-69928b1d9587') },
  { name: 'สตรอว์เบอร์รีชีสเค้ก', price: 95, description: 'ชีสเค้กเนื้อเนียน ทอปปิ้งสตรอว์เบอร์รี', imageUrl: image('1565958011703-44f9829ba187') },
  { name: 'ทิรามิสุ', price: 110, description: 'ชุ่มกาแฟเอสเปรสโซ โรยโกโก้', imageUrl: image('1571877227200-a0d98ea607e9') },
  { name: 'บลูเบอร์รีเค้ก', price: 92, description: 'ไส้แยมบลูเบอร์รี ทอปปิ้งผลสด', imageUrl: image('1488477181946-6428a0291777') },
];
const MACHINES = [
  { name: 'อาคาร A ชั้น 1', location: 'หน้าลิฟต์', province: 'กรุงเทพมหานคร', latitude: 13.7463, longitude: 100.5391, status: 'ACTIVE' },
  { name: 'โรงอาหารกลาง', location: 'ประตู 2', province: 'ปทุมธานี', latitude: 14.0208, longitude: 100.525, status: 'ACTIVE' },
  { name: 'ตู้รอซ่อม', location: 'คลังสินค้า', province: 'นนทบุรี', latitude: 13.8591, longitude: 100.5217, status: 'MAINTENANCE' },
];
// จำนวนสินค้าในช่อง 1 ถึง 10 (ช่อง 4 หมด, ช่อง 11 ถึง 12 ยังไม่ตั้งค่า)
const STOCK = [5, 4, 3, 0, 6, 2, 5, 1, 4, 3];

const LOCAL_HOSTS = ['mysql', 'localhost', '127.0.0.1'];
if (process.env.NODE_ENV === 'production' || !LOCAL_HOSTS.includes(new URL(process.env.DATABASE_URL).hostname)) {
  throw new Error('seed-dev creates accounts with public passwords and only runs on a local development database.');
}

const prisma = new PrismaClient();
try {
  for (const { password, ...account } of ACCOUNTS) {
    if (await prisma.user.findUnique({ where: { email: account.email } })) continue;
    await prisma.user.create({ data: { ...account, password: await bcrypt.hash(password, 10) } });
    console.log(`Created ${account.role} ${account.email}`);
  }

  if (await prisma.machine.count() === 0) {
    const products = [];
    for (const data of PRODUCTS) products.push(await prisma.product.create({ data }));
    for (const data of MACHINES) {
      await prisma.machine.create({
        data: {
          ...data,
          slots: { create: STOCK.map((stockQuantity, i) => ({ slotNumber: i + 1, stockQuantity, productId: products[i % products.length].id })) },
        },
      });
    }
    console.log(`Created ${PRODUCTS.length} products and ${MACHINES.length} machines`);
  }
} finally {
  await prisma.$disconnect();
}
