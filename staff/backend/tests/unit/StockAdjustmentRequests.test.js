const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const Service = require('../../services/StockAdjustmentRequestService');

const ACTOR = { id: 'U1', name: 'Staf Uji' };
const OK = [{ affectedRows: 1, insertId: 99 }];

const base = { obat_id: 7, quantity_delta: -3, reason_category: 'rusak', reason_note: 'pecah botol' };

function pendingRequest(overrides = {}) {
    return {
        id: 41, obat_id: 7, batch_id: null, quantity_delta: -3,
        reason_category: 'rusak', status: 'pending', ...overrides
    };
}

function approveHandlers({ request, obat, batches, extra = [] }) {
    return [
        [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [[request]]],
        [/FROM obat WHERE id = \? FOR UPDATE/, obat === null ? [[]] : [[obat]]],
        [/FROM obat_batches[\s\S]*FOR UPDATE/, [batches]],
        [/SELECT cost_price[\s\S]*FROM obat_batches/, [[]]],
        [/INSERT INTO obat_batches/, [{ affectedRows: 1, insertId: 55 }]],
        [/UPDATE obat_batches/, OK],
        [/INSERT INTO stock_movements/, OK],
        [/UPDATE obat SET stock = stock \+ \?/, OK],
        [/UPDATE stock_adjustment_requests/, OK],
        ...extra
    ];
}

function expectError(promise, statusCode, message) {
    return promise.then(
        () => { throw new Error('expected rejection'); },
        (error) => {
            expect(error.statusCode).toBe(statusCode);
            if (message) expect(error.message).toBe(message);
        }
    );
}

describe('normalizeAdjustmentInput', () => {
    test('normalizes a valid manual request', () => {
        expect(Service.normalizeAdjustmentInput({
            obat_id: '7', quantity_delta: '-3', reason_category: 'rusak', reason_note: ' pecah botol '
        })).toEqual({ obatId: 7, batchId: null, quantityDelta: -3, reasonCategory: 'rusak', reasonNote: 'pecah botol' });
    });

    test('rejects malformed quantity_delta', () => {
        for (const bad of ['2.5', '1e2', ' 3', '-0', 0, true, '', null, 'abc', 100001]) {
            let thrown;
            try {
                Service.normalizeAdjustmentInput({ ...base, quantity_delta: bad });
            } catch (e) { thrown = e; }
            expect(thrown && thrown.statusCode).toBe(400);
        }
    });

    test('rejects opname and unknown categories, batch on increases, expiry without batch', () => {
        const run = (patch) => {
            try { Service.normalizeAdjustmentInput({ ...base, ...patch }); } catch (e) { return e; }
            return null;
        };
        let e = run({ reason_category: 'opname' });
        expect([e.statusCode, e.message]).toEqual([400, 'Kategori alasan tidak valid']);
        e = run({ reason_category: 'ngawur' });
        expect([e.statusCode, e.message]).toEqual([400, 'Kategori alasan tidak valid']);
        e = run({ quantity_delta: 2, batch_id: 3 });
        expect([e.statusCode, e.message]).toEqual([400, 'Batch hanya bisa dipilih untuk pengurangan stok']);
        e = run({ reason_category: 'kedaluwarsa' });
        expect([e.statusCode, e.message]).toEqual([400, 'Pilih batch untuk obat kedaluwarsa']);
        e = run({ obat_id: 0 });
        expect([e.statusCode, e.message]).toEqual([400, 'Obat harus dipilih']);
        e = run({ reason_note: '   ' });
        expect([e.statusCode, e.message]).toEqual([400, 'Catatan alasan wajib diisi (maksimal 1000 karakter)']);
        e = run({ quantity_delta: 100001 });
        expect([e.statusCode, e.message]).toEqual([400, 'Jumlah penyesuaian terlalu besar']);
    });
});

describe('Melinda adjustment reasons', () => {
    const run = (patch) => {
        try { return { value: Service.normalizeAdjustmentInput({ ...base, ...patch }) }; } catch (e) { return { error: e }; }
    };

    test('accepts dipakai_poli_melinda for a decrease', () => {
        const r = run({ reason_category: 'dipakai_poli_melinda', quantity_delta: -2 });
        expect(r.error).toBeUndefined();
        expect(r.value.reasonCategory).toBe('dipakai_poli_melinda');
    });

    test('rejects dipakai_poli_melinda for an increase', () => {
        const r = run({ reason_category: 'dipakai_poli_melinda', quantity_delta: 2 });
        expect([r.error.statusCode, r.error.message]).toEqual([400, 'Alasan ini hanya untuk pengurangan stok']);
    });

    test('accepts dipinjam_melinda in both directions', () => {
        expect(run({ reason_category: 'dipinjam_melinda', quantity_delta: -2 }).error).toBeUndefined();
        expect(run({ reason_category: 'dipinjam_melinda', quantity_delta: 2 }).error).toBeUndefined();
    });

    test('still rejects opname for manual requests', () => {
        const r = run({ reason_category: 'opname' });
        expect([r.error.statusCode, r.error.message]).toEqual([400, 'Kategori alasan tidak valid']);
    });
});

describe('createAdjustmentRequest', () => {
    test('create stores a pending request without touching stock', async () => {
        const { connection, calls } = createFakeConnection([
            [/SELECT id, stock FROM obat WHERE id = \?/, [[{ id: 7, stock: 10 }]]],
            [/INSERT INTO stock_adjustment_requests/, [{ insertId: 41 }]]
        ]);
        mockConnection = connection;
        const result = await Service.createAdjustmentRequest(base, ACTOR);
        expect(result).toEqual({ id: 41, status: 'pending' });
        const insert = calls.find((c) => /INSERT INTO stock_adjustment_requests/.test(c.sql));
        expect(insert.params).toEqual(expect.arrayContaining([10, 'U1', 'Staf Uji']));
        expect(calls.some((c) => /UPDATE obat|INSERT INTO stock_movements/.test(c.sql))).toBe(false);
    });
});

describe('approveAdjustmentRequest', () => {
    test('approve applies FIFO deductions in lock order and records the decision', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest(),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [
                { id: 1, quantity_remaining: 2, cost_price: 1000 },
                { id: 2, quantity_remaining: 5, cost_price: 1100 }
            ]
        }));
        mockConnection = connection;
        const result = await Service.approveAdjustmentRequest(41, ACTOR, ' ok ');

        const idx = (re) => calls.findIndex((c) => re.test(c.sql));
        const reqLock = idx(/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/);
        const obatLock = idx(/FROM obat WHERE id = \? FOR UPDATE/);
        const batchLock = idx(/FROM obat_batches[\s\S]*FOR UPDATE/);
        expect(reqLock).toBeGreaterThanOrEqual(0);
        expect(obatLock).toBeGreaterThan(reqLock);
        expect(batchLock).toBeGreaterThan(obatLock);

        const batchUpdates = calls.filter((c) => /UPDATE obat_batches/.test(c.sql)).map((c) => c.params);
        expect(batchUpdates).toEqual([[2, 1, 2], [1, 2, 1]]);

        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movements).toHaveLength(2);
        expect(movements.map((m) => m.params[2])).toEqual([-2, -1]);
        for (const m of movements) {
            expect(m.sql).toContain("'adjustment'");
            expect(m.sql).toContain("'stock_adjustment_request'");
            expect(m.params).toContain(41);
        }

        const stockUpdate = calls.find((c) => /UPDATE obat SET stock = stock \+ \?/.test(c.sql));
        expect(stockUpdate.params[0]).toBe(-3);

        const decision = calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql));
        expect(decision.sql).toContain("'approved'");
        expect(decision.params).toContain(10);
        const json = decision.params.find((p) => typeof p === 'string' && p.startsWith('['));
        expect(Array.isArray(JSON.parse(json))).toBe(true);

        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.release).toHaveBeenCalled();
        expect(result).toMatchObject({ id: 41, status: 'approved', stockAfter: 7 });
    });

    test('approve records the legacy remainder', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ quantity_delta: -6 }),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [{ id: 1, quantity_remaining: 2, cost_price: 1000 }]
        }));
        mockConnection = connection;
        const result = await Service.approveAdjustmentRequest(41, ACTOR, null);
        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        const legacy = movements.filter((c) => c.params[1] === null);
        expect(legacy).toHaveLength(1);
        expect(legacy[0].params[2]).toBe(-4);
        expect(result.status).toBe('approved');
    });

    test('approve refuses to drive stock below zero', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ quantity_delta: -5 }),
            obat: { id: 7, stock: 2, default_cost_price: 1000 },
            batches: []
        }));
        mockConnection = connection;
        await expectError(Service.approveAdjustmentRequest(41, ACTOR, null), 422, 'Stok tidak cukup untuk penyesuaian ini');
        expect(connection.rollback).toHaveBeenCalled();
        expect(calls.some((c) => /UPDATE obat_batches|UPDATE obat SET|INSERT INTO stock_movements|UPDATE stock_adjustment_requests/.test(c.sql))).toBe(false);
    });

    test('approve creates a batch for increases', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ quantity_delta: 4, reason_category: 'lainnya' }),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: []
        }));
        mockConnection = connection;
        await Service.approveAdjustmentRequest(41, ACTOR, null);
        const batchInsert = calls.find((c) => /INSERT INTO obat_batches/.test(c.sql));
        expect(batchInsert.params).toEqual(expect.arrayContaining([4, 'Penyesuaian #41']));
        const movement = calls.find((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movement.params[1]).toBe(55);
        expect(movement.params[2]).toBe(4);
    });

    test('approve on a decided request returns 409', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ status: 'approved' }),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: []
        }));
        mockConnection = connection;
        await expectError(Service.approveAdjustmentRequest(41, ACTOR, null), 409, 'Pengajuan sudah diputuskan');
        expect(connection.rollback).toHaveBeenCalled();
        expect(calls.some((c) => /FROM obat WHERE id = \? FOR UPDATE/.test(c.sql))).toBe(false);
    });

    test('approve on a deleted obat returns 404 and keeps the request pending', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest(),
            obat: null,
            batches: []
        }));
        mockConnection = connection;
        await expectError(Service.approveAdjustmentRequest(41, ACTOR, null), 404, 'Obat tidak ditemukan');
        expect(calls.some((c) => /UPDATE stock_adjustment_requests/.test(c.sql))).toBe(false);
        expect(connection.rollback).toHaveBeenCalled();
    });
});

describe('rejectAdjustmentRequest', () => {
    test('reject requires a note and never writes stock', async () => {
        const empty = createFakeConnection([]);
        mockConnection = empty.connection;
        await expectError(Service.rejectAdjustmentRequest(41, ACTOR, '   '), 400, 'Catatan penolakan wajib diisi');
        expect(empty.calls.length).toBe(0);

        const { connection, calls } = createFakeConnection([
            [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [[pendingRequest()]]],
            [/SELECT stock FROM obat WHERE id = \?/, [[{ stock: 10 }]]],
            [/UPDATE stock_adjustment_requests/, OK]
        ]);
        mockConnection = connection;
        const result = await Service.rejectAdjustmentRequest(41, ACTOR, 'tidak sesuai');
        expect(result).toEqual({ id: 41, status: 'rejected' });
        const update = calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql));
        expect(update.sql).toContain("'rejected'");
        expect(update.params).toContain(10);
        expect(calls.some((c) => /UPDATE obat|stock_movements|UPDATE obat_batches/.test(c.sql))).toBe(false);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });
});

describe('views and listing', () => {
    test('request view computes value and staleness', () => {
        const row = { quantity_delta: -3, default_cost_price: 0, latest_batch_cost: 1100, status: 'pending', age_days: 8 };
        expect(Service.toRequestView(row)).toMatchObject({ value: -3300, is_stale: true });
        expect(Service.toRequestView({ ...row, age_days: 7 }).is_stale).toBe(false);
    });

    test('list rejects unknown status', async () => {
        await expectError(Service.listAdjustmentRequests({ status: 'bogus' }), 400, 'Status tidak valid');
    });

    test('list keeps requests whose obat was deleted', async () => {
        const { connection, calls } = createFakeConnection([
            [/SELECT sar\.\*/, [[]]],
            [/COUNT\(\*\) AS total/, [[{ total: 0 }]]]
        ]);
        mockConnection = connection;
        await Service.listAdjustmentRequests({ status: 'all' });
        const listSql = calls.find((c) => /SELECT sar\.\*/.test(c.sql)).sql;
        const countSql = calls.find((c) => /COUNT\(\*\) AS total/.test(c.sql)).sql;
        expect(listSql).toMatch(/LEFT JOIN obat o ON o\.id = sar\.obat_id/);
        expect(countSql).toMatch(/LEFT JOIN obat o ON o\.id = sar\.obat_id/);
    });
});

describe('opname requests', () => {
    const closeHandlers = (pending) => [
        [/SELECT id, counted_at FROM stock_opname_items WHERE id = \?/, [[]]],
        [/FROM stock_opname_items[\s\S]*JOIN stock_opname_sessions/, [[]]],
        [/SELECT session_id FROM stock_opname_items WHERE id = \?/, [[{ session_id: 3 }]]],
        [/COUNT\(\*\) AS pending[\s\S]*LOCK IN SHARE MODE/, [[{ pending }]]],
        [/UPDATE stock_opname_sessions SET status = 'closed'/, OK]
    ];

    test('approving the last pending opname request closes its session', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ source: 'opname', reason_category: 'opname', opname_item_id: 50, quantity_delta: 2 }),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [],
            extra: closeHandlers(0)
        }));
        mockConnection = connection;
        await Service.approveAdjustmentRequest(41, ACTOR, null);

        const idx = (re) => calls.findIndex((c) => re.test(c.sql));
        const close = calls.find((c) => /UPDATE stock_opname_sessions SET status = 'closed'/.test(c.sql));
        expect(close.params).toEqual([3]);
        expect(idx(/UPDATE stock_opname_sessions/)).toBeGreaterThan(idx(/UPDATE stock_adjustment_requests/));
        expect(calls.find((c) => /SELECT session_id FROM stock_opname_items/.test(c.sql)).params).toEqual([50]);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    const NEWER_COUNT = /FROM stock_opname_items[\s\S]*JOIN stock_opname_sessions/;
    const OWN_COUNT = /SELECT id, counted_at FROM stock_opname_items WHERE id = \?/;
    const at = (hour, minute = 0, second = 0) => new Date(2026, 11, 16, hour, minute, second);
    // The request's own item (id 50) was counted at 10:00.
    const ownCount = [OWN_COUNT, [[{ id: 50, counted_at: at(10) }]]];
    const opnameRequest = () => pendingRequest({ source: 'opname', reason_category: 'opname', opname_item_id: 50, quantity_delta: -3 });

    test('approving an opname request is refused while a LATER unsubmitted count exists', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: opnameRequest(),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [{ id: 1, quantity_remaining: 5, cost_price: 1000 }],
            extra: [ownCount, [NEWER_COUNT, [[{ id: 61, session_id: 8, counted_at: at(11) }]]], ...closeHandlers(0)]
        }));
        mockConnection = connection;
        let error;
        try { await Service.approveAdjustmentRequest(41, ACTOR, null); } catch (e) { error = e; }
        expect(error).toMatchObject({
            statusCode: 409, code: 'NEWER_COUNT_PENDING',
            message: 'Ada hitungan lebih baru untuk obat ini yang belum dikirim (sesi #8). Tunggu sampai sesi itu dikirim.'
        });
        expect(calls.find((c) => OWN_COUNT.test(c.sql)).params).toEqual([50]);
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.commit).not.toHaveBeenCalled();
        expect(calls.some((c) => /UPDATE stock_adjustment_requests|stock_opname_sessions SET/.test(c.sql))).toBe(false);

        const check = calls.find((c) => NEWER_COUNT.test(c.sql));
        expect(check.params).toEqual([7, 50]);
        expect(check.sql).toMatch(/counted_qty IS NOT NULL/);
        expect(check.sql).toMatch(/s\.status = 'open'/);
        expect(check.sql).toMatch(/i\.id <> \?/);
        // checked while the obat row is locked
        const idx = (re) => calls.findIndex((c) => re.test(c.sql));
        expect(idx(NEWER_COUNT)).toBeGreaterThan(idx(/FROM obat WHERE id = \? FOR UPDATE/));
        expect(idx(OWN_COUNT)).toBeGreaterThan(idx(/FROM obat WHERE id = \? FOR UPDATE/));
    });

    test('an unsubmitted count EARLIER than the request does not block its approval', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: opnameRequest(),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [{ id: 1, quantity_remaining: 5, cost_price: 1000 }],
            extra: [ownCount, [NEWER_COUNT, [[{ id: 61, session_id: 8, counted_at: at(9, 59, 59) }]]], ...closeHandlers(0)]
        }));
        mockConnection = connection;
        const result = await Service.approveAdjustmentRequest(41, ACTOR, null);
        expect(result.status).toBe('approved');
        expect(calls.some((c) => NEWER_COUNT.test(c.sql))).toBe(true);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    test('approval goes through when the newer count belongs to a submitted session', async () => {
        const store = [
            { id: 61, obat_id: 7, counted_qty: 4, session_status: 'submitted' },
            { id: 62, obat_id: 7, counted_qty: 4, session_status: 'closed' },
            { id: 63, obat_id: 7, counted_qty: null, session_status: 'open' },
            { id: 50, obat_id: 7, counted_qty: 7, session_status: 'submitted' }
        ];
        const evaluate = (params, sql) => {
            const [obatId, ownItem] = params;
            const rows = store.filter((r) => r.obat_id === obatId
                && (!/counted_qty IS NOT NULL/.test(sql) || r.counted_qty !== null)
                && (!/s\.status = 'open'/.test(sql) || r.session_status === 'open')
                && (!/i\.id <> \?/.test(sql) || r.id !== ownItem));
            return [rows.map((r) => ({ id: r.id, session_id: 9, counted_at: at(11) }))];
        };
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: opnameRequest(),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [{ id: 1, quantity_remaining: 5, cost_price: 1000 }],
            extra: [ownCount, [NEWER_COUNT, evaluate], ...closeHandlers(0)]
        }));
        mockConnection = connection;
        const result = await Service.approveAdjustmentRequest(41, ACTOR, null);
        expect(result.status).toBe('approved');
        expect(calls.some((c) => NEWER_COUNT.test(c.sql))).toBe(true);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    test('manual requests never look for newer counts', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest(),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [{ id: 1, quantity_remaining: 5, cost_price: 1000 }]
        }));
        mockConnection = connection;
        await Service.approveAdjustmentRequest(41, ACTOR, null);
        expect(calls.some((c) => /stock_opname/.test(c.sql))).toBe(false);
    });

    test('approving while another request of the session is pending keeps it open', async () => {
        const { connection, calls } = createFakeConnection(approveHandlers({
            request: pendingRequest({ source: 'opname', reason_category: 'opname', opname_item_id: 50, quantity_delta: 2 }),
            obat: { id: 7, stock: 10, default_cost_price: 1000 },
            batches: [],
            extra: closeHandlers(1)
        }));
        mockConnection = connection;
        await Service.approveAdjustmentRequest(41, ACTOR, null);
        expect(calls.some((c) => /UPDATE stock_opname_sessions/.test(c.sql))).toBe(false);
    });

    test('rejecting the last pending opname request closes its session; manual requests never look', async () => {
        const opname = createFakeConnection([
            [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [[pendingRequest({ source: 'opname', opname_item_id: 50 })]]],
            [/SELECT stock FROM obat WHERE id = \?/, [[{ stock: 10 }]]],
            [/UPDATE stock_adjustment_requests/, OK],
            ...closeHandlers(0)
        ]);
        mockConnection = opname.connection;
        await Service.rejectAdjustmentRequest(41, ACTOR, 'salah hitung');
        expect(opname.calls.some((c) => /UPDATE stock_opname_sessions SET status = 'closed'/.test(c.sql))).toBe(true);

        const manual = createFakeConnection([
            [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [[pendingRequest()]]],
            [/SELECT stock FROM obat WHERE id = \?/, [[{ stock: 10 }]]],
            [/UPDATE stock_adjustment_requests/, OK]
        ]);
        mockConnection = manual.connection;
        await Service.rejectAdjustmentRequest(41, ACTOR, 'tidak sesuai');
        expect(manual.calls.some((c) => /stock_opname/.test(c.sql))).toBe(false);
    });

    test('list marks maybe_unbilled and other_pending_count', async () => {
        const opnameRow = {
            id: 41, obat_id: 7, quantity_delta: -5, status: 'pending', source: 'opname', opname_item_id: 50,
            default_cost_price: 1000, latest_batch_cost: null, age_days: 1,
            pending_bill_qty: 3, pending_bill_count: 2, draft_sale_qty: 2, counted_qty: 5, opname_session_id: 3, other_pending_count: 1
        };
        const { connection, calls } = createFakeConnection([
            [/SELECT sar\.\*/, [[
                opnameRow,
                { ...opnameRow, id: 42, quantity_delta: -6, other_pending_count: 0 },
                { ...opnameRow, id: 43, quantity_delta: 4 },
                { id: 44, obat_id: 8, quantity_delta: -1, status: 'pending', source: 'manual', opname_item_id: null,
                    default_cost_price: 1000, age_days: 0, pending_bill_qty: null, pending_bill_count: null,
                    draft_sale_qty: null, counted_qty: null, opname_session_id: null, other_pending_count: '2' }
            ]]],
            [/COUNT\(\*\) AS total/, [[{ total: 4 }]]]
        ]);
        mockConnection = connection;
        const { rows } = await Service.listAdjustmentRequests({ status: 'pending' });

        expect(rows[0]).toMatchObject({
            source: 'opname', maybe_unbilled: true, other_pending_count: 1,
            pending_bill_qty: 3, pending_bill_count: 2, draft_sale_qty: 2, counted_qty: 5, opname_session_id: 3
        });
        expect(rows[1].maybe_unbilled).toBe(false); // 6 > 3 + 2
        expect(rows[2].maybe_unbilled).toBe(false); // increases are never "unbilled"
        expect(rows[3]).toMatchObject({ maybe_unbilled: false, other_pending_count: 2, pending_bill_qty: null });
        // the route maps rows through toRequestView again
        expect(Service.toRequestView(rows[0])).toEqual(rows[0]);

        const sql = calls.find((c) => /SELECT sar\.\*/.test(c.sql)).sql;
        expect(sql).toMatch(/LEFT JOIN stock_opname_items soi ON soi\.id = sar\.opname_item_id/);
        expect(sql).toMatch(/soi\.session_id AS opname_session_id/);
        expect(sql).toMatch(/soi\.counted_at/);
        expect(sql).toMatch(/other\.obat_id = sar\.obat_id[\s\S]*other\.status = 'pending'[\s\S]*other\.id <> sar\.id/);
    });
});
