-- NIK check against BPJS through the Melinda computer (docs/superpowers/specs/2026-12-30-nik-bpjs-check-design.md).
-- Additive and re-runnable. Run BEFORE the code: the NIK service reads these columns.
-- bpjs_next_at: when the row may be handed out (again); bpjs_claim: random code of the row that is out now.
-- bpjs_name / bpjs_birth_date: what was compared; a later change makes the result outdated.

ALTER TABLE patient_identities
    ADD COLUMN IF NOT EXISTS bpjs_consent_at DATETIME NULL,
    ADD COLUMN IF NOT EXISTS bpjs_claim CHAR(32) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
    ADD COLUMN IF NOT EXISTS bpjs_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS bpjs_next_at DATETIME NULL,
    ADD COLUMN IF NOT EXISTS bpjs_name VARCHAR(255) NULL,
    ADD COLUMN IF NOT EXISTS bpjs_birth_date DATE NULL,
    ADD COLUMN IF NOT EXISTS bpjs_result ENUM('match', 'mismatch', 'not_found') NULL,
    ADD COLUMN IF NOT EXISTS bpjs_checked_at DATETIME NULL,
    ADD INDEX IF NOT EXISTS idx_patient_identities_bpjs_claim (bpjs_claim),
    ADD INDEX IF NOT EXISTS idx_patient_identities_bpjs_next (bpjs_next_at);
