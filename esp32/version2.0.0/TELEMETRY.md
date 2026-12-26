# Telemetry

## ส่งไป backend แล้ว

`firmwareVersion`, `restartCount`, `freeHeap` (ไบต์), `uptimeSeconds`, `rssi` (dBm), `carrier`, `signalType` ไปที่ `vending/{id}/status`

`restartCount` เก็บใน NVS เขียนครั้งเดียวต่อการบูต

## วัดบนตู้ แสดงทาง Serial ทุก 25 วินาที

| ค่า | ที่มา | หน่วย |
|---|---|---|
| totalHeap, freeHeap, minFreeHeap, largestFreeBlock | `ESP.getHeapSize/getFreeHeap/getMinFreeHeap/getMaxAllocHeap` (heap ภายใน ไม่รวม PSRAM) | ไบต์ |
| heapUsagePercent | (total − free) / total × 100 ถ้า total เป็น 0 ได้ 0 | % |
| psramTotal, psramFree, psramUsagePercent | เฉพาะเมื่อ `psramFound()` ถ้าไม่มีแสดง `psram unavailable` | ไบต์, % |
| cpuFreqMhz | `ESP.getCpuFreqMHz` | MHz |
| cpuUsagePercent | แยกต่อ core ดูด้านล่าง | % |
| stack_free | จุดต่ำสุดของ stack ที่เหลือใน loop และ lockTask | ไบต์ |

### วิธีวัด CPU

100 − (เวลาที่ idle task ของ core นั้นได้ทำงาน / เวลาที่ผ่านไป) × 100 จาก `ulTaskGetIdleRunTimeCounterForCore` ซึ่ง Arduino core 3.3.11 เปิดไว้แล้ว

- เป็นค่าเฉลี่ยตั้งแต่ครั้งก่อน (ประมาณ 25 วินาที) ครั้งแรกหลังบูตไม่มีค่า
- รวมทุก task ยกเว้น idle และรวมเวลา interrupt ที่แทรกระหว่าง task อื่น interrupt ที่แทรก idle ถูกนับเป็นเวลาว่าง
- ตัวนับ idle อัปเดตเมื่อสลับ task จึงคลาดเคลื่อนได้เล็กน้อย

## ยังไม่ส่งไป backend: ต้องอนุมัติก่อน

`normalizeTelemetryPayload` รับเฉพาะช่องที่รู้จัก ค่าที่เพิ่มจะถูกทิ้ง และตาราง `machines` ไม่มีคอลัมน์รองรับ จึงปิดไว้ด้วย `PUBLISH_RESOURCE_METRICS false` ทดสอบแล้วว่าถ้าเปิด backend ปัจจุบันทำงานต่อได้ปกติ แต่ไม่เก็บค่า

ข้อความที่เสนอ (ต่อท้าย heartbeat เดิม ตัวเลขเป็นตัวอย่างจากตัวจำลอง):

```json
{"totalHeap":320000,"minFreeHeap":200000,"largestFreeBlock":110000,"heapUsagePercent":25.0,"cpuFreqMhz":240,"cpuUsagePercent":[10.0,25.0]}
```

สิ่งที่ backend ต้องเพิ่ม:

1. รับช่องเหล่านี้ใน `TELEMETRY_FIELDS` และ `normalizeTelemetryPayload`
2. Prisma migration เพิ่มคอลัมน์ใน `machines` หรือเก็บใน Redis อย่างเดียวถ้าดูแค่ค่าล่าสุด
3. แสดงในหน้ารายละเอียดตู้ของ Admin
4. ตั้ง `PUBLISH_RESOURCE_METRICS` เป็น `true`
