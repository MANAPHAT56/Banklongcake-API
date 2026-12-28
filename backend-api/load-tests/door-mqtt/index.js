// ทดสอบเปิดประตูตู้จริงผ่าน MQTT ทำงานเมื่อคนสั่ง start เท่านั้น ดู README.md
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { buildSchedule, DURATION_MS, readConfig } from './config.js';
import { summarize, toMarkdown } from './report.js';
import { runLoadTest } from './runner.js';

const LOGS = path.join(import.meta.dirname, 'logs'); // .gitignore ของโปรเจกต์กันโฟลเดอร์ logs ไว้แล้ว
// แยกตามตู้ จึงทดสอบหลายตู้พร้อมกันได้ แต่ตู้เดียวกันซ้อนกันไม่ได้
const lockFile = (machineId) => path.join(LOGS, `run-${machineId}.lock`);
const stopFile = (machineId) => path.join(LOGS, `stop-${machineId}`);
const ENV_FILE = path.join(import.meta.dirname, '.env.loadtest');
const POLL_MS = 500;
const LOCK_STALE_MS = 60_000;
const STOP_WAIT_MS = 10_000;

function readLock(machineId) {
  try {
    const lock = JSON.parse(fs.readFileSync(lockFile(machineId), 'utf8'));
    process.kill(lock.pid, 0); // แค่ถามว่ายังมีโปรเซสนี้อยู่ไหม
    // หลังเปิดเครื่องใหม่ เลข pid อาจเป็นของโปรแกรมอื่น จึงดูเวลาที่ตัวทดสอบแตะไฟล์ล่าสุดด้วย
    return Date.now() - fs.statSync(lockFile(machineId)).mtimeMs < LOCK_STALE_MS ? lock : null;
  } catch {
    return null;
  }
}

const list = (pattern) => (fs.existsSync(LOGS) ? fs.readdirSync(LOGS) : []).flatMap((name) => name.match(pattern)?.[1] ?? []);
const runningTests = () => list(/^run-(\d+)\.lock$/).map(readLock).filter(Boolean);

function acquireLock(machineId, testId) {
  const running = readLock(machineId);
  if (running) throw new Error(`กำลังทดสอบตู้ ${machineId} อยู่แล้ว (${running.testId}) ใช้คำสั่ง status หรือ stop`);
  fs.rmSync(lockFile(machineId), { force: true });
  fs.rmSync(stopFile(machineId), { force: true });
  fs.writeFileSync(lockFile(machineId), JSON.stringify({ pid: process.pid, testId, machineId }), { flag: 'wx' });
}

function readEvents(testId) {
  const lines = fs.readFileSync(path.join(LOGS, testId, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
  return lines.flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; } // บรรทัดสุดท้ายอาจขาดถ้าเครื่องดับ
  });
}

function writeReport(testId) {
  const summary = summarize(readEvents(testId));
  fs.writeFileSync(path.join(LOGS, testId, 'summary.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(LOGS, testId, 'summary.md'), toMarkdown(summary));
  return summary;
}

/** ผลล่าสุดของแต่ละตู้ ชื่อขึ้นต้นด้วยเวลาจึงเรียงตามชื่อได้ */
function latestTests() {
  const tests = list(/^(door-\d{14}-m\d+)$/).sort();
  return [...new Map(tests.map((testId) => [testId.split('-m')[1], testId])).values()];
}

async function start(confirmedMachine) {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const config = readConfig();
  if (confirmedMachine !== String(config.machineId)) {
    throw new Error(`คำสั่งนี้จะเปิดช่อง ${config.slot} ของตู้ ${config.machineId} จริง ${buildSchedule().length} ครั้งใน ${DURATION_MS / 3_600_000} ชั่วโมง\nถ้าเอาสินค้าออกและเตรียมตู้แล้ว ให้รัน: start --confirm-machine ${config.machineId}`);
  }

  const testId = `door-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-m${config.machineId}`;
  fs.mkdirSync(path.join(LOGS, testId), { recursive: true });
  try {
    acquireLock(config.machineId, testId);
  } catch (err) {
    fs.rmdirSync(path.join(LOGS, testId));
    throw err;
  }

  const file = path.join(LOGS, testId, 'events.jsonl');
  const log = (event, fields = {}) => {
    const entry = { timestamp: new Date().toISOString(), test_id: testId, event, ...fields };
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
    if (event !== 'heartbeat') console.log(entry.timestamp, event, JSON.stringify(fields));
  };

  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => controller.abort(name));
  const poll = setInterval(() => {
    const now = new Date();
    fs.utimesSync(lockFile(config.machineId), now, now);
    if (fs.existsSync(stopFile(config.machineId))) controller.abort('stop command');
  }, POLL_MS);

  console.log(`เริ่ม ${testId}: ตู้ ${config.machineId} ช่อง ${config.slot} รอ heartbeat จากตู้ก่อนส่งคำสั่งแรก`);
  try {
    await runLoadTest({ config, testId, log, signal: controller.signal });
  } finally {
    clearInterval(poll);
    if (fs.existsSync(file)) {
      writeReport(testId);
      console.log(`รายงาน: ${path.join(LOGS, testId, 'summary.md')}`);
    }
    fs.rmSync(stopFile(config.machineId), { force: true });
    fs.rmSync(lockFile(config.machineId), { force: true });
  }
}

async function stop() {
  const running = runningTests();
  if (running.length === 0) console.log('ไม่มีการทดสอบที่กำลังทำงาน');
  for (const { machineId } of running) fs.writeFileSync(stopFile(machineId), '');
  await Promise.all(running.map(waitForStop));
}

async function waitForStop(running) {
  for (const end = Date.now() + STOP_WAIT_MS; Date.now() < end; await delay(200)) {
    if (!readLock(running.machineId)) {
      console.log(`หยุด ${running.testId} แล้ว`);
      return;
    }
  }
  process.kill(running.pid, 'SIGKILL');
  console.log(`${running.testId} ไม่ตอบสนอง จึงปิดโปรเซส ${running.pid} แล้ว รัน cleanup และ report ต่อ`);
}

function status() {
  const running = runningTests().map(({ testId }) => testId);
  const tests = latestTests();
  if (tests.length === 0) console.log('ยังไม่เคยทดสอบ');
  for (const testId of tests) {
    if (fs.existsSync(path.join(LOGS, testId, 'events.jsonl'))) {
      console.log(toMarkdown(summarize(readEvents(testId)), { running: running.includes(testId) }));
    } else {
      console.log(`${testId}: กำลังต่อ broker`);
    }
  }
}

function report() {
  const running = runningTests().map(({ testId }) => testId);
  for (const testId of latestTests().filter((id) => !running.includes(id))) {
    writeReport(testId);
    console.log(path.join(LOGS, testId, 'summary.md'));
  }
}

function cleanup() {
  if (runningTests().length) throw new Error('กำลังทดสอบอยู่ ใช้คำสั่ง stop ก่อน');
  for (const machineId of list(/^(?:run|stop)-(\d+)(?:\.lock)?$/)) {
    fs.rmSync(lockFile(machineId), { force: true });
    fs.rmSync(stopFile(machineId), { force: true });
  }
  console.log(`ลบไฟล์ควบคุมที่ค้างแล้ว ผลทดสอบยังอยู่ที่ ${LOGS}`);
}

try {
  const { values, positionals: [command] } = parseArgs({ allowPositionals: true, options: { 'confirm-machine': { type: 'string' } } });
  const commands = { start: () => start(values['confirm-machine']), stop, status, report, cleanup };
  if (!Object.hasOwn(commands, command ?? '')) throw new Error('ใช้: node load-tests/door-mqtt/index.js <start|stop|status|report|cleanup>');
  await commands[command]();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
