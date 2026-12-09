-- Klinik Privat bills appear in the patient portal only after the first invoice print (portal_shown_at),
-- and the patient can choose to pay cash (patient_cash_chosen_at). The main bill also records how it was paid.
-- Additive: ALTERs are guarded by information_schema checks.
-- Run once, never re-run after deploy: the backfill must run exactly once, BEFORE the code is deployed.
-- Re-running it after deploy would mark bills confirmed but not yet printed as shown, so they would
-- appear in the patient portal before the first invoice print.

DELIMITER $$

DROP PROCEDURE IF EXISTS clinic_bill_portal_add_column_if_missing$$
CREATE PROCEDURE clinic_bill_portal_add_column_if_missing(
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
        SET @clinic_bill_portal_sql = CONCAT('ALTER TABLE `', target_table, '` ADD COLUMN ', column_definition);
        PREPARE clinic_bill_portal_statement FROM @clinic_bill_portal_sql;
        EXECUTE clinic_bill_portal_statement;
        DEALLOCATE PREPARE clinic_bill_portal_statement;
    END IF;
END$$

CALL clinic_bill_portal_add_column_if_missing('sunday_clinic_billings', 'portal_shown_at', 'portal_shown_at DATETIME NULL')$$
CALL clinic_bill_portal_add_column_if_missing('sunday_clinic_billings', 'patient_cash_chosen_at', 'patient_cash_chosen_at DATETIME NULL')$$
CALL clinic_bill_portal_add_column_if_missing('sunday_clinic_billings', 'payment_method', 'payment_method VARCHAR(20) NULL')$$
CALL clinic_bill_portal_add_column_if_missing('sunday_clinic_additional_billings', 'portal_shown_at', 'portal_shown_at DATETIME NULL')$$
CALL clinic_bill_portal_add_column_if_missing('sunday_clinic_additional_billings', 'patient_cash_chosen_at', 'patient_cash_chosen_at DATETIME NULL')$$

DROP PROCEDURE IF EXISTS clinic_bill_portal_add_column_if_missing$$

DELIMITER ;

-- One-time backfill (run once, never re-run after deploy): bills confirmed under the old rule were already visible (and may have an open or paid
-- online payment), so none may disappear. The print rule applies only to bills confirmed after the deploy.
UPDATE sunday_clinic_billings
   SET portal_shown_at = COALESCE(confirmed_at, NOW())
 WHERE portal_shown_at IS NULL AND status IN ('confirmed','paid','cancelled');

UPDATE sunday_clinic_additional_billings
   SET portal_shown_at = COALESCE(confirmed_at, NOW())
 WHERE portal_shown_at IS NULL AND status IN ('confirmed','paid','cancelled');
