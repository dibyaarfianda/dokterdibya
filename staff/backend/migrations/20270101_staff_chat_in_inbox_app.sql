-- Staff chat in the Inbox Pasien app (CLAUDE.md section 104).
-- Additive and re-runnable. Run BEFORE the code: sending and reading the staff chat use these.
-- staff_chat_reads: newest staff chat message each staff member has read, on any device.
-- client_message_id: a resend of the same message is stored once.

CREATE TABLE IF NOT EXISTS staff_chat_reads (
    staff_id VARCHAR(64) NOT NULL,
    last_read_id INT UNSIGNED NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (staff_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS client_message_id CHAR(36) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_cm_client (user_id, client_message_id);
