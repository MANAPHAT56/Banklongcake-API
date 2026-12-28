// ทดสอบเปิดประตูตู้จริงผ่าน MQTT 24 ชั่วโมง ทำงานเมื่อคนสั่ง start เท่านั้น ดู README.md
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { readConfig } from './config.js';
import { summarize, toMarkdown } from './report.js';
import { runLoadTest } from './runner.js';

const LOGS = path.join(import.meta.dirname, 'logs'); // .gitignore ของโปรเจกต์กันโฟลเดอร์ logs ไว้แล้ว
const LOCK = path.join(LOGS, 'run.lock');
const STOP = path.join(LOGS, 'stop');
const ENV_FILE = path.join(import.meta.dirname, '.env.loadtest');
const POLL_MS = 500;
const LOCK_STALE_MS = 60_000;
const STOP_WAIT_MS = 10_000;

function readLock() {
  try {
    const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    process.kill(lock.pid, 0); // แค่ถามว่ายังมีโปรเซสนี้อยู่ไหม
    // หลังเปิดเครื่องใหม่ เลข pid อาจเป็นของโปรแกรมอื่น จึงดูเวลาที่ตัวทดสอบแตะไฟล์ล่าสุดด้วย
    return Date.now() - fs.statSync(LOCK).mtimeMs < LOCK_STALE_MS ? lock : null;
  } catch {
    return null;
  }
}

function acquireLock(testId) {
  const running = readLock();
  if (running) throw new Error(`กำลังทดสอบอยู่แล้ว (${running.testId}) ใช้คำสั่ง status หรือ stop`);
  fs.rmSync(LOCK, { force: true });
  fs.rmSync(STOP, { force: true });
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, testId }), { flag: 'wx' });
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

const latestTest = () => (fs.existsSync(LOGS) ? fs.readdirSync(LOGS).filter((name) => name.startsWith('door-')).sort().at(-1) : null);

async function start(confirmedMachine) {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const config = readConfig();
  if (confirmedMachine !== String(config.machineId)) {
    throw new Error(`คำสั่งนี้จะเปิดช่อง ${config.slot} ของตู้ ${config.machineId} จริง 174 ครั้งใน 24 ชั่วโมง\nถ้าเอาสินค้าออกและเตรียมตู้แล้ว ให้รัน: start --confirm-machine ${config.machineId}`);
  }

  const testId = `door-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  fs.mkdirSync(path.join(LOGS, testId), { recursive: true });
  try {
    acquireLock(testId);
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
    fs.utimesSync(LOCK, now, now);
    if (fs.existsSync(STOP)) controller.abort('stop command');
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
    fs.rmSync(STOP, { force: true });
    fs.rmSync(LOCK, { force: true });
  }
}

async function stop() {
  const running = readLock();
  if (!running) {
    console.log('ไม่มีการทดสอบที่กำลังทำงาน');
    return;
  }
  fs.writeFileSync(STOP, '');
  for (const end = Date.now() + STOP_WAIT_MS; Date.now() < end; await delay(200)) {
    if (!readLock()) {
      console.log(`หยุด ${running.testId} แล้ว`);
      return;
    }
  }
  process.kill(running.pid, 'SIGKILL');
  console.log(`${running.testId} ไม่ตอบสนอง จึงปิดโปรเซส ${running.pid} แล้ว รัน cleanup และ report ต่อ`);
}

function status() {
  const running = readLock();
  const testId = running?.testId ?? latestTest();
  if (!testId) {
    console.log('ยังไม่เคยทดสอบ');
    return;
  }
  if (!fs.existsSync(path.join(LOGS, testId, 'events.jsonl'))) {
    console.log(`${testId}: กำลังต่อ broker`);
    return;
  }
  console.log(toMarkdown(summarize(readEvents(testId)), { running: Boolean(running) }));
}

function report(testId = latestTest()) {
  if (!testId || !/^door-\d{14}$/.test(testId)) throw new Error('ไม่พบผลทดสอบ');
  if (readLock()?.testId === testId) throw new Error('การทดสอบนี้ยังทำงานอยู่ ใช้คำสั่ง status');
  writeReport(testId);
  console.log(path.join(LOGS, testId, 'summary.md'));
}

function cleanup() {
  if (readLock()) throw new Error('กำลังทดสอบอยู่ ใช้คำสั่ง stop ก่อน');
  fs.rmSync(LOCK, { force: true });
  fs.rmSync(STOP, { force: true });
  console.log(`ลบไฟล์ควบคุมที่ค้างแล้ว ผลทดสอบยังอยู่ที่ ${LOGS}`);
}

try {
  const { values, positionals: [command, argument] } = parseArgs({ allowPositionals: true, options: { 'confirm-machine': { type: 'string' } } });
  const commands = { start: () => start(values['confirm-machine']), stop, status, report: () => report(argument), cleanup };
  if (!Object.hasOwn(commands, command ?? '')) throw new Error('ใช้: node load-tests/door-mqtt/index.js <start|stop|status|report|cleanup>');
  await commands[command]();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
