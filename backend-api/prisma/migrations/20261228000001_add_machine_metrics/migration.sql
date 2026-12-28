-- สถิติของบอร์ด (RAM, CPU, WiFi, การรีสตาร์ต) แถวละ 1 ชั่วโมงหรือ 1 วันต่อตู้: เพิ่มตารางใหม่อย่างเดียว
--
-- Rollback (deploy โค้ดเวอร์ชันเดิมก่อน; สถิติที่เก็บไว้จะหายไป):
--   DROP TABLE `machine_metrics`;
CREATE TABLE `machine_metrics` (
  `machine_id` INTEGER NOT NULL,
  `period` ENUM('HOUR', 'DAY') NOT NULL,
  `starts_at` DATETIME(3) NOT NULL,
  `samples` INTEGER NOT NULL,
  `free_heap_sum` DOUBLE NOT NULL,
  `free_heap_min` INTEGER NOT NULL,
  `lowest_free_heap` INTEGER NULL,
  `largest_block_min` INTEGER NULL,
  `total_heap` INTEGER NULL,
  `cpu_samples` INTEGER NOT NULL,
  `cpu0_sum` DOUBLE NOT NULL,
  `cpu0_max` DOUBLE NULL,
  `cpu1_sum` DOUBLE NOT NULL,
  `cpu1_max` DOUBLE NULL,
  `rssi_sum` DOUBLE NOT NULL,
  `rssi_min` INTEGER NOT NULL,
  `restart_count` INTEGER NOT NULL,
  `uptime_max` INTEGER NOT NULL,

  INDEX `machine_metrics_period_starts_at_idx`(`period`, `starts_at`),
  PRIMARY KEY (`machine_id`, `period`, `starts_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `machine_metrics`
  ADD CONSTRAINT `machine_metrics_machine_id_fkey`
  FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;
