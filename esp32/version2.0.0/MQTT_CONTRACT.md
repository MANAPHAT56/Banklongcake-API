# สัญญา MQTT

ตรวจจาก `backend-api/src/services/mqttService.js` และ `telemetryService.js` เมื่อ 2026-12-26

## สัญญาปัจจุบัน (ตรวจแล้ว)

| เรื่อง | ค่า |
|---|---|
| Broker | ชื่อโฮสต์และ port จาก `secrets.h` ใช้ TLS port 8883 ผู้ใช้และรหัสผ่าน |
| Client ID | `esp32-vending-{id}` clean session |
| รหัสตู้ | `machines.id` อยู่ใน topic (ไม่ใช่ UUID ซึ่งใช้ใน QR) |
| Keep alive | 15 วินาที (ค่าของ PubSubClient) |
| ขนาดข้อความ | รับได้รวม header 1024 ไบต์ เกินนี้ถูกทิ้งเงียบๆ, ส่งไม่เกิน 767 ไบต์ |
| รูปแบบ | JSON UTF-8, `ts` เป็น epoch มิลลิวินาที (backend ไม่ได้ใช้) |

| Topic | ทิศทาง | QoS | Retain |
|---|---|---|---|
| `vending/{id}/command` | backend → ESP32 | 1 | ไม่ |
| `vending/{id}/status` | ESP32 → backend | 0 (LWT: 1) | ใช่ |

### คำสั่ง

```json
{"action":"open_door","slot":5,"operationalState":"DOOR_OPEN_CUSTOMER","commandId":"6df0afe2-5c67-4e16-ada9-2a39be7ceade","expiresAt":1798266030000}
{"action":"open_door","slot":5,"operationalState":"DOOR_OPEN_ADMIN","adminId":7,"commandId":"...","expiresAt":1798266030000}
{"action":"open_doors","slots":[1,2,3],"operationalState":"DOOR_OPEN_ADMIN","adminId":7,"commandId":"...","expiresAt":1798266030000}
```

```json
{"action":"update_firmware","url":"https://.../api/device/firmware/<commandId>","token":"...","version":"2.2.0","size":1150000,"signature":"<128 ตัว hex>","commandId":"...","expiresAt":1798266030000}
```

`update_firmware` ใช้กับเฟิร์มแวร์ 2.1.0 ขึ้นไป ต้องมีครบทุกช่อง ดู [OTA.md](OTA.md) `start_fill_mode` และ `end_fill_mode` ถูกถอดออก เพราะรายงานจากเซนเซอร์ และ backend ไม่ส่งแล้ว

### สถานะ

ทุกข้อความมี `machine_id`, `firmwareVersion`, `restartCount`, `freeHeap`, `uptimeSeconds`, `rssi`, `carrier`, `signalType`

| เหตุการณ์ | ช่องเพิ่ม | Backend ทำอะไร |
|---|---|---|
| Heartbeat ทุก 25 วินาที | `type:"HEARTBEAT"`, `operationalState` | ต่ออายุออนไลน์ เก็บ telemetry |
| ต่อสำเร็จ | `operationalState:"IDLE"` | ปิดแจ้งเตือน ERROR และ OFFLINE |
| เริ่มจ่ายไฟกลอน | `DOOR_OPEN_CUSTOMER` หรือ `DOOR_OPEN_ADMIN`, `slot`, `adminId` | บันทึก log และส่งต่อหน้า Admin |
| ตัดไฟแล้ว | `IDLE`, `slot`, `adminId` | เหมือน IDLE |
| คำสั่งผิดหรือระบบผิดปกติ | `ERROR`, `errorMessage` | สร้างแจ้งเตือน ERROR |
| อัปเดตเฟิร์มแวร์ | `type:"FIRMWARE_UPDATE"`, `commandId`, `updateStatus` (`DOWNLOADING`, `RESTARTING`, `SUCCEEDED`, `FAILED`), `errorMessage` | บันทึกใน `firmware_updates` ไม่สร้างแจ้งเตือน |
| หลุดกะทันหัน (LWT) | `type:"LWT"` | ตู้เป็น OFFLINE |

เวลาที่ backend ใช้: 45 วินาทีไม่มีข้อความ = STALE, 90 วินาที = OFFLINE

แจ้งเตือน ERROR จะปิดเองเมื่อมี `IDLE` ที่ไม่ใช่ heartbeat ครั้งถัดไป เช่น เมื่อเปิดช่องครั้งต่อไป

## รหัสคำสั่งและเวลาหมดอายุ

`publishMachineCommand` ใส่ให้ทุกคำสั่ง:

| ช่อง | ค่า |
|---|---|
| `commandId` | UUID ใหม่ทุกคำสั่ง ไม่เกิน 36 ตัวอักษร |
| `expiresAt` | epoch มิลลิวินาที = เวลาส่ง + `MQTT_COMMAND_TTL_MS` (ค่าเริ่มต้น 30000) |

| ตู้ได้รับ | ผล |
|---|---|
| รหัสที่เคยรับแล้ว (จำ 16 รายการล่าสุด) | ข้ามเงียบๆ |
| หมดอายุแล้ว | ไม่เปิด ส่ง `ERROR` "Command expired, not executed (slot n)" |
| มีแค่ช่องเดียวหรือรูปแบบผิด | ไม่เปิด ส่ง `ERROR` "Invalid commandId or expiresAt" |
| คนละรหัส ลูกค้าซื้อช่องที่รอหรือกำลังเปิดอยู่ | ส่ง `ERROR` "Slot n was already opening, check the second order" |
| ไม่มีทั้งสองช่อง (backend รุ่นก่อน) | รับ แต่ไม่ตรวจอายุ เพื่อให้อัปเดตคนละเวลาได้ |

สถานะเริ่ม จบ และ `ERROR` ของคำสั่งนั้นแนบ `commandId` กลับ backend บันทึกเป็น `command_id` ใน log ของการจ่ายเงิน การส่งคำสั่ง และสถานะ จึงไล่จากรายการสั่งซื้อถึงผลของตู้ได้

ข้อกำหนด:

- ตู้ต้องออก NTP ได้ (UDP 123) ถ้ายังไม่ได้เวลา ตู้จะไม่ต่อ MQTT จึงเป็น OFFLINE และ backend ไม่รับคำสั่งซื้อ
- นาฬิกาเซิร์ฟเวอร์กับตู้ต้องต่างกันน้อยกว่า 30 วินาที
- หมดอายุตรวจตอนรับ คำสั่งที่เข้าคิวแล้วจะทำจนครบ (12 ช่องใช้ราว 36 วินาที)
- รหัสที่จำไว้หายเมื่อรีสตาร์ท แต่ broker ไม่ส่งคำสั่งเดิมซ้ำให้ session ใหม่

## ผลจากตู้กับรายการสั่งซื้อ

backend เก็บรหัสคำสั่งไว้ใน `transactions.dispense_command_id` ตอนบันทึกเงินเข้า แล้วจับคู่กับ `commandId` ที่ตู้ส่งกลับ (`dispenseResultService.js`)

| ตู้ส่ง | รายการสั่งซื้อ | ลูกค้าเห็น |
|---|---|---|
| `DOOR_OPEN_CUSTOMER` หรือ `IDLE` | บันทึก `door_opened_at` | "ช่อง n เปิดแล้ว" |
| `ERROR` | `NOT_DISPENSED` รหัส `MACHINE_REJECTED` และแจ้งแอดมินให้คืนเงินหรือส่งของ | "ชำระเงินแล้ว แต่ตู้ยังไม่ได้จ่ายสินค้า" |
| ไม่ส่งอะไร (เฟิร์มแวร์เก่า หรือข้อความหาย) | คง `COMMAND_SENT` | "รับสินค้าที่ช่อง n" พร้อมวิธีแจ้งเจ้าหน้าที่ |

- เมื่อตู้รายงานว่าเปิดแล้ว ผลอื่นที่มาทีหลังไม่เปลี่ยนรายการ
- ถ้า broker ไม่ยืนยันแต่ตู้รายงานว่าเปิด ให้เชื่อตู้ แจ้งเตือนเดิมของแอดมินยังอยู่ให้คนปิดเอง
- `door_opened_at` แปลว่าจ่ายไฟกลอนแล้ว ไม่ได้ยืนยันว่าลูกค้าหยิบสินค้า

## ข้อที่ยังขาด

- ตู้รีสตาร์ทขณะมีช่องค้าง: ข้อความ "Restarted before finishing slot ..." ไม่มีรหัสคำสั่ง แอดมินได้แจ้งเตือนของตู้ แต่รายการของลูกค้าไม่เปลี่ยน
- ตู้ส่งสถานะแบบ QoS 0 ถ้าข้อความหาย รายการจะคงเป็น `COMMAND_SENT`
