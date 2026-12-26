// ต้อง import ก่อนโมดูลอื่นทุกตัว: กันไม่ให้ test ใช้ค่าจริงใน .env (Stripe, MQTT, S3, อีเมล)
import fs from 'node:fs';

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

if (!databaseUrl || !redisUrl) {
  throw new Error('Set TEST_DATABASE_URL and TEST_REDIS_URL to disposable local services before running tests.');
}

const { hostname, pathname } = new URL(databaseUrl);
const isLocal = (host) => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
if (!isLocal(hostname) || !pathname.endsWith('_test')) {
  throw new Error('Tests delete data: TEST_DATABASE_URL must be a local database whose name ends with "_test".');
}
if (!isLocal(new URL(redisUrl).hostname)) {
  throw new Error('TEST_REDIS_URL must be local.');
}

// Prisma โหลด .env เองและเติมเฉพาะตัวแปรที่ยังไม่มี จึงตั้งทุกชื่อใน .env ให้ว่างไว้ก่อน
const envFile = new URL('../../.env', import.meta.url);
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const name = line.match(/^\s*([A-Z0-9_]+)\s*=/)?.[1];
    if (name) process.env[name] = '';
  }
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  MQTT_BROKER_URL: '',
  LOKI_ENABLED: 'false',
  JWT_SECRET: 'test-only-jwt-secret',
  JWT_REFRESH_SECRET: 'test-only-refresh-secret',
  STRIPE_SECRET_KEY: 'sk_test_not_a_real_key',
  STRIPE_WEBHOOK_SECRET: 'whsec_not_a_real_secret',
  ENABLE_MOCK_PAYMENTS: 'true',
  CUSTOMER_WEB_URL: 'http://localhost:5173',
  CORS_ORIGIN: 'http://localhost:5173,http://localhost:5174',
});
