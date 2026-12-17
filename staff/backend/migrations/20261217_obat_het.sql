-- HET (Harga Eceran Tertinggi) per sediaan obat (17 Des 2026, permintaan user).
-- Hanya referensi di Kelola Obat; tidak mengubah harga jual, stok, atau tagihan. Aman dijalankan ulang.
SET @has_het := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'obat' AND COLUMN_NAME = 'het');
SET @sql := IF(@has_het = 0, 'ALTER TABLE obat ADD COLUMN het DECIMAL(12,2) NULL DEFAULT NULL AFTER price', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
