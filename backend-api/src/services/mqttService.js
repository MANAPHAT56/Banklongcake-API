import { randomUUID } from 'node:crypto';
import mqtt from 'mqtt';
import { prisma } from '../lib/prisma.js';

import {
  logApplication,
  logMqttError,
  logMqttInfo,
} from './loggingService.js';
import {
  handleMachineError,
  handleOutOfStock,
  resolveMachineError,
  handleMachineOffline,
  resolveOfflineNotification,
} from '../services/notificationService.js';
import {
  updateMachineConnectionStatus,
  getMachinesForHeartbeatSeed,
} from '../services/machineService.js';
import { storeLatestTelemetry } from './telemetryService.js';
import { recordMetrics } from './machineMetricsService.js';
import { recordDispenseResult } from './dispenseResultService.js';
import { recordFirmwareStatus } from './firmwareService.js';
import {
  broadcastMachineStatus,
} from '../routes/machineStream.js';


let client = null;

// in-memory heartbeat cache
const machineHeartbeatCache = new Map();
const machineConnectionCache = new Map();

// timings
const HEARTBEAT_TIMEOUT_MS = Number.parseInt(process.env.HEARTBEAT_TIMEOUT_MS ?? '90000', 10);
const HEARTBEAT_STALE_MS = Number.parseInt(process.env.HEARTBEAT_STALE_MS ?? '45000', 10);
const HEARTBEAT_CHECK_INTERVAL_MS = Number.parseInt(process.env.HEARTBEAT_CHECK_INTERVAL_MS ?? '15000', 10);

// คำสั่งที่ส่งไม่ถึง broker ภายในเวลานี้ถือว่าล้มเหลว และต้องไม่ถูกส่งภายหลัง
const COMMAND_TIMEOUT_MS = Number.parseInt(process.env.MQTT_COMMAND_TIMEOUT_MS ?? '5000', 10);

// ตู้ไม่ทำคำสั่งที่เก่ากว่านี้ กัน broker ที่ค้างแล้วส่งต่อภายหลัง (ต้องมากกว่า COMMAND_TIMEOUT_MS)
const COMMAND_TTL_MS = Number.parseInt(process.env.MQTT_COMMAND_TTL_MS ?? '30000', 10);

let heartbeatChecker = null;

function getBrokerUrl() {
  return process.env.MQTT_BROKER_URL ?? null;
}

function buildConnectOptions() {
  const options = {
    clientId:
      process.env.MQTT_CLIENT_ID ??
      'vending-backend-api-development',

    clean: true,

    // broker จริงใช้ TLS เสมอ ตั้งเป็น mqtt ได้เฉพาะ broker ในเครื่อง
    protocol: process.env.MQTT_PROTOCOL || 'mqtts',

    reconnectPeriod: Number.parseInt(
      process.env.MQTT_RECONNECT_PERIOD_MS ?? '5000',
      10,
    ),
  };

  if (process.env.MQTT_USERNAME) {
    options.username = process.env.MQTT_USERNAME;
  }

  if (process.env.MQTT_PASSWORD) {
    options.password = process.env.MQTT_PASSWORD;
  }

  return options;
}

async function setConnectionStatus(machineId, connectionStatus) {
  const cached = machineConnectionCache.get(String(machineId));

  if (cached === connectionStatus) {
    return;
  }

  machineConnectionCache.set(String(machineId), connectionStatus);

  try {
    await updateMachineConnectionStatus(machineId, connectionStatus);

    if (connectionStatus === 'OFFLINE' && cached !== undefined && cached !== 'OFFLINE') {
      const machine = await prisma.machine.findUnique({
        where: { id: Number(machineId) },
        select: { status: true, lastSeenAt: true },
      });
      
      if (
        machine && 
        machine.lastSeenAt !== null && 
        machine.status !== 'INACTIVE' && 
        machine.status !== 'MAINTENANCE'
      ) {
        await handleMachineOffline({ machineId }).catch(err => {
          logMqttError('mqtt.offline_notification_failed', 'Failed to trigger offline notification', { machineId, message: err.message });
        });
      }
    }

    await broadcastMachineStatus(machineId, {
      machineId,
      type: 'connection_status',
      connectionStatus,
    });

    logMqttInfo(
      'mqtt.connection_status_updated',
      'Machine connection status updated',
      { machineId, connectionStatus },
    );
  } catch (err) {
    logMqttError(
      'mqtt.connection_status_update_failed',
      'Failed to update machine connection status',
      { machineId, connectionStatus, message: err.message },
    );
  }
}

function updateHeartbeat(machineId) {
  machineHeartbeatCache.set(String(machineId), Date.now());
}

async function seedHeartbeatCache() {
  try {
    const machines = await getMachinesForHeartbeatSeed();
    const now = Date.now();
    for (const m of machines) {
      const idStr = String(m.id);
      if (!machineHeartbeatCache.has(idStr)) {
        // If lastSeenAt exists, use it. Otherwise use a timestamp that triggers STALE or OFFLINE immediately
        const lastSeen = m.lastSeenAt ? m.lastSeenAt.getTime() : (now - HEARTBEAT_TIMEOUT_MS);
        machineHeartbeatCache.set(idStr, lastSeen);
        machineConnectionCache.set(idStr, m.connectionStatus);
      }
    }
    logMqttInfo('mqtt.heartbeat_seeded', `Seeded heartbeat cache with ${machines.length} machines`);
  } catch (err) {
    logMqttError('mqtt.seed_failed', 'Failed to seed heartbeat cache', { message: err.message });
  }
}

function startHeartbeatChecker() {
  if (heartbeatChecker) {
    return;
  }

  // Seed the cache on startup so machines that were previously ONLINE/STALE are checked
  seedHeartbeatCache();

  heartbeatChecker = setInterval(async () => {
    const now = Date.now();

    for (const [machineId, lastSeen] of machineHeartbeatCache) {
      const diff = now - lastSeen;

      if (diff >= HEARTBEAT_TIMEOUT_MS) {
        await setConnectionStatus(machineId, 'OFFLINE');
        continue;
      }

      if (diff >= HEARTBEAT_STALE_MS) {
        await setConnectionStatus(machineId, 'STALE');
        continue;
      }

      await setConnectionStatus(machineId, 'ONLINE');
    }
  }, HEARTBEAT_CHECK_INTERVAL_MS);
}

function attachClientListeners(mqttClient) {
  mqttClient.on('connect', () => {
    logMqttInfo(
      'mqtt.connected',
      'MQTT client connected',
      {
        broker_url: getBrokerUrl(),
        client_id: mqttClient.options.clientId,
      },
    );

    mqttClient.subscribe(
      'vending/+/status',
      { qos: 1 },
      (err) => {
        if (err) {
          logMqttError(
            'mqtt.subscribe_error',
            'Failed to subscribe to status topics',
            { message: err.message },
          );
        }
      },
    );

    startHeartbeatChecker();
  });

  mqttClient.on('message', async (topic, message, packet) => {
    const parts = topic.split('/');

    if (parts.length !== 3 || parts[2] !== 'status') {
      return;
    }

    const machineId = parts[1];

    let payload;

    try {
      payload = JSON.parse(message.toString());
    } catch {
      logMqttError(
        'mqtt.invalid_payload',
        'Failed to parse status message',
        { topic },
      );
      return;
    }

    if (payload.type === 'LWT') {
      machineHeartbeatCache.delete(machineId);
      await setConnectionStatus(machineId, 'OFFLINE');
      logMqttInfo(
        'mqtt.lwt_received',
        'Machine MQTT last will received',
        { machineId, message: payload.errorMessage ?? null },
      );
      return;
    }

    updateHeartbeat(machineId);

    await setConnectionStatus(machineId, 'ONLINE');


    // ผลของการอัปเดตเฟิร์มแวร์ รวมถึงคำสั่งที่ตู้ปฏิเสธก่อนเริ่ม ไม่ใช่สถานะของตู้
    try {
      if (await recordFirmwareStatus(machineId, payload)) return;
    } catch (err) {
      logMqttError('mqtt.firmware_status_failed', 'Failed to record a firmware update status', { machineId, message: err.message });
      if (payload.type === 'FIRMWARE_UPDATE') return;
    }

    // ── HEARTBEAT: แยกออกมาต่างหาก ────────────────────────────
    // heartbeat ไม่มี operationalState จริง ไม่ควรไปแตะ notification
    // หรือ default เป็น IDLE เพราะจะไป resolve DOOR_OPEN/ERROR
    // ที่ยังไม่ได้แก้จริงโดยไม่ตั้งใจ
    if (payload.type === 'HEARTBEAT') {
      let telemetry = null;

      try {
        telemetry = await storeLatestTelemetry(machineId, payload);
      } catch (err) {
        logMqttError(
          'mqtt.telemetry_cache_failed',
          'Failed to cache machine telemetry in Redis',
          { machineId, message: err.message },
        );
      }

      // retain = ข้อความเก่าที่ broker ส่งซ้ำตอนต่อใหม่ ไม่ใช่ค่าที่เพิ่งวัด
      if (!packet?.retain) {
        await recordMetrics(machineId, payload).catch((err) => logMqttError(
          'mqtt.metrics_failed',
          'Failed to store machine metrics',
          { machineId, message: err.message },
        ));
      }

      if (telemetry) {
        await broadcastMachineStatus(machineId, {
          machineId,
          type: 'telemetry_update',
          connectionStatus: 'ONLINE',
          operationalState: telemetry.operationalState,
          telemetry,
        });
      }

      logMqttInfo(
        'mqtt.heartbeat_received',
        'Heartbeat received',
        { machineId },
      );

      return; // หยุดตรงนี้ ไม่ไหลต่อไปยัง operationalState/notification logic
    }
    // ─────────────────────────────────────────────────────────

    const operationalState = payload.operationalState ?? payload.operational_state ?? 'IDLE';

    let telemetry = null;

    try {
      telemetry = await storeLatestTelemetry(machineId, {
        ...payload,
        operationalState,
      });
    } catch (err) {
      logMqttError(
        'mqtt.telemetry_cache_failed',
        'Failed to cache machine telemetry in Redis',
        { machineId, message: err.message },
      );
    }

    await broadcastMachineStatus(machineId, {
      machineId,
      type: 'machine_status',
      connectionStatus: 'ONLINE',
      operationalState,
      telemetry,
      ...payload,
    });

    if (telemetry) {
      await broadcastMachineStatus(machineId, {
        machineId,
        type: 'telemetry_update',
        connectionStatus: 'ONLINE',
        operationalState,
        telemetry,
      });
    }

    // ── ผลของรายการที่ลูกค้าจ่ายเงินแล้ว ─────────────────────────
    let isOrderResult = false;
    try {
      isOrderResult = await recordDispenseResult(machineId, { ...payload, operationalState });
    } catch (err) {
      logMqttError(
        'mqtt.dispense_result_failed',
        'Failed to record the result of a paid order',
        { machineId, command_id: payload.commandId, message: err.message },
      );
    }

    // ── Notification aggregation ──────────────────────────────
    try {
      if (operationalState === 'DOOR_OPEN_ADMIN') {
        // admin สั่งเปิดจาก dashboard — log เงียบๆ (AdminLog บันทึกไว้แล้วตอน controller)
        logMqttInfo(
          'mqtt.door_open_admin',
          'Door opened by admin command',
          { machineId, adminId: payload.adminId ?? null },
        );

      } else if (operationalState === 'DOOR_OPEN_CUSTOMER') {
        // เปิดตามกระบวนการขาย — ไม่ต้องแจ้งเตือน
        logMqttInfo(
          'mqtt.door_open_customer',
          'Door opened for customer dispensing',
          { machineId },
        );

      } else if (operationalState === 'ERROR' && isOrderResult) {
        // แจ้งเป็นรายการที่ต้องตรวจสอบการชำระเงินแล้ว ตู้ไม่ได้เสีย

      } else if (operationalState === 'ERROR') {
        await handleMachineError({
          machineId:    Number(machineId),
          errorMessage: payload.errorMessage ?? null,
        });

      } else if (
        operationalState === 'OUT_OF_STOCK' ||
        payload.type === 'OUT_OF_STOCK' ||
        payload.eventType === 'OUT_OF_STOCK'
      ) {
        await handleOutOfStock({
          machineId: Number(machineId),
          slotNumber: payload.slot ?? payload.slotNumber ?? payload.slot_number ?? null,
          productId: payload.productId ?? payload.product_id ?? null,
          productName: payload.productName ?? payload.product_name ?? null,
        });

      } else if (operationalState === 'IDLE') {
        await resolveMachineError(Number(machineId));
        await resolveOfflineNotification(Number(machineId));
      }
    } catch (err) {
      logMqttError(
        'mqtt.notification_failed',
        'Failed to process notification',
        { machineId, operationalState, message: err.message },
      );
    }
    // ─────────────────────────────────────────────────────────

    logMqttInfo(
      'mqtt.status_received',
      'Machine status update',
      { machineId, operationalState, command_id: payload.commandId ?? null },
    );
  });

  mqttClient.on('reconnect', () => {
    logApplication('warn', 'mqtt.reconnecting', 'MQTT client reconnecting');
  });

  mqttClient.on('error', (err) => {
    logMqttError('mqtt.client_error', 'MQTT client error', { message: err.message });
  });

  mqttClient.on('offline', () => {
    logApplication('warn', 'mqtt.offline', 'MQTT client went offline');
  });
}

export async function connectMqtt() {
  const brokerUrl = getBrokerUrl();

  if (!brokerUrl) {
    logApplication(
      'warn',
      'mqtt.disabled',
      'MQTT_BROKER_URL is not set; hardware commands are disabled',
    );
    return null;
  }

  // ใช้ client ตัวเดียวตลอด mqtt.js ต่อใหม่ให้เอง
  if (!client) {
    client = mqtt.connect(brokerUrl, buildConnectOptions());
    attachClientListeners(client);
  }

  return waitForConnection(client);
}

function commandError(message, code, statusCode) {
  return Object.assign(new Error(message), { code, statusCode });
}

function waitForConnection(mqttClient) {
  if (mqttClient.connected) return mqttClient;

  return new Promise((resolve, reject) => {
    const onConnect = () => {
      clearTimeout(timer);
      resolve(mqttClient);
    };
    const timer = setTimeout(() => {
      mqttClient.off('connect', onConnect);
      reject(commandError('MQTT client is not connected', 'MQTT_NOT_CONNECTED', 503));
    }, COMMAND_TIMEOUT_MS);
    mqttClient.once('connect', onConnect);
  });
}

/** ตัดการเชื่อมต่อทันที เพื่อทิ้งข้อมูลที่ยังค้างส่งอยู่ในระบบปฏิบัติการ */
function dropConnection({ stream }) {
  try {
    stream.resetAndDestroy();
  } catch {
    stream.destroy(); // TLS และ WebSocket ส่ง RST ไม่ได้
  }
}

/**
 * ส่งครั้งเดียวและรอ broker ยืนยัน ถ้าหลุดหรือหมดเวลา จะถอนข้อความออกจากคิวของ mqtt.js
 * เพราะ mqtt.js ส่งข้อความ QoS 1 ที่ค้างอยู่ซ้ำเองเมื่อต่อใหม่ ซึ่งทำให้ประตูเปิดตอนไม่มีใครอยู่
 */
function publishOnce(mqttClient, topic, payload) {
  return new Promise((resolve, reject) => {
    let messageId = null;
    let settled = false;

    const settle = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      mqttClient.off('close', onClose);
      if (err) reject(err);
      else resolve();
    };
    const abandon = () => {
      settle(commandError('The broker did not confirm the command', 'MQTT_UNCONFIRMED', 504));
      if (messageId !== null) mqttClient.removeOutgoingMessage(messageId);
    };
    const onClose = () => abandon();
    const timer = setTimeout(() => {
      abandon();
      dropConnection(mqttClient);
    }, COMMAND_TIMEOUT_MS);

    mqttClient.on('close', onClose);
    mqttClient.publish(topic, payload, { qos: 1 }, (err) => {
      settle(err ? commandError(err.message, 'MQTT_PUBLISH_ERROR', 502) : null);
    });
    messageId = mqttClient.getLastMessageId();
  });
}

export function getCommandTopic(machineId) {
  return `vending/${machineId}/command`;
}

export async function publishMachineCommand(machineId, command, logMeta = {}) {
  if (!getBrokerUrl()) {
    throw commandError('MQTT is not configured', 'MQTT_NOT_CONFIGURED', 500);
  }

  const topic = getCommandTopic(machineId);
  const message = { commandId: randomUUID(), ...command, expiresAt: Date.now() + COMMAND_TTL_MS };
  const payload = JSON.stringify(message);
  // token ดาวน์โหลดเฟิร์มแวร์ต้องไม่ลง log
  const logged = message.token ? JSON.stringify({ ...message, token: '[hidden]' }) : payload;
  const meta = { topic, machine_id: machineId, command_id: message.commandId, payload: logged, ...logMeta };

  try {
    await publishOnce(await connectMqtt(), topic, payload);
  } catch (err) {
    logMqttError('mqtt.publish_failed', 'Failed to publish machine command', { ...meta, message: err.message, code: err.code });
    throw err;
  }

  logMqttInfo('mqtt.published', 'Published machine command', meta);
  return { topic, payload: message };
}

// ─── shared internal helper ───────────────────────────────────────────────────

async function _publishOpenDoor(machineId, slotNumber, extraPayload = {}, logMeta = {}) {
  return publishMachineCommand(machineId, {
    action: 'open_door',
    slot:   slotNumber,
    ...extraPayload,
  }, {
    slot_number: slotNumber,
    ...logMeta,
  });
}

// ─── Customer: เปิดหลังจ่ายเงินสำเร็จ ────────────────────────────────────────

export async function publishOpenDoorByCustomer(machineId, slotNumber, commandId = randomUUID()) {
  return _publishOpenDoor(
    machineId,
    slotNumber,
    { operationalState: 'DOOR_OPEN_CUSTOMER', commandId },
    { triggered_by: 'customer' },
  );
}

// ─── Admin: เปิดจาก dashboard / สั่งเอง ──────────────────────────────────────

export async function publishOpenDoorByAdmin(machineId, slotNumber, adminId) {
  return _publishOpenDoor(
    machineId,
    slotNumber,
    { operationalState: 'DOOR_OPEN_ADMIN', adminId },
    { triggered_by: 'admin', admin_id: adminId },
  );
}

export async function publishOpenDoorsByAdmin(machineId, slotNumbers, adminId) {
  return publishMachineCommand(machineId, {
    action: 'open_doors',
    slots: slotNumbers,
    operationalState: 'DOOR_OPEN_ADMIN',
    adminId,
  }, {
    slots: slotNumbers,
    triggered_by: 'admin',
    admin_id: adminId,
  });
}

export async function disconnectMqtt() {
  if (!client) {
    return;
  }

  if (heartbeatChecker) {
    clearInterval(heartbeatChecker);
    heartbeatChecker = null;
  }

  if (client.connected) {
    await new Promise((resolve) => {
      client.unsubscribe('vending/+/status', () => resolve());
    });
  }

  await new Promise((resolve) => {
    client.end(!client.connected, {}, () => resolve());
  });

  client = null;

  machineHeartbeatCache.clear();
  machineConnectionCache.clear();

  logMqttInfo('mqtt.disconnected', 'MQTT client disconnected');
}
