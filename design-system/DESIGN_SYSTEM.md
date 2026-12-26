# Design system บ้านกล่องเค้ก

ใช้ร่วมกันระหว่าง Admin (`Banklongcake-admin`) และ Device UI (`Banklongcake-cDevice-UI`) โฟลเดอร์นี้คือต้นฉบับเพียงแห่งเดียว

## แนวทาง

ระบบจัดการตู้ที่ดูสะอาด น่าเชื่อถือ และอ่านเร็ว

- สีหลักคือสีพลัม `#8c2f63` ใช้กับการกระทำหลักและตำแหน่งปัจจุบันเท่านั้น พื้นที่อื่นเป็นสีกลาง
- จุดเด่นมีที่เดียว คือแผงช่องสินค้า 12 ช่องที่วางเหมือนหน้าตู้จริง
- ฟอนต์เดียวทั้งระบบคือ Anuphan ซึ่งรองรับไทยและอังกฤษ
- ใช้ไอคอนจาก `lucide-react` ไม่ใช้ emoji แทนไอคอน
- ทุกสถานะมีทั้งไอคอนและข้อความ ไม่สื่อด้วยสีอย่างเดียว

## ไฟล์

| ไฟล์ | หน้าที่ |
|---|---|
| `tokens.css` | ค่าสี ตัวอักษร ขนาด เงา และ motion |
| `components.css` | class `ds-*` ของ component กลาง |
| `sync.mjs` | คัดลอกไปทั้งสอง UI และตรวจความถูกต้อง |
| [DESIGN_TOKENS.md](DESIGN_TOKENS.md) | รายการ token และวิธีเลือกใช้ |
| [COMPONENT_GUIDELINES.md](COMPONENT_GUIDELINES.md) | วิธีใช้ component |
| [UI_GUIDELINES.md](UI_GUIDELINES.md) | layout ข้อความ และการแสดงสถานะ |
| [ACCESSIBILITY.md](ACCESSIBILITY.md) | ข้อกำหนดการเข้าถึง |
| [DESIGN_CHANGELOG.md](DESIGN_CHANGELOG.md) | ประวัติการเปลี่ยนแปลง |

## วิธีแก้ไข

ทั้งสอง UI เป็นคนละ git repo จึงใช้การคัดลอกแทน package กลาง

1. แก้ `tokens.css` หรือ `components.css` ในโฟลเดอร์นี้ ห้ามแก้สำเนาใน `src/styles/design-system/`
2. รัน `node design-system/sync.mjs` จาก root
3. รัน `node design-system/sync.mjs --check` ต้องจบด้วย exit code 0
4. เพิ่มรายการใน `DESIGN_CHANGELOG.md` แล้ว commit ทุก repo ที่ไฟล์เปลี่ยน

`--check` ตรวจว่าสำเนาตรงกับต้นฉบับ และคู่สีที่กำหนดไว้ผ่าน contrast ตาม WCAG 2.2 AA คำสั่งนี้ต้องมีทั้งสอง UI อยู่ใต้ root และยังไม่ได้ผูกกับ CI
