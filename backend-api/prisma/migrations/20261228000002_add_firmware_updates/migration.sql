-- อัปเดตเฟิร์มแวร์ของตู้จากหน้าแอดมิน: เพิ่มตารางใหม่ และเพิ่มค่า ENUM ของ audit log ต่อท้าย ไม่แก้หรือลบข้อมูลเดิม
-- content ถูกล้างเมื่ออัปเดตจบ เพราะไฟล์มีรหัส WiFi และ MQTT ของตู้
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน; ประวัติการอัปเดตจะหายไป):
--   DROP TABLE `firmware_updates`;
--   แล้ว MODIFY `admin_logs`.`action` กลับโดยตัด 'FIRMWARE_UPDATE_STARTED' ออก หลังลบแถวที่ใช้ค่านี้
CREATE TABLE `firmware_updates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `machine_id` INTEGER NOT NULL,
  `command_id` CHAR(36) NOT NULL,
  `version` VARCHAR(32) NOT NULL,
  `file_size` INTEGER NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `content` LONGBLOB NULL,
  `status` ENUM('SENT', 'DOWNLOADING', 'RESTARTING', 'SUCCEEDED', 'FAILED') NOT NULL DEFAULT 'SENT',
  `error_message` VARCHAR(255) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finished_at` DATETIME(3) NULL,

  UNIQUE INDEX `firmware_updates_command_id_key`(`command_id`),
  INDEX `firmware_updates_machine_id_created_at_idx`(`machine_id`, `created_at`),
  INDEX `firmware_updates_status_created_at_idx`(`status`, `created_at`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `firmware_updates`
  ADD CONSTRAINT `firmware_updates_machine_id_fkey`
  FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;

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
    'USER_ROLE_UPDATED',
    'FIRMWARE_UPDATE_STARTED'
  ) NOT NULL;
