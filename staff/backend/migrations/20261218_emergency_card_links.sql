-- Kartu Darurat: links a patient creates so a midwife or doctor on duty can read her card without a login.
-- Additive and re-runnable. Only the SHA-256 of a token is stored; a link is valid for 6 hours.

CREATE TABLE IF NOT EXISTS emergency_card_links (
    id INT NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    created_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME NULL,
    open_count INT NOT NULL DEFAULT 0,
    last_opened_at DATETIME NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_emergency_card_links_token (token_hash),
    KEY idx_emergency_card_links_patient (patient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
