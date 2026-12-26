import { createError } from '../utils/errors.js';

/** สต็อกถูกจองไว้ตลอดอายุรายการ จึงควรพอสำหรับเปิดแอปธนาคารแต่ไม่นานเกินไป */
export const ORDER_TTL_MS = 10 * 60 * 1000;

/** เงินเข้าช้ากว่านี้ถือว่าลูกค้าอาจไม่อยู่หน้าตู้แล้ว จึงไม่เปิดช่อง */
export const LATE_PAYMENT_MS = ORDER_TTL_MS + 2 * 60 * 1000;

/** ลูกค้าเปิดดูผลรายการของตัวเองย้อนหลังได้นานเท่านี้ */
export const ORDER_ACCESS_MS = 24 * 60 * 60 * 1000;

export const orderExpiresAt = (createdAt) => new Date(createdAt.getTime() + ORDER_TTL_MS);

/** QR ถูกพิมพ์ติดตู้ ถ้าที่อยู่เว็บไม่ได้ตั้งค่าไว้ต้องไม่เดาให้ */
export function getMachineOrderUrl(machineUuid) {
  const configured = process.env.CUSTOMER_WEB_URL?.trim()
    || process.env.MOBILE_ORDER_BASE_URL?.trim().replace(/\/mobile-entry\/?$/, '');
  if (!configured) {
    throw createError('CUSTOMER_WEB_URL is not configured', 503, 'CUSTOMER_WEB_URL_NOT_CONFIGURED');
  }
  return `${configured.replace(/\/+$/, '')}/m/${machineUuid}`;
}
