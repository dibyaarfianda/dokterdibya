const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));

const {
    setBaseline,
    getBaselineAnchors,
    getStockCard,
    getDoctorMismatches
} = require('../../services/StockOpnameBaselineService');

const ACTOR = { id: 'd1', name: 'dr. Dibya', isDoctor: true };
const BASELINE = { id: 7, opens_at: '2026-12-01 06:00:00', closed_at: '2026-12-02 10:00:00' };

// SUM(quantity) over a movement list, honouring the id bounds the service puts in the SQL.
function sumMovements(movements) {
    return (params, sql) => {
        const [obatId, low, high] = params;
        const upper = /id <= \?/.test(sql) ? (id) => id <= high
            : /id < \?/.test(sql) ? (id) => id < high
                : () => true;
        const qty = movements
            .filter((m) => m.obat_id === obatId && m.id > low && upper(m.id))
            .reduce((total, m) => total + m.quantity, 0);
        return [[{ qty: String(qty) }]];
    };
}

const SUM_SQL = /SELECT COALESCE\(SUM\(quantity\), 0\) AS qty FROM stock_movements/;

describe('setBaseline', () => {
    function setupSession(session, items = []) {
        const fake = createFakeConnection([
            [/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [session ? [session] : []]],
            [/FROM stock_opname_items i\s+LEFT JOIN obat o/, [items]],
            [/UPDATE stock_opname_sessions SET is_baseline = 0/, [{ affectedRows: 1 }]],
            [/UPDATE stock_opname_sessions SET is_baseline = 1/, [{ affectedRows: 1 }]]
        ]);
        mockConnection = fake.connection;
        return fake;
    }

    test('only a closed full session can be the baseline', async () => {
        for (const session of [
            { id: 3, kind: 'spot', status: 'closed' },
            { id: 3, kind: 'doctor', status: 'closed' },
            { id: 3, kind: 'full', status: 'submitted' },
            { id: 3, kind: 'full', status: 'open' }
        ]) {
            const { calls, connection } = setupSession(session);
            await expect(setBaseline(3, ACTOR)).rejects.toMatchObject({
                statusCode: 409,
                message: 'Hanya hitung penuh yang sudah selesai yang bisa dijadikan baseline'
            });
            expect(calls.some((c) => /^\s*UPDATE/.test(c.sql))).toBe(false);
            expect(connection.rollback).toHaveBeenCalledTimes(1);
        }
        setupSession(null);
        await expect(setBaseline(99, ACTOR)).rejects.toMatchObject({ statusCode: 404 });
    });

    test('setting a baseline clears the previous one and stores the difference value', async () => {
        const { calls, connection } = setupSession({ id: 3, kind: 'full', status: 'closed' }, [
            { counted_qty: 8, system_qty_at_count: 10, default_cost_price: '1000.00', latest_batch_cost: '900' },
            { counted_qty: 5, system_qty_at_count: 3, default_cost_price: '0', latest_batch_cost: '2500.50' },
            { counted_qty: 4, system_qty_at_count: 4, default_cost_price: '7000', latest_batch_cost: null }
        ]);
        const result = await setBaseline(3, ACTOR);
        expect(result).toEqual({ sessionId: 3, baselineDiffValue: 7001 });

        const clear = calls.findIndex((c) => /SET is_baseline = 0/.test(c.sql));
        const mark = calls.findIndex((c) => /SET is_baseline = 1/.test(c.sql));
        expect(calls[0].sql).toMatch(/FOR UPDATE/);
        expect(calls[clear].sql).toMatch(/WHERE is_baseline = 1 AND id <> \?/);
        expect(calls[clear].params).toEqual([3]);
        expect(mark).toBeGreaterThan(clear);
        expect(calls[mark].params).toEqual([7001, 3]);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });
});

describe('getBaselineAnchors', () => {
    test('anchors use the count-time system stock and movement id', async () => {
        const fake = createFakeConnection([
            [/WHERE is_baseline = 1/, [[BASELINE]]],
            [/FROM stock_opname_items\s+WHERE session_id = \?/, [[
                { obat_id: 1, system_qty_at_count: 10, anchor_movement_id: 100 },
                { obat_id: 2, system_qty_at_count: 0, anchor_movement_id: null }
            ]]]
        ]);
        const result = await getBaselineAnchors(fake.connection);
        expect(result.session).toEqual({ id: 7, closed_at: BASELINE.closed_at });
        expect(result.anchors.get(1)).toEqual({ qty: 10, anchorMovementId: 100 });
        expect(result.anchors.get(2)).toEqual({ qty: 0, anchorMovementId: 0 });
    });

    test('no baseline returns an empty map', async () => {
        const fake = createFakeConnection([[/WHERE is_baseline = 1/, [[]]]]);
        const result = await getBaselineAnchors(fake.connection);
        expect(result.session).toBeNull();
        expect(result.anchors.size).toBe(0);
    });
});

describe('getStockCard', () => {
    const OBAT = { id: 1, code: 'OBT1', name: 'Obat 1', unit: 'tablet', is_active: 1, stock: 12, created_at: '2026-01-01 08:00:00' };
    const MOVEMENTS = [
        { id: 90, obat_id: 1, quantity: 50, movement_type: 'purchase' },
        { id: 101, obat_id: 1, quantity: -2, movement_type: 'sale' },
        { id: 102, obat_id: 1, quantity: 5, movement_type: 'purchase' },
        { id: 103, obat_id: 1, quantity: -1, movement_type: 'sale' }
    ];

    function setupCard({ baseline = null, items = [], obat = OBAT } = {}) {
        const fake = createFakeConnection([
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/, [[]]],
            [/FROM obat WHERE id = \?/, [obat ? [obat] : []]],
            [/WHERE is_baseline = 1/, [baseline ? [baseline] : []]],
            [/FROM stock_opname_items\s+WHERE session_id = \?/, [items]],
            [/COUNT\(\*\) AS total FROM stock_movements/, [[{ total: MOVEMENTS.length }]]],
            [/FROM stock_movements sm\s+LEFT JOIN obat_batches/, (params) => {
                const [, limit, offset] = params;
                const page = MOVEMENTS.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit)
                    .map((m) => ({ ...m, created_at: 'T' + m.id, reference_type: 'x', reference_id: m.id, created_by: 'u', batch_number: null }));
                return [page];
            }],
            [SUM_SQL, sumMovements(MOVEMENTS)],
            [/FROM stock_opname_items i\s+JOIN stock_opname_sessions s/, [[
                { counted_at: '2026-12-01 09:00:00', counted_qty: 10, system_qty_at_count: 10, session_id: 7, kind: 'full' }
            ]]]
        ]);
        mockConnection = fake.connection;
        return fake;
    }

    test('stock card balance runs forward from the baseline', async () => {
        // Baseline: system 10 at anchor 100. Forward: 101 -> 8, 102 -> 13, 103 -> 12.
        setupCard({ baseline: BASELINE, items: [{ obat_id: 1, system_qty_at_count: 10, anchor_movement_id: 100 }] });
        const first = await getStockCard(1, { limit: 2, offset: 0 });
        expect(first.verified).toBe(true);
        expect(first.total).toBe(4);
        expect(first.rows.map((r) => [r.id, r.balance])).toEqual([[103, 12], [102, 13]]);
        expect(first.counts).toEqual([{ counted_at: '2026-12-01 09:00:00', counted_qty: 10, system_qty_at_count: 10, session_id: 7, kind: 'full' }]);

        setupCard({ baseline: BASELINE, items: [{ obat_id: 1, system_qty_at_count: 10, anchor_movement_id: 100 }] });
        const second = await getStockCard(1, { limit: 2, offset: 2 });
        // Row 90 is before the anchor, so it has no verified balance.
        expect(second.rows.map((r) => [r.id, r.balance])).toEqual([[101, 8], [90, null]]);
    });

    test('stock card without baseline is unverified and runs backward', async () => {
        setupCard();
        const page = await getStockCard(1, { limit: 2, offset: 1 });
        expect(page.verified).toBe(false);
        // Stock 12 now; after 102 the stock was 12 - (-1) = 13, after 101 it was 13 - 5 = 8.
        expect(page.rows.map((r) => [r.id, r.balance])).toEqual([[102, 13], [101, 8]]);
        expect(page.obat).toMatchObject({ id: 1, stock: 12 });
    });

    test('stock card of a missing obat is 404', async () => {
        setupCard({ obat: null });
        await expect(getStockCard(5)).rejects.toMatchObject({ statusCode: 404, message: 'Obat tidak ditemukan' });
    });

    test('paging is clamped', async () => {
        const pageParams = async (paging) => {
            const { calls } = setupCard();
            await getStockCard(1, paging);
            return calls.find((c) => /LEFT JOIN obat_batches/.test(c.sql)).params;
        };
        expect(await pageParams({ limit: '9999', offset: '-4' })).toEqual([1, 200, 0]);
        expect(await pageParams({ limit: 'abc', offset: '3' })).toEqual([1, 50, 3]);
        expect(await pageParams({})).toEqual([1, 50, 0]);
    });
});

describe('getDoctorMismatches', () => {
    function pair(doctorItemId, doctorQty, staffQty, { obatId = 1, doctorAnchor = 101, staffAnchor = 100 } = {}) {
        return {
            doctor_item_id: doctorItemId, doctor_session_id: 20, obat_id: obatId, doctor_qty: doctorQty,
            doctor_counted_at: '2026-12-10 10:00:00', doctor_anchor: doctorAnchor,
            staff_session_id: 10, staff_qty: staffQty, staff_counted_at: '2026-12-05 10:00:00', staff_anchor: staffAnchor,
            code: 'OBT' + obatId, name: 'Obat ' + obatId, unit: 'tablet'
        };
    }

    test('doctor count below staff count plus movements is flagged', async () => {
        const movements = [
            { id: 101, obat_id: 1, quantity: -3 },
            { id: 105, obat_id: 1, quantity: -50 }, // after the doctor anchor, ignored
            { id: 101, obat_id: 2, quantity: -3 }
        ];
        const fake = createFakeConnection([
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/, [[]]],
            [/JOIN stock_opname_items st ON st\.obat_id = d\.obat_id/, [[
                pair(1, 5, 10), // expected 10 - 3 = 7, doctor found 5 -> flagged
                pair(1, 5, 4),  // older staff count of the same doctor item, ignored
                pair(2, 7, 10, { obatId: 2 }) // expected 7, doctor found 7 -> fine
            ]]],
            [SUM_SQL, sumMovements(movements)]
        ]);
        mockConnection = fake.connection;

        const flags = await getDoctorMismatches();
        expect(flags).toEqual([expect.objectContaining({
            obat_id: 1, doctor_qty: 5, staff_qty: 10, movements_between: -3, expected_qty: 7
        })]);

        const pairSql = fake.calls.find((c) => /st\.obat_id = d\.obat_id/.test(c.sql)).sql;
        expect(pairSql).toMatch(/ds\.kind = 'doctor'/);
        expect(pairSql).toMatch(/ss\.counted_by_is_doctor = 0/);
        expect(pairSql).toMatch(/st\.counted_qty = st\.system_qty_at_count/);
        expect(pairSql).toMatch(/INTERVAL 14 DAY/);
    });
});
