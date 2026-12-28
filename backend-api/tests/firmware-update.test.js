import './helpers/env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { broker, startBroker, stopBroker } from './helpers/fakeBroker.js';

await startBroker();
Object.assign(process.env, {
  MQTT_BROKER_URL: `mqtt://127.0.0.1:${broker.port}`, MQTT_PROTOCOL: 'mqtt', MQTT_CLIENT_ID: 'firmware-test', MQTT_RECONNECT_PERIOD_MS: '50', MQTT_COMMAND_TIMEOUT_MS: '400',
});
const { appUrl, placeOrder, prisma, request, resetFixtures, startApp, stopApp, userCookie } = await import('./helpers/app.js');
const { expireFirmwareUpdates, recordFirmwareStatus, supportsRemoteUpdate } = await import('../src/services/firmwareService.js');
const { disconnectMqtt } = await import('../src/services/mqttService.js');

const SIGNATURE = 'ab'.repeat(64);
let fx;
before(() => startApp());
after(async () => { await disconnectMqtt(); await stopBroker(); await stopApp(); });
beforeEach(async () => {
  fx = await resetFixtures();
  await prisma.machine.updateMany({ data: { firmwareVersion: '2.1.0' } });
  broker.commands.length = 0;
  broker.onPublish = 'ack';
});

const file = (machineId, version = '2.2.0') => Buffer.concat([Buffer.from([0xe9]), Buffer.alloc(5000, 7), Buffer.from(`\0VENDING-FW|${machineId}|${version}|\0`)]);
const send = async (content, { machine = fx.machineA, user = fx.admin, signature = SIGNATURE } = {}) => {
  const response = await fetch(`${appUrl()}/api/admin/machines/${machine.uuid}/firmware`, {
    method: 'POST', body: content,
    headers: { 'Content-Type': 'application/octet-stream', Cookie: userCookie(user), 'X-Firmware-Signature': signature },
  });
  return { status: response.status, body: await response.json() };
};
const download = (commandId, token) => fetch(`${appUrl()}/api/device/firmware/${commandId}`, { headers: { Authorization: `Bearer ${token}` } });
const latest = () => prisma.firmwareUpdate.findFirst({ orderBy: { id: 'desc' } });
const report = (command, updateStatus, extra = {}) => recordFirmwareStatus(fx.machineA.id, { type: 'FIRMWARE_UPDATE', commandId: command.commandId, updateStatus, ...extra });

test('FW-001 admin sends an update, the machine downloads it and reports success', async () => {
  const content = file(fx.machineA.id);
  assert.equal((await send(content)).status, 202);
  const [command] = broker.commands;
  assert.equal(command.action, 'update_firmware');
  assert.deepEqual([command.version, command.size, command.signature], ['2.2.0', content.length, SIGNATURE]);
  assert.match(command.url, new RegExp(`^https://.+/api/device/firmware/${command.commandId}$`));
  assert.ok(JSON.stringify(command).length < 900, 'fits in the 1024 byte MQTT buffer of the machine');

  await report(command, 'DOWNLOADING');
  const response = await download(command.commandId, command.token);
  assert.equal(response.headers.get('content-length'), String(content.length));
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);

  await report(command, 'RESTARTING');
  assert.equal((await latest()).content, null, 'the file holds WiFi and MQTT passwords and is erased');
  assert.equal((await download(command.commandId, command.token)).status, 404);
  await report(command, 'DOWNLOADING');
  assert.equal((await latest()).status, 'RESTARTING');
  await report(command, 'SUCCEEDED');

  const { body } = await request('GET', `/api/admin/machines/${fx.machineA.uuid}/firmware`, { cookie: userCookie(fx.admin) });
  assert.equal(body.data.updates[0].status, 'SUCCEEDED');
  assert.equal(body.data.machine_number, fx.machineA.id);
  assert.ok(!JSON.stringify(body).includes('token'));
  const log = await prisma.adminLog.findFirst({ where: { action: 'FIRMWARE_UPDATE_STARTED' } });
  assert.deepEqual([log.userId, log.machineId, log.details.version], [fx.admin.id, fx.machineA.id, '2.2.0']);
});

test('FW-002 the file can only be downloaded with the token of its own command', async () => {
  await send(file(fx.machineA.id));
  const [command] = broker.commands;
  assert.equal((await download(command.commandId, 'wrong')).status, 404);
  assert.equal((await fetch(`${appUrl()}/api/device/firmware/${command.commandId}`)).status, 404);
  assert.equal((await download('00000000-0000-4000-8000-000000000000', '')).status, 404);
  await prisma.firmwareUpdate.updateMany({ data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
  assert.equal((await download(command.commandId, command.token)).status, 404);
});

test('FW-003 wrong files, machines and users are refused and nothing is sent', async () => {
  const id = fx.machineA.id;
  const code = async (...args) => { const { status, body } = await send(...args); return [status, body.error?.code]; };
  assert.deepEqual(await code(file(fx.machineB.id)), [409, 'FIRMWARE_WRONG_MACHINE']);
  assert.deepEqual(await code(Buffer.from('not a firmware')), [400, 'FIRMWARE_FILE_INVALID']);
  assert.deepEqual(await code(file(id).subarray(1)), [400, 'FIRMWARE_FILE_INVALID']);
  assert.deepEqual(await code(file(id), { signature: 'zz' }), [400, 'VALIDATION_ERROR']);
  assert.equal((await send(Buffer.alloc(3 * 1024 * 1024, 0xe9))).status, 413);
  assert.equal((await send(file(id), { user: fx.user })).status, 403);

  await prisma.machine.update({ where: { id }, data: { firmwareVersion: '2.0.0' } });
  assert.deepEqual(await code(file(id)), [409, 'FIRMWARE_TOO_OLD']);
  await prisma.machine.update({ where: { id }, data: { connectionStatus: 'OFFLINE' } });
  assert.deepEqual(await code(file(id)), [409, 'MACHINE_OFFLINE']);
  assert.deepEqual([broker.commands.length, await prisma.firmwareUpdate.count()], [0, 0]);
});

test('FW-004 updates and customer orders never overlap', async () => {
  const content = file(fx.machineA.id);
  assert.equal((await placeOrder(fx.machineA, 1)).status, 201);
  assert.equal((await send(content)).body.error.code, 'ORDER_IN_PROGRESS');
  await prisma.transaction.updateMany({ data: { paymentStatus: 'FAILED' } });

  const results = await Promise.all([send(content), send(content), placeOrder(fx.machineA, 2)]);
  assert.equal(results.filter(({ status }) => status < 300).length, 1, JSON.stringify(results.map(({ status }) => status)));
  await prisma.firmwareUpdate.deleteMany();
  await prisma.transaction.updateMany({ data: { paymentStatus: 'FAILED' } });

  await send(content);
  assert.equal((await placeOrder(fx.machineA, 1)).body.error.code, 'MACHINE_UNAVAILABLE');
  assert.equal((await placeOrder(fx.machineB, 1)).status, 201);
  await report(broker.commands.at(-1), 'FAILED', { errorMessage: 'Firmware signature is not valid' });
  assert.equal((await placeOrder(fx.machineA, 1)).status, 201);
});

test('FW-005 undelivered, rejected and silent updates end as failed and erase the file', async () => {
  broker.onPublish = 'silent';
  assert.equal((await send(file(fx.machineA.id))).body.error.code, 'FIRMWARE_COMMAND_FAILED');
  let update = await latest();
  assert.deepEqual([update.status, update.content], ['FAILED', null]);

  broker.onPublish = 'ack';
  await send(file(fx.machineA.id));
  let command = broker.commands.at(-1);
  assert.equal(await recordFirmwareStatus(fx.machineB.id, { type: 'FIRMWARE_UPDATE', commandId: command.commandId, updateStatus: 'SUCCEEDED' }), true);
  assert.equal((await latest()).status, 'SENT', 'another machine cannot report the result');
  assert.equal(await recordFirmwareStatus(fx.machineA.id, { operationalState: 'ERROR', commandId: command.commandId, errorMessage: 'Command expired, not executed' }), true);
  update = await latest();
  assert.deepEqual([update.status, update.errorMessage], ['FAILED', 'Command expired, not executed']);
  assert.equal(await recordFirmwareStatus(fx.machineA.id, { operationalState: 'ERROR', commandId: 'other' }), false);

  await send(file(fx.machineA.id));
  command = broker.commands.at(-1);
  await prisma.firmwareUpdate.updateMany({ where: { commandId: command.commandId }, data: { createdAt: new Date(Date.now() - 21 * 60_000) } });
  await expireFirmwareUpdates();
  assert.deepEqual([(await latest()).status, (await latest()).content], ['FAILED', null]);
  await report(command, 'SUCCEEDED');
  assert.deepEqual([(await latest()).status, (await latest()).errorMessage], ['SUCCEEDED', null]);
});

test('FW-006 only firmware 2.1 and later is updated remotely', () => {
  assert.deepEqual(['2.1.0', '2.10.0', '3.0.0', '2.0.9', '1.9.0', 'dev', null].map(supportsRemoteUpdate), [true, true, true, false, false, false, false]);
});
