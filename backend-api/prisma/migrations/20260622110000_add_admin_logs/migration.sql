-- ตาราง admin_logs เคยถูกสร้างด้วย db push จึงไม่มี migration ใดสร้าง ทำให้ migrate deploy ล้มเหลวบนฐานว่าง
-- IF NOT EXISTS: ฐานเดิมที่มีตารางนี้อยู่แล้วจะไม่ถูกแก้
-- ค่า ENUM เป็นชุดก่อน 20260622120000 ซึ่งเป็นตัวเพิ่มค่าต่อ
CREATE TABLE IF NOT EXISTS `admin_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `machine_id` INTEGER NULL,
    `action` ENUM(
      'MACHINE_STATUS_UPDATED',
      'MACHINE_REGISTER_REQUESTED',
      'MACHINE_REGISTER_APPROVED',
      'MACHINE_REGISTER_REJECTED',
      'SLOT_OPENED',
      'SLOT_UPDATED',
      'PRODUCT_CREATED',
      'PRODUCT_UPDATED',
      'PRODUCT_DELETED',
      'PRODUCT_RESTORED'
    ) NOT NULL,
    `details` JSON NULL,
    `target_type` VARCHAR(50) NULL,
    `target_id` INTEGER NULL,
    `ip_address` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `admin_logs_user_id_idx`(`user_id`),
    INDEX `admin_logs_machine_id_idx`(`machine_id`),
    INDEX `admin_logs_action_idx`(`action`),
    INDEX `admin_logs_created_at_idx`(`created_at`),
    INDEX `admin_logs_target_type_target_id_idx`(`target_type`, `target_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `admin_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `admin_logs_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
