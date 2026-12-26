import { WebSocketServer } from 'ws';
import { logger } from '../lib/logger.js';
import { getOrderByToken } from '../services/orderService.js';
import { joinRoom, leaveRooms, machineRoom, orderRoom } from '../services/paymentEventService.js';
import { resolveMachineRef } from '../utils/resolveMachine.js';

const WS_PATH = '/api/payments/ws';
const MAX_MESSAGE_BYTES = 4096;

/**
 * { action: 'subscribe', machine_uuid } ได้สถานะช่องของตู้ (ข้อมูลสาธารณะ)
 * { action: 'subscribe', order_token }  ได้ผลการชำระเงินของรายการตัวเอง
 */
async function handleMessage(ws, raw) {
  const message = JSON.parse(raw.toString());
  if (message?.action === 'ping') return ws.send(JSON.stringify({ type: 'pong' }));
  if (message?.action !== 'subscribe') throw new Error('Unknown action');

  if (message.machine_uuid) {
    const { id } = await resolveMachineRef(message.machine_uuid);
    await joinRoom(machineRoom(id), ws);
  }
  if (message.order_token) {
    const { id } = await getOrderByToken(String(message.order_token));
    await joinRoom(orderRoom(id), ws);
  }
  // ปิดไประหว่างรอฐานข้อมูล: close event ผ่านไปแล้วจึงต้องเก็บเอง
  if (ws.readyState !== ws.OPEN) return leaveRooms(ws);
  return ws.send(JSON.stringify({ type: 'subscribed' }));
}

export function attachPaymentWebSocket(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: WS_PATH, maxPayload: MAX_MESSAGE_BYTES });

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      handleMessage(ws, raw).catch((err) => {
        logger.warn('payments.ws.rejected', 'WebSocket message rejected', { code: err.code ?? null });
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', code: err.code ?? 'INVALID_MESSAGE' }));
      });
    });
    ws.on('close', () => leaveRooms(ws));
    ws.on('error', () => leaveRooms(ws));
  });

  return wss;
}
