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

const Service = require('../../services/StockOpnameSessionService');

const STAFF = { id: 'U1', name: 'Staf Uji', isDoctor: false };
const DOCTOR = { id: 'D1', name: 'dr. Uji', isDoctor: true };
const OK = [{ affectedRows: 1, insertId: 501 }];
const NOW = new Date(2026, 11, 16, 10, 0, 0); // Wed 16 Dec 2026, week 51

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

const itemInserts = (calls) => calls.filter((c) => /INSERT INTO stock_opname_items/.test(c.sql));

describe('StockOpnameSessionService', () => {
    test('weekly creation is idempotent', async () => {
        let n = 0;
        const { calls } = setup([
            [/INSERT IGNORE INTO stock_opname_sessions/, () => (n++ === 0 ? [{ affectedRows: 1, insertId: 7 }] : [{ affectedRows: 0, insertId: 0 }])]
        ]);
        const first = await Service.ensureWeeklySpotSession(NOW);
        const second = await Service.ensureWeeklySpotSession(NOW);
        expect(first).toEqual({ created: true, id: 7 });
        expect(second).toEqual({ created: false });
        const params = calls[0].params;
        expect(params).toContain('2026-W51');
        expect(calls[0].sql).toMatch(/'scheduled'/);
        expect(calls[0].sql).toMatch(/'spot'/);
        // opens_at is Monday..Saturday 06:00 of this ISO week, deadline the next day end
        const opensAt = params.find((p) => p instanceof Date);
        expect(opensAt.getHours()).toBe(6);
        expect(opensAt.getDay()).not.toBe(0);
        expect(opensAt.getTime()).toBeGreaterThanOrEqual(new Date(2026, 11, 14, 6).getTime());
        expect(opensAt.getTime()).toBeLessThanOrEqual(new Date(2026, 11, 19, 6).getTime());
    });

    test('opening a scheduled session twice selects items once', async () => {
        let updates = 0;
        const { calls, connection } = setup([
            [/FROM stock_opname_sessions[\s\S]*status = 'scheduled'/, [[{ id: 9 }]]],
            [/UPDATE stock_opname_sessions SET status = 'open'/, () => [{ affectedRows: updates++ === 0 ? 1 : 0 }]],
            [/FROM obat WHERE is_active = 1/, [[{ id: '1' }, { id: '2' }, { id: '3' }]]],
            [/FROM stock_opname_items[\s\S]*counted_at >=/, [[{ obat_id: '2' }]]],
            [/FROM stock_movements/, [[{ obat_id: '3' }]]],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        const first = await Service.openDueSessions(NOW);
        const second = await Service.openDueSessions(NOW);
        expect(first).toEqual({ opened: 1 });
        expect(second).toEqual({ opened: 0 });
        const inserts = itemInserts(calls);
        expect(inserts).toHaveLength(1);
        const rows = inserts[0].params[0];
        expect(rows.map((r) => r[1]).sort()).toEqual([1, 2, 3]);
        expect(rows.every((r) => r[0] === 9)).toBe(true);
        expect(rows.filter((r) => r[2] === 'risk').length).toBe(2);
        expect(connection.rollback).toHaveBeenCalledTimes(0);
    });

    test('only spot sessions become missed', async () => {
        const { calls } = setup([
            [/UPDATE stock_opname_sessions SET status = 'missed'/, [{ affectedRows: 2 }]]
        ]);
        const result = await Service.markMissedSessions(NOW);
        expect(result).toEqual({ missed: 2 });
        expect(calls[0].sql).toMatch(/kind = 'spot'/);
        expect(calls[0].sql).toMatch(/status = 'open'/);
        expect(calls[0].sql).toMatch(/deadline_at < \?/);
        expect(calls[0].params).toEqual([NOW]);
    });

    test('loadRiskIds merges recent diffs and top sold items as numbers', async () => {
        setup([
            [/FROM stock_opname_items[\s\S]*counted_at >=/, [[{ obat_id: '4' }, { obat_id: 5 }]]],
            [/FROM stock_movements/, [[{ obat_id: '5' }, { obat_id: '6' }]]]
        ]);
        expect((await Service.loadRiskIds()).sort()).toEqual([4, 5, 6]);
    });

    test('full session refuses a second open full session', async () => {
        const { calls, connection } = setup([
            [/FROM stock_opname_sessions[\s\S]*kind = 'full'[\s\S]*FOR UPDATE/, [[{ id: 3 }]]]
        ]);
        await expectError(
            Service.createFullSession({ deadlineAt: new Date(2026, 11, 30) }, DOCTOR, NOW),
            409, 'Masih ada hitung penuh yang belum selesai'
        );
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalled();
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
    });

    test('full session refuses a deadline that is not after now', async () => {
        const { calls } = setup([]);
        await expectError(Service.createFullSession({ deadlineAt: NOW }, DOCTOR, NOW), 400, 'Batas waktu harus setelah sekarang');
        await expectError(Service.createFullSession({ deadlineAt: new Date(2026, 11, 1) }, DOCTOR, NOW), 400, 'Batas waktu harus setelah sekarang');
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
    });

    test('full session includes every active obat with reason full', async () => {
        const { calls, connection } = setup([
            [/kind = 'full'[\s\S]*FOR UPDATE/, [[]]],
            [/INSERT INTO stock_opname_sessions/, OK],
            [/FROM obat WHERE is_active = 1/, [[{ id: 1 }, { id: 2 }]]],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        const result = await Service.createFullSession({ deadlineAt: new Date(2026, 11, 30) }, DOCTOR, NOW);
        expect(result).toEqual({ id: 501 });
        expect(itemInserts(calls)[0].params[0]).toEqual([[501, 1, 'full'], [501, 2, 'full']]);
        expect(connection.commit).toHaveBeenCalled();
    });

    test('doctor session is doctor_only and defaults to 5 items', async () => {
        const { calls } = setup([
            [/INSERT INTO stock_opname_sessions/, OK],
            [/FROM obat WHERE is_active = 1/, [Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }))]],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        const result = await Service.createDoctorSession({}, DOCTOR, NOW);
        expect(result).toEqual({ id: 501 });
        const sessionInsert = calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(sessionInsert.sql).toMatch(/'doctor'/);
        expect(sessionInsert.sql).toMatch(/doctor_only[\s\S]*1/);
        const rows = itemInserts(calls)[0].params[0];
        expect(rows).toHaveLength(5);
        expect(new Set(rows.map((r) => r[1])).size).toBe(5);
    });

    test('doctor session validates count and picks named obat', async () => {
        const { calls } = setup([
            [/INSERT INTO stock_opname_sessions/, OK],
            [/FROM obat WHERE id IN/, [[{ id: 4 }, { id: 8 }]]],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        await expectError(Service.createDoctorSession({ count: 51 }, DOCTOR, NOW), 400);
        await Service.createDoctorSession({ obatIds: [4, 8, 4] }, DOCTOR, NOW);
        expect(itemInserts(calls)[0].params[0]).toEqual([[501, 4, 'doctor_pick'], [501, 8, 'doctor_pick']]);
    });

    test('createSpotNow refuses when this week already has one', async () => {
        const { calls, connection } = setup([
            [/FROM stock_opname_sessions[\s\S]*week_key = \?[\s\S]*FOR UPDATE/, [[{ id: 2 }]]]
        ]);
        await expectError(Service.createSpotNow(STAFF, NOW), 409, 'Cek acak minggu ini sudah ada');
        expect(calls[0].params).toContain('2026-W51');
        expect(calls[0].sql).toMatch(/status NOT IN \('missed', 'cancelled'\)/);
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('createSpotNow opens a week-less session until the end of tomorrow', async () => {
        const { calls } = setup([
            [/week_key = \?[\s\S]*FOR UPDATE/, [[]]],
            [/INSERT INTO stock_opname_sessions/, OK],
            [/FROM obat WHERE is_active = 1/, [[{ id: 1 }]]],
            [/FROM stock_opname_items[\s\S]*counted_at >=/, [[]]],
            [/FROM stock_movements/, [[]]],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        expect(await Service.createSpotNow(DOCTOR, NOW)).toEqual({ id: 501 });
        const ins = calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(ins.sql).toMatch(/'spot'/);
        expect(ins.sql).toMatch(/'open'/);
        expect(ins.params.some((p) => p instanceof Date && p.getTime() === new Date(2026, 11, 17, 23, 59, 59).getTime())).toBe(true);
        expect(ins.params).not.toContain('2026-W51');
    });

    test('createRecountSession uses the given connection and never commits', async () => {
        const { calls, connection } = setup([
            [/INSERT INTO stock_opname_sessions/, OK],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        const result = await Service.createRecountSession({ obatId: 12, byDoctor: true }, DOCTOR, connection, NOW);
        expect(result).toEqual({ id: 501 });
        const ins = calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(ins.sql).toMatch(/'doctor'/);
        expect(itemInserts(calls)[0].params[0]).toEqual([[501, 12, 'recount']]);
        expect(connection.commit).not.toHaveBeenCalled();
        expect(connection.release).not.toHaveBeenCalled();

        const second = setup([
            [/INSERT INTO stock_opname_sessions/, OK],
            [/INSERT INTO stock_opname_items/, OK]
        ]);
        await Service.createRecountSession({ obatId: 12, byDoctor: false }, STAFF, second.connection, NOW);
        const ins2 = second.calls.find((c) => /INSERT INTO stock_opname_sessions/.test(c.sql));
        expect(ins2.sql).toMatch(/'spot'/);
        expect(ins2.sql).not.toMatch(/'doctor'/);
    });

    test('cancel refuses a session with a counted item', async () => {
        const { calls, connection } = setup([
            [/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[{ id: 5, status: 'open' }]]],
            [/FROM stock_opname_items[\s\S]*counted_qty IS NOT NULL/, [[{ counted: 1 }]]]
        ]);
        await expectError(Service.cancelSession(5, DOCTOR), 409, 'Sesi sudah mulai dihitung');
        expect(calls.some((c) => /^\s*UPDATE/.test(c.sql))).toBe(false);
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('cancel cancels an untouched open session and refuses a submitted one', async () => {
        const first = setup([
            [/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[{ id: 5, status: 'scheduled' }]]],
            [/counted_qty IS NOT NULL/, [[{ counted: 0 }]]],
            [/UPDATE stock_opname_sessions SET status = 'cancelled'/, [{ affectedRows: 1 }]]
        ]);
        expect(await Service.cancelSession(5, DOCTOR)).toEqual({ id: 5, status: 'cancelled' });
        expect(first.connection.commit).toHaveBeenCalled();

        setup([[/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[{ id: 6, status: 'submitted' }]]]]);
        await expectError(Service.cancelSession(6, DOCTOR), 409, 'Sesi sudah mulai dihitung');
        setup([[/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[]]]]);
        await expectError(Service.cancelSession(7, DOCTOR), 404, 'Sesi tidak ditemukan');
    });

    test('staff list hides scheduled and doctor_only sessions', async () => {
        const { calls } = setup([
            [/FROM stock_opname_sessions s/, [[{ id: 4, kind: 'spot', deadline_at: NOW, item_count: '12', counted_count: '3', is_recount: '0' }, { id: 5, kind: 'spot', deadline_at: NOW, item_count: '1', counted_count: '0', is_recount: '1' }]]]
        ]);
        const rows = await Service.listOpenForStaff();
        expect(calls[0].sql).toMatch(/s\.status = 'open'/);
        expect(calls[0].sql).toMatch(/s\.doctor_only = 0/);
        expect(calls[0].sql).toMatch(/selection_reason = 'recount'/);
        expect(rows).toEqual([
            { id: 4, kind: 'spot', deadline_at: NOW, item_count: 12, counted_count: 3, is_recount: false },
            { id: 5, kind: 'spot', deadline_at: NOW, item_count: 1, counted_count: 0, is_recount: true }
        ]);
    });

    test('doctor list returns every session with totals and diff value', async () => {
        const { calls } = setup([
            [/SELECT COUNT\(\*\) AS total FROM stock_opname_sessions/, [[{ total: 2 }]]],
            [/FROM stock_opname_sessions s/, [[
                { id: 2, status: 'scheduled', opens_at: NOW, item_count: '0', diff_count: '0', diff_value: '0' },
                { id: 1, status: 'closed', opens_at: NOW, item_count: '12', diff_count: '3', diff_value: '45000.50' }
            ]]]
        ]);
        const result = await Service.listForDoctor({ limit: 20, offset: 0 });
        expect(result.total).toBe(2);
        expect(result.rows[0]).toMatchObject({ id: 2, status: 'scheduled', item_count: 0 });
        expect(result.rows[1]).toMatchObject({ id: 1, item_count: 12, diff_count: 3, diff_value: 45000.5 });
        const main = calls.find((c) => /FROM stock_opname_sessions s/.test(c.sql));
        expect(main.sql).toMatch(/ABS\(i\.counted_qty - i\.system_qty_at_count\)/);
        expect(main.sql).toMatch(/default_cost_price > 0/);
        expect(main.params).toEqual([20, 0]);
    });

    test('current week spot status maps session state', async () => {
        setup([[/FROM stock_opname_sessions[\s\S]*week_key = \?/, [[]]], [/week_key IS NULL/, [[]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('none');
        setup([[/week_key = \?/, [[{ status: 'scheduled' }]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('scheduled');
        setup([[/week_key = \?/, [[{ status: 'missed' }]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('missed');
    });

    test('a "cek acak sekarang" session of this ISO week counts when there is no weekly one', async () => {
        let fake = setup([[/week_key = \?/, [[]]], [/week_key IS NULL/, [[{ status: 'open' }]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('open');
        const call = fake.calls.find((c) => /week_key IS NULL/.test(c.sql));
        expect(call.sql).toMatch(/kind = 'spot'/);
        expect(call.sql).toMatch(/status <> 'cancelled'/);
        expect(call.sql).toMatch(/opens_at >= \? AND s\.opens_at < \?/);
        // a recount session is also kind spot without week_key, but it is not a cek acak
        expect(call.sql).toMatch(/NOT EXISTS[\s\S]*selection_reason = 'recount'/);
        // ISO week of Wed 16 Dec 2026: Monday 14 Dec 00:00 up to Monday 21 Dec 00:00 (local, WIB)
        expect(call.params).toEqual([new Date(2026, 11, 14), new Date(2026, 11, 21)]);

        fake = setup([[/week_key = \?/, [[{ status: 'cancelled' }]]], [/week_key IS NULL/, [[{ status: 'closed' }]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('closed');

        fake = setup([[/week_key = \?/, [[{ status: 'scheduled' }]]], [/week_key IS NULL/, [[{ status: 'open' }]]]]);
        expect(await Service.getCurrentWeekSpotStatus(NOW)).toBe('scheduled');
        expect(fake.calls.some((c) => /week_key IS NULL/.test(c.sql))).toBe(false);
    });
    test('doctor detail adds difference and Rupiah value per item', async () => {
        setup([
            [/FROM stock_opname_sessions WHERE id = \?/, [[{ id: 4, kind: 'spot', status: 'submitted' }]]],
            [/FROM stock_opname_items i/, [[
                { id: 1, obat_id: 9, counted_qty: 7, not_found: 0, system_qty_at_count: 10, unit_value: '1500.50', name: 'A' },
                { id: 2, obat_id: 8, counted_qty: null, not_found: 0, system_qty_at_count: null, unit_value: '100', name: 'B' }
            ]]]
        ]);
        const detail = await Service.getSessionDetailForDoctor(4);
        expect(detail.items[0]).toMatchObject({ difference: -3, difference_value: 4501.5, system_qty_at_count: 10 });
        expect(detail.items[1]).toMatchObject({ difference: null, difference_value: null });
    });

    test('doctor detail of an unknown session is 404', async () => {
        setup([[/FROM stock_opname_sessions WHERE id = \?/, [[]]]]);
        await expectError(Service.getSessionDetailForDoctor(99), 404, 'Sesi tidak ditemukan');
    });

    test('baseline info is null without a baseline session', async () => {
        setup([[/is_baseline = 1/, [[]]]]);
        expect(await Service.getBaselineInfo()).toBeNull();
        setup([[/is_baseline = 1/, [[{ id: '3', closed_at: NOW, baseline_diff_value: '1200.00' }]]]]);
        expect(await Service.getBaselineInfo()).toEqual({ id: 3, closed_at: NOW, baseline_diff_value: 1200 });
    });
});
