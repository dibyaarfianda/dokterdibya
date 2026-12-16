const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const Service = require('../../services/StockOpnameCountService');
const {
    MAIN_BILL_ITEM_OBAT_ID_SQL,
    ADDITIONAL_BILL_ITEM_OBAT_ID_SQL
} = require('../../services/sunday-clinic/billing-obat-sql');

const STAFF = { id: 'U1', name: 'Staf Uji', isDoctor: false };
const DOCTOR = { id: 'D1', name: 'dr. Uji', isDoctor: true };
const OK = [{ affectedRows: 1, insertId: 501 }];
const SYSTEM_KEYS = [
    'system_qty_at_count', 'anchor_movement_id', 'pending_bill_qty', 'pending_bill_count',
    'draft_sale_qty', 'stock', 'difference', 'quantity_delta'
];

function setup(handlers) {
    const fake = createFakeConnection(handlers);
    mockConnection = fake.connection;
    return fake;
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

const SESSION_LOCK = /FROM stock_opname_sessions WHERE id = \? FOR UPDATE/;
const OBAT_LOCK = /FROM obat WHERE id = \? FOR UPDATE/;
const ITEM_UPDATE = /UPDATE stock_opname_items/;
const WRITE = /^\s*(INSERT|UPDATE)\b/;
const idx = (calls, re) => calls.findIndex((c) => re.test(c.sql));

function saveHandlers({ session = { id: 12, status: 'open', doctor_only: 0 }, obat = { id: 7, stock: 10, default_cost_price: 1000 },
    main = { qty: 0, bills: 0 }, additional = { qty: 0, bills: 0 }, draft = { qty: 0 }, anchor = 555 } = {}) {
    return [
        [SESSION_LOCK, [[session]]],
        [/FROM stock_opname_items WHERE id = \? AND session_id = \?/, [[{ id: 100, obat_id: 7 }]]],
        [/FROM sunday_clinic_additional_billing_items/, [[additional]]],
        [/FROM sunday_clinic_billing_items/, [[main]]],
        [/FROM obat_sale_items/, [[draft]]],
        [OBAT_LOCK, obat ? [[obat]] : [[]]],
        [/MAX\(id\)[\s\S]*FROM stock_movements/, [[{ anchor_movement_id: anchor }]]],
        [ITEM_UPDATE, OK]
    ];
}

describe('saveItemCount', () => {
    test('save stores count-time stock and movement anchor', async () => {
        const { connection, calls } = setup(saveHandlers());
        const result = await Service.saveItemCount(12, 100, { counted_qty: '8', note: ' rak 2 ' }, STAFF, { doctor: false });

        expect(result).toEqual({ id: 100, counted_qty: 8, not_found: false });
        const update = calls.find((c) => ITEM_UPDATE.test(c.sql));
        // counted, not_found, system qty, anchor, bill qty, bill count, draft qty, note, item, session
        expect(update.params).toEqual([8, 0, 10, 555, 0, 0, 0, 'rak 2', 100, 12]);
        expect(update.sql).toMatch(/counted_at = NOW\(\)/);

        const sessionLock = idx(calls, SESSION_LOCK);
        const obatLock = idx(calls, OBAT_LOCK);
        const anchor = idx(calls, /FROM stock_movements/);
        expect(sessionLock).toBe(0);
        expect(obatLock).toBeGreaterThan(sessionLock);
        expect(anchor).toBeGreaterThan(obatLock);
        expect(idx(calls, ITEM_UPDATE)).toBeGreaterThan(anchor);
        expect(calls.some((c) => /UPDATE obat|stock_movements \(|INSERT INTO stock_movements/.test(c.sql))).toBe(false);
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.release).toHaveBeenCalled();
    });

    // REPEATABLE READ: the first non-locking read creates the transaction snapshot. It must come
    // after the obat row lock, or the anchor and the bill snapshot could predate the stock read.
    test('every statement before the obat row lock is a locking read', async () => {
        const { calls } = setup(saveHandlers());
        await Service.saveItemCount(12, 100, { counted_qty: 8 }, STAFF, { doctor: false });
        const obatLock = idx(calls, OBAT_LOCK);
        expect(obatLock).toBeGreaterThan(0);
        const before = calls.slice(0, obatLock);
        expect(before.map((c) => c.sql).join('\n')).toMatch(/FROM stock_opname_items WHERE id = \? AND session_id = \?/);
        for (const call of before) expect(call.sql).toMatch(/\bFOR UPDATE\b|\bLOCK IN SHARE MODE\b/);
        const firstPlainRead = calls.findIndex((c) => /^\s*SELECT\b/.test(c.sql) && !/\bFOR UPDATE\b|\bLOCK IN SHARE MODE\b/.test(c.sql));
        expect(firstPlainRead).toBeGreaterThan(obatLock);
    });

    test('save snapshots confirmed bills from the last 14 days and draft sales', async () => {
        const { calls } = setup(saveHandlers({
            main: { qty: '5', bills: 2 }, additional: { qty: 3, bills: '1' }, draft: { qty: '4' }
        }));
        await Service.saveItemCount(12, 100, { counted_qty: 6 }, STAFF, { doctor: false });
        const update = calls.find((c) => ITEM_UPDATE.test(c.sql));
        expect(update.params.slice(4, 7)).toEqual([8, 3, 4]);
        for (const re of [/FROM sunday_clinic_billing_items/, /FROM sunday_clinic_additional_billing_items/, /FROM obat_sale_items/]) {
            const call = calls.find((c) => re.test(c.sql));
            expect(call.params).toEqual([7]);
            expect(idx(calls, re)).toBeGreaterThan(idx(calls, OBAT_LOCK));
            expect(idx(calls, re)).toBeLessThan(idx(calls, ITEM_UPDATE));
        }
    });

    test('paid, draft, cancelled and old confirmed bills are not counted', async () => {
        const { calls } = setup(saveHandlers());
        await Service.saveItemCount(12, 100, { counted_qty: 6 }, STAFF, { doctor: false });
        const main = calls.find((c) => /FROM sunday_clinic_billing_items/.test(c.sql)).sql;
        const extra = calls.find((c) => /FROM sunday_clinic_additional_billing_items/.test(c.sql)).sql;
        const sales = calls.find((c) => /FROM obat_sale_items/.test(c.sql)).sql;

        for (const sql of [main, extra]) {
            expect(sql).toMatch(/\.status = 'confirmed'/);
            expect(sql).not.toMatch(/'paid'|'draft'|'cancelled'|status IN/);
            expect(sql).toMatch(/\.confirmed_at >= NOW\(\) - INTERVAL 14 DAY/);
            expect(sql).toMatch(/\.item_type = 'obat'/);
            expect(sql).toMatch(/COUNT\(DISTINCT/);
        }
        expect(main).toContain(MAIN_BILL_ITEM_OBAT_ID_SQL);
        expect(extra).toContain(ADDITIONAL_BILL_ITEM_OBAT_ID_SQL);
        expect(sales).toMatch(/s\.status = 'draft'/);
        expect(sales).toMatch(/si\.obat_id = \?/);
    });

    test('rejects malformed counted_qty', async () => {
        for (const bad of ['2.5', '-1', '', null, undefined, 'abc', 1000001, '1000001', 2.5, -1, ' 3', '1e2', true, NaN]) {
            const { calls } = setup(saveHandlers());
            await expectError(
                Service.saveItemCount(12, 100, { counted_qty: bad }, STAFF, { doctor: false }),
                400, 'Jumlah hitungan harus bilangan bulat 0 atau lebih'
            );
            expect(calls.some((c) => ITEM_UPDATE.test(c.sql))).toBe(false);
        }
        // boundaries are accepted
        for (const good of [0, '0', 1000000, '1000000']) {
            const { calls } = setup(saveHandlers());
            await Service.saveItemCount(12, 100, { counted_qty: good }, STAFF, { doctor: false });
            expect(calls.find((c) => ITEM_UPDATE.test(c.sql)).params[0]).toBe(Number(good));
        }
    });

    test('not_found stores zero whatever counted_qty says', async () => {
        const { calls } = setup(saveHandlers());
        const result = await Service.saveItemCount(12, 100, { counted_qty: 'abc', not_found: true }, STAFF, { doctor: false });
        expect(result).toEqual({ id: 100, counted_qty: 0, not_found: true });
        expect(calls.find((c) => ITEM_UPDATE.test(c.sql)).params.slice(0, 3)).toEqual([0, 1, 10]);
    });

    test('saving a count for a deleted obat returns 404', async () => {
        const first = setup(saveHandlers({ obat: null }));
        await expectError(
            Service.saveItemCount(12, 100, { counted_qty: 3 }, STAFF, { doctor: false }),
            404, 'Obat tidak ditemukan'
        );
        expect(first.calls.some((c) => ITEM_UPDATE.test(c.sql))).toBe(false);
        expect(first.connection.rollback).toHaveBeenCalled();

        // The item can still be marked not found, without a system quantity to compare against.
        const second = setup(saveHandlers({ obat: null }));
        const result = await Service.saveItemCount(12, 100, { not_found: true }, STAFF, { doctor: false });
        expect(result).toEqual({ id: 100, counted_qty: 0, not_found: true });
        expect(second.calls.find((c) => ITEM_UPDATE.test(c.sql)).params).toEqual([0, 1, 0, null, 0, 0, 0, null, 100, 12]);
        expect(second.calls.some((c) => /FROM stock_movements|billing_items|obat_sale_items/.test(c.sql))).toBe(false);
    });

    test('save is refused after submit', async () => {
        for (const status of ['submitted', 'closed', 'missed', 'cancelled']) {
            const { calls, connection } = setup(saveHandlers({ session: { id: 12, status, doctor_only: 0 } }));
            await expectError(
                Service.saveItemCount(12, 100, { counted_qty: 3 }, STAFF, { doctor: false }),
                409, 'Sesi sudah dikirim'
            );
            expect(calls.some((c) => OBAT_LOCK.test(c.sql) || ITEM_UPDATE.test(c.sql))).toBe(false);
            expect(connection.rollback).toHaveBeenCalled();
        }
    });

    test('staff cannot save into a doctor_only or scheduled session; the doctor can', async () => {
        for (const session of [{ id: 12, status: 'open', doctor_only: 1 }, { id: 12, status: 'scheduled', doctor_only: 0 }]) {
            const { calls } = setup(saveHandlers({ session }));
            await expectError(
                Service.saveItemCount(12, 100, { counted_qty: 3 }, STAFF, { doctor: false }),
                404, 'Sesi tidak ditemukan'
            );
            expect(calls.some((c) => ITEM_UPDATE.test(c.sql))).toBe(false);
        }
        const { calls } = setup(saveHandlers({ session: { id: 12, status: 'open', doctor_only: 1 } }));
        await Service.saveItemCount(12, 100, { counted_qty: 3 }, DOCTOR, { doctor: true });
        expect(calls.some((c) => ITEM_UPDATE.test(c.sql))).toBe(true);
    });

    test('an item from another session is 404', async () => {
        const handlers = saveHandlers();
        handlers[1] = [/FROM stock_opname_items WHERE id = \? AND session_id = \?/, [[]]];
        const { calls } = setup(handlers);
        await expectError(
            Service.saveItemCount(12, 999, { counted_qty: 3 }, STAFF, { doctor: false }),
            404, 'Item tidak ditemukan'
        );
        expect(calls.some((c) => OBAT_LOCK.test(c.sql) || ITEM_UPDATE.test(c.sql))).toBe(false);
    });
});

describe('getSessionForCounter', () => {
    const leakyItem = {
        id: 100, obat_id: 7, code: 'OB7', name: 'Asam Mefenamat', unit: 'tablet', counted_qty: 4, not_found: 0, note: null,
        system_qty_at_count: 10, anchor_movement_id: 555, pending_bill_qty: 2, pending_bill_count: 1, draft_sale_qty: 1, stock: 9
    };

    function viewHandlers(session) {
        return [
            [/FROM stock_opname_sessions WHERE id = \?/, [[session]]],
            [/FROM stock_opname_items i/, [[leakyItem]]]
        ];
    }

    test('counter view never contains system numbers', async () => {
        const { calls } = setup(viewHandlers({
            id: 12, kind: 'spot', status: 'open', doctor_only: 0, deadline_at: '2026-12-17 23:59:59', week_key: '2026-W51', is_baseline: 0
        }));
        const view = await Service.getSessionForCounter(12, { doctor: false });
        expect(Object.keys(view).sort()).toEqual(['deadline_at', 'id', 'items', 'kind', 'status']);
        expect(Object.keys(view.items[0]).sort()).toEqual(['code', 'counted_qty', 'id', 'name', 'not_found', 'note', 'obat_id', 'unit']);
        expect(view.items[0]).toMatchObject({ counted_qty: 4, not_found: false, name: 'Asam Mefenamat' });
        const text = JSON.stringify(view);
        for (const key of SYSTEM_KEYS) expect(text).not.toContain(key);

        const itemSql = calls.find((c) => /FROM stock_opname_items i/.test(c.sql)).sql;
        expect(itemSql).toMatch(/ORDER BY o\.name/);
        for (const key of SYSTEM_KEYS.filter((k) => k !== 'stock')) expect(itemSql).not.toContain(key);
        expect(itemSql).not.toMatch(/o\.stock\b/);
    });

    test('staff view of a doctor_only session is 404', async () => {
        for (const session of [
            { id: 12, kind: 'doctor', status: 'open', doctor_only: 1 },
            { id: 12, kind: 'spot', status: 'scheduled', doctor_only: 0 },
            { id: 12, kind: 'spot', status: 'submitted', doctor_only: 0 }
        ]) {
            setup(viewHandlers(session));
            await expectError(Service.getSessionForCounter(12, { doctor: false }), 404, 'Sesi tidak ditemukan');
        }
        setup([[/FROM stock_opname_sessions WHERE id = \?/, [[]]]]);
        await expectError(Service.getSessionForCounter(77, { doctor: true }), 404, 'Sesi tidak ditemukan');

        setup(viewHandlers({ id: 12, kind: 'doctor', status: 'open', doctor_only: 1 }));
        const view = await Service.getSessionForCounter(12, { doctor: true });
        expect(view.items).toHaveLength(1);
    });
});

// In-memory request store so supersede/insert behave like the WHERE clauses the service sends.
function submitHandlers({ session = { id: 12, status: 'open', doctor_only: 0 }, items, requests = [], itemSessions = {} }) {
    const store = requests.map((r) => ({ ...r }));
    let nextId = 900;
    const handlers = [
        [SESSION_LOCK, [[session]]],
        [/FROM stock_opname_items\s+WHERE session_id = \?/, [items]],
        [/SELECT[\s\S]*FROM stock_adjustment_requests\s+WHERE obat_id IN \(\?\)[\s\S]*FOR UPDATE/, (params, sql) => {
            const ids = params[0].map(Number);
            const rows = store.filter((r) => ids.includes(r.obat_id)
                && (!/source = 'opname'/.test(sql) || r.source === 'opname')
                && (!/status = 'pending'/.test(sql) || r.status === 'pending'));
            return [rows.map((r) => ({ id: r.id, opname_item_id: r.opname_item_id }))];
        }],
        [/UPDATE stock_adjustment_requests[\s\S]*WHERE id IN \(\?\)/, (params, sql) => {
            const ids = params[params.length - 1];
            let n = 0;
            for (const r of store) {
                if (ids.includes(r.id) && r.status === 'pending') {
                    r.status = 'rejected';
                    r.decision_note = params.find((p) => typeof p === 'string' && p.startsWith('Digantikan'));
                    r.sql = sql;
                    r.params = params;
                    n += 1;
                }
            }
            return [{ affectedRows: n }];
        }],
        [/INSERT INTO stock_adjustment_requests/, (params, sql) => {
            nextId += 1;
            store.push({ id: nextId, status: 'pending', source: 'opname', params, sql });
            return [{ affectedRows: 1, insertId: nextId }];
        }],
        [/SELECT DISTINCT session_id FROM stock_opname_items WHERE id IN \(\?\)/, (params) => {
            const sessions = Array.from(new Set(params[0].map((id) => itemSessions[id]).filter(Boolean)));
            return [sessions.map((s) => ({ session_id: s }))];
        }],
        [/COUNT\(\*\) AS pending[\s\S]*LOCK IN SHARE MODE/, (params) => {
            const sessionId = params[0];
            const pending = store.filter((r) => r.status === 'pending' && r.opname_item_id && itemSessions[r.opname_item_id] === sessionId).length;
            return [[{ pending }]];
        }],
        [/UPDATE stock_opname_sessions SET status = 'closed'/, OK],
        [/UPDATE stock_opname_sessions/, OK]
    ];
    return { handlers, store };
}

const counted = (overrides) => ({ id: 100, obat_id: 7, counted_qty: 8, not_found: 0, system_qty_at_count: 10, note: null, ...overrides });

describe('submitSession', () => {
    test('submit refuses when an item is uncounted', async () => {
        const { handlers } = submitHandlers({
            items: [counted(), counted({ id: 101, obat_id: 8, counted_qty: null }), counted({ id: 102, obat_id: 9, counted_qty: null })]
        });
        const { calls, connection } = setup(handlers);
        await expectError(Service.submitSession(12, STAFF, { doctor: false }), 400, 'Masih ada 2 obat yang belum dihitung');
        expect(calls.some((c) => WRITE.test(c.sql))).toBe(false);
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('submit creates a delta request from the count-time stock', async () => {
        // Stock is 3 now (sales after the count); the request must still be counted - system_at_count.
        const { handlers } = submitHandlers({ items: [counted({ note: 'rak 2' }), counted({ id: 101, obat_id: 8, counted_qty: 5, system_qty_at_count: 5 })] });
        const { calls, connection } = setup(handlers);
        const result = await Service.submitSession(12, STAFF, { doctor: false });

        expect(result).toEqual({ status: 'submitted', requestIds: [901] });
        const inserts = calls.filter((c) => /INSERT INTO stock_adjustment_requests/.test(c.sql));
        expect(inserts).toHaveLength(1);
        const { sql, params } = inserts[0];
        expect(sql).toMatch(/'opname', 'opname'|'opname'[\s\S]*'opname'/);
        expect(sql).toMatch(/'pending'/);
        // obat, delta, note, opname item, stock at request, requester
        expect(params).toEqual([7, -2, 'Opname sesi #12: rak 2', 100, 10, 'U1', 'Staf Uji']);
        expect(calls.some((c) => /FROM obat\b|UPDATE obat|stock_movements/.test(c.sql))).toBe(false);

        const sessionUpdate = calls.find((c) => /UPDATE stock_opname_sessions\s+SET status = \?/.test(c.sql));
        expect(sessionUpdate.params).toEqual(['submitted', 'U1', 'Staf Uji', 0, 12]);
        expect(sessionUpdate.sql).toMatch(/submitted_at = NOW\(\)/);
        expect(sessionUpdate.sql).toMatch(/closed_at = NULL/);
        expect(connection.commit).toHaveBeenCalledTimes(1);
    });

    test('a doctor count is recorded as a doctor count', async () => {
        const { handlers } = submitHandlers({ session: { id: 12, status: 'open', doctor_only: 1 }, items: [counted({ counted_qty: 12 })] });
        const { calls } = setup(handlers);
        const result = await Service.submitSession(12, DOCTOR, { doctor: true });
        expect(result.status).toBe('submitted');
        const insert = calls.find((c) => /INSERT INTO stock_adjustment_requests/.test(c.sql));
        expect(insert.params.slice(0, 3)).toEqual([7, 2, 'Opname sesi #12']);
        const sessionUpdate = calls.find((c) => /UPDATE stock_opname_sessions\s+SET status = \?/.test(c.sql));
        expect(sessionUpdate.params).toEqual(['submitted', 'D1', 'dr. Uji', 1, 12]);
    });

    test('submit with no difference closes the session', async () => {
        const { handlers } = submitHandlers({
            items: [counted({ counted_qty: 10 }), counted({ id: 101, obat_id: 8, counted_qty: 0, not_found: 1, system_qty_at_count: 0 })]
        });
        const { calls } = setup(handlers);
        const result = await Service.submitSession(12, STAFF, { doctor: false });
        expect(result).toEqual({ status: 'closed', requestIds: [] });
        expect(calls.some((c) => /INSERT INTO stock_adjustment_requests/.test(c.sql))).toBe(false);
        const sessionUpdate = calls.find((c) => /UPDATE stock_opname_sessions\s+SET status = \?/.test(c.sql));
        expect(sessionUpdate.params[0]).toBe('closed');
        expect(sessionUpdate.params).toEqual(['closed', 'U1', 'Staf Uji', 0, 12]);
        expect(sessionUpdate.sql).toMatch(/closed_at = NOW\(\)/);
    });

    test('submit is refused for a session that is not open, and hidden sessions are 404 for staff', async () => {
        const { handlers } = submitHandlers({ session: { id: 12, status: 'submitted', doctor_only: 0 }, items: [counted()] });
        setup(handlers);
        await expectError(Service.submitSession(12, STAFF, { doctor: false }), 409, 'Sesi sudah dikirim');

        const hidden = submitHandlers({ session: { id: 12, status: 'open', doctor_only: 1 }, items: [counted()] });
        const { calls } = setup(hidden.handlers);
        await expectError(Service.submitSession(12, STAFF, { doctor: false }), 404, 'Sesi tidak ditemukan');
        expect(calls.some((c) => WRITE.test(c.sql))).toBe(false);
    });

    test('submit supersedes older pending opname requests only', async () => {
        const { handlers, store } = submitHandlers({
            items: [counted({ counted_qty: 9 }), counted({ id: 101, obat_id: 8, counted_qty: 4, system_qty_at_count: 4 })],
            requests: [
                { id: 41, obat_id: 7, source: 'opname', status: 'pending', opname_item_id: 50 }, // old count, session 3
                { id: 42, obat_id: 7, source: 'manual', status: 'pending', opname_item_id: null },
                { id: 43, obat_id: 8, source: 'opname', status: 'pending', opname_item_id: 60 }, // session 4, still has 44
                { id: 44, obat_id: 99, source: 'opname', status: 'pending', opname_item_id: 61 },
                { id: 45, obat_id: 7, source: 'opname', status: 'approved', opname_item_id: 51 }
            ],
            itemSessions: { 50: 3, 51: 3, 60: 4, 61: 4 }
        });
        const { calls } = setup(handlers);
        const result = await Service.submitSession(12, STAFF, { doctor: false });

        const byId = Object.fromEntries(store.map((r) => [r.id, r]));
        expect(byId[41].status).toBe('rejected');
        expect(byId[43].status).toBe('rejected'); // counted again without difference: still superseded
        expect(byId[42].status).toBe('pending');
        expect(byId[44].status).toBe('pending');
        expect(byId[45].status).toBe('approved');
        expect(byId[41].decision_note).toBe('Digantikan hitungan sesi #12');
        expect(byId[41].params).toEqual(expect.arrayContaining(['system', 'Sistem', 'Digantikan hitungan sesi #12']));

        // the new request is not superseded by its own submit
        expect(result.requestIds).toEqual([901]);
        expect(byId[901].status).toBe('pending');
        const supersede = idx(calls, /UPDATE stock_adjustment_requests/);
        expect(supersede).toBeLessThan(idx(calls, /INSERT INTO stock_adjustment_requests/));

        // session 3 has nothing pending left -> closed; session 4 still has request 44
        const closes = calls.filter((c) => /UPDATE stock_opname_sessions SET status = 'closed'/.test(c.sql));
        expect(closes.map((c) => c.params[0])).toEqual([3]);
        expect(closes[0].sql).toMatch(/status = 'submitted'/);
    });
});

describe('closeSessionIfDecided', () => {
    test('closes only when nothing is pending, and only a submitted session', async () => {
        const closing = createFakeConnection([
            [/COUNT\(\*\) AS pending[\s\S]*LOCK IN SHARE MODE/, [[{ pending: 0 }]]],
            [/UPDATE stock_opname_sessions SET status = 'closed'/, OK]
        ]);
        expect(await Service.closeSessionIfDecided(closing.connection, 3)).toEqual({ closed: true });
        const update = closing.calls.find((c) => /UPDATE stock_opname_sessions/.test(c.sql));
        expect(update.sql).toMatch(/closed_at = NOW\(\)/);
        expect(update.sql).toMatch(/AND status = 'submitted'/);
        expect(update.params).toEqual([3]);

        const waiting = createFakeConnection([[/COUNT\(\*\) AS pending/, [[{ pending: 1 }]]]]);
        expect(await Service.closeSessionIfDecided(waiting.connection, 3)).toEqual({ closed: false });
        expect(waiting.calls.some((c) => /UPDATE/.test(c.sql))).toBe(false);
    });
});

describe('requestRecount', () => {
    function recountHandlers(request) {
        return [
            [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, request ? [[request]] : [[]]],
            [/SELECT stock FROM obat WHERE id = \?/, [[{ stock: 9 }]]],
            [/UPDATE stock_adjustment_requests/, OK],
            [/INSERT INTO stock_opname_sessions/, [{ affectedRows: 1, insertId: 77 }]],
            [/INSERT INTO stock_opname_items/, OK],
            [/SELECT session_id FROM stock_opname_items WHERE id = \?/, [[{ session_id: 3 }]]],
            [/COUNT\(\*\) AS pending/, [[{ pending: 0 }]]],
            [/UPDATE stock_opname_sessions SET status = 'closed'/, OK]
        ];
    }
    const pending = { id: 41, obat_id: 7, source: 'opname', status: 'pending', opname_item_id: 50, quantity_delta: -2 };

    test('recount rejects the original and opens a one-item session', async () => {
        const { calls, connection } = setup(recountHandlers(pending));
        const result = await Service.requestRecount(41, { byDoctor: false }, DOCTOR);
        expect(result).toEqual({ sessionId: 77 });

        const reject = calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql));
        expect(reject.sql).toContain("'rejected'");
        expect(reject.params).toEqual([9, 'D1', 'dr. Uji', 'Hitung ulang diminta', 41]);

        const session = calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(session.sql).toContain("'spot'");
        expect(session.sql).toContain("'open'");
        const items = calls.find((c) => /INSERT INTO stock_opname_items/.test(c.sql));
        expect(items.params).toEqual([[[77, 7, 'recount']]]);

        const close = calls.find((c) => /UPDATE stock_opname_sessions SET status = 'closed'/.test(c.sql));
        expect(close.params).toEqual([3]);
        expect(idx(calls, /FOR UPDATE/)).toBe(0);
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(calls.some((c) => /UPDATE obat|stock_movements/.test(c.sql))).toBe(false);
    });

    test('a doctor recount opens a doctor_only session', async () => {
        const { calls } = setup(recountHandlers(pending));
        await Service.requestRecount(41, { byDoctor: true }, DOCTOR);
        const session = calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(session.sql).toContain("'doctor'");
    });

    test('recount refuses decided, manual and missing requests', async () => {
        let fake = setup(recountHandlers({ ...pending, status: 'approved' }));
        await expectError(Service.requestRecount(41, { byDoctor: false }, DOCTOR), 409, 'Pengajuan sudah diputuskan');
        expect(fake.calls.some((c) => WRITE.test(c.sql))).toBe(false);

        fake = setup(recountHandlers({ ...pending, source: 'manual', opname_item_id: null }));
        await expectError(Service.requestRecount(41, { byDoctor: false }, DOCTOR), 400, 'Hitung ulang hanya untuk pengajuan dari opname');
        expect(fake.calls.some((c) => WRITE.test(c.sql))).toBe(false);
        expect(fake.connection.rollback).toHaveBeenCalled();

        setup(recountHandlers(null));
        await expectError(Service.requestRecount(41, { byDoctor: false }, DOCTOR), 404, 'Pengajuan tidak ditemukan');
    });
});
