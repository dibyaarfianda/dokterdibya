-- Queue reminder "Antrian Anda Sudah Dekat": default 3 patients ahead (was 2).
-- User decision 30 Dec 2026: every row still on 2 moves to 3 (most were saved
-- automatically, not chosen); rows on 1, 4 or 5 are left as the patient chose.
-- Backup first; re-running is safe (the backup keeps its first copy).

CREATE TABLE IF NOT EXISTS backup_queue_reminder_20261230 AS
    SELECT patient_id, threshold_ahead, updated_at
    FROM patient_queue_reminder_settings
    WHERE threshold_ahead = 2;

UPDATE patient_queue_reminder_settings s
JOIN backup_queue_reminder_20261230 b ON b.patient_id = s.patient_id
SET s.threshold_ahead = 3,
    s.updated_at = s.updated_at
WHERE s.threshold_ahead = 2;

ALTER TABLE patient_queue_reminder_settings
    MODIFY threshold_ahead INT NOT NULL DEFAULT 3;

-- Restore: UPDATE patient_queue_reminder_settings s JOIN backup_queue_reminder_20261230 b
--   ON b.patient_id = s.patient_id SET s.threshold_ahead = b.threshold_ahead WHERE s.threshold_ahead = 3;
