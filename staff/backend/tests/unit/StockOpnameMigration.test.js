const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(
    path.join(__dirname, '../../migrations/20261216_stock_opname.sql'),
    'utf8'
);

describe('20261216_stock_opname migration', () => {
    test('creates the session and item tables', () => {
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS stock_opname_sessions');
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS stock_opname_items');
    });

    test('has the extra columns', () => {
        expect(sql).toContain('counted_by_is_doctor');
        expect(sql).toContain('pending_bill_qty');
        expect(sql).toContain('pending_bill_count');
        expect(sql).toContain('draft_sale_qty');
        expect(sql).toMatch(/updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP/);
    });

    test('has the unique and lookup indexes', () => {
        expect(sql).toMatch(/UNIQUE[^,\n]*\(week_key\)/);
        expect(sql).toMatch(/UNIQUE[^,\n]*\(session_id, obat_id\)/);
        expect(sql).toMatch(/\(status, opens_at\)/);
        expect(sql).toMatch(/\(obat_id, counted_at\)/);
    });

    test('indexes stock_adjustment_requests.opname_item_id in its own statement', () => {
        expect(sql).toMatch(/^ALTER TABLE stock_adjustment_requests ADD INDEX IF NOT EXISTS idx_sar_opname_item \(opname_item_id\);$/m);
    });

    test('extends the reason_category ENUM at the end', () => {
        expect(sql).toMatch(/MODIFY\s+reason_category\s+ENUM\(.*'lainnya','dipakai_poli_melinda','dipinjam_melinda'\)\s+NOT NULL/);
    });
});

describe('stock opname permission row', () => {
    test('a migration adds stock_opname.count to permissions', () => {
        const sql = require('fs').readFileSync(
            require('path').join(__dirname, '../../migrations/20261216_stock_opname_permission.sql'), 'utf8');
        expect(sql).toMatch(/INSERT IGNORE INTO permissions/);
        expect(sql).toContain("'stock_opname.count'");
    });
});

describe('20261217_batch_repair migration', () => {
    const repair = fs.readFileSync(path.join(__dirname, '../../migrations/20261217_batch_repair.sql'), 'utf8');

    test('creates the split table and the repair log, idempotent', () => {
        expect(repair).toMatch(/CREATE TABLE IF NOT EXISTS stock_opname_item_batches \(/);
        expect(repair).toMatch(/item_id INT UNSIGNED NOT NULL/);
        expect(repair).toMatch(/expiry_date DATE NULL/);
        expect(repair).toMatch(/batch_number VARCHAR\(100\) NULL/);
        expect(repair).toMatch(/INDEX idx_soib_item \(item_id\)/);
        expect(repair).toMatch(/CREATE TABLE IF NOT EXISTS batch_repair_log \(/);
        expect(repair).toMatch(/before_json LONGTEXT NOT NULL/);
        expect(repair).toMatch(/after_json LONGTEXT NOT NULL/);
        expect(repair).toMatch(/INDEX idx_brl_obat \(obat_id\)/);
    });

    test('adds the repair columns to stock_opname_items only if missing', () => {
        expect(repair).toMatch(/ADD COLUMN IF NOT EXISTS batch_repair_status ENUM\('applied','ignored'\) NULL/);
        expect(repair).toMatch(/ADD COLUMN IF NOT EXISTS batch_repair_at DATETIME NULL/);
        expect(repair).toMatch(/ADD COLUMN IF NOT EXISTS batch_repair_by VARCHAR\(100\) NULL/);
    });

    test('is additive: no DROP, no DELETE, no data change', () => {
        expect(repair).not.toMatch(/\bDROP\b|\bDELETE\b|\bUPDATE\b|\bTRUNCATE\b|\bMODIFY\b/i);
    });
});

describe('20261217_stock_opname_photos migration', () => {
    const photos = fs.readFileSync(path.join(__dirname, '../../migrations/20261217_stock_opname_photos.sql'), 'utf8');

    test('creates the photo table, idempotent, with the key, size and uploader columns', () => {
        expect(photos).toMatch(/CREATE TABLE IF NOT EXISTS stock_opname_item_photos \(/);
        expect(photos).toMatch(/item_id INT UNSIGNED NOT NULL/);
        expect(photos).toMatch(/session_id INT UNSIGNED NOT NULL/);
        expect(photos).toMatch(/r2_key VARCHAR\(255\) NOT NULL/);
        expect(photos).toMatch(/bytes INT UNSIGNED NOT NULL/);
        expect(photos).toMatch(/width SMALLINT UNSIGNED NOT NULL/);
        expect(photos).toMatch(/height SMALLINT UNSIGNED NOT NULL/);
        expect(photos).toMatch(/uploaded_by VARCHAR\(100\) NOT NULL/);
        expect(photos).toMatch(/uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP/);
        expect(photos).toMatch(/INDEX idx_soip_item \(item_id\)/);
        expect(photos).toMatch(/INDEX idx_soip_uploaded \(uploaded_at\)/);
        expect(photos).toMatch(/ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci/);
    });

    test('is additive: no DROP, no DELETE, no data change, no image column', () => {
        expect(photos).not.toMatch(/\bDROP\b|\bDELETE\b|\bUPDATE\b|\bTRUNCATE\b|\bMODIFY\b|\bBLOB\b/i);
    });
});
