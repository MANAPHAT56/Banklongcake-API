import { getRedisClient, getRedisSubscriber } from '../lib/redis.js';
import { logApplication } from './loggingService.js';

const CHANNEL = 'payment_events';

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const socketsByRoom = new Map();
let subscription = null;

export const machineRoom = (machineId) => `machine:${machineId}`;
export const orderRoom = (transactionId) => `order:${transactionId}`;

function deliver(message) {
  const { room, payload } = JSON.parse(message);
  const text = JSON.stringify(payload);
  for (const ws of socketsByRoom.get(room) ?? []) {
    if (ws.readyState === ws.OPEN) ws.send(text);
  }
}

/** ผ่าน Redis เพื่อให้ถึงลูกค้าที่ต่ออยู่กับ server คนละตัว */
async function ensureSubscription() {
  subscription ??= getRedisSubscriber().then((redis) => redis.subscribe(CHANNEL, deliver));
  try {
    await subscription;
  } catch (err) {
    subscription = null;
    logApplication('error', 'payment_events.subscribe_error', 'Failed to subscribe to Redis events', { error: err.message });
  }
}

export async function joinRoom(room, ws) {
  if (!socketsByRoom.has(room)) socketsByRoom.set(room, new Set());
  socketsByRoom.get(room).add(ws);
  await ensureSubscription();
}

export function leaveRooms(ws) {
  for (const [room, sockets] of socketsByRoom) {
    if (sockets.delete(ws) && sockets.size === 0) socketsByRoom.delete(room);
  }
}

/** การแจ้งสดเป็นส่วนเสริม ลูกค้ายังถามสถานะจาก API ได้ จึงไม่ทำให้งานหลักล้ม */
async function publish(room, payload) {
  try {
    const redis = await getRedisClient();
    await redis.publish(CHANNEL, JSON.stringify({ room, payload: { ...payload, at: new Date().toISOString() } }));
  } catch (err) {
    logApplication('error', 'payment_events.publish_error', 'Failed to publish event', { room, error: err.message });
  }
}

export const notifyMachine = (machineId, payload) => publish(machineRoom(machineId), payload);

export const notifyOrder = (transactionId, { payment_status, dispense_status = null, reason = null }) =>
  publish(orderRoom(transactionId), { type: 'ORDER_UPDATED', payment_status, dispense_status, reason });
