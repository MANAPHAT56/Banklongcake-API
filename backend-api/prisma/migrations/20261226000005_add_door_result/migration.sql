-- ผูกคำสั่งเปิดช่องกับรายการ เพื่อบันทึกผลที่ตู้ส่งกลับ: เพิ่มคอลัมน์อย่างเดียว ไม่แก้หรือลบข้อมูลเดิม
-- door_opened_at เป็น NULL = ตู้ยังไม่รายงาน หรือตู้ใช้เฟิร์มแวร์ก่อน 2.0.0 ซึ่งไม่ส่งรหัสคำสั่งกลับ
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน; ผลจากตู้ที่บันทึกไว้จะหายไป):
--   DROP INDEX `transactions_dispense_command_id_key` ON `transactions`;
--   ALTER TABLE `transactions` DROP COLUMN `dispense_command_id`, DROP COLUMN `door_opened_at`;
ALTER TABLE `transactions`
  ADD COLUMN `dispense_command_id` CHAR(36) NULL,
  ADD COLUMN `door_opened_at` DATETIME(3) NULL;

CREATE UNIQUE INDEX `transactions_dispense_command_id_key` ON `transactions`(`dispense_command_id`);
