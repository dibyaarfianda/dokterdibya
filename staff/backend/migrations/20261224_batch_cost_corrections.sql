-- Requests to correct a wrong batch purchase price; a doctor approves or rejects them.
-- Spec: docs/superpowers/specs/2026-12-24-batch-cost-correction-design.md
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS batch_cost_corrections (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    batch_id INT NOT NULL,
    obat_id INT NOT NULL,
    old_cost DECIMAL(10,2) NOT NULL,
    new_cost DECIMAL(10,2) NOT NULL,
    reason VARCHAR(1000) NOT NULL,
    status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
    impact_at_request LONGTEXT NOT NULL,
    applied_json LONGTEXT NULL,
    requested_by_id VARCHAR(64) NOT NULL,
    requested_by_name VARCHAR(255) NOT NULL,
    requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    decided_by_id VARCHAR(64) NULL,
    decided_by_name VARCHAR(255) NULL,
    decided_at DATETIME NULL,
    decision_note VARCHAR(1000) NULL,
    PRIMARY KEY (id),
    KEY idx_batch_cost_corrections_status (status, requested_at),
    KEY idx_batch_cost_corrections_batch (batch_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
