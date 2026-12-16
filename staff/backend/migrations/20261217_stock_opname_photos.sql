-- Stok Opname shelf photos (spec 2026-12-17-stock-opname-photos-design.md). Additive and idempotent.
-- Run BEFORE the code: saving a count reads stock_opname_item_photos.
-- Only the server-compressed WebP is stored, in R2 folder stock-opname-photos/; this row holds its key.

CREATE TABLE IF NOT EXISTS stock_opname_item_photos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item_id INT UNSIGNED NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  r2_key VARCHAR(255) NOT NULL,
  bytes INT UNSIGNED NOT NULL,
  width SMALLINT UNSIGNED NOT NULL,
  height SMALLINT UNSIGNED NOT NULL,
  uploaded_by VARCHAR(100) NOT NULL,
  uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_soip_item (item_id),
  INDEX idx_soip_uploaded (uploaded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
