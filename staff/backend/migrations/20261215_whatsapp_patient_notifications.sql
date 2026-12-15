-- WhatsApp patient notifications: consent columns, 'queued' message status, broadcasts, auto-reply log.
-- Re-runnable: column adds are guarded by INFORMATION_SCHEMA checks, MODIFY repeats the same
-- definition, tables use IF NOT EXISTS. Run BEFORE the code is deployed.
-- Stored inbound replies (wa_messages.body_text) are left alone.

-- 'queued' is appended at the END of the list; the seven old values keep their order.
ALTER TABLE wa_messages
    MODIFY status ENUM('claimed','sent','delivered','read','failed','skipped','received','queued') NOT NULL;

SET @wa_sql = IF(
    EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wa_messages' AND COLUMN_NAME = 'error_code'),
    'SELECT 1',
    'ALTER TABLE wa_messages ADD COLUMN error_code VARCHAR(20) NULL');
PREPARE wa_stmt FROM @wa_sql;
EXECUTE wa_stmt;
DEALLOCATE PREPARE wa_stmt;

SET @wa_sql = IF(
    EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'patients' AND COLUMN_NAME = 'wa_consent'),
    'SELECT 1',
    'ALTER TABLE patients ADD COLUMN wa_consent TINYINT(1) NULL');
PREPARE wa_stmt FROM @wa_sql;
EXECUTE wa_stmt;
DEALLOCATE PREPARE wa_stmt;

SET @wa_sql = IF(
    EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'patients' AND COLUMN_NAME = 'wa_consent_at'),
    'SELECT 1',
    'ALTER TABLE patients ADD COLUMN wa_consent_at DATETIME NULL');
PREPARE wa_stmt FROM @wa_sql;
EXECUTE wa_stmt;
DEALLOCATE PREPARE wa_stmt;

SET @wa_sql = IF(
    EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'patients' AND COLUMN_NAME = 'wa_consent_source'),
    'SELECT 1',
    'ALTER TABLE patients ADD COLUMN wa_consent_source VARCHAR(20) NULL');
PREPARE wa_stmt FROM @wa_sql;
EXECUTE wa_stmt;
DEALLOCATE PREPARE wa_stmt;

CREATE TABLE IF NOT EXISTS wa_broadcasts (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    announcement_id INT NOT NULL,
    status ENUM('sending','done','stopped') NOT NULL DEFAULT 'sending',
    total INT NOT NULL DEFAULT 0,
    created_by VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_wa_broadcast_announcement (announcement_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wa_auto_replies (
    phone VARCHAR(20) PRIMARY KEY,       -- format 62xxxxxxxx
    replied_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
