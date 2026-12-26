# รายงานการพัฒนา: redesign และสถานะช่องสินค้า

วันที่ 26 ธันวาคม 2569 งานทั้งหมดอยู่ใน working tree ยังไม่ได้ commit

> **อัปเดต: ระบบสั่งซื้อผ่าน QR** หลังรายงานนี้ `backend-api` ถูกปรับให้ลูกค้าสั่งซื้อผ่าน QR บนตู้อย่างเดียว อ่าน [QR_ORDERING_REPORT.md](QR_ORDERING_REPORT.md) เนื้อหาด้านล่างที่พูดถึง kiosk, การลงทะเบียนตู้ และ `mobile-entry` เป็นของเวอร์ชันก่อนหน้า ซึ่งเก็บไว้ที่ `backend-api-oldversion`

## 1. Executive Summary

- แอดมินเปิดและปิดใช้งานช่องสินค้าได้จากหน้าจอ สถานะบันทึกในฐานข้อมูลและมีผลกับลูกค้าทันที
- Backend ปฏิเสธการซื้อจากช่องที่ปิดทุกเส้นทาง และไม่สั่งจ่ายสินค้าจากช่องนั้น แม้เงินเข้าแล้ว
- Admin และ Device UI ใช้ design system ชุดเดียวกัน และปรับหน้าจอที่ใช้งานอยู่ครบทุกหน้า
- ชุดทดสอบ backend ผ่าน 31/31 และ build ผ่านทั้งสอง UI
- **ยังไม่ได้ทดสอบกับตู้จริง Stripe จริง MQTT broker หรือฐานข้อมูล production**
- ช่องโหว่ที่ให้คนนอกสมัครเป็น ADMIN แก้ในโค้ดแล้ว ต้อง deploy และตรวจบัญชี ADMIN ในฐานจริง (ข้อ 15)

## 2. Existing Architecture

| ส่วน | เทคโนโลยี | Git |
|---|---|---|
| `backend-api` | Express 5, Prisma 6 กับ MySQL, Redis, MQTT, Stripe PromptPay | repo root |
| `Banklongcake-admin` | React 19, Vite 6, Tailwind v4 | repo แยก |
| `Banklongcake-cDevice-UI` | React 19 TypeScript, Vite 7, TanStack Router | repo แยก |

Device UI คือเว็บที่ลูกค้าเปิดจาก QR บนตู้ ไม่ใช่หน้าจอบนตัวตู้ (`Banklongcake-Kiosk-UI`) Admin รับข้อมูลสดผ่าน SSE และ Device UI ผ่าน WebSocket งานนี้ใช้กลไกเดิมทั้งหมด

## 3. Design System Changes

ต้นฉบับอยู่ที่ `design-system/` ประกอบด้วย `tokens.css`, `components.css`, เอกสาร 6 ฉบับ และ `sync.mjs` ซึ่งคัดลอกไปทั้งสอง UI และตรวจความตรงกันกับ contrast เริ่มอ่านที่ [DESIGN_SYSTEM.md](design-system/DESIGN_SYSTEM.md)

## 4. Device UI Changes

- แสดงช่องที่ปิดเป็น "ปิดชั่วคราว" และกดเลือกไม่ได้ โดยไม่เปิดเผยเหตุผลภายใน
- ถ้าช่องถูกปิดระหว่างชำระเงิน ลูกค้าถูกพากลับไปเลือกช่องอื่นพร้อมคำอธิบาย
- แยก "ชำระเงินแล้ว แต่ตู้ยังไม่ได้จ่ายสินค้า" ออกจากกรณีสำเร็จ พร้อมเลขที่รายการ เดิมหน้าจอบอกว่าตู้กำลังเปิดเสมอ
- รองรับโหลดไม่สำเร็จ หมดเวลารอ 15 วินาที เครือข่ายขาด ตู้ไม่พร้อม และไม่มีสินค้า
- WebSocket เชื่อมต่อใหม่เองเมื่อหลุด

## 5. Admin Changes

- Layout ใหม่พร้อมเมนูบนมือถือ และหน้าภาพรวมจากข้อมูลจริง
- รายการตู้มีการค้นหา ตัวกรอง และแบ่งหน้า
- หน้าจัดการช่องวาง 12 ช่องตามตู้จริง มีรายละเอียดและกล่องยืนยันที่ระบุชื่อช่องและตู้
- ปรับหน้าสินค้า การชำระเงิน การแจ้งเตือน การลงทะเบียนตู้ เติมสินค้า และประวัติการทำงาน
- แก้ข้อผิดพลาดเดิม: ใส่รหัสผ่านผิดแล้วขึ้นว่า session หมดอายุ และการดาวน์โหลดรายงานที่ส่ง `Bearer undefined`

## 6. Backend API Changes

| Method | Path | หมายเหตุ |
|---|---|---|
| PATCH | `/api/admin/machines/:uuid/slots/:slotNumber/status` | ใหม่: เปิด/ปิดช่อง |
| GET | `/api/admin/dashboard` | ใหม่: ข้อมูลภาพรวม |

ตัวอย่าง body ของการเปลี่ยนสถานะ:

```json
{ "status": "UNAVAILABLE", "reason": "มอเตอร์ติด", "expected_status_updated_at": null }
```

- `reason` และ `expected_status_updated_at` ไม่บังคับ
- รหัสข้อผิดพลาดใหม่ (409): `SLOT_STATUS_CONFLICT`, `MACHINE_ERROR_STATE`, `SLOT_UNAVAILABLE`
- ข้อมูลช่องที่ส่งให้ลูกค้ามี `status` เพิ่ม แต่ไม่มีเหตุผลที่ปิด
- เหตุการณ์ใหม่: SSE `slot_status_update` และ WebSocket `SLOT_STATUS_UPDATED`
- ข้อความดิบของ Prisma ไม่ถูกส่งถึง client แล้ว

## 7. Database Schema/Migration Changes

Migration `20261226000001_add_slot_status` เพิ่ม `status` (ค่าเริ่มต้น `AVAILABLE`), `status_reason`, `status_updated_at` และ index ในตาราง `slots` ไม่แก้หรือลบข้อมูลเดิม ทดสอบ apply, rollback และ apply ซ้ำบนฐานทดสอบที่มีข้อมูลแล้ว **ยังไม่ได้รันกับฐานข้อมูลจริง**

## 8. Slot Unavailable Business Flow

1. แอดมินกด "เปลี่ยนเป็นใช้งานไม่ได้" และยืนยัน
2. Backend ตรวจสิทธิ์ ล็อกแถว บันทึกสถานะและ audit log ใน transaction เดียว
3. แจ้ง Admin และลูกค้าที่เปิดหน้าตู้นั้นอยู่
4. ยกเลิก QR ที่ยังไม่จ่ายของช่องนั้น รายการยังเปิดอยู่ให้เลือกช่องอื่น
5. คำสั่งซื้อใหม่จากช่องนี้ได้ 409 `SLOT_UNAVAILABLE`
6. ถ้าเงินเข้าพอดีกับที่ปิดช่อง ระบบบันทึกว่าชำระแล้ว ไม่ตัดสต็อก ไม่เปิดประตู และแจ้งแอดมิน **การคืนเงินต้องทำเอง**
7. การเปิดกลับต้องยืนยัน และทำไม่ได้ขณะตู้รายงานว่าขัดข้อง

การปลดล็อกประตูด้วยมือยังทำได้กับช่องที่ปิด เพื่อซ่อมหรือเติมสินค้า ถ้าตู้ไม่ออนไลน์ หน้าจอบอกว่าบันทึกแล้วแต่ยังยืนยันไม่ได้ว่าตู้แสดงผลตาม

## 9. Security & Authorization

- API ใหม่ต้องเข้าสู่ระบบ (401) และเป็น ADMIN (403)
- ตรวจว่าช่องเป็นของตู้ที่ระบุ และตรวจค่าที่รับเข้ามา
- Audit log เก็บผู้ทำ ตู้ ช่อง ค่าเดิม ค่าใหม่ และเหตุผล
- ไม่ได้แก้ `.env` และการทดสอบไม่ใช้ค่าจากไฟล์นั้น

## 10. Tests Executed

- **อัตโนมัติ:** `slot-status.test.js` ครอบคลุม SLOT-001 ถึง SLOT-012 และ `regression.test.js` ครอบคลุม login, logout, dashboard, ตู้, checkout และการเปิดประตู
- **ผ่านเบราว์เซอร์:** รันสามบริการพร้อมกันกับ MySQL และ Redis แยก และ Stripe จำลอง ตรวจด้วยมือ ยังไม่มีชุดทดสอบ frontend อัตโนมัติ
- **อื่น ๆ:** build, type check, `prisma validate` และตรวจ design system

## 11. Test Results

### ผ่าน

| รายการ | ผล |
|---|---|
| ชุดทดสอบ backend | 31 ผ่าน, 0 ไม่ผ่าน, 0 ข้าม |
| Build Admin และ Device UI | ผ่าน |
| Design system | ไฟล์ตรงกัน, contrast 50 คู่ |
| ปิด/เปิดช่อง และสถานะหลังรีเฟรช | ผ่าน |
| กดยืนยันซ้ำ | ส่งคำขอครั้งเดียว |
| API ล้มเหลว | สถานะเดิมยังอยู่และแสดงข้อผิดพลาด |
| ปิดช่องขณะลูกค้าแสดง QR | หน้าลูกค้าเปลี่ยนตาม |
| ลูกค้าเรียก API ตรงเพื่อซื้อช่องที่ปิด | 409 |
| ชำระสำเร็จแต่ส่งคำสั่งเปิดช่องไม่ได้ | แสดงว่ายังไม่ได้จ่ายสินค้า |
| ตู้ออฟไลน์และตู้ซ่อมบำรุง | แสดงตามจริง |
| เข้า/ออกระบบ, สินค้า, ตู้, แจ้งเตือน, รหัสลงทะเบียน | ผ่าน |

การทดสอบผ่านเบราว์เซอร์พบและแก้บั๊กของงานนี้ 4 จุด: ส่งคำขอซ้ำ โฟกัสหลุด แตะช่องที่ปิดแล้วถูกเด้งกลับ และหน้าลูกค้าบอกให้รับสินค้าทั้งที่ไม่ได้จ่าย

### ไม่ผ่าน (มีอยู่ก่อนงานนี้)

- `tsc --noEmit` ของ Device UI มี 12 ข้อผิดพลาดใน `client.ts`, `products.ts`, `server.ts` และ `start.ts` จำนวนเท่าเดิม
- `eslint` ของ Device UI รันไม่ได้เพราะไม่มีไฟล์ config

### ทดสอบไม่ได้หรือยังไม่ได้ทดสอบ

- ตู้จริง, MQTT broker และการเปิดประตูสำเร็จจากหน้าจอ (การจ่ายสินค้าจากช่องปกติทดสอบเฉพาะในชุดทดสอบ)
- Stripe จริง, webhook จากภายนอก และรายงานเงินโอน
- อัปโหลดรูปไป S3, Google login และอีเมล
- การอนุมัติหรือปฏิเสธคำขอลงทะเบียนตู้ผ่านหน้าจอ
- การเติมสินค้าผ่านหน้าจอ (ทั้งช่องเดียว หลายช่อง และทั้งตู้)
- การหมดเวลารอ 15 วินาทีของ Device UI
- Rate limit เพราะ Redis ในเครื่องเป็นเวอร์ชัน 5 แต่โค้ดเดิมต้องใช้เวอร์ชัน 7
- Screen reader

## 12. Services Run Status

| บริการ | Port ที่ทดสอบ | ผล | ตอนนี้ |
|---|---|---|---|
| Backend (โหมดทดสอบ) | 3000 | health ตอบ `ok` | ปิดแล้ว |
| Admin | 5174 | ใช้งานได้ | ปิดแล้ว |
| Device UI | 5173 | ใช้งานได้ | ปิดแล้ว |

ไม่ได้รัน backend ด้วย `.env` จริง เพราะไฟล์นั้นชี้ไปยังบริการภายนอกจริง

## 13. Commands Used

รันจากโฟลเดอร์ของแต่ละส่วน ใน PowerShell

```powershell
# backend-api: ใช้ .env จริง จึงเชื่อมต่อบริการภายนอกจริง
npm run db:migrate
npm run dev

# Banklongcake-admin
npm run dev

# Banklongcake-cDevice-UI
$env:VITE_PROXY_API_TARGET = "http://localhost:3000"; npm run dev
```

ชุดทดสอบ (ลบข้อมูลในฐานที่ระบุ จึงรับเฉพาะฐานในเครื่องที่ชื่อลงท้าย `_test`):

```powershell
$env:TEST_DATABASE_URL = "mysql://root@127.0.0.1:3306/vending_test"
$env:TEST_REDIS_URL = "redis://127.0.0.1:6379"
npm test
npm run e2e:server
```

ชุดทดสอบล้าง Redis database ที่ระบุด้วย ห้ามชี้ไปที่ Redis ที่มีข้อมูลใช้งาน ฐานทดสอบใหม่ให้สร้างตารางด้วย `prisma db push` (ดูข้อ 15) `e2e:server` เปิด backend พร้อมข้อมูลตัวอย่าง และ `node tests/helpers/e2e-session.js <machine_uuid> <slot>` สร้างลิงก์ฝั่งลูกค้า

## 14. Files Changed

- **Backend:** ใหม่ `slotStatusService.js`, `dashboardService.js`, migration และ `tests/`; แก้ 13 ไฟล์ หลัก ๆ คือ `checkoutService.js`, `webhookService.js`, `machineController.js` และ `schema.prisma`
- **Admin:** แก้หรือลบ 27 ไฟล์; ใหม่ `components/ui/`, `components/slots/`, `AppLayout.jsx`, `DashboardPage.jsx`, `useMachineSlots.js`, `lib/`; ลบ `Navbar.jsx`, `AdminDashboard.jsx`, `MachineDashBoard.jsx` ซึ่งถูกแทนที่แล้ว
- **Device UI:** แก้ 16 ไฟล์; ใหม่ `SlotStateBadge.tsx`, `slotState.ts`, `api/errors.ts`
- **Root:** `design-system/`, `IMPLEMENTATION_PLAN.md`, `IMPLEMENTATION_REPORT.md`

## 15. Known Issues/Limitations

1. **แก้ในโค้ดแล้ว:** `POST /api/auth/register` เคยรับ `role` จากผู้เรียก ตอนนี้สร้างได้เฉพาะ `USER` ระบบจริงยังมีช่องโหว่จนกว่าจะ deploy และควรตรวจว่ามีบัญชี ADMIN แปลกปลอมหรือไม่
2. `Banklongcake-Kiosk-UI` อยู่นอกขอบเขต ยังแสดงช่องที่ปิดว่าซื้อได้ แต่ backend ปฏิเสธ
3. ไม่มีการคืนเงินอัตโนมัติเมื่อจ่ายเงินแล้วไม่ได้สินค้า
4. **แก้แล้ว:** `prisma migrate deploy` เคยล้มเหลวบนฐานว่าง เพราะบางตารางและคอลัมน์เคยเพิ่มด้วย `db push` ตอนนี้มี migration ครบ (`20260622110000_add_admin_logs`, `20261226000004_sync_schema_for_new_databases`)
5. ข้อความ validation บางส่วนใน Admin ยังเป็นภาษาอังกฤษ
6. Repo ของ Admin และ Device UI เก็บ `node_modules` ใน git การแก้ dependency จึงทำให้ diff ใหญ่ ผมจึงคง `framer-motion` ใน Admin ไว้แม้ไม่ได้ใช้แล้ว
7. Component เก่าที่ไม่ได้ใช้ใน Device UI และโค้ดแปลงวิดีโอใน `NotifContext.jsx` ของ Admin ยังไม่ได้ลบ

## 16. Rollback Notes

1. Deploy โค้ดเวอร์ชันเดิมของทั้งสามส่วนก่อน โค้ดเดิมทำงานกับคอลัมน์ใหม่ได้ จึงไม่จำเป็นต้องย้อนฐานข้อมูล
2. **หลังย้อนโค้ด ช่องที่ปิดไว้จะกลับมาขายได้ทันที** ถ้าช่องยังเสีย ให้ตั้งสต็อกเป็น 0 ก่อน
3. ถ้าต้องการลบคอลัมน์ ให้สำรองฐานข้อมูลก่อน แล้วใช้ SQL ในหมายเหตุของไฟล์ migration สถานะและเหตุผลที่บันทึกไว้จะหายไป
