// ตู้จำลองสำหรับ development: ส่ง heartbeat แทนทุกตู้ที่เปิดให้บริการ และตอบคำสั่งเปิดช่อง
import mqtt from 'mqtt';
import { PrismaClient } from '@prisma/client';

const HEARTBEAT_MS = 15_000;
const DOOR_OPEN_MS = 3_000;
const brokerUrl = process.env.MQTT_BROKER_URL ?? '';

if (!['mosquitto', 'localhost', '127.0.0.1'].includes(URL.canParse(brokerUrl) ? new URL(brokerUrl).hostname : '')) {
  throw new Error('machine-simulator only talks to a local MQTT broker.');
}

const prisma = new PrismaClient();
const client = mqtt.connect(brokerUrl);
const startedAt = Date.now();

const publish = (machineId, payload) =>
  client.publish(`vending/${machineId}/status`, JSON.stringify({ machine_id: String(machineId), ts: Date.now(), ...payload }), { qos: 1 });

async function heartbeat() {
  try {
    const machines = await prisma.machine.findMany({ where: { status: 'ACTIVE', isDeleted: false }, select: { id: true } });
    for (const { id } of machines) {
      publish(id, {
        type: 'HEARTBEAT', operationalState: 'IDLE', firmwareVersion: 'simulator', rssi: -55,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), carrier: 'LAN', signalType: 'Ethernet',
      });
    }
  } catch (err) {
    console.error('heartbeat failed:', err.message);
  }
}

client.on('connect', () => {
  console.log('Simulated machines connected');
  client.subscribe('vending/+/command', { qos: 1 });
  heartbeat();
});
client.on('error', (err) => console.error('MQTT error:', err.message));
client.on('message', (topic, message) => {
  const machineId = topic.split('/')[1];
  const command = JSON.parse(message.toString());
  console.log(`machine ${machineId}:`, command);
  publish(machineId, { operationalState: command.operationalState, slot: command.slot, adminId: command.adminId, commandId: command.commandId });
  setTimeout(() => publish(machineId, { operationalState: 'IDLE', commandId: command.commandId }), DOOR_OPEN_MS);
});
setInterval(heartbeat, HEARTBEAT_MS);
