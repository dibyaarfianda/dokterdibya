const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261231_staff_inbox_app.sql'), 'utf8');

describe('staff inbox app migration', () => {
    const devices = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS staff_inbox_devices'), sql.indexOf('ALTER TABLE community_chat_messages'));

    test('says it runs before the code', () => {
        expect(sql).toMatch(/^--.*Run BEFORE the code/m);
    });

    test('creates the devices table once with every column', () => {
        const columns = [
            /id INT UNSIGNED NOT NULL AUTO_INCREMENT/,
            /staff_id VARCHAR\(64\) NOT NULL/,
            /token_hash BINARY\(32\) NOT NULL/,
            /label VARCHAR\(80\)/,
            /remember TINYINT\(1\)/,
            /created_at DATETIME/,
            /last_used_at DATETIME/,
            /expires_at DATETIME/,
            /revoked_at DATETIME NULL/,
            /push_enabled TINYINT\(1\) NOT NULL DEFAULT 0/,
            /push_endpoint VARCHAR\(2000\) NULL/,
            /push_endpoint_hash BINARY\(32\) NULL/,
            /push_p256dh VARCHAR\(120\) NULL/,
            /push_auth VARCHAR\(40\) NULL/
        ];
        columns.forEach(column => expect(devices).toMatch(column));
        expect(devices).toMatch(/PRIMARY KEY \(id\)/);
        expect(devices).toMatch(/UNIQUE KEY \w+ \(token_hash\)/);
        expect(devices).toMatch(/UNIQUE KEY \w+ \(push_endpoint_hash\)/);
        expect(devices).toMatch(/KEY \w+ \(staff_id, revoked_at\)/);
    });

    test('adds the resend id to chat messages in a re-runnable way', () => {
        expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS client_message_id CHAR\(36\) CHARACTER SET ascii[\w ]* NULL/);
        expect(sql).toMatch(/ADD UNIQUE INDEX IF NOT EXISTS uq_ccm_client \(room_id, sender_type, sender_id, client_message_id\)/);
    });
});
