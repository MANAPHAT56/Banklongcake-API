import { ORDER_TTL_MS } from '../config/orders.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { releaseOrder } from '../services/orderService.js';
import { handlePaymentIntentSucceeded } from '../services/webhookService.js';

/** คืนสินค้าที่จองไว้ของรายการหมดเวลา และเก็บตกรายการที่จ่ายแล้วแต่ webhook มาไม่ถึง */
export async function expireTransactions() {
  const expired = await prisma.transaction.findMany({
    where: { paymentStatus: 'PENDING', createdAt: { lt: new Date(Date.now() - ORDER_TTL_MS) } },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });

  for (const order of expired) {
    try {
      const { paidIntent } = await releaseOrder(order, 'EXPIRED');
      if (paidIntent?.status === 'succeeded') await handlePaymentIntentSucceeded(paidIntent);
    } catch (err) {
      // ยังเป็น PENDING รอบถัดไปจะลองใหม่
      logger.error('worker.transaction_expire_failed', 'Failed to expire transaction', { transaction_id: order.id, error: err.message });
    }
  }
}
