const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const Service = require('../../services/StockOpnameCountService');

const STAFF = { id: 'U1', name: 'Staf Uji', isDoctor: false };
const OK = [{ affectedRows: 1, insertId: 501 }];
const MISMATCH = 'Jumlah rincian harus sama dengan jumlah hitungan.';

function setup(handlers) {
    const fake = createFakeConnection(handlers);
    mockConnection = fake.connection;
    return fake;
}

function caught(fn) {
    try { fn(); } catch (error) { return error; }
    throw new Error('expected an error');
}

describe('normalizeExpirySplit', () => {
    const { normalizeExpirySplit } = Service;

    test('absent or empty means no split', () => {
        expect(normalizeExpirySplit(undefined, 5)).toEqual([]);
        expect(normalizeExpirySplit(null, 5)).toEqual([]);
        expect(normalizeExpirySplit([], 5)).toEqual([]);
        expect(normalizeExpirySplit([], 0)).toEqual([]);
    });

    test('expiry month is stored as the last day of that month, also in February of a leap year', () => {
        expect(normalizeExpirySplit([
            { quantity: 10, expiry_month: '2027-02' },
            { quantity: 5, expiry_month: '2028-02', batch_number: ' B-7 ' },
            { quantity: 3, expiry_month: '2026-12' },
            { quantity: 2, expiry_month: '2027-04' },
            { quantity: '4', expiry_month: null }
        ], 24)).toEqual([
            { quantity: 10, expiry_date: '2027-02-28', batch_number: null },
            { quantity: 5, expiry_date: '2028-02-29', batch_number: 'B-7' },
            { quantity: 3, expiry_date: '2026-12-31', batch_number: null },
            { quantity: 2, expiry_date: '2027-04-30', batch_number: null },
            { quantity: 4, expiry_date: null, batch_number: null }
        ]);
    });

    test('an expiry month in the past is allowed (expired stock exists)', () => {
        expect(normalizeExpirySplit([{ quantity: 3, expiry_month: '2020-01' }], 3))
            .toEqual([{ quantity: 3, expiry_date: '2020-01-31', batch_number: null }]);
    });

    test('rows with the same expiry are merged, keeping the batch number of the first', () => {
        expect(normalizeExpirySplit([
            { quantity: 4, expiry_month: '2027-03', batch_number: 'A1' },
            { quantity: 2, expiry_month: null },
            { quantity: 6, expiry_month: '2027-03', batch_number: 'A2' },
            { quantity: 1, expiry_month: null, batch_number: 'X' }
        ], 13)).toEqual([
            { quantity: 10, expiry_date: '2027-03-31', batch_number: 'A1' },
            { quantity: 3, expiry_date: null, batch_number: null }
        ]);
    });

    test('the rows must add up to the counted quantity', () => {
        for (const [rows, counted] of [
            [[{ quantity: 4, expiry_month: '2027-03' }], 5],
            [[{ quantity: 4, expiry_month: '2027-03' }, { quantity: 2, expiry_month: '2027-04' }], 5],
            [[{ quantity: 1, expiry_month: null }], 0]
        ]) {
            const error = caught(() => normalizeExpirySplit(rows, counted));
            expect(error).toMatchObject({ statusCode: 400, message: MISMATCH });
        }
    });

    test('at most 10 rows, counted before merging', () => {
        const rows = Array.from({ length: 11 }, () => ({ quantity: 1, expiry_month: '2027-03' }));
        expect(caught(() => normalizeExpirySplit(rows, 11))).toMatchObject({ statusCode: 400, message: 'Rincian maksimal 10 baris' });
        expect(normalizeExpirySplit(rows.slice(0, 10), 10)).toEqual([{ quantity: 10, expiry_date: '2027-03-31', batch_number: null }]);
    });

    test('quantity must be a whole number from 1 to 1000000', () => {
        for (const quantity of [0, -1, 2.5, '2.5', '', null, undefined, 'abc', 1000001, '1e2', true, NaN, ' 3']) {
            const error = caught(() => normalizeExpirySplit([{ quantity, expiry_month: '2027-03' }], 3));
            expect(error.statusCode).toBe(400);
            expect(error.message).not.toBe(MISMATCH);
        }
        expect(normalizeExpirySplit([{ quantity: 1000000, expiry_month: null }], 1000000)[0].quantity).toBe(1000000);
    });

    test('expiry month must be YYYY-MM with a real month and a year from 2000 to 2100, or null', () => {
        for (const expiry_month of ['2027-13', '2027-00', '2027-3', '27-03', '1999-12', '2101-01', '2027-03-31', 'abc', '', 202703]) {
            const error = caught(() => normalizeExpirySplit([{ quantity: 3, expiry_month }], 3));
            expect(error.statusCode).toBe(400);
        }
        expect(normalizeExpirySplit([{ quantity: 3, expiry_month: '2000-01' }], 3)[0].expiry_date).toBe('2000-01-31');
        expect(normalizeExpirySplit([{ quantity: 3, expiry_month: '2100-12' }], 3)[0].expiry_date).toBe('2100-12-31');
        expect(normalizeExpirySplit([{ quantity: 3, expiry_month: null }], 3)[0].expiry_date).toBeNull();
    });

    test('a row without the expiry_month key is refused; "no date" needs an explicit null', () => {
        const error = caught(() => normalizeExpirySplit([{ quantity: 3 }], 3));
        expect(error).toMatchObject({ statusCode: 400, message: 'Pilih bulan kedaluwarsa atau centang Tidak ada tanggal' });
        expect(caught(() => normalizeExpirySplit([{ quantity: 2, expiry_month: null }, { quantity: 1, batch_number: 'A' }], 3)).statusCode).toBe(400);
        expect(caught(() => normalizeExpirySplit([{ quantity: 3, expiry_month: undefined }], 3)).statusCode).toBe(400);
    });

    test('a split that is not a list, a row that is not an object and a too long batch number are refused', () => {
        expect(caught(() => normalizeExpirySplit('3', 3)).statusCode).toBe(400);
        expect(caught(() => normalizeExpirySplit([3], 3)).statusCode).toBe(400);
        expect(caught(() => normalizeExpirySplit([{ quantity: 3, expiry_month: null, batch_number: 'x'.repeat(101) }], 3)).statusCode).toBe(400);
        expect(normalizeExpirySplit([{ quantity: 3, expiry_month: null, batch_number: 'x'.repeat(100) }], 3)[0].batch_number).toHaveLength(100);
    });
});

const SESSION_LOCK = /FROM stock_opname_sessions WHERE id = \? FOR UPDATE/;
const ITEM_UPDATE = /UPDATE stock_opname_items/;
const SPLIT_DELETE = /DELETE FROM stock_opname_item_batches WHERE item_id = \?/;
const SPLIT_INSERT = /INSERT INTO stock_opname_item_batches/;
const idx = (calls, re) => calls.findIndex((c) => re.test(c.sql));

function saveHandlers({ obat = { id: 7, stock: 10, default_cost_price: 1000 } } = {}) {
    return [
        [SESSION_LOCK, [[{ id: 12, status: 'open', doctor_only: 0 }]]],
        [/FROM stock_opname_items WHERE id = \? AND session_id = \?/, [[{ id: 100, obat_id: 7 }]]],
        [/FROM sunday_clinic_additional_billing_items/, [[{ qty: 0, bills: 0 }]]],
        [/FROM sunday_clinic_billing_items/, [[{ qty: 0, bills: 0 }]]],
        [/FROM obat_sale_items/, [[{ qty: 0 }]]],
        [/FROM obat WHERE id = \? FOR UPDATE/, obat ? [[obat]] : [[]]],
        [/MAX\(id\)[\s\S]*FROM stock_movements/, [[{ anchor_movement_id: 555 }]]],
        [/FROM stock_opname_item_photos WHERE item_id = \? LIMIT 1 LOCK IN SHARE MODE/, [[{ id: 31 }]]],
        [ITEM_UPDATE, OK],
        [SPLIT_DELETE, OK],
        [SPLIT_INSERT, OK]
    ];
}

describe('saveItemCount with an expiry split', () => {
    test('replaces the split rows after the count update, in the same transaction', async () => {
        const { connection, calls } = setup(saveHandlers());
        const result = await Service.saveItemCount(12, 100, {
            counted_qty: 8,
            expiry_split: [{ quantity: 5, expiry_month: '2027-03', batch_number: 'A1' }, { quantity: 3, expiry_month: null }]
        }, STAFF, { doctor: false });

        expect(result).toEqual({ id: 100, counted_qty: 8, not_found: false });
        const update = idx(calls, ITEM_UPDATE);
        const del = idx(calls, SPLIT_DELETE);
        const insert = idx(calls, SPLIT_INSERT);
        expect(update).toBeGreaterThan(0);
        expect(del).toBeGreaterThan(update);
        expect(insert).toBeGreaterThan(del);
        expect(calls[del].params).toEqual([100]);
        expect(calls[insert].params).toEqual([[[100, 5, '2027-03-31', 'A1'], [100, 3, null, null]]]);
        expect(calls[insert].sql).toMatch(/\(item_id, quantity, expiry_date, batch_number\)/);
        expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    test('no split removes earlier rows and inserts nothing', async () => {
        for (const body of [{ counted_qty: 8 }, { counted_qty: 8, expiry_split: [] }]) {
            const { calls } = setup(saveHandlers());
            await Service.saveItemCount(12, 100, body, STAFF, { doctor: false });
            expect(idx(calls, SPLIT_DELETE)).toBeGreaterThan(idx(calls, ITEM_UPDATE));
            expect(calls.some((c) => SPLIT_INSERT.test(c.sql))).toBe(false);
        }
    });

    test('a split that does not add up is refused before anything is read or written', async () => {
        const { calls, connection } = setup(saveHandlers());
        await expect(Service.saveItemCount(12, 100, {
            counted_qty: 8, expiry_split: [{ quantity: 5, expiry_month: '2027-03' }]
        }, STAFF, { doctor: false })).rejects.toMatchObject({ statusCode: 400, message: MISMATCH });
        expect(calls).toHaveLength(0);
        expect(connection.commit).not.toHaveBeenCalled();
    });

    test('not_found with a split is refused; counted 0 with a split is refused', async () => {
        for (const body of [
            { not_found: true, expiry_split: [{ quantity: 2, expiry_month: null }] },
            { counted_qty: 0, expiry_split: [{ quantity: 2, expiry_month: null }] }
        ]) {
            const { calls } = setup(saveHandlers());
            await expect(Service.saveItemCount(12, 100, body, STAFF, { doctor: false }))
                .rejects.toMatchObject({ statusCode: 400, message: MISMATCH });
            expect(calls.some((c) => ITEM_UPDATE.test(c.sql) || SPLIT_INSERT.test(c.sql))).toBe(false);
        }
    });

    test('a failed split insert rolls the whole count back', async () => {
        const handlers = saveHandlers();
        handlers[handlers.length - 1] = [SPLIT_INSERT, () => { throw new Error('boom'); }];
        const { connection } = setup(handlers);
        await expect(Service.saveItemCount(12, 100, {
            counted_qty: 2, expiry_split: [{ quantity: 2, expiry_month: null }]
        }, STAFF, { doctor: false })).rejects.toThrow('boom');
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.commit).not.toHaveBeenCalled();
    });
});

describe('getSessionForCounter with expiry splits', () => {
    const SYSTEM_KEYS = ['system_qty_at_count', 'anchor_movement_id', 'pending_bill_qty', 'pending_bill_count',
        'draft_sale_qty', 'stock', 'difference', 'quantity_delta', 'quantity_remaining', 'cost'];
    const items = [
        { id: 100, obat_id: 7, code: 'OB7', name: 'Asam Mefenamat', unit: 'tablet', counted_qty: 8, not_found: 0, note: null, stock: 9 },
        { id: 101, obat_id: 8, code: 'OB8', name: 'Bisoprolol', unit: 'tablet', counted_qty: null, not_found: 0, note: null },
        { id: 102, obat_id: 9, code: 'OB9', name: 'Cefixime', unit: 'kapsul', counted_qty: 3, not_found: 0, note: 'rak' }
    ];

    function viewHandlers() {
        return [
            [/FROM stock_opname_sessions WHERE id = \?/, [[{ id: 12, kind: 'spot', status: 'open', doctor_only: 0, deadline_at: '2026-12-17 23:59:59' }]]],
            [/FROM stock_opname_items i/, [items]],
            [/FROM stock_opname_item_batches/, [[
                { item_id: 100, quantity: 5, expiry_date: new Date('2027-03-31T00:00:00+07:00'), batch_number: 'A1' },
                { item_id: 100, quantity: 3, expiry_date: null, batch_number: null },
                { item_id: 102, quantity: 3, expiry_date: '2028-02-29', batch_number: null }
            ]]],
            [/FROM stock_opname_item_photos/, [[{ id: 31, item_id: 100, uploaded_at: '2026-12-17 09:30:00' }]]],
            [/FROM obat o[\s\S]*obat_batches/, [[
                { obat_id: 7, needs_split: 1 },
                { obat_id: 8, needs_split: 0 },
                { obat_id: 9, needs_split: '0' }
            ]]]
        ];
    }

    test('items carry their split and the needs flag and nothing else new', async () => {
        const { calls } = setup(viewHandlers());
        const view = await Service.getSessionForCounter(12, { doctor: false });
        const allowed = ['code', 'counted_qty', 'expiry_split', 'id', 'name', 'needs_expiry_split', 'not_found', 'note', 'obat_id', 'photos', 'unit'];
        for (const item of view.items) expect(Object.keys(item).sort()).toEqual(allowed);

        expect(view.items[0].expiry_split).toEqual([
            { quantity: 5, expiry_month: '2027-03', batch_number: 'A1' },
            { quantity: 3, expiry_month: null, batch_number: null }
        ]);
        expect(view.items[1].expiry_split).toEqual([]);
        expect(view.items[2].expiry_split).toEqual([{ quantity: 3, expiry_month: '2028-02', batch_number: null }]);
        expect(view.items.map((i) => i.needs_expiry_split)).toEqual([true, false, false]);

        const text = JSON.stringify(view);
        for (const key of SYSTEM_KEYS) expect(text).not.toContain(key);

        // One grouped query for the flag and one for the split rows, not one per item.
        const flagCalls = calls.filter((c) => /FROM obat o[\s\S]*obat_batches/.test(c.sql));
        expect(flagCalls).toHaveLength(1);
        expect(flagCalls[0].params).toEqual([[7, 8, 9]]);
        expect(flagCalls[0].sql).toMatch(/GROUP BY/);
        expect(flagCalls[0].sql).toMatch(/expiry_date IS NULL/);
        const splitCalls = calls.filter((c) => /FROM stock_opname_item_batches/.test(c.sql));
        expect(splitCalls).toHaveLength(1);
        expect(splitCalls[0].params).toEqual([[100, 101, 102]]);
        expect(calls.every((c) => /^\s*SELECT\b/.test(c.sql))).toBe(true);
    });

    test('a session without items makes no split or flag query', async () => {
        const { calls } = setup([
            [/FROM stock_opname_sessions WHERE id = \?/, [[{ id: 12, kind: 'spot', status: 'open', doctor_only: 0 }]]],
            [/FROM stock_opname_items i/, [[]]]
        ]);
        const view = await Service.getSessionForCounter(12, { doctor: false });
        expect(view.items).toEqual([]);
        expect(calls).toHaveLength(2);
    });
});
