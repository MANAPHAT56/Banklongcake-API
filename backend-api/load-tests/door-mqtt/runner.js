import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mqtt from 'mqtt';
import { buildSchedule, DURATION_MS, PHASES } from './config.js';

const CONNECT_TIMEOUT_MS = 15_000;
const DEVICE_WAIT_MS = 60_000; // ตู้ส่ง heartbeat ทุก 25 วินาที
const PUBLISH_TIMEOUT_MS = 5_000; // เท่ากับ MQTT_COMMAND_TIMEOUT_MS ของ backend
const COMMAND_TTL_MS = 30_000; // เท่ากับ MQTT_COMMAND_TTL_MS ของ backend
const MAX_CLOCK_SKEW_MS = 10_000;
const LATE_LIMIT_MS = 5_000;
const TICK_MS = 1_000;

export const ACK_TIMEOUT_MS = 10_000;

const errorText = (err) => err.message || err.code || String(err);

/** ส่งครั้งเดียว ถ้าไม่ได้รับการยืนยันต้องถอนออกจากคิว ไม่อย่างนั้น mqtt.js จะส่งซ้ำเองเมื่อต่อใหม่ (แบบเดียวกับ publishOnce ใน mqttService.js) */
function publishOnce(client, topic, payload, signal) {
  return new Promise((resolve, reject) => {
    if (!client.connected) {
      reject(new Error('Not connected to the broker'));
      return;
    }
    let messageId = null;
    const settle = (err) => {
      clearTimeout(timer);
      client.off('close', onClose);
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const abandon = (reason) => {
      settle(new Error(reason));
      if (messageId !== null) client.removeOutgoingMessage(messageId);
    };
    const onClose = () => abandon('Connection closed before the broker confirmed');
    const onAbort = () => abandon('Test stopped before the broker confirmed');
    const timer = setTimeout(() => {
      abandon('The broker did not confirm in time');
      client.stream.destroy();
    }, PUBLISH_TIMEOUT_MS);

    client.on('close', onClose);
    signal.addEventListener('abort', onAbort);
    client.publish(topic, payload, { qos: 1, retain: false }, settle);
    messageId = client.getLastMessageId();
  });
}

/**
 * ส่งคำสั่งเปิดช่องตามตารางจนครบหรือถูกหยุด ทุกเหตุการณ์ส่งให้ log(event, fields)
 * phases และ durationMs เปลี่ยนได้เฉพาะจากชุดทดสอบ ไม่มีตัวเลือกนี้ในคำสั่ง start
 */
export async function runLoadTest({ config, testId, log, signal, phases = PHASES, durationMs = DURATION_MS }) {
  const { machineId } = config;
  const commandTopic = `vending/${machineId}/command`;
  const statusTopic = `vending/${machineId}/status`;
  const schedule = buildSchedule(phases);
  const commands = new Map();
  const device = { online: null, restartCount: null };
  let onHeartbeat = () => {};
  let connections = 0;
  let connected = false;
  let lastError = null;

  const client = mqtt.connect(config.brokerUrl, {
    // ห้ามซ้ำกับ backend ไม่อย่างนั้น broker จะตัดสาย backend
    clientId: `loadtest-door-${testId}`,
    username: config.username,
    password: config.password,
    clean: true,
    reconnectPeriod: 5_000,
    connectTimeout: CONNECT_TIMEOUT_MS,
  });

  client.on('connect', () => {
    connections += 1;
    connected = true;
    lastError = null;
    log(connections === 1 ? 'mqtt_connected' : 'mqtt_reconnected');
  });
  client.on('close', () => {
    // close เกิดทุกครั้งที่ลองต่อใหม่ไม่สำเร็จด้วย นับเฉพาะตอนที่เคยต่ออยู่
    if (connected && !signal.aborted && !client.disconnecting) log('mqtt_disconnected');
    connected = false;
  });
  client.on('error', (err) => {
    if (errorText(err) === lastError) return; // ต่อใหม่ทุก 5 วินาที ไม่ต้องบันทึกข้อความเดิมซ้ำ
    lastError = errorText(err);
    log('mqtt_error', { error: lastError });
  });

  function setDeviceOnline(online, fields) {
    if (device.online !== null && device.online !== online) log(online ? 'device_reconnected' : 'device_disconnected', fields);
    device.online = online;
  }

  function recordResult({ commandId, operationalState, errorMessage }) {
    const command = commands.get(commandId);
    if (!command) return;
    const fields = { sequence: command.sequence, phase: command.phase, slot: command.slot, command_id: commandId, response_ms: Date.now() - command.sentAt };
    if (operationalState === 'ERROR') {
      command.answered = true;
      log('device_error', { ...fields, error: errorMessage ?? 'unknown' });
    } else if (operationalState === 'DOOR_OPEN_CUSTOMER') {
      command.answered = true;
      log('ack', fields);
    } else if (operationalState === 'IDLE') {
      command.answered = true;
      log('completed', fields);
    }
  }

  client.on('message', (topic, body, packet) => {
    if (packet.retain) return; // สถานะเก่าที่ broker เก็บไว้
    let status;
    try {
      status = JSON.parse(body.toString());
    } catch {
      log('invalid_status', { error: 'Status message is not JSON' });
      return;
    }
    if (status.type === 'LWT') {
      setDeviceOnline(false, { error: status.errorMessage });
      return;
    }
    setDeviceOnline(true);
    if (Number.isInteger(status.restartCount)) {
      if (device.restartCount !== null && status.restartCount !== device.restartCount) log('device_restarted', { restart_count: status.restartCount });
      device.restartCount = status.restartCount;
    }
    if (status.type === 'HEARTBEAT') {
      log('heartbeat', { firmware: status.firmwareVersion, free_heap: status.freeHeap, rssi: status.rssi, uptime_seconds: status.uptimeSeconds });
      onHeartbeat(status);
    } else if (status.commandId) {
      recordResult(status);
    }
  });

  async function waitUntil(time) {
    // ตื่นทุกวินาที เพื่อให้รู้ตัวทันทีหลังเครื่องหลับ
    while (Date.now() < time) await delay(Math.min(time - Date.now(), TICK_MS), null, { signal });
  }

  function within(ms, message, start) {
    const timeout = new AbortController();
    const either = AbortSignal.any([signal, timeout.signal]);
    return Promise.race([
      new Promise(start),
      delay(ms, null, { signal: either }).then(() => { throw new Error(message()); }),
    ]).finally(() => timeout.abort());
  }

  async function prepare() {
    await within(CONNECT_TIMEOUT_MS, () => `ต่อ broker ไม่ได้: ${lastError ?? 'หมดเวลา'}`, (resolve) => client.once('connect', resolve));
    await client.subscribeAsync(statusTopic, { qos: 1 });
    const heartbeat = await within(
      DEVICE_WAIT_MS,
      () => `ไม่ได้รับ heartbeat จากตู้ ${machineId} ใน ${DEVICE_WAIT_MS / 1000} วินาที ตรวจว่าตู้ออนไลน์อยู่`,
      (resolve) => { onHeartbeat = resolve; },
    );
    // ตู้ไม่ทำคำสั่งที่หมดอายุ นาฬิกาที่ต่างกันมากจะทำให้ล้มเหลวทุกคำสั่ง
    const skew = Date.now() - heartbeat.ts;
    if (Math.abs(skew) > MAX_CLOCK_SKEW_MS) throw new Error(`นาฬิกาเครื่องนี้ต่างจากตู้ ${Math.round(skew / 1000)} วินาที ตั้งเวลาให้ตรงก่อน`);
  }

  async function send({ sequence, phase, slot }, scheduledAt) {
    const fields = { sequence, phase, slot, scheduled_at: new Date(scheduledAt).toISOString() };
    if (Date.now() - scheduledAt > LATE_LIMIT_MS) {
      // ไม่ส่งย้อนหลัง ประตูจะได้ไม่เปิดรัวหลังเครื่องหลับ
      log('publish', { ...fields, result: 'MISSED', error: 'The computer was asleep or too busy' });
      return;
    }
    const commandId = randomUUID();
    const sentAt = Date.now();
    const command = { sequence, phase, slot, sentAt, answered: false };
    commands.set(commandId, command); // ตู้อาจตอบก่อน broker ยืนยัน
    // รูปแบบเดียวกับ publishOpenDoorByCustomer ไม่มี adminId เพราะไม่มีแอดมินสั่ง
    const payload = JSON.stringify({
      commandId, action: 'open_door', slot, operationalState: 'DOOR_OPEN_CUSTOMER', expiresAt: sentAt + COMMAND_TTL_MS,
    });
    try {
      await publishOnce(client, commandTopic, payload, signal);
      log('publish', { ...fields, command_id: commandId, result: 'CONFIRMED', broker_ms: Date.now() - sentAt });
    } catch (err) {
      log('publish', { ...fields, command_id: commandId, result: 'FAILED', error: errorText(err) });
      return; // ถ้าตู้ได้รับจริง ผลจะยังถูกบันทึกจากข้อความของตู้
    }
    setTimeout(() => {
      if (!command.answered && !signal.aborted) log('ack_timeout', { sequence, phase, slot, command_id: commandId, error: `No answer in ${ACK_TIMEOUT_MS} ms` });
    }, ACK_TIMEOUT_MS).unref();
  }

  try {
    await prepare();
    const startedAt = Date.now();
    log('started', { machine_id: machineId, broker: new URL(config.brokerUrl).host, topic: commandTopic, expected: schedule.length, ends_at: new Date(startedAt + durationMs).toISOString() });
    for (const item of schedule) {
      await waitUntil(startedAt + item.atMs);
      signal.throwIfAborted();
      await send(item, startedAt + item.atMs);
    }
    await waitUntil(startedAt + durationMs);
    log('finished', { reason: 'COMPLETED' });
  } catch (err) {
    if (signal.aborted) {
      log('finished', { reason: 'STOPPED', error: String(signal.reason) });
    } else {
      log('finished', { reason: 'FAILED', error: errorText(err) });
      throw err;
    }
  } finally {
    await client.endAsync(true).catch(() => {});
  }
}
