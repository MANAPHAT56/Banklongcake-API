import { ACK_TIMEOUT_MS } from './runner.js';

const OUTCOMES = { COMPLETED: 'ครบเวลา', STOPPED: 'ถูกหยุด', FAILED: 'หยุดเพราะผิดพลาด' };
const HIDDEN_ERRORS = 20;

function stats(values) {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return {
    min: sorted[0],
    average: Math.round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
}

/** สรุปจากเหตุการณ์ใน events.jsonl จึงทำได้แม้โปรแกรมถูกปิดกลางคัน */
export function summarize(events) {
  const of = (name) => events.filter(({ event }) => event === name);
  const started = of('started')[0];
  const finished = of('finished')[0];
  const publishes = of('publish');
  const ids = (list) => new Set(list.map(({ command_id }) => command_id));
  // ข้อความตอนเริ่มเปิดอาจหาย ข้อความตอนตัดไฟกลอนใช้ยืนยันแทนได้
  const opened = ids([...of('ack'), ...of('completed')]);
  const completed = ids(of('completed'));
  const rejected = ids(of('device_error'));

  const count = (list) => ({
    sent: list.length,
    confirmed: list.filter(({ result }) => result === 'CONFIRMED').length,
    failed: list.filter(({ result }) => result === 'FAILED').length,
    missed: list.filter(({ result }) => result === 'MISSED').length,
    opened: list.filter(({ command_id }) => opened.has(command_id)).length,
    completed: list.filter(({ command_id }) => completed.has(command_id)).length,
    rejected: list.filter(({ command_id }) => rejected.has(command_id)).length,
    unanswered: list.filter(({ command_id, result }) => result === 'CONFIRMED' && !opened.has(command_id) && !rejected.has(command_id)).length,
  });

  const total = count(publishes);
  const heaps = of('heartbeat').map(({ free_heap }) => free_heap).filter(Number.isFinite);
  const disruptions = {
    mqtt_disconnected: of('mqtt_disconnected').length,
    mqtt_reconnected: of('mqtt_reconnected').length,
    device_disconnected: of('device_disconnected').length,
    device_reconnected: of('device_reconnected').length,
    device_restarted: of('device_restarted').length,
  };
  const expected = started?.expected ?? 0;
  const slots = [...new Set(publishes.map(({ slot }) => slot).filter(Boolean))].sort((a, b) => a - b);
  return {
    test_id: events[0]?.test_id ?? null,
    machine_id: started?.machine_id ?? null,
    broker: started?.broker ?? null,
    firmware: of('heartbeat')[0]?.firmware ?? null,
    started_at: started?.timestamp ?? null,
    ended_at: finished?.timestamp ?? null,
    last_event_at: events.at(-1)?.timestamp ?? null,
    outcome: finished?.reason ?? 'UNFINISHED',
    outcome_detail: finished?.error ?? null,
    expected,
    total,
    phases: { burst: count(publishes.filter(({ phase }) => phase === 'burst')), endurance: count(publishes.filter(({ phase }) => phase === 'endurance')) },
    slots: slots.map((slot) => ({ slot, ...count(publishes.filter((item) => item.slot === slot)) })),
    response_ms: stats(of('ack').map(({ response_ms }) => response_ms)),
    late_answers: of('ack').filter(({ response_ms }) => response_ms > ACK_TIMEOUT_MS).length,
    broker_ms: stats(publishes.filter(({ result }) => result === 'CONFIRMED').map(({ broker_ms }) => broker_ms)),
    ...disruptions,
    free_heap: heaps.length ? { first: heaps[0], lowest: Math.min(...heaps), last: heaps.at(-1) } : null,
    passed: finished?.reason === 'COMPLETED' && expected > 0 && total.completed === expected && total.rejected === 0 && disruptions.device_restarted === 0,
    errors: events.filter(({ event, error }) => error && event !== 'finished')
      .map(({ timestamp, event, sequence, slot, command_id, error }) => ({ timestamp, event, sequence, slot, command_id, error })),
  };
}

const time = (value) => (value ? new Date(value).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Bangkok' }) : '-');
const range = (value, unit) => (value ? `${value.min} / ${value.average} / ${value.p95} / ${value.max} ${unit}` : 'ไม่มีข้อมูล');

export function toMarkdown(summary, { running = false } = {}) {
  const row = (label, key) => `| ${label} | ${summary.phases.burst[key]} | ${summary.phases.endurance[key]} | ${summary.total[key]} |`;
  const outcome = running ? 'กำลังทำงาน' : OUTCOMES[summary.outcome] ?? 'ถูกปิดกลางคัน (ไม่มีบันทึกการจบ)';
  const verdict = summary.passed ? '**ผ่าน** ตู้ทำครบทุกคำสั่งและไม่รีสตาร์ท' : '**ยังไม่ผ่าน**';
  const errors = summary.errors.slice(0, HIDDEN_ERRORS)
    .map((item) => `- ${time(item.timestamp)} \`${item.event}\`${item.sequence ? ` คำสั่งที่ ${item.sequence}` : ''}${item.slot ? ` ช่อง ${item.slot}` : ''}${item.command_id ? ` (${item.command_id})` : ''}: ${item.error}`);
  if (summary.errors.length > HIDDEN_ERRORS) errors.push(`- อีก ${summary.errors.length - HIDDEN_ERRORS} รายการอยู่ใน events.jsonl`);

  const slots = summary.slots.map((item) => `| ${item.slot} | ${item.sent} | ${item.opened} | ${item.completed} | ${item.rejected} | ${item.unanswered} |`);

  return `# ผลทดสอบเปิดประตูผ่าน MQTT

${running ? 'ผลระหว่างทาง' : verdict}

| เรื่อง | ค่า |
|---|---|
| test_id | ${summary.test_id} |
| ตู้ | ${summary.machine_id ?? '-'} |
| เฟิร์มแวร์ | ${summary.firmware ?? '-'} |
| Broker | ${summary.broker ?? '-'} |
| เริ่ม | ${time(summary.started_at)} |
| จบ | ${time(summary.ended_at)} |
| การจบ | ${outcome}${summary.outcome_detail ? ` (${summary.outcome_detail})` : ''} |

## คำสั่ง OPEN

ตามแผน ${summary.expected} คำสั่ง

| | Burst | Endurance | รวม |
|---|---|---|---|
${row('ถึงกำหนดส่งแล้ว', 'sent')}
${row('broker ยืนยัน', 'confirmed')}
${row('ส่งไม่สำเร็จ', 'failed')}
${row('ไม่ได้ส่งเพราะเลยเวลา', 'missed')}
${row('ตู้ตอบว่าเปิด', 'opened')}
${row('ตู้ตัดไฟกลอนแล้ว', 'completed')}
${row('ตู้ปฏิเสธ', 'rejected')}
${row('ตู้ไม่ตอบเลย', 'unanswered')}

"ตู้ตอบว่าเปิด" คือจ่ายไฟกลอนแล้ว ไม่ได้ยืนยันว่าประตูเปิดจริง

## แยกตามช่อง

| ช่อง | ถึงกำหนดส่งแล้ว | ตู้ตอบว่าเปิด | ตู้ตัดไฟกลอนแล้ว | ตู้ปฏิเสธ | ตู้ไม่ตอบเลย |
|---|---|---|---|---|---|
${slots.join('\n')}

## เวลาและการเชื่อมต่อ

| เรื่อง | ค่า |
|---|---|
| ตู้ตอบ (ต่ำสุด / เฉลี่ย / p95 / สูงสุด) | ${range(summary.response_ms, 'ms')} |
| ตอบช้ากว่า ${ACK_TIMEOUT_MS / 1000} วินาที | ${summary.late_answers} |
| broker ยืนยัน (ต่ำสุด / เฉลี่ย / p95 / สูงสุด) | ${range(summary.broker_ms, 'ms')} |
| ตัวทดสอบหลุด / ต่อใหม่ | ${summary.mqtt_disconnected} / ${summary.mqtt_reconnected} |
| ตู้หลุด / ต่อใหม่ | ${summary.device_disconnected} / ${summary.device_reconnected} |
| ตู้รีสตาร์ท | ${summary.device_restarted} |
| RAM ว่างของตู้ (แรก / ต่ำสุด / ล่าสุด) | ${summary.free_heap ? `${summary.free_heap.first} / ${summary.free_heap.lowest} / ${summary.free_heap.last} ไบต์` : 'ไม่มีข้อมูล'} |

## ข้อผิดพลาด

${errors.length ? errors.join('\n') : 'ไม่มี'}
`;
}
