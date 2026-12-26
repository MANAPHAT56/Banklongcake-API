# แนวทางโค้ด

ต้นฉบับไม่มี `.clang-format`, `.editorconfig`, `platformio.ini` หรือ `CMakeLists.txt` จึงยึดตามโค้ดเดิม

| เรื่อง | แบบเดิมที่ใช้ต่อ |
|---|---|
| ฟังก์ชัน ตัวแปร | `camelCase` (ยกเว้นชื่อเดิม เช่น `cmd_topic`, `mqtt_server`) |
| ค่าคงที่ | `UPPER_SNAKE_CASE` ด้วย `const` (ยกเว้น `heartbeatInterval` ของเดิม) |
| struct, enum | `PascalCase` สมาชิก enum เป็น `UPPER_SNAKE_CASE` |
| รูปแบบ | เว้น 2 ช่อง ปีกกาบรรทัดเดียวกัน CRLF แบ่งส่วนด้วยเส้น `// ---` |
| คอมเมนต์ | ภาษาไทย |
| Log | `Serial` นำหน้าด้วย `[MQTT]`, `[CMD]`, `[QUEUE]`, `[OTA]` |
| ข้อผิดพลาด | ส่ง `operationalState: "ERROR"` พร้อม `errorMessage` ภาษาอังกฤษ |
| โครงสร้าง | ไฟล์ `.ino` เดียว ความลับแยกใน `secrets.h` |
| เวอร์ชัน | `FIRMWARE_VERSION` จุดเดียว |

## ที่ต่างจากเดิมและเหตุผล

- โฟลเดอร์ `esp32-code/` เป็น `arduimo-test2/` และ `secrets.h` อยู่ในโฟลเดอร์เดียวกัน เพราะ Arduino บังคับให้ชื่อโฟลเดอร์ตรงกับไฟล์ `.ino`
- `reconnect()` และ `setup_wifi()` แทนด้วย `maintainMqtt()` และ `maintainWifi()` เพราะไม่วนรอแล้ว
- `FIRMWARE_VERSION` จาก `dev-locker-1.7.0` เป็น `2.0.0` ตามที่กำหนด
- log เพิ่ม `[SYS]` และ `[CONFIG]`
- `PUBLISH_RESOURCE_METRICS` เป็นมาโคร เพื่อให้ชุดทดสอบ build ได้ทั้งสองแบบ
