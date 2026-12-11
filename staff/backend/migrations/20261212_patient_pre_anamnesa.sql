-- Patient pre-visit anamnesa (Siapkan Kunjungan): one row per booking.
-- Additive and re-runnable. No constraints on appointment_id: appointments are archived with the same id.

CREATE TABLE IF NOT EXISTS patient_pre_anamnesa (
    id INT NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    appointment_id INT NOT NULL,
    category VARCHAR(20) NOT NULL,
    complaints JSON NULL,
    answers JSON NULL,
    story TEXT NULL,
    danger_flags JSON NULL,
    status ENUM('draft','submitted') NOT NULL DEFAULT 'draft',
    progress_done SMALLINT NOT NULL DEFAULT 0,
    progress_total SMALLINT NOT NULL DEFAULT 0,
    submitted_at DATETIME NULL,
    reminder_sent_at DATETIME NULL,
    reviewed_by VARCHAR(64) NULL,
    reviewed_at DATETIME NULL,
    catalog_version SMALLINT NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_pre_anamnesa_appointment (appointment_id),
    KEY idx_pre_anamnesa_patient (patient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
