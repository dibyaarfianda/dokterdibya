-- Walk-in bookings: staff-created bookings have no session and no slot.
-- session / slot_number become NULL-able (the unique slot key on sunday_appointments stays;
-- MySQL/MariaDB unique keys allow many NULLs). booking_source tells portal from walk_in.
-- Re-runnable: MODIFY is idempotent and ADD COLUMN uses MariaDB IF NOT EXISTS.

ALTER TABLE sunday_appointments
    MODIFY session TINYINT(4) NULL COMMENT 'NULL = walk-in (no session)',
    MODIFY slot_number TINYINT(4) NULL COMMENT 'NULL = walk-in (no slot)',
    ADD COLUMN IF NOT EXISTS booking_source ENUM('portal','walk_in') NOT NULL DEFAULT 'portal',
    ADD COLUMN IF NOT EXISTS created_by_staff VARCHAR(64) NULL;

ALTER TABLE sunday_appointments_archive
    MODIFY session TINYINT(4) NULL COMMENT 'NULL = walk-in (no session)',
    MODIFY slot_number TINYINT(4) NULL COMMENT 'NULL = walk-in (no slot)',
    ADD COLUMN IF NOT EXISTS booking_source ENUM('portal','walk_in') NOT NULL DEFAULT 'portal',
    ADD COLUMN IF NOT EXISTS created_by_staff VARCHAR(64) NULL;
