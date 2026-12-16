const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const Service = require('../../services/BatchRepairService');

const DOCTOR = { id: 'D1', name: 'dr. Uji', isDoctor: true };
const STALE = 'Rincian ini sudah tidak berlaku. Muat ulang.';
const PENDING = 'Putuskan dulu selisih hitungan ini.';
const REJECTED = 'Selisih hitungan ini ditolak. Hitung ulang obat ini.';
const NEWER_OPEN = 'Ada hitungan lebih baru untuk obat ini yang belum dikirim.';
const INCOMING = 'Ada barang masuk setelah hitungan. Hitung ulang obat ini.';
const MISMATCH = 'Hitungan sudah tidak sesuai stok. Hitung ulang obat ini.';

const at = (hour, minute = 0) => new Date(2026, 11, 16, hour, minute, 0);

function caught(fn) {
    try { fn(); } catch (error) { return error; }
    throw new Error('expected an error');
}

describe('planBatchRepair (pure)', () => {
    const { planBatchRepair } = Service;
    const existing = [
        { id: 2, purchase_date: '2026-02-01', expiry_date: '2026-11-30', quantity_remaining: 15, cost_price: 1100 },
        { id: 1, purchase_date: '2026-01-05', expiry_date: new Date('2027-03-15T00:00:00+07:00'), quantity_remaining: 25, cost_price: 1000 },
        { id: 4, purchase_date: '2026-03-01', expiry_date: '2027-03-20', quantity_remaining: 5, cost_price: 1000 },
        { id: 3, purchase_date: '2025-05-01', expiry_date: null, quantity_remaining: 0, cost_price: 900 },
        { id: 5, purchase_date: '2025-04-01', expiry_date: '2025-12-31', quantity_remaining: -2, cost_price: 900 }
    ];
    const base = { existingBatches: existing, unitCost: 1200, itemId: 100, today: '2026-12-16' };

    test('a row with the expiry month of an existing batch reuses the oldest such batch; others are created or zeroed', () => {
        const plan = planBatchRepair({
            ...base,
            outflowSinceCount: 0,
            split: [
                { quantity: 30, expiry_date: '2027-03-31', batch_number: 'A1' },
                { quantity: 8, expiry_date: '2028-06-30', batch_number: 'N1' },
                { quantity: 2, expiry_date: null, batch_number: null }
            ]
        });
        // batch 1 has no number in this fixture, so the typed A1 is written onto it
        expect(plan.keep).toEqual([{ batchId: 1, quantity: 30, setBatchNumber: 'A1' }, { batchId: 3, quantity: 2 }]);
        expect(plan.create).toEqual([expect.objectContaining({
            quantity: 8, expiry_date: '2028-06-30', batch_number: 'N1', cost_price: 1200
        })]);
        // batch 4 (same month, not the oldest), batch 2 and the negative batch 5 go to 0; batch 3 was 0 already but is reused.
        expect(plan.zero.sort()).toEqual([2, 4, 5]);
    });

    test('outflow is taken from the earliest expiry first, rows without expiry last', () => {
        const plan = planBatchRepair({
            ...base,
            existingBatches: [],
            outflowSinceCount: 12,
            split: [
                { quantity: 5, expiry_date: null, batch_number: null },
                { quantity: 10, expiry_date: '2028-01-31', batch_number: null },
                { quantity: 4, expiry_date: '2027-05-31', batch_number: null }
            ]
        });
        // 4 from 2027-05 (gone), 8 from 2028-01 (2 left), none from the row without expiry.
        expect(plan.create.map((r) => [r.expiry_date, r.quantity])).toEqual([[null, 5], ['2028-01-31', 2]]);
        expect(plan.keep).toEqual([]);
        expect(plan.zero).toEqual([]);
    });

    test('outflow equal to the split leaves nothing; every batch with stock goes to 0', () => {
        const plan = planBatchRepair({ ...base, outflowSinceCount: 3, split: [{ quantity: 3, expiry_date: '2027-03-31', batch_number: null }] });
        expect(plan.keep).toEqual([]);
        expect(plan.create).toEqual([]);
        expect(plan.zero.sort()).toEqual([1, 2, 4, 5]);
    });

    test('an empty split (count 0) sets every batch with stock to 0', () => {
        const plan = planBatchRepair({ ...base, outflowSinceCount: 0, split: [] });
        expect(plan).toMatchObject({ keep: [], create: [] });
        expect(plan.zero.sort()).toEqual([1, 2, 4, 5]);
    });

    test('outflow above the split total is refused', () => {
        const error = caught(() => planBatchRepair({ ...base, outflowSinceCount: 4, split: [{ quantity: 3, expiry_date: null, batch_number: null }] }));
        expect(error).toMatchObject({ statusCode: 409, message: MISMATCH });
    });
});

// ---- applyRepair ----

const ITEM_LOCK = /FROM stock_opname_items i\s+JOIN stock_opname_sessions s[\s\S]*WHERE i\.id = \?[\s\S]*FOR UPDATE/;
const OBAT_LOCK = /FROM obat WHERE id = \? FOR UPDATE/;
const BATCH_LOCK = /FROM obat_batches[\s\S]*FOR UPDATE/;
const WRITE = /^\s*(INSERT|UPDATE|DELETE)\b/;
const idx = (calls, re) => calls.findIndex((c) => re.test(c.sql));

function scenario(over = {}) {
    const s = {
        item: { id: 100, session_id: 12, obat_id: 7, counted_qty: 40, not_found: 0, counted_at: at(9), anchor_movement_id: 500,
            batch_repair_status: null, session_status: 'closed' },
        stock: 35,
        batches: [
            { id: 1, batch_number: 'A1', purchase_date: '2026-01-05', expiry_date: '2027-03-15', quantity_remaining: 25, cost_price: 1000 },
            { id: 2, batch_number: null, purchase_date: '2026-02-01', expiry_date: '2026-11-30', quantity_remaining: 15, cost_price: 1100 }
        ],
        split: [
            { quantity: 30, expiry_date: '2027-03-31', batch_number: 'A1' },
            { quantity: 10, expiry_date: '2028-06-30', batch_number: null }
        ],
        sentCounts: [{ id: 100, counted_at: at(9) }, { id: 90, counted_at: at(8) }],
        openCounts: [],
        requests: [{ id: 31, status: 'approved' }],
        movements: [
            { id: 501, quantity: 40, reference_type: 'stock_adjustment_request', reference_id: 31 },
            { id: 502, quantity: -5, reference_type: 'obat_sale', reference_id: 9 }
        ],
        finalUpdateRows: 1,
        ...over
    };
    let nextBatchId = 60;
    return [
        [ITEM_LOCK, [s.item ? [s.item] : []]],
        [OBAT_LOCK, [[{ id: 7, stock: s.stock, default_cost_price: 1200 }]]],
        [BATCH_LOCK, [s.batches]],
        [/FROM stock_opname_item_batches/, [s.split]],
        [/s\.status IN \('submitted', 'closed'\)/, [s.sentCounts]],
        [/s\.status = 'open'/, [s.openCounts]],
        [/FROM stock_adjustment_requests/, [s.requests]],
        [/FROM stock_movements/, [s.movements]],
        [/UPDATE obat_batches SET quantity_remaining = \?/, [{ affectedRows: 1 }]],
        [/INSERT INTO obat_batches/, () => [{ affectedRows: 1, insertId: nextBatchId++ }]],
        [/INSERT INTO batch_repair_log/, [{ affectedRows: 1, insertId: 3 }]],
        [/UPDATE stock_opname_items/, [{ affectedRows: s.finalUpdateRows }]]
    ];
}

function setup(handlers) {
    const fake = createFakeConnection(handlers);
    mockConnection = fake.connection;
    return fake;
}

async function expectRefused(over, message, statusCode = 409) {
    const { calls, connection } = setup(scenario(over));
    await expect(Service.applyRepair(100, DOCTOR)).rejects.toMatchObject({ statusCode, message });
    expect(calls.some((c) => WRITE.test(c.sql))).toBe(false);
    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
}

describe('applyRepair', () => {
    test('writes the planned batches, a log row and the item status; never obat.stock or a movement', async () => {
        const { calls, connection } = setup(scenario());
        const result = await Service.applyRepair(100, DOCTOR);

        expect(result).toEqual({ item_id: 100, obat_id: 7, kept: 1, created: 1, zeroed: 1 });
        const updates = calls.filter((c) => /UPDATE obat_batches/.test(c.sql)).map((c) => c.params);
        // outflow 5 comes from the 2027-03 row: batch 1 keeps 25 (quantity_purchased at least 25); batch 2 goes to 0.
        expect(updates).toEqual([[25, 25, 1, 7], [0, 2, 7]]);
        const insert = calls.find((c) => /INSERT INTO obat_batches/.test(c.sql));
        expect(insert.sql).toMatch(/\(obat_id, purchase_date, expiry_date, batch_number, cost_price, quantity_purchased, quantity_remaining, notes, created_by\)/);
        expect(insert.params).toEqual([7, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), '2028-06-30', null, 1200, 10, 10, 'Perapian batch, hitungan #100', 'dr. Uji']);

        const log = calls.find((c) => /INSERT INTO batch_repair_log/.test(c.sql));
        expect(log.sql).toMatch(/\(obat_id, opname_item_id, before_json, after_json, actor\)/);
        expect(log.params[0]).toBe(7);
        expect(log.params[1]).toBe(100);
        expect(JSON.parse(log.params[2]).map((b) => [b.id, b.quantity_remaining])).toEqual([[1, 25], [2, 15]]);
        expect(JSON.parse(log.params[3]).map((b) => [b.id, b.quantity_remaining])).toEqual([[1, 25], [2, 0], [60, 10]]);
        expect(log.params[4]).toBe('dr. Uji');

        const status = calls.find((c) => /UPDATE stock_opname_items/.test(c.sql));
        expect(status.sql).toMatch(/batch_repair_status = 'applied'/);
        expect(status.sql).toMatch(/batch_repair_status IS NULL/);
        expect(status.params).toEqual(['dr. Uji', 100]);

        expect(calls.some((c) => /UPDATE obat\s+SET/.test(c.sql))).toBe(false);
        expect(calls.some((c) => /INSERT INTO stock_movements|UPDATE stock_movements|DELETE/.test(c.sql))).toBe(false);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    test('lock order: item and session, then obat, then batches; no plain read before the obat lock', async () => {
        const { calls } = setup(scenario());
        await Service.applyRepair(100, DOCTOR);
        expect(idx(calls, ITEM_LOCK)).toBe(0);
        expect(idx(calls, OBAT_LOCK)).toBe(1);
        expect(idx(calls, BATCH_LOCK)).toBe(2);
        const firstPlainRead = calls.findIndex((c) => /^\s*SELECT\b/.test(c.sql) && !/\bFOR UPDATE\b|\bLOCK IN SHARE MODE\b/.test(c.sql));
        expect(firstPlainRead).toBeGreaterThan(idx(calls, OBAT_LOCK));
    });

    test('a count with no difference has no request and may be applied', async () => {
        const { calls } = setup(scenario({
            requests: [], stock: 40, movements: [],
            split: [{ quantity: 40, expiry_date: '2027-03-31', batch_number: null }]
        }));
        await Service.applyRepair(100, DOCTOR);
        expect(calls.filter((c) => /UPDATE obat_batches/.test(c.sql)).map((c) => c.params)).toEqual([[40, 40, 1, 7], [0, 2, 7]]);
        expect(calls.some((c) => /INSERT INTO obat_batches/.test(c.sql))).toBe(false);
    });

    test('a count of 0 with no split sets every batch to 0 when stock is 0', async () => {
        const item = { ...scenario()[0][1][0][0], counted_qty: 0, not_found: 1 };
        const { calls } = setup(scenario({ item, split: [], stock: 0, requests: [{ id: 31, status: 'approved' }],
            movements: [{ id: 501, quantity: -40, reference_type: 'stock_adjustment_request', reference_id: 31 }] }));
        const result = await Service.applyRepair(100, DOCTOR);
        expect(result).toMatchObject({ kept: 0, created: 0, zeroed: 2 });
        expect(calls.filter((c) => /UPDATE obat_batches/.test(c.sql)).map((c) => c.params)).toEqual([[0, 1, 7], [0, 2, 7]]);
    });

    test('rule 1: missing item is 404; applied, ignored, unsent, not newest or without split is stale', async () => {
        await expectRefused({ item: null }, 'Rincian tidak ditemukan', 404);
        const item = scenario()[0][1][0][0];
        await expectRefused({ item: { ...item, batch_repair_status: 'applied' } }, STALE);
        await expectRefused({ item: { ...item, batch_repair_status: 'ignored' } }, STALE);
        await expectRefused({ item: { ...item, session_status: 'open' } }, STALE);
        await expectRefused({ item: { ...item, counted_qty: null } }, STALE);
        await expectRefused({ sentCounts: [{ id: 100, counted_at: at(9) }, { id: 120, counted_at: at(10) }] }, STALE);
        // same second, higher item id is later
        await expectRefused({ sentCounts: [{ id: 100, counted_at: at(9) }, { id: 101, counted_at: at(9) }] }, STALE);
        await expectRefused({ split: [] }, STALE);
    });

    test('rule 2: a pending or rejected difference is refused', async () => {
        await expectRefused({ requests: [{ id: 31, status: 'pending' }] }, PENDING);
        await expectRefused({ requests: [{ id: 31, status: 'rejected' }] }, REJECTED);
    });

    test('rule 3: a newer count in an open session is refused; an older one is not', async () => {
        await expectRefused({ openCounts: [{ id: 130, counted_at: at(11) }] }, NEWER_OPEN);
        const { connection } = setup(scenario({ openCounts: [{ id: 80, counted_at: at(7) }] }));
        await Service.applyRepair(100, DOCTOR);
        expect(connection.commit).toHaveBeenCalled();
    });

    test('rule 4: stock coming in after the count, other than the own approved difference, is refused', async () => {
        const own = { id: 501, quantity: 40, reference_type: 'stock_adjustment_request', reference_id: 31 };
        await expectRefused({ movements: [own, { id: 503, quantity: 5, reference_type: 'purchase', reference_id: 77 }], stock: 45 }, INCOMING);
        // another request's increase is not the own one
        await expectRefused({ movements: [own, { id: 503, quantity: 5, reference_type: 'stock_adjustment_request', reference_id: 44 }], stock: 45 }, INCOMING);
        // a positive movement of a still-pending own request cannot exist; with a rejected one the text is rule 2
    });

    test('rule 5: stock must equal counted minus what went out since the count', async () => {
        await expectRefused({ stock: 36 }, MISMATCH);
        // a sale larger than the split total
        await expectRefused({ stock: -5, movements: [
            { id: 501, quantity: 40, reference_type: 'stock_adjustment_request', reference_id: 31 },
            { id: 502, quantity: -45, reference_type: 'obat_sale', reference_id: 9 }
        ] }, MISMATCH);
    });

    test('the movement read starts after the anchor; a missing anchor reads from the start', async () => {
        const first = setup(scenario());
        await Service.applyRepair(100, DOCTOR);
        expect(first.calls.find((c) => /FROM stock_movements/.test(c.sql)).params).toEqual([7, 500]);
        const item = { ...scenario()[0][1][0][0], anchor_movement_id: null };
        const second = setup(scenario({ item }));
        await Service.applyRepair(100, DOCTOR);
        expect(second.calls.find((c) => /FROM stock_movements/.test(c.sql)).params).toEqual([7, 0]);
    });

    test('a second apply that lost the race on the status update is refused and rolled back', async () => {
        const { connection } = setup(scenario({ finalUpdateRows: 0 }));
        await expect(Service.applyRepair(100, DOCTOR)).rejects.toMatchObject({ statusCode: 409, message: STALE });
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.commit).not.toHaveBeenCalled();
    });
});

describe('ignoreRepair', () => {
    test('marks the item ignored and touches no batch', async () => {
        const { calls, connection } = setup(scenario());
        await expect(Service.ignoreRepair(100, DOCTOR)).resolves.toEqual({ item_id: 100, status: 'ignored' });
        const update = calls.find((c) => /UPDATE stock_opname_items/.test(c.sql));
        expect(update.sql).toMatch(/batch_repair_status = 'ignored'/);
        expect(update.params).toEqual(['dr. Uji', 100]);
        expect(calls.some((c) => /obat_batches|stock_movements|UPDATE obat\s+SET/.test(c.sql))).toBe(false);
        expect(connection.commit).toHaveBeenCalled();
    });

    test('an already decided or missing item is refused', async () => {
        const item = scenario()[0][1][0][0];
        setup(scenario({ item: { ...item, batch_repair_status: 'applied' } }));
        await expect(Service.ignoreRepair(100, DOCTOR)).rejects.toMatchObject({ statusCode: 409, message: STALE });
        setup(scenario({ item: null }));
        await expect(Service.ignoreRepair(100, DOCTOR)).rejects.toMatchObject({ statusCode: 404 });
    });
});

describe('listRepairCandidates', () => {
    function listHandlers() {
        const candidates = [
            { id: 100, obat_id: 7, session_id: 12, counted_qty: 40, counted_at: at(9), anchor_movement_id: 500 },
            { id: 90, obat_id: 7, session_id: 11, counted_qty: 40, counted_at: at(8), anchor_movement_id: 400 },
            { id: 200, obat_id: 8, session_id: 12, counted_qty: 6, counted_at: at(9), anchor_movement_id: 600 },
            { id: 300, obat_id: 9, session_id: 12, counted_qty: 0, counted_at: at(9), anchor_movement_id: null },
            { id: 400, obat_id: 10, session_id: 12, counted_qty: 0, counted_at: at(9), anchor_movement_id: null }
        ];
        const obat = {
            7: { id: 7, code: 'OB7', name: 'Dumin', unit: 'tablet', stock: 35, default_cost_price: 1200 },
            8: { id: 8, code: 'OB8', name: 'Vosea', unit: 'tablet', stock: 6, default_cost_price: 0 },
            9: { id: 9, code: 'OB9', name: 'Spuit', unit: 'pcs', stock: 0, default_cost_price: 500 },
            10: { id: 10, code: 'OB10', name: 'Kasa', unit: 'pcs', stock: 0, default_cost_price: 500 }
        };
        const batches = {
            7: [{ id: 1, batch_number: 'A1', purchase_date: '2026-01-05', expiry_date: '2027-03-15', quantity_remaining: 25, cost_price: 1000 },
                { id: 2, batch_number: null, purchase_date: '2026-02-01', expiry_date: '2026-11-30', quantity_remaining: 15, cost_price: 1100 }],
            8: [{ id: 5, batch_number: null, purchase_date: '2026-03-01', expiry_date: null, quantity_remaining: 6, cost_price: 700 }],
            9: [{ id: 6, batch_number: null, purchase_date: '2026-03-01', expiry_date: '2027-01-31', quantity_remaining: 4, cost_price: 500 }],
            10: []
        };
        const splits = {
            100: [{ quantity: 30, expiry_date: '2027-03-31', batch_number: 'A1' }, { quantity: 10, expiry_date: '2028-06-30', batch_number: null }],
            90: [{ quantity: 40, expiry_date: '2027-03-31', batch_number: null }],
            200: [{ quantity: 6, expiry_date: '2027-08-31', batch_number: null }]
        };
        const requests = { 100: [{ id: 31, status: 'approved' }], 200: [{ id: 41, status: 'pending' }] };
        const movements = { 7: [{ id: 501, quantity: 40, reference_type: 'stock_adjustment_request', reference_id: 31 },
            { id: 502, quantity: -5, reference_type: 'obat_sale', reference_id: 9 }] };
        return [
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT/, [[]]],
            // the SQL keeps only the newest sent count per drug: item 90 (older count of obat 7) is not returned
            [/batch_repair_status IS NULL/, [candidates.filter((c) => c.id !== 90)]],
            [/s\.status = 'open'/, [[]]],
            [/FROM obat WHERE id = \?/, (params) => [[obat[params[0]]]]],
            [/FROM obat_batches/, (params) => [batches[params[0]]]],
            [/FROM stock_opname_item_batches/, (params) => [splits[params[0]] || []]],
            [/FROM stock_adjustment_requests/, (params) => [requests[params[0]] || []]],
            [/FROM stock_movements/, (params) => [movements[params[0]] || []]]
        ];
    }

    test('lists the newest sent count per drug with current and proposed batches and why it is blocked', async () => {
        const { calls, connection } = setup(listHandlers());
        const list = await Service.listRepairCandidates();
        expect(list.map((c) => c.item_id)).toEqual([100, 200, 300]);

        const [dumin, vosea, spuit] = list;
        expect(dumin).toMatchObject({ item_id: 100, obat_id: 7, code: 'OB7', name: 'Dumin', unit: 'tablet', counted_qty: 40,
            session_id: 12, stock: 35, blocked_reason: null });
        expect(dumin.current_batches.map((b) => [b.id, b.quantity_remaining, b.expiry_date])).toEqual([[1, 25, '2027-03-15'], [2, 15, '2026-11-30']]);
        expect(dumin.proposed.map((b) => [b.batch_id, b.quantity, b.expiry_date])).toEqual([[1, 25, '2027-03-15'], [null, 10, '2028-06-30']]);
        expect(vosea.blocked_reason).toBe(PENDING);
        expect(spuit).toMatchObject({ counted_qty: 0, blocked_reason: null, proposed: [] });

        expect(calls.some((c) => WRITE.test(c.sql))).toBe(false);
        expect(calls.some((c) => /FOR UPDATE|LOCK IN SHARE MODE/.test(c.sql))).toBe(false);
        expect(connection.release).toHaveBeenCalled();
    });
});

// ---- review findings ----

describe('planBatchRepair: which batch a split row reuses (review finding 2)', () => {
    const { planBatchRepair } = Service;
    const base = { outflowSinceCount: 0, unitCost: 1200, itemId: 100, today: '2026-12-16' };
    const month = [
        { id: 11, batch_number: null, purchase_date: '2025-01-01', expiry_date: '2027-03-10', quantity_remaining: 0 },
        { id: 12, batch_number: 'b-77', purchase_date: '2025-06-01', expiry_date: '2027-03-20', quantity_remaining: 0 },
        { id: 13, batch_number: null, purchase_date: '2026-02-01', expiry_date: '2027-03-25', quantity_remaining: 4 },
        { id: 14, batch_number: 'X9', purchase_date: '2026-01-01', expiry_date: '2027-03-05', quantity_remaining: 6 }
    ];

    test('(a) a batch whose number equals the typed one (trimmed, any case) comes first, even at 0', () => {
        const plan = planBatchRepair({ ...base, existingBatches: month, split: [{ quantity: 10, expiry_date: '2027-03-31', batch_number: ' B-77 ' }] });
        expect(plan.keep).toEqual([{ batchId: 12, quantity: 10 }]);
        expect(plan.zero.sort()).toEqual([13, 14]);
    });

    test('(b) otherwise the oldest batch that still holds stock, not an older zero batch', () => {
        const plan = planBatchRepair({ ...base, existingBatches: month, split: [{ quantity: 10, expiry_date: '2027-03-31', batch_number: null }] });
        expect(plan.keep).toEqual([{ batchId: 14, quantity: 10 }]);
        expect(plan.zero).toEqual([13]);
    });

    test('(c) only when no batch of the month holds stock, the newest zero batch', () => {
        const zeros = month.map((b) => ({ ...b, quantity_remaining: 0 }));
        const plan = planBatchRepair({ ...base, existingBatches: zeros, split: [{ quantity: 10, expiry_date: '2027-03-31', batch_number: null }] });
        expect(plan.keep).toEqual([{ batchId: 13, quantity: 10 }]);
        expect(plan.zero).toEqual([]);
    });

    test('no-date rows follow the same order among batches without expiry', () => {
        const noDate = [
            { id: 21, batch_number: null, purchase_date: '2025-01-01', expiry_date: null, quantity_remaining: 0 },
            { id: 22, batch_number: null, purchase_date: '2025-09-01', expiry_date: null, quantity_remaining: 3 },
            { id: 23, batch_number: null, purchase_date: '2025-05-01', expiry_date: null, quantity_remaining: 0 }
        ];
        expect(planBatchRepair({ ...base, existingBatches: noDate, split: [{ quantity: 5, expiry_date: null, batch_number: null }] }).keep)
            .toEqual([{ batchId: 22, quantity: 5 }]);
        const allZero = noDate.map((b) => ({ ...b, quantity_remaining: 0 }));
        expect(planBatchRepair({ ...base, existingBatches: allZero, split: [{ quantity: 5, expiry_date: null, batch_number: null }] }).keep)
            .toEqual([{ batchId: 22, quantity: 5 }]);
    });

    test('a typed number is written onto a reused batch that has none, never over a different one', () => {
        const plan = planBatchRepair({ ...base, existingBatches: month, split: [{ quantity: 10, expiry_date: '2027-03-31', batch_number: 'NEW-1' }] });
        // no batch carries NEW-1: the oldest stocked batch (14, number X9) is reused and keeps X9
        expect(plan.keep).toEqual([{ batchId: 14, quantity: 10 }]);
        const unnumbered = month.filter((b) => b.id !== 14);
        const second = planBatchRepair({ ...base, existingBatches: unnumbered, split: [{ quantity: 10, expiry_date: '2027-03-31', batch_number: 'NEW-1' }] });
        expect(second.keep).toEqual([{ batchId: 13, quantity: 10, setBatchNumber: 'NEW-1' }]);
    });
});

describe('applyRepair: review findings 1, 2 and 4', () => {
    test('a kept batch raised above what it was bought with also raises quantity_purchased; zeroed batches keep theirs', async () => {
        const batches = [
            { id: 1, batch_number: 'A1', purchase_date: '2026-01-05', expiry_date: '2027-03-15', quantity_remaining: 25, quantity_purchased: 20, cost_price: 1000 },
            { id: 2, batch_number: null, purchase_date: '2026-02-01', expiry_date: '2026-11-30', quantity_remaining: 15, quantity_purchased: 50, cost_price: 1100 }
        ];
        const { calls } = setup(scenario({ batches, requests: [], stock: 40, movements: [],
            split: [{ quantity: 30, expiry_date: '2027-03-31', batch_number: 'A1' }, { quantity: 10, expiry_date: '2028-06-30', batch_number: null }] }));
        await Service.applyRepair(100, DOCTOR);
        const updates = calls.filter((c) => /UPDATE obat_batches/.test(c.sql));
        expect(updates[0].sql).toMatch(/quantity_purchased = GREATEST\(COALESCE\(quantity_purchased, 0\), \?\)/);
        expect(updates[0].params).toEqual([30, 30, 1, 7]);
        expect(updates[1].sql).not.toMatch(/quantity_purchased/);
        expect(updates[1].params).toEqual([0, 2, 7]);

        const log = calls.find((c) => /INSERT INTO batch_repair_log/.test(c.sql));
        expect(JSON.parse(log.params[2]).map((b) => [b.id, b.quantity_remaining, b.quantity_purchased])).toEqual([[1, 25, 20], [2, 15, 50]]);
        expect(JSON.parse(log.params[3]).map((b) => [b.id, b.quantity_remaining, b.quantity_purchased])).toEqual([[1, 30, 30], [2, 0, 50], [60, 10, 10]]);
        for (const b of JSON.parse(log.params[3])) expect(b.quantity_remaining).toBeLessThanOrEqual(b.quantity_purchased);
    });

    test('a typed batch number is written onto the reused batch that had none', async () => {
        const batches = [
            { id: 1, batch_number: null, purchase_date: '2026-01-05', expiry_date: '2027-03-15', quantity_remaining: 25, quantity_purchased: 40, cost_price: 1000 }
        ];
        const { calls } = setup(scenario({ batches, requests: [], stock: 40, movements: [],
            split: [{ quantity: 40, expiry_date: '2027-03-31', batch_number: 'LOT-5' }] }));
        await Service.applyRepair(100, DOCTOR);
        const update = calls.find((c) => /UPDATE obat_batches/.test(c.sql));
        expect(update.sql).toMatch(/batch_number = \?/);
        expect(update.params).toEqual([40, 40, 'LOT-5', 1, 7]);
        const log = calls.find((c) => /INSERT INTO batch_repair_log/.test(c.sql));
        expect(JSON.parse(log.params[3])[0]).toMatchObject({ id: 1, batch_number: 'LOT-5', quantity_remaining: 40 });
    });

    test('split rows that do not add up to the count, or rows on a count of 0, are stale; nothing is written', async () => {
        await expectRefused({ split: [{ quantity: 30, expiry_date: '2027-03-31', batch_number: 'A1' }] }, STALE);
        const item = { ...scenario()[0][1][0][0], counted_qty: 0 };
        await expectRefused({ item, stock: 0, split: [{ quantity: 5, expiry_date: null, batch_number: null }] }, STALE);
    });
});

describe('listRepairCandidates: review findings 2 and 6', () => {
    test('the candidate query keeps only the newest sent count per drug in SQL (counted_at, tie -> higher id)', async () => {
        const { calls } = setup([
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT/, [[]]],
            [/batch_repair_status IS NULL/, [[]]]
        ]);
        await Service.listRepairCandidates();
        const query = calls.find((c) => /batch_repair_status IS NULL/.test(c.sql)).sql;
        expect(query).toMatch(/NOT EXISTS/);
        expect(query).toMatch(/n\.obat_id = i\.obat_id/);
        expect(query).toMatch(/n\.id > i\.id/);
        expect(query).toMatch(/ns\.status IN \('submitted', 'closed'\)/);
    });

    test('a reused zero batch is shown in current_batches; proposed rows say existing (id, purchase date, number) or new', async () => {
        const item = { id: 100, obat_id: 7, session_id: 12, counted_qty: 40, counted_at: at(9), anchor_movement_id: 500 };
        const batches = [
            { id: 1, batch_number: 'A1', purchase_date: '2026-01-05', expiry_date: '2027-03-15', quantity_remaining: 40, quantity_purchased: 40, cost_price: 1000 },
            { id: 3, batch_number: null, purchase_date: '2025-04-01', expiry_date: null, quantity_remaining: 0, quantity_purchased: 10, cost_price: 900 }
        ];
        const { calls } = setup([
            [/START TRANSACTION WITH CONSISTENT SNAPSHOT/, [[]]],
            [/batch_repair_status IS NULL/, [[item]]],
            [/s\.status = 'open'/, [[]]],
            [/FROM obat WHERE id = \?/, [[{ id: 7, code: 'OB7', name: 'Dumin', unit: 'tablet', stock: 40, default_cost_price: 1200 }]]],
            [/FROM obat_batches/, [batches]],
            [/FROM stock_opname_item_batches/, [[
                { quantity: 30, expiry_date: '2027-03-31', batch_number: null },
                { quantity: 5, expiry_date: null, batch_number: 'Z-1' },
                { quantity: 5, expiry_date: '2028-06-30', batch_number: 'N-2' }
            ]]],
            [/FROM stock_adjustment_requests/, [[{ id: 31, status: 'approved' }]]],
            [/FROM stock_movements/, [[]]]
        ]);
        const [card] = await Service.listRepairCandidates();
        expect(card.current_batches.map((b) => [b.id, b.quantity_remaining])).toEqual([[1, 40], [3, 0]]);
        expect(card.proposed).toEqual([
            { batch_id: 1, is_existing: true, purchase_date: '2026-01-05', quantity: 30, expiry_date: '2027-03-15', batch_number: 'A1' },
            { batch_id: 3, is_existing: true, purchase_date: '2025-04-01', quantity: 5, expiry_date: null, batch_number: 'Z-1' },
            { batch_id: null, is_existing: false, purchase_date: null, quantity: 5, expiry_date: '2028-06-30', batch_number: 'N-2' }
        ]);
        expect(calls.some((c) => /i\.obat_id IN \(\?\)/.test(c.sql))).toBe(false);
    });
});
