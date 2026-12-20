-- Patient completes birth details (place, date, method) of ended pregnancies, plus a daily push log.
-- Spec: docs/superpowers/specs/2026-12-20-pregnancy-birth-details-prompt-design.md
-- Additive and re-runnable: ALTERs are guarded by information_schema checks.

DELIMITER $$

DROP PROCEDURE IF EXISTS pregnancy_birth_details_add_column_if_missing$$
CREATE PROCEDURE pregnancy_birth_details_add_column_if_missing(
    IN target_table VARCHAR(64),
    IN target_column VARCHAR(64),
    IN column_definition TEXT
)
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = target_table
          AND COLUMN_NAME = target_column
    ) THEN
        SET @pregnancy_birth_details_sql = CONCAT('ALTER TABLE `', target_table, '` ADD COLUMN ', column_definition);
        PREPARE pregnancy_birth_details_statement FROM @pregnancy_birth_details_sql;
        EXECUTE pregnancy_birth_details_statement;
        DEALLOCATE PREPARE pregnancy_birth_details_statement;
    END IF;
END$$

CALL pregnancy_birth_details_add_column_if_missing('pregnancies', 'patient_birth_report', 'patient_birth_report JSON NULL')$$
CALL pregnancy_birth_details_add_column_if_missing('pregnancies', 'patient_birth_report_at', 'patient_birth_report_at DATETIME NULL')$$

DROP PROCEDURE IF EXISTS pregnancy_birth_details_add_column_if_missing$$

DELIMITER ;

CREATE TABLE IF NOT EXISTS pregnancy_report_pushes (
    id BIGINT NOT NULL AUTO_INCREMENT,
    pregnancy_id BIGINT NOT NULL,
    patient_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    cycle_key VARCHAR(32) NOT NULL,
    sent_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_prp_preg_cycle (pregnancy_id, cycle_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
