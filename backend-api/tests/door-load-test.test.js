import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSchedule, DURATION_MS, readConfig } from '../load-tests/door-mqtt/config.js';
import { summarize, toMarkdown } from '../load-tests/door-mqtt/report.js';

const ENV = {
  LOADTEST_MQTT_URL: 'mqtts://mqtt.example.test:8883', LOADTEST_MQTT_USERNAME: 'u', LOADTEST_MQTT_PASSWORD: 'p',
  LOADTEST_MACHINE_ID: '1',
};

test('the door load test opens all 12 slots in turn for 10 minutes and then for 3 hours', () => {
  const schedule = buildSchedule();
  const burst = schedule.filter(({ phase }) => phase === 'burst');
  const endurance = schedule.filter(({ phase }) => phase === 'endurance');
  assert.deepEqual([schedule.length, burst.length, endurance.length], [120, 60, 60]);
  assert.deepEqual([burst[0].atMs, burst[1].atMs, burst.at(-1).atMs], [0, 10_000, 590_000]);
  assert.deepEqual([endurance[0].atMs, endurance[1].atMs], [600_000, 780_000]);
  assert.equal(DURATION_MS, 190 * 60_000);
  assert.equal(endurance.at(-1).atMs, 187 * 60_000);
  const slots = Array.from({ length: 12 }, (_, index) => index + 1);
  assert.deepEqual(burst.slice(0, 13).map(({ slot }) => slot), [...slots, 1]);
  for (const phase of [burst, endurance]) {
    for (const slot of slots) assert.equal(phase.filter((item) => item.slot === slot).length, 5);
  }
});

test('the door load test only accepts one machine and a protected broker', () => {
  assert.equal(readConfig(ENV).machineId, 1);
  for (const change of [
    { LOADTEST_MACHINE_ID: '+' }, { LOADTEST_MACHINE_ID: '1/x' }, { LOADTEST_MACHINE_ID: '1,2' }, { LOADTEST_MACHINE_ID: undefined },
    { LOADTEST_MQTT_URL: 'mqtt://mqtt.example.test:1883' }, { LOADTEST_MQTT_URL: 'mqtts://u:p@mqtt.example.test' }, { LOADTEST_MQTT_URL: undefined },
    { LOADTEST_MQTT_PASSWORD: '' },
  ]) assert.throws(() => readConfig({ ...ENV, ...change }), Error, JSON.stringify(change));
});

test('the door load test summary counts every way a command can end', () => {
  const at = { timestamp: '2026-01-01T00:00:00.000Z', test_id: 't' };
  const publish = (command_id, result = 'CONFIRMED', slot = 1) => ({ ...at, event: 'publish', phase: 'burst', slot, command_id, result, broker_ms: 5 });
  const answer = (event, command_id, response_ms) => ({ ...at, event, command_id, response_ms });
  const events = [
    { ...at, event: 'started', expected: 6 },
    publish('a'), answer('ack', 'a', 100), answer('completed', 'a', 3100),
    publish('b'), answer('completed', 'b', 3200), // ข้อความตอนเริ่มเปิดหาย
    publish('c'), { ...answer('device_error', 'c', 50), error: 'busy' },
    publish('d'), publish('e', 'FAILED'), publish(undefined, 'MISSED', 2),
    { ...at, event: 'finished', reason: 'COMPLETED' },
  ];
  const summary = summarize(events);
  assert.deepEqual(summary.total, { sent: 6, confirmed: 4, failed: 1, missed: 1, opened: 2, completed: 2, rejected: 1, unanswered: 1 });
  assert.deepEqual(summary.slots.map(({ slot, sent, completed }) => [slot, sent, completed]), [[1, 5, 2], [2, 1, 0]]);
  assert.equal(summary.response_ms.max, 100);
  assert.equal(summary.passed, false);
  assert.match(toMarkdown(summary), /ยังไม่ผ่าน/);

  const good = summarize([{ ...at, event: 'started', expected: 1 }, publish('a'), answer('ack', 'a', 1), answer('completed', 'a', 2), events.at(-1)]);
  assert.equal(good.passed, true);
  assert.equal(summarize(events.slice(0, 3)).outcome, 'UNFINISHED');
});
