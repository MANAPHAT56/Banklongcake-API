import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { createError } from '../utils/errors.js';
import { retryOnDeadlock } from '../utils/retryOnDeadlock.js';
import { logMqttInfo } from './loggingService.js';

// partition ของแอปบน ESP32 ขนาด 4 MB แบบมาตรฐานคือ 1.25 MB
export const MAX_FIRMWARE_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_WINDOW_MS = 10 * 60_000;
// ดาวน์โหลด + ตู้ทดลองเฟิร์มแวร์ใหม่ 5 นาที + รีสตาร์ท ต้องจบในเวลานี้
const UPDATE_TIMEOUT_MS = 20 * 60_000;
const ACTIVE = ['SENT', 'DOWNLOADING', 'RESTARTING'];
const ESP_IMAGE_MAGIC = 0xe9;
const FIRMWARE_INFO = /VENDING-FW\|(\d{1,9})\|([0-9A-Za-z.-]{1,32})\|/;
const MIN_VERSION = [2, 1]; // รุ่นแรกที่ตรวจลายเซ็นและย้อนกลับเองได้

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const activeSince = () => ({ status: { in: ACTIVE }, createdAt: { gte: new Date(Date.now() - UPDATE_TIMEOUT_MS) } });

const SELECT = { version: true, fileSize: true, status: true, errorMessage: true, createdAt: true, finishedAt: true };

function formatUpdate(update) {
  return {
    version: update.version,
    file_size: update.fileSize,
    status: update.status,
    error_message: update.errorMessage,
    created_at: update.createdAt,
    finished_at: update.finishedAt,
  };
}

/** อ่านรหัสตู้และรุ่นที่เฟิร์มแวร์ฝังไว้ในไฟล์ .bin (FIRMWARE_INFO ใน .ino) */
export function readFirmwareInfo(content) {
  const match = Buffer.isBuffer(content) && content[0] === ESP_IMAGE_MAGIC && content.toString('latin1').match(FIRMWARE_INFO);
  if (!match) throw createError('This is not a firmware file of the vending machine', 400, 'FIRMWARE_FILE_INVALID');
  return { machineId: Number(match[1]), version: match[2] };
}

export function supportsRemoteUpdate(version) {
  const match = /^(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MIN_VERSION[0] || (major === MIN_VERSION[0] && minor >= MIN_VERSION[1]);
}

/** ระหว่างนี้ตู้จะรีสตาร์ท จึงต้องไม่รับคำสั่งซื้อใหม่ */
export async function isUpdatingFirmware(tx, machineId) {
  return (await tx.firmwareUpdate.count({ where: { machineId, ...activeSince() } })) > 0;
}

/** บันทึกไฟล์ไว้ให้ตู้ดาวน์โหลด คืนรหัสคำสั่งและ token ที่ต้องส่งไปกับคำสั่ง */
export async function createFirmwareUpdate(machineId, content, version) {
  const commandId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');

  await retryOnDeadlock(() => prisma.$transaction(async (tx) => {
    // ล็อกทุกช่องก่อน การสร้างคำสั่งซื้อล็อกช่องเช่นกัน สองอย่างจึงเกิดพร้อมกันไม่ได้
    await tx.$queryRaw`SELECT id FROM slots WHERE machine_id = ${machineId} FOR UPDATE`;
    if (await isUpdatingFirmware(tx, machineId)) {
      throw createError('A firmware update is already running', 409, 'FIRMWARE_UPDATE_RUNNING');
    }
    if (await tx.transaction.count({ where: { machineId, paymentStatus: 'PENDING' } }) > 0) {
      throw createError('A customer is paying at this machine', 409, 'ORDER_IN_PROGRESS');
    }
    await tx.firmwareUpdate.create({
      data: { machineId, commandId, version, fileSize: content.length, tokenHash: hashToken(token), content },
    });
  }));
  return { commandId, token };
}

const FINISHED = { content: null };

export async function failFirmwareUpdate(commandId, errorMessage) {
  await prisma.firmwareUpdate.updateMany({
    where: { commandId, status: { in: ACTIVE } },
    data: { ...FINISHED, status: 'FAILED', errorMessage: errorMessage.slice(0, 255), finishedAt: new Date() },
  });
}

/** ตู้ที่เงียบไปจนหมดเวลา: ปิดรายการและลบไฟล์ ถ้าตู้รายงานสำเร็จภายหลังจะแก้ผลให้ */
export async function expireFirmwareUpdates() {
  await prisma.firmwareUpdate.updateMany({
    where: { status: { in: ACTIVE }, createdAt: { lt: new Date(Date.now() - UPDATE_TIMEOUT_MS) } },
    data: { ...FINISHED, status: 'FAILED', errorMessage: 'The machine did not report a result', finishedAt: new Date() },
  });
}

export async function getFirmwareUpdates(machineId) {
  const updates = await prisma.firmwareUpdate.findMany({
    where: { machineId }, orderBy: { id: 'desc' }, take: 10, select: SELECT,
  });
  return updates.map(formatUpdate);
}

/** คืนไฟล์ให้เฉพาะ token ของคำสั่งนั้น และเฉพาะช่วงที่รอดาวน์โหลด */
export async function getFirmwareDownload(commandId, token) {
  const update = await prisma.firmwareUpdate.findUnique({ where: { commandId } });
  const expected = Buffer.from(update?.tokenHash ?? hashToken(''));
  const allowed = crypto.timingSafeEqual(expected, Buffer.from(hashToken(token)))
    && update?.content
    && ['SENT', 'DOWNLOADING'].includes(update.status)
    && Date.now() - update.createdAt.getTime() < DOWNLOAD_WINDOW_MS;
  if (!allowed) throw createError('Firmware not found', 404, 'NOT_FOUND');
  return Buffer.from(update.content);
}

const TRANSITIONS = {
  DOWNLOADING: { from: ['SENT'], data: {} },
  RESTARTING: { from: ['SENT', 'DOWNLOADING'], data: FINISHED },
  // รวม FAILED: ตู้อาจรายงานสำเร็จหลังระบบปิดรายการเพราะหมดเวลา
  SUCCEEDED: { from: [...ACTIVE, 'FAILED'], data: { ...FINISHED, errorMessage: null } },
};

/**
 * บันทึกความคืบหน้าที่ตู้รายงาน ข้อความซ้ำหรือย้อนลำดับไม่มีผล
 * @returns {Promise<boolean>} true ถ้าเป็นข้อความของการอัปเดตเฟิร์มแวร์
 */
export async function recordFirmwareStatus(machineId, payload) {
  const { commandId, type, operationalState } = payload;
  const isReport = type === 'FIRMWARE_UPDATE';
  if (!isReport && operationalState !== 'ERROR') return false;
  if (typeof commandId !== 'string' || !commandId) return isReport;

  const update = await prisma.firmwareUpdate.findUnique({ where: { commandId }, select: { machineId: true } });
  if (!update || update.machineId !== Number(machineId)) return isReport;

  const status = isReport ? payload.updateStatus : 'FAILED';
  if (status === 'FAILED') {
    await failFirmwareUpdate(commandId, String(payload.errorMessage ?? 'Unknown error'));
  } else if (Object.hasOwn(TRANSITIONS, status)) {
    const { from, data } = TRANSITIONS[status];
    await prisma.firmwareUpdate.updateMany({
      where: { commandId, status: { in: from } },
      data: { ...data, status, ...(status === 'SUCCEEDED' ? { finishedAt: new Date() } : {}) },
    });
  }
  logMqttInfo('mqtt.firmware_status', 'Machine reported a firmware update status', {
    machineId, command_id: commandId, status, error: payload.errorMessage ?? null,
  });
  return true;
}
