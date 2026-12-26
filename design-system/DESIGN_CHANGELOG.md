# ประวัติการเปลี่ยนแปลง

รายการใหม่อยู่บนสุด ระบุสิ่งที่เปลี่ยน เหตุผล และสิ่งที่หน้าเดิมต้องแก้ตาม

## 1.0.0 (26 ธันวาคม 2569)

เวอร์ชันแรกที่ Admin และ Device UI ใช้ร่วมกัน

- เพิ่ม `tokens.css`, `components.css` และ `sync.mjs`
- เปลี่ยนฟอนต์ทั้งสอง UI เป็น Anuphan (Device UI เดิมใช้ Fredoka และ Quicksand)
- ใช้สีพลัม `#8c2f63` เป็นสีหลัก
- เพิ่มสีสถานะช่อง 6 แบบ
- ใช้ไอคอน lucide แทน emoji ในหน้าที่ใช้งานอยู่
- ล็อกการเลื่อนหน้าขณะเปิด dialog
- ซ่อน scrollbar ของแถบแท็บบนจอแคบ

### สิ่งที่เลิกใช้

- Admin: class `cb-*` ทั้งหมด
- Device UI: `bubble-btn`, `bubble-btn-soft`, `sticker-chip`, `mobile-shell` และตัวแปรสี oklch เดิม

Component เก่าใน Device UI ที่ไม่มีหน้าใดเรียกใช้ (`CakeCard`, `SiteFooter`, `SiteHeader`, `SuccessModal`, `RateLimitModalWeb`, `CountdownBar`) ยังอ้าง style เดิม ถ้าจะนำกลับมาใช้ต้องปรับก่อน
