const { createFakeConnection, createFakePool } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));

const {
    classifyReconciliationRow,
    getReconciliation
} = require('../../services/DrugAuditReconciliationService');

function row(id, stock, batchTotal, isActive = 1, createdAt = '2026-01-01 08:00:00') {
    return { id, code: 'OBT' + id, name: 'Obat ' + id, unit: 'tablet', is_active: isActive, stock, batch_total: batchTotal, created_at: createdAt };
}

const BASELINE = { id: 7, opens_at: '2026-12-01 06:00:00', closed_at: '2026-12-02 10:00:00' };

// Movement sums are computed from the movement list and the baseline items, like the real query:
// SUM(quantity) of each obat's movements after its item anchor (0 when the obat has no item).
function setup(rows, { baseline = null, items = [], movements = [] } = {}) {
    const fake = createFakeConnection([
        [/START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/, [[]]],
        [/LEFT JOIN obat_batches/, [rows]],
        [/FROM stock_opname_sessions WHERE is_baseline = 1/, [baseline ? [baseline] : []]],
        [/FROM stock_opname_items\s+WHERE session_id = \?/, (params) => {
            expect(params).toEqual([baseline.id]);
            return [items];
        }],
        [/FROM stock_movements sm\s+LEFT JOIN stock_opname_items/, (params) => {
            expect(params).toEqual([baseline.id]);
            const sums = new Map();
            for (const m of movements) {
                const item = items.find((i) => i.obat_id === m.obat_id);
                const anchor = item && item.anchor_movement_id ? item.anchor_movement_id : 0;
                if (m.id > anchor) sums.set(m.obat_id, (sums.get(m.obat_id) || 0) + m.quantity);
            }
            return [Array.from(sums, ([obat_id, qty]) => ({ obat_id, qty: String(qty) }))];
        }]
    ]);
    mockConnection = fake.connection;
    return fake;
}

function baselineItem(obatId, systemQty, countedQty, anchor) {
    return { obat_id: obatId, system_qty_at_count: systemQty, counted_qty: countedQty, anchor_movement_id: anchor };
}

describe('DrugAuditReconciliation', () => {
    test('classification prefers movement mismatch', () => {
        expect(classifyReconciliationRow({ stock: 10, batchTotal: 10, expectedStock: null })).toBe('match');
        expect(classifyReconciliationRow({ stock: 10, batchTotal: 8, expectedStock: null })).toBe('batch_mismatch');
        expect(classifyReconciliationRow({ stock: 10, batchTotal: 10, expectedStock: 9 })).toBe('movement_mismatch');
        expect(classifyReconciliationRow({ stock: 10, batchTotal: 8, expectedStock: 9 })).toBe('movement_mismatch');
    });

    test('inactive obat is never counted as match, but a mismatch still wins', () => {
        expect(classifyReconciliationRow({ stock: 0, batchTotal: 0, expectedStock: null, isActive: false })).toBe('inactive');
        expect(classifyReconciliationRow({ stock: 5, batchTotal: 3, expectedStock: null, isActive: false })).toBe('batch_mismatch');
        expect(classifyReconciliationRow({ stock: 5, batchTotal: 5, expectedStock: null, isActive: true })).toBe('match');
    });

    test('inactive rows get their own count and are left out of onlyMismatch', async () => {
        setup([row(1, 5, '5'), row(2, 0, null, 0), row(3, 4, '1', 0)]);
        const all = await getReconciliation();
        expect(all.rows.map((r) => r.status)).toEqual(['match', 'inactive', 'batch_mismatch']);
        expect(all.summary).toEqual({ total: 3, match: 1, batch_mismatch: 1, movement_mismatch: 0, inactive: 1 });
        setup([row(1, 5, '5'), row(2, 0, null, 0), row(3, 4, '1', 0)]);
        const only = await getReconciliation({ onlyMismatch: true });
        expect(only.rows.map((r) => r.obat_id)).toEqual([3]);
    });

    test('reads inside one consistent snapshot', async () => {
        const { connection, calls } = setup([row(1, 5, '5')]);
        await getReconciliation();
        expect(calls[0].sql).toMatch(/START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/);
        expect(calls[1].sql).toMatch(/LEFT JOIN obat_batches/);
        expect(connection.beginTransaction).not.toHaveBeenCalled();
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.release).toHaveBeenCalledTimes(1);
    });

    test('obat without batch rows reconcile against zero', async () => {
        setup([row(1, 0, null), row(2, 3, null)]);
        const result = await getReconciliation();
        expect(result.baseline).toBeNull();
        expect(result.rows[0]).toMatchObject({ obat_id: 1, batch_total: 0, expected_stock: null, status: 'match' });
        expect(result.rows[1]).toMatchObject({ obat_id: 2, batch_total: 0, status: 'batch_mismatch' });
    });

    test('onlyMismatch filters rows but not the summary', async () => {
        setup([row(1, 5, '5'), row(2, 4, '4'), row(3, 9, '7')]);
        const result = await getReconciliation({ onlyMismatch: true });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].obat_id).toBe(3);
        expect(result.summary).toEqual({ total: 3, match: 2, batch_mismatch: 1, movement_mismatch: 0, inactive: 0 });
    });

    test('expected stock is the baseline count plus later movements', async () => {
        setup([row(1, 12, '12')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 10, 100)],
            movements: [
                { id: 90, obat_id: 1, quantity: 50 },
                { id: 101, obat_id: 1, quantity: -3 },
                { id: 102, obat_id: 1, quantity: 5 }
            ]
        });
        const result = await getReconciliation();
        expect(result.baseline).toEqual({ session_id: 7, closed_at: '2026-12-02 10:00:00' });
        expect(result.rows[0]).toMatchObject({ obat_id: 1, expected_stock: 12, status: 'match' });
    });

    test('a sale between count and approval keeps expected stock equal to real stock', async () => {
        // Counted 8 against system 10 (anchor 100). A sale of 2 (id 101) lands before the doctor
        // approves; approval writes the -2 difference (id 102); a later sale (id 103). Real stock:
        // 10 - 2 - 2 - 1 = 5.
        setup([row(1, 5, '5')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 8, 100)],
            movements: [
                { id: 101, obat_id: 1, quantity: -2 },
                { id: 102, obat_id: 1, quantity: -2 },
                { id: 103, obat_id: 1, quantity: -1 }
            ]
        });
        const result = await getReconciliation();
        expect(result.rows[0]).toMatchObject({ expected_stock: 5, status: 'match' });
    });

    test('an approved difference is not counted twice', async () => {
        // Counted 7 against 10; the approval movement (-3) is after the anchor, so the anchor qty is
        // the count-time system stock, not the counted 7.
        setup([row(1, 7, '7')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 7, 100)],
            movements: [{ id: 101, obat_id: 1, quantity: -3 }]
        });
        const result = await getReconciliation();
        expect(result.rows[0]).toMatchObject({ expected_stock: 7, status: 'match' });
    });

    test('a rejected difference leaves expected stock at the system count', async () => {
        setup([row(1, 10, '10')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 7, 100)],
            movements: []
        });
        const result = await getReconciliation();
        expect(result.rows[0]).toMatchObject({ expected_stock: 10, status: 'match' });
    });

    test('a direct stock edit shows as movement_mismatch', async () => {
        setup([row(1, 15, '15')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 10, 100)],
            movements: [{ id: 101, obat_id: 1, quantity: 2 }]
        });
        const result = await getReconciliation();
        expect(result.rows[0]).toMatchObject({ stock: 15, expected_stock: 12, status: 'movement_mismatch' });
        expect(result.summary.movement_mismatch).toBe(1);
    });

    test('an obat created after the baseline anchors at zero', async () => {
        setup([row(1, 10, '10'), row(2, 4, '4', 1, '2026-12-05 09:00:00'), row(3, 6, '6')], {
            baseline: BASELINE,
            items: [baselineItem(1, 10, 10, 100)],
            movements: [
                { id: 50, obat_id: 2, quantity: 4 },
                { id: 60, obat_id: 3, quantity: 6 }
            ]
        });
        const result = await getReconciliation();
        expect(result.rows[1]).toMatchObject({ obat_id: 2, expected_stock: 4, status: 'match' });
        // Older obat without a baseline item has nothing to compare against.
        expect(result.rows[2]).toMatchObject({ obat_id: 3, expected_stock: null, status: 'match' });
    });

    test('no baseline keeps expected_stock null', async () => {
        const { calls } = setup([row(1, 15, '15')]);
        const result = await getReconciliation();
        expect(result.baseline).toBeNull();
        expect(result.rows[0]).toMatchObject({ expected_stock: null, status: 'match' });
        expect(calls.some((c) => /FROM stock_movements/.test(c.sql))).toBe(false);
    });

    test('baseline and movements are read inside the snapshot', async () => {
        const { connection, calls } = setup([row(1, 10, '10')], {
            baseline: BASELINE, items: [baselineItem(1, 10, 10, 100)], movements: []
        });
        let commitAt = -1;
        connection.commit.mockImplementation(async () => { commitAt = calls.length; });
        await getReconciliation();
        const movementCall = calls.findIndex((c) => /FROM stock_movements sm/.test(c.sql));
        expect(movementCall).toBeGreaterThan(0);
        expect(commitAt).toBe(calls.length);
    });

    test('rolls back and releases on error', async () => {
        const fake = createFakeConnection([
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/, [[]]]
        ]);
        mockConnection = fake.connection;
        await expect(getReconciliation()).rejects.toThrow('Unexpected SQL');
        expect(fake.connection.rollback).toHaveBeenCalledTimes(1);
        expect(fake.connection.release).toHaveBeenCalledTimes(1);
    });
});
