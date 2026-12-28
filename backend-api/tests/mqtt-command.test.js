import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { broker, startBroker, stopBroker } from './helpers/fakeBroker.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function waitForReconnect(previous) {
  for (let i = 0; i < 100 && broker.connections <= previous; i += 1) await sleep(20);
  assert.ok(broker.connections > previous, 'the client reconnected');
  await sleep(200); // เวลาพอให้คำสั่งที่ค้าง (ถ้ามี) ถูกส่งออกมา
}

let mqttService;
let prisma;

before(async () => {
  await startBroker();
  Object.assign(process.env, {
    MQTT_BROKER_URL: `mqtt://127.0.0.1:${broker.port}`,
    MQTT_PROTOCOL: 'mqtt',
    MQTT_CLIENT_ID: 'mqtt-command-test',
    MQTT_RECONNECT_PERIOD_MS: '50',
    MQTT_COMMAND_TIMEOUT_MS: '400',
  });
  mqttService = await import('../src/services/mqttService.js');
  ({ prisma } = await import('../src/lib/prisma.js'));
});

beforeEach(() => { broker.commands = []; broker.onPublish = 'ack'; });

after(async () => {
  await mqttService.disconnectMqtt();
  await stopBroker();
  await prisma.$disconnect();
  const { disconnectRedis } = await import('../src/lib/redis.js');
  await disconnectRedis().catch(() => {});
});

test('a confirmed unlock command is sent once', async () => {
  await mqttService.publishOpenDoorByAdmin(7, 3, 1);
  assert.equal(broker.commands.length, 1);
  assert.deepEqual([broker.commands[0].action, broker.commands[0].slot], ['open_door', 3]);
});

test('every command has its own id and expires after 30 seconds', async () => {
  const sentAt = Date.now();
  const { payload } = await mqttService.publishOpenDoorByCustomer(7, 3);
  await mqttService.publishOpenDoorsByAdmin(7, [1, 2], 1);
  const [first, second] = broker.commands;
  assert.match(first.commandId, /^[0-9a-f-]{36}$/);
  assert.notEqual(first.commandId, second.commandId);
  assert.equal(payload.commandId, first.commandId);
  for (const { expiresAt } of [first, second]) assert.ok(expiresAt >= sentAt + 30_000 && expiresAt <= Date.now() + 30_000);
});

test('an unlock requested while the broker is down fails and is never sent later', async () => {
  const { connections } = broker;
  await stopBroker();
  await sleep(100); // ให้ client รู้ตัวว่าสายหลุดแล้ว
  await assert.rejects(mqttService.publishOpenDoorByAdmin(7, 3, 1), { code: 'MQTT_NOT_CONNECTED', statusCode: 503 });
  await startBroker();
  await waitForReconnect(connections);
  assert.equal(broker.connections, connections + 1, 'only one client reconnects');
  assert.deepEqual(broker.commands, []);
});

for (const [name, mode] of [['the connection drops', 'drop'], ['the broker never answers', 'silent']]) {
  test(`an unlock is not repeated after reconnecting when ${name}`, async () => {
    const { connections } = broker;
    broker.onPublish = mode;
    await assert.rejects(mqttService.publishOpenDoorsByAdmin(7, [1, 2], 1), { code: 'MQTT_UNCONFIRMED', statusCode: 504 });
    broker.onPublish = 'ack';
    await waitForReconnect(connections);
    assert.equal(broker.commands.length, 1);
    await mqttService.publishOpenDoorByAdmin(7, 5, 1);
    assert.equal(broker.commands.length, 2, 'new commands work again');
  });
}
