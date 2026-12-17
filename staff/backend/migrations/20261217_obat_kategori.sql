-- Kategori obat (17 Des 2026, keputusan user): hanya "Obat" dan "Alkes".
-- "Obat-obatan" dan "Ampul & Vial" digabung menjadi "Obat". obat.category adalah ENUM:
-- lebarkan dulu, pindahkan data, lalu sempitkan. Aman dijalankan ulang.
ALTER TABLE obat MODIFY COLUMN category ENUM('Obat-obatan','Ampul & Vial','Alkes','Obat') NOT NULL DEFAULT 'Obat';
UPDATE obat SET category = 'Obat' WHERE category IN ('Obat-obatan', 'Ampul & Vial');
ALTER TABLE obat MODIFY COLUMN category ENUM('Obat','Alkes') NOT NULL DEFAULT 'Obat';
