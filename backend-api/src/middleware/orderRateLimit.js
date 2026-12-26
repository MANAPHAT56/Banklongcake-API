import { logger } from '../lib/logger.js';
import { getRedisClient } from '../lib/redis.js';

const WINDOW_SECONDS = 60;
const MAX_PER_CLIENT = 10;
/** เพดานรวมของตู้ กันการปลอม IP เพื่อจองสินค้าทั้งตู้ */
const MAX_PER_MACHINE = 40;

async function hit(redis, key) {
  // SET NX EX ใช้ได้กับ Redis ทุกเวอร์ชัน ต่างจาก EXPIRE NX ที่ต้องเป็นเวอร์ชัน 7
  const [, count] = await redis.multi().set(key, 0, { NX: true, EX: WINDOW_SECONDS }).incr(key).exec();
  return count;
}

export async function orderRateLimit(req, res, next) {
  try {
    const redis = await getRedisClient();
    const machine = `ratelimit:order:${String(req.params.machineRef).toLowerCase()}`;
    const [client, total] = await Promise.all([hit(redis, `${machine}:${req.ip}`), hit(redis, machine)]);
    if (client > MAX_PER_CLIENT || total > MAX_PER_MACHINE) {
      res.set('Retry-After', String(WINDOW_SECONDS));
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many orders. Please wait a moment.' },
      });
    }
  } catch (err) {
    logger.error('order.rate_limit_failed', 'Rate limit skipped because Redis failed', { message: err.message });
  }
  return next();
}
