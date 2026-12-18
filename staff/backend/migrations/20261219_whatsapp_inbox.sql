-- Pesan WhatsApp (read-only inbox): the type of an inbound message, and the delegable permission.
-- Re-runnable. Run BEFORE the code is deployed (the inbox query selects message_type).
-- Rows stored before this change keep body_text NULL and message_type NULL.

SET @wa_sql = IF(
    EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wa_messages' AND COLUMN_NAME = 'message_type'),
    'SELECT 1',
    'ALTER TABLE wa_messages ADD COLUMN message_type VARCHAR(20) NULL');
PREPARE wa_stmt FROM @wa_sql;
EXECUTE wa_stmt;
DEALLOCATE PREPARE wa_stmt;

-- Kelola Akses checks that every delegable permission of the catalog exists in `permissions`.
INSERT IGNORE INTO permissions (name, display_name, category, description)
VALUES ('whatsapp_inbox.view', 'Baca pesan WhatsApp pasien', 'Komunikasi dan Konten',
        'Membaca pesan yang dikirim pasien ke nomor WhatsApp klinik (hanya baca)');
