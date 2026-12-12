-- Live queue: when an examination finished, so the estimated call time can
-- follow the day's real exam durations and the gaps between patients.
-- Stamped by updateQueueStatus when the status becomes selesai_periksa or lunas.

ALTER TABLE sunday_clinic_records
    ADD COLUMN IF NOT EXISTS exam_finished_at DATETIME NULL DEFAULT NULL AFTER exam_started_at;
