// เวลาทั้งหมดนับจากเริ่มทดสอบ คำสั่งแรกของแต่ละช่วงส่งเมื่อเข้าช่วงนั้น
export const DURATION_MS = (10 + 3 * 60) * 60_000;
export const PHASES = [
  { name: 'burst', startMs: 0, endMs: 10 * 60_000, everyMs: 10_000 },
  { name: 'endurance', startMs: 10 * 60_000, endMs: DURATION_MS, everyMs: 3 * 60_000 },
];

export const NUM_SLOTS = 12; // NUM_SLOTS ในเฟิร์มแวร์
const LOCAL_HOSTS = ['localhost', '127.0.0.1', 'mosquitto'];

/** ไล่เปิดช่อง 1 ถึง 12 แล้ววนใหม่ ต่อเนื่องข้ามช่วง */
export function buildSchedule(phases = PHASES) {
  return phases
    .flatMap(({ name, startMs, endMs, everyMs }) => Array.from(
      { length: Math.ceil((endMs - startMs) / everyMs) },
      (_, index) => ({ phase: name, atMs: startMs + index * everyMs }),
    ))
    .map((item, index) => ({ sequence: index + 1, slot: index % NUM_SLOTS + 1, ...item }));
}

function positiveInt(name, value, max) {
  // รับเฉพาะตัวเลขล้วน ค่านี้อยู่ใน topic จึงต้องไม่มี + # หรือ /
  if (!/^[1-9]\d{0,8}$/.test(value ?? '') || Number(value) > max) throw new Error(`${name} ต้องเป็นเลข 1 ถึง ${max}`);
  return Number(value);
}

/** ชื่อตัวแปรแยกจาก MQTT_* ของ backend เพื่อไม่ให้หยิบ .env ของ backend มาใช้โดยไม่ตั้งใจ */
export function readConfig(env = process.env) {
  const machineId = positiveInt('LOADTEST_MACHINE_ID', env.LOADTEST_MACHINE_ID, 999_999_999);

  if (!URL.canParse(env.LOADTEST_MQTT_URL ?? '')) throw new Error('LOADTEST_MQTT_URL ต้องเป็นที่อยู่ broker เช่น mqtts://mqtt.example.com:8883');
  const url = new URL(env.LOADTEST_MQTT_URL);
  if (url.username || url.password) throw new Error('อย่าใส่รหัสผ่านใน LOADTEST_MQTT_URL ให้ใช้ LOADTEST_MQTT_PASSWORD');
  const isLocal = url.protocol === 'mqtt:' && LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol !== 'mqtts:' && !isLocal) throw new Error('broker ที่ไม่ได้อยู่ในเครื่องต้องใช้ mqtts://');
  if (!isLocal && !(env.LOADTEST_MQTT_USERNAME && env.LOADTEST_MQTT_PASSWORD)) {
    throw new Error('ต้องตั้ง LOADTEST_MQTT_USERNAME และ LOADTEST_MQTT_PASSWORD');
  }

  return {
    machineId,
    brokerUrl: env.LOADTEST_MQTT_URL,
    username: env.LOADTEST_MQTT_USERNAME || undefined,
    password: env.LOADTEST_MQTT_PASSWORD || undefined,
  };
}
