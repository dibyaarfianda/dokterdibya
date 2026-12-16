-- Kelola Akses checks that every delegable permission of the catalog exists in `permissions`
-- (PERMISSION_CATALOG_MISMATCH otherwise). 20261216_stock_opname.sql did not add this row.
INSERT IGNORE INTO permissions (name, display_name, category, description)
VALUES ('stock_opname.count', 'Hitung stok opname', 'Obat dan Inventori',
        'Menghitung stok obat pada sesi stok opname tanpa melihat angka sistem');
