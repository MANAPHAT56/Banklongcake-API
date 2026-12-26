import { prisma } from '../lib/prisma.js';
import { createError } from '../utils/errors.js';
import { retryOnDeadlock } from '../utils/retryOnDeadlock.js';

const ROLES = ['USER', 'ADMIN'];
const MAX_INT = 2147483647;

const toInt = (value, fallback, max) => {
  const parsed = Number.parseInt(value, 10);
  return parsed >= 1 ? Math.min(parsed, max) : fallback;
};

export async function listUsers(query = {}) {
  const page = toInt(query.page, 1, 100000);
  const limit = toInt(query.limit, 20, 100);
  const search = String(query.search ?? '').trim();
  if (query.role && !ROLES.includes(query.role)) {
    throw createError(`role must be one of ${ROLES.join(', ')}`, 400, 'VALIDATION_ERROR');
  }

  const where = {
    ...(query.role ? { role: query.role } : {}),
    ...(search ? { email: { contains: search } } : {}),
  };
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: { id: true, email: true, role: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.user.count({ where }),
  ]);
  return {
    users: users.map(({ createdAt, ...user }) => ({ ...user, created_at: createdAt })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export function parseUserRoleInput(rawUserId, body) {
  const userId = /^\d{1,10}$/.test(String(rawUserId)) ? Number(rawUserId) : 0;
  if (userId < 1 || userId > MAX_INT) {
    throw createError('id must be a positive integer', 400, 'VALIDATION_ERROR');
  }
  const role = body?.role;
  if (!ROLES.includes(role)) {
    throw createError(`role must be one of ${ROLES.join(', ')}`, 400, 'VALIDATION_ERROR');
  }
  return { userId, role };
}

async function changeRole(tx, { userId, role, audit }) {
  // ล็อกแอดมินทุกคนพร้อมบัญชีเป้าหมาย เพื่อให้คำขอลดสิทธิ์ที่มาพร้อมกันต่อคิวกัน
  const rows = await tx.$queryRaw`
    SELECT id, email, role FROM users
    WHERE role = 'ADMIN' OR id = ${userId}
    ORDER BY id
    FOR UPDATE`;
  const admins = rows.filter((row) => row.role === 'ADMIN');

  // ผู้เรียกอาจถูกลดสิทธิ์ระหว่างรอล็อก
  if (!admins.some((row) => row.id === audit.userId)) {
    throw createError('Admin access required', 403, 'FORBIDDEN');
  }

  const target = rows.find((row) => row.id === userId);
  if (!target) throw createError('User not found', 404, 'USER_NOT_FOUND');
  if (target.role === role) return { changed: false, user: target };
  if (role !== 'ADMIN' && admins.length === 1) {
    throw createError('Cannot remove the last admin', 409, 'LAST_ADMIN');
  }

  const user = await tx.user.update({
    where: { id: userId },
    data: { role },
    select: { id: true, email: true, role: true },
  });

  // อยู่ใน transaction เดียวกันโดยตั้งใจ: ถ้าบันทึก audit ไม่ได้ สิทธิ์ต้องไม่เปลี่ยน
  await tx.adminLog.create({
    data: {
      userId: audit.userId,
      action: 'USER_ROLE_UPDATED',
      details: { userId, email: target.email, changes: { role: { from: target.role, to: role } } },
      targetType: 'USER',
      targetId: userId,
      ipAddress: audit.ipAddress?.slice(0, 45),
      userAgent: audit.userAgent?.slice(0, 500),
    },
  });
  return { changed: true, user };
}

export const updateUserRole = (input) =>
  retryOnDeadlock(() => prisma.$transaction((tx) => changeRole(tx, input)));
