'use strict';

const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261215_whatsapp_patient_notifications.sql'), 'utf8');
const flat = sql.replace(/\s+/g, ' ');

describe('whatsapp patient notifications migration', () => {
    test('wa_messages.status gains queued at the end, keeping the seven old values in order', () => {
        expect(flat).toContain("ALTER TABLE wa_messages MODIFY status ENUM('claimed','sent','delivered','read','failed','skipped','received','queued') NOT NULL");
    });

    test.each([
        ['wa_messages', 'error_code', 'error_code VARCHAR(20) NULL'],
        ['patients', 'wa_consent', 'wa_consent TINYINT(1) NULL'],
        ['patients', 'wa_consent_at', 'wa_consent_at DATETIME NULL'],
        ['patients', 'wa_consent_source', 'wa_consent_source VARCHAR(20) NULL']
    ])('adds %s.%s only when missing', (table, column, definition) => {
        expect(flat).toContain(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'`);
        expect(flat).toContain(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
        expect(sql).toMatch(/INFORMATION_SCHEMA\.COLUMNS/);
    });

    test('creates wa_broadcasts', () => {
        expect(flat).toContain('CREATE TABLE IF NOT EXISTS wa_broadcasts');
        expect(flat).toContain('id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY');
        expect(flat).toContain('announcement_id INT NOT NULL');
        expect(flat).toContain('UNIQUE KEY uq_wa_broadcast_announcement (announcement_id)');
        expect(flat).toContain("status ENUM('sending','done','stopped') NOT NULL DEFAULT 'sending'");
        expect(flat).toContain('total INT NOT NULL DEFAULT 0');
        expect(flat).toContain('created_by VARCHAR(255) NULL');
        expect(flat).toMatch(/created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP/);
        expect(flat).toMatch(/updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP/);
    });

    test('creates wa_auto_replies', () => {
        expect(flat).toContain('CREATE TABLE IF NOT EXISTS wa_auto_replies');
        expect(flat).toContain('phone VARCHAR(20) PRIMARY KEY');
        expect(flat).toContain('replied_at DATETIME NOT NULL');
    });

    test('leaves stored inbound replies alone and never drops anything', () => {
        expect(sql).not.toMatch(/body_text\s*=\s*NULL/i);
        expect(sql).not.toMatch(/\bDROP\b/i);
    });
});
