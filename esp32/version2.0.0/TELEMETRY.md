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

## ค่า RAM/CPU ที่แนบไปกับ heartbeat

เปิดด้วย `PUBLISH_RESOURCE_METRICS true` (ค่าเริ่มต้น) ต่อท้าย heartbeat เดิม ตัวเลขเป็นตัวอย่างจากตัวจำลอง:

```json
{"totalHeap":320000,"minFreeHeap":200000,"largestFreeBlock":110000,"heapUsagePercent":25.0,"cpuFreqMhz":240,"cpuUsagePercent":[10.0,25.0]}
```

Backend (`machineMetricsService.js`) เก็บใน `machine_metrics` แถวละ 1 ชั่วโมงต่อตู้: RAM ที่เหลือ, RAM ต่ำสุด, CPU แต่ละ core, สัญญาณ WiFi, จำนวนรีสตาร์ต เวลา 00:05 น. ตามเวลาไทยสรุปเป็นรายวัน และลบรายชั่วโมงที่เก่ากว่า 90 วัน

ไม่เก็บ `psram*`, `cpuFreqMhz` และ `heapUsagePercent` (คำนวณจาก total กับ free ได้) เฟิร์มแวร์ที่ปิดค่านี้ยังใช้ได้ แต่หน้า Admin จะไม่มีกราฟ CPU
