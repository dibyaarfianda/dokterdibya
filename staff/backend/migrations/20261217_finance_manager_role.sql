-- Role "Operational & Finance Manager" (finance_manager, id 27).
-- A full-access account that is not a doctor: the account must also carry
-- users.is_superadmin = 1, which Kelola Akses cannot set. Safe to run twice.

INSERT INTO roles (id, name, display_name, description, is_system)
SELECT 27, 'finance_manager', 'Operational & Finance Manager',
       'Akses penuh untuk keuangan, stok dan pengaturan; tanpa tindakan klinis.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE name = 'finance_manager' OR id = 27);

INSERT INTO role_visibility (role_name, menu_key, is_visible)
SELECT 'finance_manager', d.menu_key, d.is_visible
FROM role_visibility d
WHERE d.role_name = 'dokter'
  AND NOT EXISTS (
      SELECT 1 FROM role_visibility f
      WHERE f.role_name = 'finance_manager' AND f.menu_key = d.menu_key
  );
