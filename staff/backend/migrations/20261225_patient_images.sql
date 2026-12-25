-- Buat Gambar (AI pictures in the patient portal), stage 1.
-- Spec: docs/superpowers/specs/2026-12-25-portal-image-generation-design.md
-- One row per request. The patient's own text is never stored, only the translated fields.

CREATE TABLE IF NOT EXISTS patient_image_requests (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(10) NOT NULL,
    status ENUM('translating','translated','needs_info','rejected','translate_failed','generating','done','failed') NOT NULL DEFAULT 'translating',
    summary VARCHAR(600) NULL,
    fields JSON NULL,
    prompt TEXT NULL,
    has_reference TINYINT(1) NOT NULL DEFAULT 0,
    error_code VARCHAR(40) NULL,
    r2_key VARCHAR(255) NULL,
    bytes INT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at DATETIME NULL,
    finished_at DATETIME NULL,
    PRIMARY KEY (id),
    INDEX idx_pir_patient_created (patient_id, created_at),
    INDEX idx_pir_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
