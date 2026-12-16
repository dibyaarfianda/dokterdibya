-- Rapikan Batch (spec 2026-12-16-batch-repair-design.md). Additive and idempotent.
-- Run BEFORE the code: the count save writes stock_opname_item_batches.

CREATE TABLE IF NOT EXISTS stock_opname_item_batches (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item_id INT UNSIGNED NOT NULL,
  quantity INT NOT NULL,
  expiry_date DATE NULL,
  batch_number VARCHAR(100) NULL,
  INDEX idx_soib_item (item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE stock_opname_items
  ADD COLUMN IF NOT EXISTS batch_repair_status ENUM('applied','ignored') NULL,
  ADD COLUMN IF NOT EXISTS batch_repair_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS batch_repair_by VARCHAR(100) NULL;

CREATE TABLE IF NOT EXISTS batch_repair_log (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  obat_id INT NOT NULL,
  opname_item_id INT UNSIGNED NOT NULL,
  before_json LONGTEXT NOT NULL,
  after_json LONGTEXT NOT NULL,
  actor VARCHAR(100) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_brl_obat (obat_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
