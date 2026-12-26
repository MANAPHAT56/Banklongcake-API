# Implementation Plan: Vending System Redesign + Slot Status

ขอบเขต: `Banklongcake-cDevice-UI` (Device UI), `Banklongcake-admin` (Admin), `backend-api` (Backend)

## 1. สิ่งที่พบจากการสำรวจ

| ส่วน | สถานะเดิม |
| --- | --- |
| Backend | Node ESM, Express 5, Prisma 6 + MySQL, Redis, MQTT, Stripe PromptPay, SSE (`/api/admin/stream`), WebSocket (`/api/payments/ws`) |
| Admin | React 19 + Vite 6 + Tailwind v4, 11 routes, ไม่มี dashboard, แต่ละหน้ามี modal/pagination/สีของตัวเอง, ใช้ `alert()` และ emoji |
| Device UI | หน้าเว็บมือถือที่ลูกค้าเปิดจาก QR บนตู้ (React 19 + TanStack Router) ไม่ใช่จอบนตัวตู้ |
| `Slot` | มีแค่สินค้าและ stock **ไม่มีสถานะเปิด/ปิดช่อง** |
| Test | ไม่มี test runner ในทั้งสาม repo |

Baseline ก่อนแก้: Admin build ผ่าน, Device build ผ่าน, Device `tsc` ไม่ผ่าน 12 จุด (มีอยู่เดิม), Device `eslint` รันไม่ได้เพราะไม่มี config (มีอยู่เดิม)

## 2. การออกแบบ slot status

- Prisma: `enum SlotStatus { AVAILABLE UNAVAILABLE }` และ `Slot.status` (default `AVAILABLE`), `statusReason`, `statusUpdatedAt`; เพิ่มอย่างเดียว ไม่แตะข้อมูลเดิม
- API: `PATCH /api/admin/machines/:uuid/slots/:slotNumber/status` body `{ status, reason?, expected_status_updated_at? }`
- ล็อกแถวด้วย `SELECT ... FOR UPDATE` และเขียน audit log ใน transaction เดียวกับการเปลี่ยนสถานะ
- ส่งสถานะเดิมซ้ำ = สำเร็จ (`changed: false`) ไม่มี log ซ้ำ; ข้อมูลเก่าที่ขัดกัน = `409 SLOT_STATUS_CONFLICT`
- เปิดใช้งานอีกครั้งไม่ได้ถ้าเครื่องรายงาน `ERROR` (`409 MACHINE_ERROR_STATE`)
- กันการซื้อที่ checkout, เปลี่ยนช่อง, ชำระเงิน และสร้าง mobile session (`409 SLOT_UNAVAILABLE`)
- กันการจ่ายสินค้าที่ webhook: เงินเข้าแล้วแต่ช่องปิด จะบันทึกว่าชำระแล้ว ไม่ตัด stock ไม่สั่งเปิดประตู และสร้างแจ้งเตือนให้แอดมินคืนเงิน
- แจ้ง client ด้วย SSE/WebSocket ที่มีอยู่ ไม่สร้างระบบ realtime ใหม่

## 3. ไฟล์/โมดูลที่กระทบ

| Phase | ไฟล์หลัก |
| --- | --- |
| 2 Design system | `design-system/` (source of truth + sync script), `src/styles/tokens.css` ของทั้งสอง UI |
| 3 DB & Backend | `prisma/schema.prisma`, migration ใหม่, `slotStatusService.js`, `dashboardService.js`, `checkoutService.js`, `mobileController.js`, `webhookService.js`, `notificationService.js`, `slotService.js`, `adminService.js`, `errorHandler.js` |
| 4 Admin | `index.css`, `components/ui/*`, `AppLayout`, `DashboardPage`, `SlotManager`, ทุกหน้าที่มีอยู่ |
| 5 Device UI | `styles.css`, `mobile-entry.$secret.tsx`, components, `useMachineSlots`, `usePaymentWebSocket`, `lib/api.ts` |
| 6 Tests | `backend-api/tests/` ด้วย `node:test` (ไม่เพิ่ม dependency), E2E ผ่านเบราว์เซอร์ |

## 4. ความเสี่ยงและการป้องกัน

- `backend-api/.env` ชี้ไป MQTT broker และ Stripe จริง จึง **ไม่ใช้ไฟล์นี้ตอนทดสอบ**; ทดสอบกับ MySQL/Redis ชั่วคราวบน 127.0.0.1, ปิด MQTT และใช้ Stripe จำลอง
- Migration เพิ่มคอลัมน์ที่มี default; rollback คือ deploy โค้ดเดิมก่อน แล้วค่อย drop คอลัมน์ (ดู `migration.sql`)
- ไม่ทดสอบ hardware จริง, Stripe จริง หรือฐานข้อมูล production

## 5. ลำดับงาน

1. Discovery และแผน → 2. Design system → 3. DB/Backend → 4. Admin → 5. Device UI → 6. Integration/regression → 7. รันระบบและส่งมอบ (`IMPLEMENTATION_REPORT.md`)
