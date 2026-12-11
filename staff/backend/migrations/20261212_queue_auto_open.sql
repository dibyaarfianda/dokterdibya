-- Migration: remember the WIB date the live queue was auto-opened (once per day)
-- Date: 2026-12-12

USE dibyaklinik;

ALTER TABLE clinic_queue_settings
    ADD COLUMN IF NOT EXISTS auto_opened_date DATE NULL DEFAULT NULL AFTER is_on_break;
