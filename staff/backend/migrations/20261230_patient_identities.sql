-- NIK pasien (portal registration, Profil, before a Klinik Privat booking) and the staff KTP check.
-- Additive and re-runnable. One row per patient; the NIK is kept out of `patients` on purpose, because
-- many staff routes read every column of that table. nik is indexed, not unique (two accounts may share one).

CREATE TABLE IF NOT EXISTS patient_identities (
    patient_id VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    nik CHAR(16) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
    owner ENUM('self', 'mother', 'none') NOT NULL,
    no_nik_reason VARCHAR(20) NULL,
    entered_by_staff VARCHAR(120) NULL,
    change_day DATE NULL,
    change_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
    staff_checked_by VARCHAR(120) NULL,
    staff_checked_at DATETIME NULL,
    staff_check_method ENUM('ktp', 'kk') NULL,
    checked_name VARCHAR(255) NULL,
    checked_birth_date DATE NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (patient_id),
    KEY idx_patient_identities_nik (nik)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
