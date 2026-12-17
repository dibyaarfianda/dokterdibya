-- Sediaan obat (17 Des 2026, keputusan user): obat.unit = satuan yang dihitung sebagai 1 stok.
-- Hanya label; angka stok tidak berubah. Aman dijalankan ulang.
ALTER TABLE obat MODIFY COLUMN unit VARCHAR(50) NULL DEFAULT 'unit';

-- Obat aktif (52)
UPDATE obat SET unit = 'tablet' WHERE id IN (3, 8, 9, 11, 12, 17, 21, 27, 28, 29, 30, 34, 37, 64, 72, 77, 85, 90, 94, 98, 99, 103, 109);
UPDATE obat SET unit = 'kapsul' WHERE id IN (15, 16, 20, 25, 36, 96, 102, 104, 107);
UPDATE obat SET unit = 'sachet' WHERE id IN (105, 108);
UPDATE obat SET unit = 'botol' WHERE id IN (38, 83);
UPDATE obat SET unit = 'kolf' WHERE id IN (43, 44);
UPDATE obat SET unit = 'tube' WHERE id IN (100, 101);
UPDATE obat SET unit = 'ovula' WHERE id IN (65);
UPDATE obat SET unit = 'patch' WHERE id IN (97);
UPDATE obat SET unit = 'syringe' WHERE id IN (7);
UPDATE obat SET unit = 'vial' WHERE id IN (39, 86);
UPDATE obat SET unit = 'strip' WHERE id IN (52, 53);
UPDATE obat SET unit = 'box' WHERE id IN (95);
UPDATE obat SET unit = 'unit' WHERE id IN (50, 54, 55, 78);

-- Obat nonaktif: hanya bila namanya menyebut bentuknya
UPDATE obat SET unit = 'vial' WHERE id IN (42, 79);
UPDATE obat SET unit = 'ampul' WHERE id IN (40, 41);
UPDATE obat SET unit = 'kapsul' WHERE id IN (14, 66, 68);
UPDATE obat SET unit = 'tube' WHERE id IN (23, 70);
UPDATE obat SET unit = 'ovula' WHERE id IN (13);
UPDATE obat SET unit = 'botol' WHERE id IN (69);

-- Sisanya (pcs, tablet lama yang salah, kosong, nilai di luar daftar) menjadi 'unit'
UPDATE obat SET unit = 'unit'
WHERE unit IS NULL
   OR unit NOT IN ('tablet','kaplet','kapsul','sachet','strip','botol','tube','ampul','vial',
                   'kolf','ovula','suppositoria','patch','syringe','box','unit')
   OR (is_active = 0 AND unit = 'tablet'
       AND id NOT IN (42, 79, 40, 41, 14, 66, 68, 23, 70, 13, 69));
