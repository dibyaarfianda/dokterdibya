-- Kesehatan Saya stage 2: dated records of cervical screening, IUD/implant and HPV vaccine doses.
-- Spec: docs/superpowers/specs/2026-12-19-gyn-cards-stage2-design.md (section 5)

CREATE TABLE IF NOT EXISTS patient_health_events (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(10) NOT NULL,
    kind ENUM('skrining_serviks','kb_pasang','kb_kontrol','kb_lepas','hpv_dosis') NOT NULL,
    event_date DATE NOT NULL,
    date_precision ENUM('day','month') NOT NULL DEFAULT 'day',
    detail JSON NOT NULL,
    source ENUM('staff','patient') NOT NULL,
    mr_id VARCHAR(50) NULL,
    place VARCHAR(120) NULL,
    created_by VARCHAR(64) NULL,
    updated_by VARCHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    voided_at DATETIME NULL,
    voided_by VARCHAR(64) NULL,
    void_reason VARCHAR(255) NULL,
    PRIMARY KEY (id),
    INDEX idx_phe_patient_kind_date (patient_id, kind, event_date),
    INDEX idx_phe_patient_mr (patient_id, mr_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS patient_health_reminders (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(10) NOT NULL,
    reminder_key VARCHAR(40) NOT NULL,
    due_date DATE NOT NULL,
    sent_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_phr_patient_key_due (patient_id, reminder_key, due_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS patient_health_bill_dismissals (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    patient_id VARCHAR(10) NOT NULL,
    item_table ENUM('main','additional') NOT NULL,
    item_id INT NOT NULL,
    dismissed_by VARCHAR(64) NULL,
    dismissed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_phbd_item (item_table, item_id),
    INDEX idx_phbd_patient (patient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
