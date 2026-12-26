-- เก็บว่าใครกดอ่านการแจ้งเตือนเป็นคนแรก: เพิ่มคอลัมน์อย่างเดียว ไม่แก้หรือลบข้อมูลเดิม
-- รายการที่อ่านก่อน migration นี้ read_by_id เป็น NULL (รายการสินค้าหมดเก็บผู้รับทราบไว้ที่ notification_items อยู่แล้ว)
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน; ชื่อผู้อ่านที่บันทึกไว้จะหายไป):
--   ALTER TABLE `notifications` DROP FOREIGN KEY `notifications_read_by_id_fkey`;
--   ALTER TABLE `notifications` DROP COLUMN `read_by_id`, DROP COLUMN `read_at`;
ALTER TABLE `notifications`
  ADD COLUMN `read_at` DATETIME(3) NULL,
  ADD COLUMN `read_by_id` INTEGER NULL;

CREATE INDEX `notifications_read_by_id_idx` ON `notifications`(`read_by_id`);

ALTER TABLE `notifications`
  ADD CONSTRAINT `notifications_read_by_id_fkey`
  FOREIGN KEY (`read_by_id`) REFERENCES `users`(`id`)
  ON DELETE SET NULL ON UPDATE CASCADE;
