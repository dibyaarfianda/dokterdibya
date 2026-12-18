'use strict';

const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261219_whatsapp_inbox.sql'), 'utf8');
const flat = sql.replace(/\s+/g, ' ');

describe('whatsapp inbox migration', () => {
    test('adds wa_messages.message_type only when missing', () => {
        expect(sql).toMatch(/INFORMATION_SCHEMA\.COLUMNS/);
        expect(flat).toContain("TABLE_NAME = 'wa_messages' AND COLUMN_NAME = 'message_type'");
        expect(flat).toContain('ALTER TABLE wa_messages ADD COLUMN message_type VARCHAR(20) NULL');
    });

    test('adds the delegable permission row', () => {
        expect(flat).toContain('INSERT IGNORE INTO permissions (name, display_name, category, description)');
        expect(flat).toContain("'whatsapp_inbox.view', 'Baca pesan WhatsApp pasien', 'Komunikasi dan Konten'");
    });

    test('creates no table, drops nothing and clears no stored text', () => {
        expect(sql).not.toMatch(/CREATE TABLE/i);
        expect(sql).not.toMatch(/\bDROP\b/i);
        expect(sql).not.toMatch(/body_text\s*=\s*NULL/i);
    });
});
