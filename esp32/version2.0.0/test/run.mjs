// ทดสอบเฟิร์มแวร์จำลองกับ Mosquitto จริง (ต้องมี Docker) วิธีรันอยู่ใน TEST_REPORT.md
// node run.mjs <โฟลเดอร์ผลลัพธ์ของ build.sh> [ชื่อกลุ่ม]
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(path.resolve(import.meta.dirname, '../../../backend-api/package.json'));
const mqtt = require('mqtt');
const out = path.resolve(process.argv[2] ?? 'out');
const run = `fwtest-${randomBytes(3).toString('hex')}`;
const password = randomBytes(12).toString('hex');
// ห้ามใช้แบบ sync: จะหยุดกลุ่มอื่นที่รันพร้อมกันจนหมดเวลา
const docker = async (...args) => (await promisify(execFile)('docker', args)).stdout.trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const LOCK_PINS = [16, 17, 18, 19, 23, 25, 26, 27, 32, 33, 4, 5];

function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

async function until(fn, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (fn()) return true;
  return Boolean(fn());
}

async function startBroker(name) {
  const box = `${run}-${name}`;
  const conf = 'listener 1883\nallow_anonymous false\npassword_file /tmp/p\n';
  await docker('run', '-d', '--name', box, '--network', run, '-p', '127.0.0.1::1883', '-e', `P=${password}`, '-e', `C=${conf}`, 'eclipse-mosquitto:2', 'sh', '-c',
    'printf "%s" "$C" > /tmp/c; mosquitto_passwd -b -c /tmp/p device "$P" 2>/dev/null; mosquitto_passwd -b /tmp/p tester "$P" 2>/dev/null; chown mosquitto /tmp/p; exec mosquitto -c /tmp/c');
  const port = (await docker('port', box, '1883')).split(':').pop();
  const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, { username: 'tester', password, reconnectPeriod: 500 });
  const status = [];
  client.on('error', () => {});
  client.on('connect', () => client.subscribe('vending/+/status', { qos: 1 }));
  client.on('message', (topic, body, packet) => status.push({ ...JSON.parse(body), retained: packet.retain }));
  await until(() => client.connected, 10_000);
  const raw = (body, topic = 'vending/5/command') => client.publishAsync(topic, body, { qos: 1 });
  // เหมือน publishMachineCommand ใน backend
  const send = (command, topic) => raw(JSON.stringify({ ...command, commandId: randomUUID(), expiresAt: Date.now() + 30_000, ...command }), topic);
  return { box, status, raw, client, send };
}

function startDevice(broker, { binary = 'firmware', env = {} } = {}) {
  const log = [];
  const vars = { MQTT_SERVER: broker.box, MQTT_USER: 'device', MQTT_PASS: password, ...env };
  const name = `${broker.box}-dev${randomBytes(3).toString('hex')}`;
  const child = spawn('docker', ['run', '--rm', '-i', '--init', '--name', name, '--network', run,
    ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]), '-v', `${out}:/out:ro`, 'php:8.2-fpm', `/out/${binary}`]);
  let rest = '';
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    log.push(...lines);
  });
  const gpio = () => log.map((l) => l.match(/^GPIO (\d+) (\d) (\d+)/)).filter(Boolean).map((m) => ({ pin: +m[1], level: +m[2], ms: +m[3] }));
  return {
    log, gpio,
    opens: (slot) => gpio().filter((g) => g.level === 1 && (!slot || g.pin === LOCK_PINS[slot - 1])).length,
    has: (text) => log.some((l) => l.includes(text)),
    count: (text) => log.filter((l) => l.includes(text)).length,
    tell: (text) => child.stdin.write(`${text}\n`),
    async stop() {
      const exited = new Promise((resolve) => { child.once('exit', resolve); });
      child.stdin.end();
      // Docker Desktop ไม่ส่งการปิด stdin ต่อให้ container เป็นบางครั้ง
      if (await Promise.race([exited, sleep(5000).then(() => 'timeout')]) === 'timeout') await docker('rm', '-f', name).catch(() => {}); // --rm อาจกำลังลบอยู่แล้ว
    },
  };
}

const door = (slot, by = 'CUSTOMER', extra = {}) => ({ action: 'open_door', slot, operationalState: `DOOR_OPEN_${by}`, ...extra });
const pulses = (device) => {
  const list = [];
  const on = new Map();
  for (const g of device.gpio()) {
    if (g.level) on.set(g.pin, g.ms);
    else if (on.has(g.pin)) { list.push({ pin: g.pin, start: on.get(g.pin), ms: g.ms - on.get(g.pin), end: g.ms }); on.delete(g.pin); }
  }
  return list;
};
const online = (device) => until(() => device.has('[MQTT] Connected'), 40_000);

const groups = {
  async commands() {
    const b = await startBroker('commands');
    const d = startDevice(b);
    check('connects with credentials and publishes IDLE', await online(d) && await until(() => b.status.some((s) => s.operationalState === 'IDLE'), 3000));
    check('boot keeps all 12 locks off', d.opens() === 0 && d.gpio().filter((g) => g.level === 0).length === 12);
    const first = b.status[0];
    check('status carries identity and version', first.machine_id === '5' && first.firmwareVersion === '2.1.0');

    await b.send(door(5));
    await until(() => pulses(d).length === 1, 5000);
    const p = pulses(d)[0];
    check('customer command opens slot 5 once for 3 s', p?.pin === 23 && p.ms >= 2950 && p.ms <= 3200, `pin ${p?.pin}, ${p?.ms} ms`);
    await sleep(300);
    const seq = b.status.filter((s) => s.slot === 5).map((s) => s.operationalState).join('>');
    check('reports DOOR_OPEN_CUSTOMER then IDLE', seq === 'DOOR_OPEN_CUSTOMER>IDLE', seq);

    await b.send(door(3, 'ADMIN', { adminId: 7 }));
    await b.send(door(3, 'ADMIN', { adminId: 7 }));
    await sleep(3700);
    check('duplicate while in progress opens once', d.opens(3) === 1 && d.has('already in progress'));
    check('admin id is returned', b.status.some((s) => s.slot === 3 && s.adminId === 7 && s.operationalState === 'DOOR_OPEN_ADMIN'));

    const once = door(7, 'CUSTOMER', { commandId: randomUUID() });
    await b.send(once);
    await sleep(3700);
    const errors = b.status.length;
    await b.send(once);
    await b.send({ ...once, expiresAt: Date.now() - 10_000 });
    await sleep(700);
    check('same command id after the door closed is ignored', d.opens(7) === 1 && !b.status.slice(errors).some((s) => s.operationalState === 'ERROR'));
    check('result carries the command id', b.status.filter((s) => s.commandId === once.commandId).map((s) => s.operationalState).join('>') === 'DOOR_OPEN_CUSTOMER>IDLE');
    await b.send(door(7));
    await b.send(door(7));
    await sleep(3700);
    check('second paid order for a busy slot is reported', d.opens(7) === 2 && b.status.some((s) => s.errorMessage === 'Slot 7 was already opening, check the second order'));
    await b.raw(JSON.stringify(door(10)));
    await sleep(3700);
    check('command without id (older backend) still opens', d.opens(10) === 1);

    const before = d.opens();
    const pulsesBefore = pulses(d).length;
    const bad = [
      ['expired command', JSON.stringify(door(1, 'CUSTOMER', { commandId: randomUUID(), expiresAt: Date.now() - 10_000 })), 'Command expired, not executed (slot 1)'],
      ['id without expiry', JSON.stringify(door(1, 'CUSTOMER', { commandId: randomUUID() })), 'Invalid commandId or expiresAt'],
      ['expiry without id', JSON.stringify(door(1, 'CUSTOMER', { expiresAt: Date.now() + 30_000 })), 'Invalid commandId or expiresAt'],
      ['id that is too long', JSON.stringify(door(1, 'CUSTOMER', { commandId: 'x'.repeat(37), expiresAt: Date.now() + 30_000 })), 'Invalid commandId or expiresAt'],
      ['broken JSON', '{"action":', 'Invalid JSON command'],
      ['missing slot', JSON.stringify({ action: 'open_door', operationalState: 'DOOR_OPEN_CUSTOMER' }), 'Invalid slot number'],
      ['slot 13', JSON.stringify(door(13)), 'Invalid slot number'],
      ['slot as text', JSON.stringify(door('5')), 'Invalid slot number'],
      ['missing operationalState', JSON.stringify({ action: 'open_door', slot: 1 }), 'Invalid operationalState'],
      ['bulk with one bad slot', JSON.stringify({ action: 'open_doors', slots: [1, 99], operationalState: 'DOOR_OPEN_ADMIN' }), 'Invalid slot number'],
      ['bulk without slots', JSON.stringify({ action: 'open_doors', slots: [], operationalState: 'DOOR_OPEN_ADMIN' }), 'Invalid slots array'],
      ['unsupported action', JSON.stringify({ action: 'start_fill_mode' }), 'Unsupported action'],
      ['firmware update without id', JSON.stringify({ action: 'update_firmware', url: 'https://x/y' }), 'Firmware update needs a commandId'],
    ];
    for (const [name, body, reason] of bad) {
      const from = b.status.length;
      await b.raw(body);
      check(`rejects ${name}`, await until(() => b.status.slice(from).some((s) => s.operationalState === 'ERROR' && s.errorMessage === reason), 2000), reason);
    }
    await b.raw(JSON.stringify({ ...door(1), pad: 'x'.repeat(2000) }));
    await b.send(door(1), 'vending/6/command');
    await sleep(700);
    check('oversized payload, other machine and rejected commands open nothing', d.opens() === before);

    await b.send({ action: 'open_doors', slots: [1, 2, 12], operationalState: 'DOOR_OPEN_ADMIN', adminId: 7 });
    await until(() => pulses(d).length === pulsesBefore + 3, 11_000);
    const bulk = pulses(d).slice(-3);
    check('bulk opens one lock at a time', bulk.length === 3 && bulk.every((x, i) => i === 0 || x.start >= bulk[i - 1].end), bulk.map((x) => x.pin).join(','));
    await d.stop();
  },

  async heartbeat() {
    const b = await startBroker('heartbeat');
    const d = startDevice(b, { binary: 'firmware-metrics' });
    await online(d);
    await until(() => b.status.filter((s) => s.type === 'HEARTBEAT').length === 2, 56_000);
    const [h1, h2] = b.status.filter((s) => s.type === 'HEARTBEAT');
    check('heartbeat every 25 s', h2 && Math.abs(h2.uptimeSeconds - h1.uptimeSeconds - 25) <= 1, `${h2?.uptimeSeconds - h1?.uptimeSeconds} s of device uptime`);
    check('uptime increases', h2?.uptimeSeconds > h1?.uptimeSeconds);
    check('heap usage formula (simulated heap 320000/240000)', h2?.heapUsagePercent === 25, String(h2?.heapUsagePercent));
    check('cpu usage formula (simulated idle 90%/75%)', Math.abs(h2?.cpuUsagePercent?.[0] - 10) < 0.5 && Math.abs(h2?.cpuUsagePercent?.[1] - 25) < 0.5, JSON.stringify(h2?.cpuUsagePercent));
    check('first sample has no cpu figure', h1 && h1.cpuUsagePercent === undefined);
    check('missing PSRAM is reported as unavailable', h2 && h2.psramTotal === undefined && await until(() => d.has('psram unavailable'), 3000));
    d.tell('block 9000');
    check('restarts when the network loop stalls (limit shortened to 5 s)', await until(() => d.has('Network loop stalled') && d.has('restart 2'), 9000));
    await d.stop();
  },

  async network() {
    const b = await startBroker('network');
    const d = startDevice(b);
    await online(d);
    await b.send(door(8));
    await until(() => d.opens(8) === 1, 2000);
    d.tell('block 6000');
    await until(() => pulses(d).length === 1, 5000);
    check('lock turns off on time while the network loop is blocked', pulses(d)[0]?.ms <= 3200, `${pulses(d)[0]?.ms} ms`);
    await until(() => b.status.some((s) => s.slot === 8 && s.operationalState === 'IDLE'), 5000);

    await b.send(door(9));
    await until(() => d.opens(9) === 1, 2000);
    await docker('kill', b.box);
    await until(() => pulses(d).length === 2, 5000);
    check('lock turns off on time when the broker dies', pulses(d)[1]?.ms <= 3200, `${pulses(d)[1]?.ms} ms`);
    const from = b.status.length;
    await docker('start', b.box);
    const port = (await docker('port', b.box, '1883')).split(':').pop();
    b.client.options.port = Number(port);
    b.client.reconnect();
    check('reconnects and delivers the held result', await until(() => b.status.slice(from).some((s) => s.slot === 9 && s.operationalState === 'IDLE'), 25_000));
    check('reconnect does not reopen a door', d.opens() === 2);

    // broker ค้างหลังรับคำสั่งแล้ว: ส่งต่อเมื่อหมดอายุไปแล้ว
    const late = door(11, 'CUSTOMER', { commandId: randomUUID(), expiresAt: Date.now() + 3000 }); // นาฬิกาใน Docker Desktop คลาดจากเครื่องได้ราว 1.5 วินาที
    await docker('pause', b.box);
    const sending = b.send(late);
    await sleep(8000);
    await docker('unpause', b.box);
    await sending;
    await until(() => b.status.some((s) => s.commandId === late.commandId), 5000);
    check('command released late by a frozen broker is refused', d.opens(11) === 0 && b.status.some((s) => s.errorMessage === 'Command expired, not executed (slot 11)'));

    d.tell('wifi off');
    check('broker sends LWT when WiFi drops', await until(() => b.status.some((s) => s.type === 'LWT' && s.connectionStatus === 'OFFLINE'), 30_000));
    await b.send(door(10));
    const connects = d.count('[MQTT] Connected');
    d.tell('wifi on');
    await until(() => d.count('[MQTT] Connected') > connects, 15_000);
    await sleep(1500);
    check('command sent while offline is not executed later', d.opens(10) === 0);
    await d.stop();
  },

  async recovery() {
    const b = await startBroker('recovery');
    const d = startDevice(b);
    await online(d);
    await b.send({ action: 'open_doors', slots: [4, 6], operationalState: 'DOOR_OPEN_ADMIN', adminId: 7 });
    await until(() => d.opens(4) === 1, 2000);
    d.tell('reboot');
    check('restart reports unfinished slots', await until(() => b.status.some((s) => s.errorMessage === 'Restarted before finishing slot 4 6'), 10_000));
    await sleep(4000);
    check('restart does not repeat the unlock', d.opens(4) === 1 && d.opens(6) === 0);
    check('restart count survives', b.status.some((s) => s.restartCount === 2));
    await d.stop();

    const wrong = startDevice(b, { env: { MQTT_PASS: 'wrong' } });
    await until(() => wrong.count('Connect failed') >= 2, 20_000);
    check('wrong password is retried with backoff', wrong.has('retry in 5 s') && wrong.has('retry in 10 s') && !wrong.has('[MQTT] Connected'));
    check('password is never logged', !wrong.has('wrong') && !d.has(password));
    await wrong.stop();

    const broken = startDevice(b, { env: { SIM_LOCK_TASK_FAILS: '1' } });
    await until(() => broken.has('[MQTT] Connected'), 10_000);
    const from = b.status.length;
    await b.send(door(1));
    check('lock controller failure is reported, commands refused', await until(() => b.status.slice(from).some((s) => s.errorMessage === 'Lock controller is not running' && s.commandId), 3000) && broken.opens() === 0);
    await broken.stop();

    const noClock = startDevice(b, { env: { SIM_CLOCK_DELAY_S: '4' } });
    await until(() => noClock.has('Waiting for NTP'), 5000);
    await sleep(1500);
    const stayedOffline = !noClock.has('[MQTT] Connected');
    check('stays offline until the clock is set, then connects', stayedOffline && await until(() => noClock.has('[MQTT] Connected'), 8000));
    await noClock.stop();

    const noConfig = startDevice(b, { env: { MQTT_SERVER: '' } });
    check('missing configuration is reported at startup', await until(() => noConfig.has('[CONFIG] MQTT_SERVER'), 5000));
    await noConfig.stop();
  },

  async firmware() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const OTA_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
    const file = Buffer.concat([Buffer.from([0xe9]), randomBytes(600_000)]);
    const token = 'download-token';
    const slow = { on: false };
    const server = http.createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Length': file.length });
      if (req.url === '/cut') { res.write(file.subarray(0, 100_000)); setTimeout(() => res.destroy(), 300); return; }
      if (slow.on) { res.write(file.subarray(0, 300_000)); await sleep(4500); res.end(file.subarray(300_000)); return; }
      res.end(req.url === '/tampered' ? Buffer.concat([file.subarray(0, -1), Buffer.from([file.at(-1) ^ 1])]) : file);
    });
    await new Promise((resolve) => { server.listen(0, resolve); });
    const signFor = (machine, version = '2.2.0', key = privateKey) => sign('sha256',
      Buffer.from(`vending-firmware-v1\n${machine}\n${version}\n${createHash('sha256').update(file).digest('hex')}`),
      { key, dsaEncoding: 'ieee-p1363' }).toString('hex');
    const order = (extra = {}) => ({
      action: 'update_firmware', url: `https://host.docker.internal:${server.address().port}/ok`, token,
      version: '2.2.0', size: file.length, signature: signFor(5), commandId: randomUUID(), ...extra,
    });

    const b = await startBroker('firmware');
    const states = (command) => b.status.filter((s) => s.commandId === command.commandId && s.type === 'FIRMWARE_UPDATE');
    const trail = (command) => states(command).map((s) => s.updateStatus).join('>');
    const d = startDevice(b, { env: { OTA_PUBLIC_KEY } });
    await online(d);
    check('LAN update stays off without a password', d.has('LAN update is off') && !d.has('Ready for Local OTA'));

    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const bad = [
      ['signature from another key', { signature: signFor(5, '2.2.0', other) }, 'Firmware signature is not valid'],
      ['file signed for another machine', { signature: signFor(2) }, 'Firmware signature is not valid'],
      ['signature for another version', { version: '9.9.9' }, 'Firmware signature is not valid'],
      ['changed file', { url: order().url.replace('/ok', '/tampered') }, 'Firmware signature is not valid'],
      ['interrupted download', { url: order().url.replace('/ok', '/cut') }, 'Download was interrupted'],
      ['wrong token', { token: 'nope' }, 'Server refused the firmware download'],
      ['wrong size', { size: 1000 }, 'Firmware size does not match'],
      ['plain http', { url: 'http://example.invalid/fw' }, 'Invalid firmware command'],
      ['missing signature', { signature: undefined }, 'Invalid firmware command'],
    ];
    for (const [name, extra, reason] of bad) {
      const command = order(extra);
      await b.send(command);
      await until(() => trail(command).endsWith('FAILED'), 10_000);
      check(`update refused: ${name}`, states(command).at(-1)?.errorMessage === reason, states(command).at(-1)?.errorMessage);
    }
    check('refused updates never restart the machine', d.count('SIM restart') === 0 && d.count('[MQTT] Connected') === 1);

    slow.on = true;
    const good = order();
    await b.send(good);
    await until(() => trail(good) === 'DOWNLOADING', 3000);
    await sleep(1000);
    await b.send(door(4));
    const second = order();
    await b.send(second);
    check('a paid door still opens during the download', await until(() => pulses(d).length === 1, 4500));
    check('second update at the same time is refused', states(second)[0]?.errorMessage === 'Another firmware update is running');
    await until(() => trail(good).endsWith('SUCCEEDED'), 25_000);
    check('update installs, restarts and is confirmed', trail(good) === 'DOWNLOADING>RESTARTING>SUCCEEDED' && d.has('New firmware confirmed'), trail(good));
    d.tell('reboot');
    await until(() => d.count('[MQTT] Connected') === 3, 10_000);
    await sleep(500);
    check('confirmed firmware stays after another restart and is reported once', trail(good).split('SUCCEEDED').length === 2 && !d.has('previous version restored'));
    slow.on = false;
    await d.stop();

    const lost = startDevice(b, { binary: 'firmware-metrics', env: { OTA_PUBLIC_KEY, OTA_PASSWORD: 'long-enough', SIM_NEW_FIRMWARE_OFFLINE: '1' } });
    await online(lost);
    check('LAN update starts with a password', lost.has('Ready for Local OTA') && !lost.has('long-enough'));
    const broken = order();
    await b.send(broken);
    await until(() => trail(broken).endsWith('FAILED'), 30_000);
    check('firmware that cannot connect is rolled back and reported', trail(broken) === 'DOWNLOADING>RESTARTING>FAILED'
      && lost.has('rolling back') && states(broken).at(-1)?.errorMessage === 'New firmware did not work, previous version restored', trail(broken));
    await lost.stop();

    const noKey = startDevice(b);
    await online(noKey);
    const refused = order();
    await b.send(refused);
    check('update is refused when no public key is set', await until(() => states(refused)[0]?.errorMessage === 'OTA_PUBLIC_KEY is not set on this machine', 3000));
    await noKey.stop();
    server.close();
    server.closeAllConnections();
  },
};

await docker('network', 'create', run);
try {
  await Promise.all(Object.entries(groups).filter(([name]) => !process.argv[3] || name === process.argv[3]).map(([name, fn]) => fn().catch((err) => check(`group ${name}`, false, err.message))));
} finally {
  for (const id of (await docker('ps', '-aq', '--filter', `name=${run}`)).split(/\s+/).filter(Boolean)) {
    try { await docker('rm', '-f', id); } catch { /* --rm ลบไปแล้ว */ }
  }
  await docker('network', 'rm', run);
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
