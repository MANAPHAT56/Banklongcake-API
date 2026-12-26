-- เพิ่มประเภท audit log สำหรับการเปลี่ยนสิทธิ์ผู้ใช้: เพิ่มค่า ENUM ต่อท้ายอย่างเดียว ไม่แก้หรือลบข้อมูลเดิม
-- ต้องรันก่อน deploy โค้ดใหม่ ไม่เช่นนั้น PATCH /api/admin/users/:id/role จะบันทึก log ไม่ได้และไม่เปลี่ยนสิทธิ์
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน): MODIFY กลับโดยตัด 'USER_ROLE_UPDATED' ออก
--   ต้องส่งออกและลบแถวที่ใช้ค่านี้ก่อน ประวัติการเปลี่ยนสิทธิ์จะหายไป
ALTER TABLE `admin_logs`
  MODIFY `action` ENUM(
    'MACHINE_STATUS_UPDATED',
    'MACHINE_REGISTER_REQUESTED',
    'MACHINE_REGISTER_APPROVED',
    'MACHINE_REGISTER_REJECTED',
    'SLOT_OPENED',
    'SLOT_UPDATED',
    'NOTIFICATION_FORCE_RESOLVED',
    'NOTIFICATION_ITEM_ACKNOWLEDGED',
    'NOTIFICATION_ITEMS_ACKNOWLEDGED',
    'NOTIFICATION_ITEM_COMPLETED',
    'NOTIFICATION_ITEMS_COMPLETED',
    'PRODUCT_CREATED',
    'PRODUCT_UPDATED',
    'PRODUCT_DELETED',
    'PRODUCT_RESTORED',
    'USER_ROLE_UPDATED'
  ) NOT NULL;
