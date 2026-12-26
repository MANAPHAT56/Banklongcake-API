-- คอลัมน์และค่าเหล่านี้เคยเพิ่มเข้าฐานจริงด้วย db push จึงไม่มี migration ทำให้ฐานที่สร้างจาก migration อย่างเดียวขาดไป
-- ทุกคำสั่งตรวจ information_schema ก่อน: ฐานที่มีครบแล้วจะไม่ถูกแก้ และไม่มีการลบข้อมูล
--
-- Rollback: ไม่ต้องย้อน โค้ดเวอร์ชันก่อนหน้าใช้ schema นี้อยู่แล้ว

-- สินค้า: soft delete
SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'is_deleted') = 0,
  'ALTER TABLE `products` ADD COLUMN `is_deleted` BOOLEAN NOT NULL DEFAULT false',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'deleted_at') = 0,
  'ALTER TABLE `products` ADD COLUMN `deleted_at` DATETIME(3) NULL',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- ผู้ใช้: บัญชีที่เข้าด้วย Google ไม่มีรหัสผ่าน
SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'password' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `users` MODIFY `password` VARCHAR(255) NULL',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- ตู้: สถานะประตู
SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'operational_state' AND COLUMN_TYPE LIKE '%DOOR_OPEN_CUSTOMER%') = 0,
  'ALTER TABLE `machines` MODIFY `operational_state` ENUM(''IDLE'', ''PAYMENT_PENDING'', ''DISPENSING'', ''ERROR'', ''DOOR_OPEN'', ''DOOR_OPEN_ADMIN'', ''DOOR_OPEN_CUSTOMER'') NOT NULL DEFAULT ''IDLE''',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- รายการซื้อ: สถานะหมดเวลา
SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'payment_status' AND COLUMN_TYPE LIKE '%EXPIRED%') = 0,
  'ALTER TABLE `transactions` MODIFY `payment_status` ENUM(''PENDING'', ''SUCCEEDED'', ''FAILED'', ''CANCELLED'', ''EXPIRED'') NOT NULL DEFAULT ''PENDING''',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- รายการซื้อ: เติมชื่อและราคาเฉพาะแถวที่ยังว่าง ก่อนบังคับ NOT NULL
UPDATE `transactions` t
JOIN `products` p ON p.`id` = t.`product_id`
SET
  t.`product_name` = COALESCE(t.`product_name`, p.`name`),
  t.`unit_price` = COALESCE(t.`unit_price`, t.`amount` / GREATEST(t.`quantity`, 1))
WHERE t.`product_name` IS NULL OR t.`unit_price` IS NULL;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'product_name' AND IS_NULLABLE = 'YES') = 1,
  'ALTER TABLE `transactions` MODIFY `product_name` VARCHAR(150) NOT NULL',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'unit_price' AND IS_NULLABLE = 'YES') = 1,
  'ALTER TABLE `transactions` MODIFY `unit_price` DECIMAL(10, 2) NOT NULL',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND INDEX_NAME = 'transactions_payment_status_created_at_idx') = 0,
  'CREATE INDEX `transactions_payment_status_created_at_idx` ON `transactions`(`payment_status`, `created_at`)',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND INDEX_NAME = 'transactions_product_id_idx') = 0 AND (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND INDEX_NAME = 'transactions_product_id_fkey') > 0,
  'ALTER TABLE `transactions` RENAME INDEX `transactions_product_id_fkey` TO `transactions_product_id_idx`',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- การแจ้งเตือน: สินค้าที่เกี่ยวข้อง
SET @ddl = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notification_items' AND COLUMN_NAME = 'product_id') = 0,
  'ALTER TABLE `notification_items` ADD COLUMN `product_id` INTEGER NULL',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notification_items' AND INDEX_NAME = 'notification_items_product_id_idx') = 0,
  'CREATE INDEX `notification_items_product_id_idx` ON `notification_items`(`product_id`)',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notification_items' AND CONSTRAINT_NAME = 'notification_items_product_id_fkey') = 0,
  'ALTER TABLE `notification_items` ADD CONSTRAINT `notification_items_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE SET NULL ON UPDATE CASCADE',
  'DO 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Prisma ใส่ updated_at เอง ค่าเริ่มต้นนี้มีเฉพาะฐานที่สร้างจาก migration (รันซ้ำได้)
ALTER TABLE `notification_items` ALTER COLUMN `updated_at` DROP DEFAULT;
ALTER TABLE `machine_registration_requests` ALTER COLUMN `updated_at` DROP DEFAULT;
