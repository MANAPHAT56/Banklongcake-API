# เฟิร์มแวร์ตู้ V2.0.0

ESP32 รับคำสั่งปลดล็อกจาก backend ผ่าน MQTT แล้วจ่ายไฟกลอนทีละช่อง ลูกค้าสั่งซื้อและจ่ายเงินบนมือถือผ่าน QR เฟิร์มแวร์นี้ไม่รับคำสั่งซื้อ ไม่ตัดสินเรื่องการจ่ายเงิน และไม่ใช้เซนเซอร์ประตู

**สถานะ:** build ผ่านและทดสอบแบบจำลองแล้ว ยังไม่เคยแฟลชลงบอร์ดจริง ดู [TEST_REPORT.md](TEST_REPORT.md)

## ฮาร์ดแวร์และเครื่องมือ

| รายการ | ที่ใช้ build |
|---|---|
| บอร์ด | ESP32 Dev Module (`esp32:esp32:esp32`) |
| Arduino core | esp32 4.0.0 (2.0.0 ใช้ 3.3.11) |
| PubSubClient | 2.8 |
| ArduinoJson | 7.4.3 |
| กลอน | 12 ช่อง GPIO 16, 17, 18, 19, 23, 25, 26, 27, 32, 33, 4, 5 (ช่อง 1 ถึง 12) จ่ายไฟเมื่อ HIGH |

ไลบรารี PCF8574 และสาย I2C (GPIO 21, 22) ไม่ใช้แล้ว ชนิดบอร์ดจริงไม่มีระบุในโค้ดเดิม ให้ตรวจก่อนแฟลช

## ตั้งค่า

1. คัดลอก `arduimo-test2/secrets.h.example` เป็น `arduimo-test2/secrets.h` แล้วใส่ค่า WiFi, MQTT, `OTA_PASSWORD` และ `OTA_PUBLIC_KEY` (ดู [OTA.md](OTA.md))
2. ตั้ง `MACHINE_ID` ใน `arduimo-test2.ino` ให้ตรงกับ `machines.id` ในฐานข้อมูล **แต่ละตู้ต้อง build แยกกัน** ถ้าใช้ไฟล์เดียวกันหลายตู้ ทุกตู้จะใช้รหัสเดียวกันและแย่งการเชื่อมต่อกัน

3. ลำดับอัปเดต: deploy backend ก่อนหรือหลังก็ได้ แต่ตู้จะตรวจคำสั่งเก่าได้เมื่ออัปเดตครบทั้งสองฝั่ง

## Build และแฟลช

เปิด `arduimo-test2/arduimo-test2.ino` ใน Arduino IDE หรือสั่งด้วย `arduino-cli`:

```powershell
arduino-cli compile -b esp32:esp32:esp32 arduimo-test2
arduino-cli upload -b esp32:esp32:esp32 -p COM3 arduimo-test2
```

ถ้าขึ้นว่าไม่พบ `PubSubClient.h` ทั้งที่ติดตั้งแล้ว ให้ย้ายโฟลเดอร์ Arduino ไปที่ path ภาษาอังกฤษ เครื่องที่ใช้ build เจอปัญหานี้เพราะโฟลเดอร์อยู่ใต้ `OneDrive\เอกสาร`

## ดู log

Serial 115200 baud คำนำหน้า: `[SYS]` ระบบและ RAM/CPU, `[CONFIG]` ค่าที่ตั้งผิด, `[MQTT]`, `[CMD]` คำสั่ง, `[QUEUE]` คิวกลอน, `[OTA]`

## ข้อจำกัดที่ต้องรู้

- ไม่มีเซนเซอร์แล้ว เฟิร์มแวร์บอกได้แค่ว่าจ่ายไฟกลอนครบ 3 วินาที **ยืนยันไม่ได้ว่าประตูเปิดหรือลูกค้าได้สินค้า** และตรวจการงัดตู้ไม่ได้
- ตู้ต้องออก NTP ได้ (UDP 123) ไม่อย่างนั้นจะไม่ออนไลน์ เพราะตรวจเวลาหมดอายุของคำสั่งไม่ได้ ดู [MQTT_CONTRACT.md](MQTT_CONTRACT.md)
- TLS ไม่ตรวจใบรับรองของ broker (`setInsecure`) เหมือนเวอร์ชันเดิม ส่วนการดาวน์โหลดเฟิร์มแวร์ตรวจใบรับรองและลายเซ็น

เอกสารอื่น: [AUDIT_REPORT.md](AUDIT_REPORT.md), [ARCHITECTURE.md](ARCHITECTURE.md), [OTA.md](OTA.md), [TELEMETRY.md](TELEMETRY.md), [CHANGELOG.md](CHANGELOG.md), [CODING_STANDARDS.md](CODING_STANDARDS.md)
