-- Pre-pregnancy weight entered by the patient in the portal tracker, stored per pregnancy.
-- Additive and re-runnable: ALTERs are guarded by information_schema checks.

DELIMITER $$

DROP PROCEDURE IF EXISTS pregnancy_pre_weight_add_column_if_missing$$
CREATE PROCEDURE pregnancy_pre_weight_add_column_if_missing(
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
        SET @pregnancy_pre_weight_sql = CONCAT('ALTER TABLE `', target_table, '` ADD COLUMN ', column_definition);
        PREPARE pregnancy_pre_weight_statement FROM @pregnancy_pre_weight_sql;
        EXECUTE pregnancy_pre_weight_statement;
        DEALLOCATE PREPARE pregnancy_pre_weight_statement;
    END IF;
END$$

CALL pregnancy_pre_weight_add_column_if_missing('pregnancies', 'pre_pregnancy_weight_kg', 'pre_pregnancy_weight_kg DECIMAL(5,1) NULL')$$
CALL pregnancy_pre_weight_add_column_if_missing('pregnancies', 'pre_pregnancy_weight_at', 'pre_pregnancy_weight_at DATETIME NULL')$$

DROP PROCEDURE IF EXISTS pregnancy_pre_weight_add_column_if_missing$$

DELIMITER ;
