-- Kartu Darurat: checked AI summary of a patient's visits ("Kronologi" and "Kondisi saat ini").
-- Additive and re-runnable. One row per patient; valid only while facts_hash equals the hash of her record.

CREATE TABLE IF NOT EXISTS emergency_card_timelines (
    patient_id VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    facts_hash VARCHAR(64) CHARACTER SET ascii NOT NULL,
    state ENUM('pending','ready','failed') NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    summary MEDIUMTEXT NULL,
    rejected SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    model VARCHAR(64) NULL,
    claimed_at DATETIME NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (patient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
