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
