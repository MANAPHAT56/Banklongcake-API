-- เก็บผลการจ่ายสินค้าหลังชำระเงิน: เพิ่มคอลัมน์อย่างเดียว ไม่แก้หรือลบข้อมูลเดิม
-- NULL = รายการเก่า รายการที่ยังไม่ชำระ หรือกำลังส่งคำสั่งเปิดช่อง
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน; ผลการจ่ายสินค้าที่บันทึกไว้จะหายไป):
--   DROP INDEX `transactions_dispense_status_idx` ON `transactions`;
--   ALTER TABLE `transactions` DROP COLUMN `dispense_status`, DROP COLUMN `dispense_code`;
ALTER TABLE `transactions`
  ADD COLUMN `dispense_status` ENUM('COMMAND_SENT', 'NOT_DISPENSED') NULL,
  ADD COLUMN `dispense_code` VARCHAR(50) NULL;

CREATE INDEX `transactions_dispense_status_idx` ON `transactions`(`dispense_status`);
