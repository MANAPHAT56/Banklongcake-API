import { error as sendError } from '../utils/apiResponse.js';
import { logger } from '../lib/logger.js';

export function notFoundHandler(req, res) {
  sendError(res, `Route ${req.method} ${req.originalUrl} not found`, 404, 'NOT_FOUND');
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  // ข้อความของ Prisma มี query และชื่อคอลัมน์ ห้ามส่งออกไปถึง client
  if (!err.statusCode && String(err.name).startsWith('PrismaClient')) {
    logger.error('db.unhandled_error', 'Unhandled database error', {
      method: req.method,
      path: req.path,
      prisma_code: err.code ?? null,
      message: err.message,
    });
    return sendError(res, 'Database error. Please try again.', 500, 'DATABASE_ERROR');
  }

  const statusCode = err.statusCode ?? 500;
  const code = err.code ?? 'INTERNAL_ERROR';
  const message = err.message ?? 'An unexpected error occurred';

  if (process.env.NODE_ENV === 'development') {
    console.error(err);
  }

  sendError(res, message, statusCode, code);
}
