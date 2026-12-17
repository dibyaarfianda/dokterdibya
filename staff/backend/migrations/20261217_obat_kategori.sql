-- Kategori obat (17 Des 2026, keputusan user): hanya "Obat" dan "Alkes".
-- "Obat-obatan" dan "Ampul & Vial" digabung menjadi "Obat". Aman dijalankan ulang.
UPDATE obat SET category = 'Obat' WHERE category IN ('Obat-obatan', 'Ampul & Vial');
