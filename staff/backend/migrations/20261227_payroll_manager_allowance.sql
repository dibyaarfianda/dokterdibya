-- Manager allowance: paid every cycle even when the staff member had no duty.
-- The flag lives on the allowance (Pengaturan Gaji) and is snapshotted per item,
-- so finalized batches keep the rule they were paid with.
ALTER TABLE staff_payroll_allowances
    ADD COLUMN IF NOT EXISTS pay_without_attendance TINYINT(1) NOT NULL DEFAULT 0 AFTER is_active;

ALTER TABLE staff_payroll_items
    ADD COLUMN IF NOT EXISTS allowance_always TINYINT(1) NOT NULL DEFAULT 0 AFTER allowance_amount;
