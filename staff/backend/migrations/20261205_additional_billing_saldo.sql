-- Klinik Privat additional bills can be paid with live saldo (payment_method 'saldo').
-- Saldo usage rows are written to patient_credit_ledger with source_type 'sc_additional_billing'.
-- Re-runnable: MODIFY to the same definition is a no-op.

ALTER TABLE sunday_clinic_additional_billings
    MODIFY payment_method ENUM('cash','debit','transfer','saldo') NULL;
