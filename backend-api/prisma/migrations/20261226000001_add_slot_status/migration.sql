-- เพิ่มสถานะเปิด/ปิดใช้งานของช่อง: เพิ่มคอลัมน์อย่างเดียว ไม่แก้หรือลบข้อมูลเดิม
-- แถวเดิมทุกแถวได้ค่า AVAILABLE จาก DEFAULT จึงขายได้เหมือนก่อน migration
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน แล้วค่อยรัน; สถานะและเหตุผลที่ปิดช่องไว้จะหายไป):
--   DROP INDEX `slots_status_idx` ON `slots`;
--   ALTER TABLE `slots` DROP COLUMN `status`, DROP COLUMN `status_reason`, DROP COLUMN `status_updated_at`;
ALTER TABLE `slots`
  ADD COLUMN `status` ENUM('AVAILABLE', 'UNAVAILABLE') NOT NULL DEFAULT 'AVAILABLE',
  ADD COLUMN `status_reason` VARCHAR(255) NULL,
  ADD COLUMN `status_updated_at` DATETIME(3) NULL;

CREATE INDEX `slots_status_idx` ON `slots`(`status`);
