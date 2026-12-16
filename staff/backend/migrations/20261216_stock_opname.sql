CREATE TABLE IF NOT EXISTS stock_opname_sessions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('spot','full','doctor') NOT NULL,
  status ENUM('scheduled','open','submitted','closed','missed','cancelled') NOT NULL DEFAULT 'scheduled',
  doctor_only TINYINT NOT NULL DEFAULT 0,
  week_key VARCHAR(10) NULL,
  opens_at DATETIME NOT NULL,
  deadline_at DATETIME NOT NULL,
  counted_by_id VARCHAR(64) NULL,
  counted_by_name VARCHAR(255) NULL,
  counted_by_is_doctor TINYINT NOT NULL DEFAULT 0,
  created_by_id VARCHAR(64) NULL,
  created_by_name VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at DATETIME NULL,
  closed_at DATETIME NULL,
  is_baseline TINYINT NOT NULL DEFAULT 0,
  baseline_diff_value DECIMAL(15,2) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sos_week_key (week_key),
  INDEX idx_sos_status_opens (status, opens_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_opname_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  session_id INT UNSIGNED NOT NULL,
  obat_id INT NOT NULL,
  selection_reason ENUM('random','risk','full','doctor_pick','recount') NOT NULL,
  counted_qty INT NULL,
  not_found TINYINT NOT NULL DEFAULT 0,
  system_qty_at_count INT NULL,
  anchor_movement_id BIGINT UNSIGNED NULL,
  pending_bill_qty INT NOT NULL DEFAULT 0,
  pending_bill_count INT NOT NULL DEFAULT 0,
  draft_sale_qty INT NOT NULL DEFAULT 0,
  counted_at DATETIME NULL,
  note VARCHAR(1000) NULL,
  UNIQUE KEY uq_soi_session_obat (session_id, obat_id),
  INDEX idx_soi_obat_counted (obat_id, counted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE stock_adjustment_requests
  MODIFY reason_category ENUM('rusak','pecah','kedaluwarsa','hilang','salah_hitung','opname','lainnya','dipakai_poli_melinda','dipinjam_melinda') NOT NULL;

ALTER TABLE stock_adjustment_requests ADD INDEX IF NOT EXISTS idx_sar_opname_item (opname_item_id);
