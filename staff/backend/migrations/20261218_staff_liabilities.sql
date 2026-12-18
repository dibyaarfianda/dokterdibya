-- Tanggungan petugas: which staff bear an approved stock shortage, and what has been paid.
-- Record only: nothing here changes stock, payroll or closing.
-- Spec: docs/superpowers/specs/2026-12-18-staff-liability-design.md

CREATE TABLE IF NOT EXISTS staff_liabilities (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    adjustment_request_id INT UNSIGNED NOT NULL,
    obat_id INT NOT NULL,
    obat_name VARCHAR(255) NOT NULL,
    unit VARCHAR(50) NULL,
    quantity INT NOT NULL,
    staff_id VARCHAR(64) NOT NULL,
    staff_name VARCHAR(255) NOT NULL,
    amount_idr INT UNSIGNED NOT NULL,
    note VARCHAR(500) NULL,
    status ENUM('active','waived') NOT NULL DEFAULT 'active',
    waived_reason VARCHAR(500) NULL,
    waived_by_id VARCHAR(64) NULL,
    waived_by_name VARCHAR(255) NULL,
    waived_at DATETIME NULL,
    created_by_id VARCHAR(64) NOT NULL,
    created_by_name VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_sl_staff (staff_id, status),
    KEY idx_sl_request (adjustment_request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_liability_payments (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    liability_id INT UNSIGNED NOT NULL,
    paid_on DATE NOT NULL,
    amount_idr INT UNSIGNED NOT NULL,
    method ENUM('tunai','transfer','potong_gaji') NOT NULL,
    note VARCHAR(500) NULL,
    recorded_by_id VARCHAR(64) NOT NULL,
    recorded_by_name VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_slp_liability (liability_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
