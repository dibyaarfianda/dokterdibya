-- Staff patient inbox app (docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md).
-- Additive and re-runnable. Run BEFORE the code: the app and the chat send read these.
-- staff_inbox_devices: one row per signed-in phone. Only the SHA-256 of its cookie is kept.
-- client_message_id: a resend of the same message is stored once.

CREATE TABLE IF NOT EXISTS staff_inbox_devices (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    staff_id VARCHAR(64) NOT NULL,
    token_hash BINARY(32) NOT NULL,
    label VARCHAR(80) NOT NULL DEFAULT '',
    remember TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME NULL,
    push_enabled TINYINT(1) NOT NULL DEFAULT 0,
    push_endpoint VARCHAR(2000) NULL,
    push_endpoint_hash BINARY(32) NULL,
    push_p256dh VARCHAR(120) NULL,
    push_auth VARCHAR(40) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_sid_token (token_hash),
    UNIQUE KEY uq_sid_push_endpoint (push_endpoint_hash),
    KEY idx_sid_staff (staff_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE community_chat_messages
    ADD COLUMN IF NOT EXISTS client_message_id CHAR(36) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_ccm_client (room_id, sender_type, sender_id, client_message_id);
