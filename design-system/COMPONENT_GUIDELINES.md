# แนวทาง component

รูปลักษณ์อยู่ใน class `ds-*` ของ [`components.css`](components.css) ส่วนพฤติกรรมอยู่ในแต่ละ UI

- Admin: React component ใน `Banklongcake-admin/src/components/ui/index.jsx`
- Device UI: ใช้ class `ds-*` กับ component ใน `src/components/`

## Component ของ Admin

| Component | ใช้เมื่อ | ข้อควรรู้ |
|---|---|---|
| `Button` | ทุกการกระทำ | `variant` primary, secondary, ghost, danger; `loading` ปิดปุ่มและตั้ง `aria-busy` |
| `IconButton` | พื้นที่จำกัด | ต้องมี `label` ซึ่งใช้เป็น tooltip ด้วย |
| `Input` `Textarea` `Select` `Checkbox` `SearchInput` | ฟอร์ม | ต้องมี `label` |
| `Card` | แบ่งกลุ่มเนื้อหา | `flush` เมื่อข้างในเป็นรายการหรือตาราง |
| `Badge` `StatusBadge` | สถานะสั้น ๆ | `StatusBadge` ใช้ map จาก `src/lib/status.js` |
| `Alert` | เรื่องที่ต้องรู้ในหน้า | ข้อผิดพลาดของฟอร์มอยู่ใกล้ปุ่มบันทึก |
| `Dialog` `ConfirmDialog` | งานสั้นหรือยืนยัน | ปิดไม่ได้ระหว่าง `busy`; `drawer` สำหรับแผงด้านข้าง |
| `Tabs` | มุมมองของข้อมูลเดียวกัน | รองรับลูกศร Home และ End |
| `FilterBar` | ตัวกรองเหนือรายการ | ช่องค้นหาเห็นตลอด ที่เหลือพับไว้หลังปุ่ม "ตัวกรอง" ส่ง `activeCount` เสมอ |
| `Pagination` `PageHeader` `Facts` `ProductImage` | โครงหน้า | |
| `Skeleton` `EmptyState` `ErrorState` | โหลด ว่าง ผิดพลาด | `ErrorState` รับ `onRetry` |

ตารางใช้ class `ds-table` ส่วน toast เรียกผ่าน `useNotif().addNotification`

## กฎการใช้

- หนึ่งพื้นที่มีปุ่ม `primary` ได้ปุ่มเดียว
- `danger` ใช้กับการลบหรือปิดใช้งาน และต้องยืนยันก่อน
- กล่องยืนยันระบุชื่อสิ่งที่จะเปลี่ยนและผลที่ตามมา ปุ่มยืนยันใช้คำกริยาเดียวกับปุ่มที่เปิดกล่อง
- `ConfirmDialog` กันการกดซ้ำให้แล้ว โดย `onConfirm` ต้องคืน promise
- เปลี่ยนสถานะบนหน้าจอจากคำตอบของ API เท่านั้น ถ้าล้มเหลวให้คงค่าเดิมและแสดงสาเหตุในกล่อง

## ช่องสินค้า

| ส่วน | Admin | Device UI |
|---|---|---|
| แผงหรือรายการช่อง | `components/slots/SlotGrid.jsx` | `components/Catalog.tsx` |
| ตัดสินสถานะ | `slotState()` ใน `lib/status.js` | `getSlotState()` ใน `lib/slotState.ts` |
| ป้ายสถานะ | `StatusBadge` กับ map `SLOT` | `SlotStateBadge` |
| เปลี่ยนสถานะ | `SlotStatusDialog.jsx` | ไม่มี ลูกค้าเห็นอย่างเดียว |
