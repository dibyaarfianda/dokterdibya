// "Penjualan ini terjadi sebelum hitungan": the approver states that stock written down after the
// count had already left the shelf before it. The difference is then measured against the stock
// of now. Zero left = closed as "Klop", no stock movement; otherwise the request stays pending
// with the smaller difference. Real cases 18 Dec 2026: Vit B12 (-30 -> 0), Astin Force (-13 -> -8).
const fs = require('fs');
const path = require('path');
const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;
jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const mockClose = jest.fn(async () => {});
let mockNewer = false;
jest.mock('../../services/StockOpnameCountService', () => ({
    closeSessionOfItem: (...args) => mockClose(...args),
    isCountedLater: () => mockNewer
}));

const Service = require('../../services/StockAdjustmentRequestService');
const ACTOR = { id: 'D1', name: 'dr. Uji' };
const OK = [{ affectedRows: 1 }];

function handlers({ request, stock, item, moved, openCounts = [] }) {
    return [
        [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [[request]]],
        [/FROM obat WHERE id = \? FOR UPDATE/, [[{ id: 7, stock, default_cost_price: 1000 }]]],
        [/FROM stock_opname_items WHERE id = \? FOR UPDATE/, [item ? [item] : []]],
        [/SELECT id, counted_at FROM stock_opname_items WHERE id = \?/, [[{ id: 5, counted_at: '2026-12-17 21:54:00' }]]],
        [/FROM stock_opname_items i\s+JOIN stock_opname_sessions s/, [openCounts]],
        [/FROM stock_movements WHERE obat_id = \? AND id > \?/, [[moved]]],
        [/UPDATE stock_opname_items/, OK],
        [/UPDATE stock_adjustment_requests/, OK]
    ];
}
const request = (over = {}) => ({ id: 17, obat_id: 7, quantity_delta: -30, source: 'opname', opname_item_id: 5, status: 'pending', reason_note: 'Opname sesi #2', ...over });
const item = (over = {}) => ({ id: 5, counted_qty: 179, system_qty_at_count: 209, anchor_movement_id: 4300, ...over });
function expectError(promise, statusCode, message) {
    return promise.then(() => { throw new Error('expected rejection'); }, (error) => {
        expect(error.statusCode).toBe(statusCode);
        expect(error.message).toBe(message);
    });
}

beforeEach(() => { mockClose.mockClear(); mockNewer = false; });

describe('reconcileLateMovements', () => {
    test('whole difference explained: closed as Klop, no stock write, count baseline moved to now', async () => {
        const { connection, calls } = createFakeConnection(handlers({ request: request(), stock: 179, item: item(), moved: { out_qty: '30', in_qty: '0', last_id: 4320 } }));
        mockConnection = connection;
        const result = await Service.reconcileLateMovements(17, ACTOR);
        expect(result).toEqual({ id: 17, status: 'matched', previousDelta: -30, quantityDelta: 0, stockNow: 179 });
        const itemUpdate = calls.find((c) => /UPDATE stock_opname_items/.test(c.sql));
        expect(itemUpdate.params).toEqual([179, 4320, 5]);
        const reqUpdate = calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql));
        expect(reqUpdate.sql).toMatch(/status = 'rejected'/);
        expect(reqUpdate.params).toEqual([179, 'D1', 'dr. Uji',
            'Klop setelah mutasi dicatat. Mutasi setelah hitungan (keluar 30) dinyatakan terjadi sebelum hitungan oleh dr. Uji. Selisih -30 menjadi 0.', 17]);
        expect(mockClose).toHaveBeenCalledWith(connection, 5);
        expect(calls.some((c) => /UPDATE obat |INSERT INTO stock_movements|obat_batches/.test(c.sql))).toBe(false);
        expect(connection.commit).toHaveBeenCalled();
    });

    test('part explained: stays pending with the new difference', async () => {
        const { connection, calls } = createFakeConnection(handlers({
            request: request({ id: 14, quantity_delta: -13 }), stock: 40,
            item: item({ counted_qty: 32, system_qty_at_count: 45 }), moved: { out_qty: 5, in_qty: 0, last_id: 4321 }
        }));
        mockConnection = connection;
        const result = await Service.reconcileLateMovements(14, ACTOR);
        expect(result).toEqual({ id: 14, status: 'pending', previousDelta: -13, quantityDelta: -8, stockNow: 40 });
        const reqUpdate = calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql));
        expect(reqUpdate.sql).not.toMatch(/status =/);
        expect(reqUpdate.params).toEqual([-8, 40,
            'Opname sesi #2 | Mutasi setelah hitungan (keluar 5) dinyatakan terjadi sebelum hitungan oleh dr. Uji. Selisih -13 menjadi -8.', 14]);
        expect(calls.find((c) => /UPDATE stock_opname_items/.test(c.sql)).params).toEqual([40, 4321, 5]);
        expect(mockClose).not.toHaveBeenCalled();
    });

    test('stock that came in is named too, and the sign can turn', async () => {
        const { connection, calls } = createFakeConnection(handlers({
            request: request({ quantity_delta: -2 }), stock: 9,
            item: item({ counted_qty: 10, system_qty_at_count: 12 }), moved: { out_qty: 4, in_qty: 1, last_id: 9 }
        }));
        mockConnection = connection;
        const result = await Service.reconcileLateMovements(17, ACTOR);
        expect(result.quantityDelta).toBe(1);
        expect(calls.find((c) => /UPDATE stock_adjustment_requests/.test(c.sql)).params[2]).toContain('(keluar 4, masuk 1)');
    });

    test('refused without a movement after the count', async () => {
        const { connection, calls } = createFakeConnection(handlers({ request: request(), stock: 209, item: item(), moved: { out_qty: 0, in_qty: 0, last_id: null } }));
        mockConnection = connection;
        await expectError(Service.reconcileLateMovements(17, ACTOR), 409, 'Tidak ada mutasi setelah hitungan.');
        expect(connection.rollback).toHaveBeenCalled();
        expect(calls.some((c) => /^\s*UPDATE/.test(c.sql))).toBe(false);
    });

    test('refused for a manual request, a decided one and a missing count', async () => {
        let fake = createFakeConnection(handlers({ request: request({ source: 'manual', opname_item_id: null }), stock: 1, item: item(), moved: {} }));
        mockConnection = fake.connection;
        await expectError(Service.reconcileLateMovements(17, ACTOR), 409, 'Hanya untuk pengajuan dari stok opname.');
        fake = createFakeConnection(handlers({ request: request({ status: 'approved' }), stock: 1, item: item(), moved: {} }));
        mockConnection = fake.connection;
        await expectError(Service.reconcileLateMovements(17, ACTOR), 409, 'Pengajuan sudah diputuskan');
        fake = createFakeConnection(handlers({ request: request(), stock: 1, item: null, moved: {} }));
        mockConnection = fake.connection;
        await expectError(Service.reconcileLateMovements(17, ACTOR), 409, 'Hitungan untuk pengajuan ini tidak ditemukan.');
    });

    test('refused while a newer count of the drug is not sent yet', async () => {
        mockNewer = true;
        const { connection } = createFakeConnection(handlers({
            request: request(), stock: 179, item: item(), moved: { out_qty: 30, in_qty: 0, last_id: 1 },
            openCounts: [{ id: 9, session_id: 4, counted_at: '2026-12-18 10:00:00' }]
        }));
        mockConnection = connection;
        await expectError(Service.reconcileLateMovements(17, ACTOR), 409,
            'Ada hitungan lebih baru untuk obat ini yang belum dikirim (sesi #4). Tunggu sampai sesi itu dikirim.');
    });

    test('locks in the approve order: request, obat, then the count', async () => {
        const { connection, calls } = createFakeConnection(handlers({ request: request(), stock: 179, item: item(), moved: { out_qty: 30, in_qty: 0, last_id: 4320 } }));
        mockConnection = connection;
        await Service.reconcileLateMovements(17, ACTOR);
        const order = calls.filter((c) => /FOR UPDATE/.test(c.sql)).map((c) => (c.sql.match(/FROM (\w+)/) || [])[1]);
        expect(order).toEqual(['stock_adjustment_requests', 'obat', 'stock_opname_items']);
    });
});

describe('route and page', () => {
    const route = fs.readFileSync(path.join(__dirname, '../../routes/drug-audit.js'), 'utf8');
    const pub = path.join(__dirname, '../../../public/scripts/pages');
    const opnameSrc = fs.readFileSync(path.join(pub, 'drug-audit-opname.js'), 'utf8').replace(/\r\n/g, '\n');
    const pageSrc = fs.readFileSync(path.join(pub, 'drug-audit-page.js'), 'utf8').replace(/\r\n/g, '\n');

    test('the route is for the approving accounts only', () => {
        expect(route).toMatch(/router\.post\('\/adjustment-requests\/:id\/late-movements', verifyToken, requireDoctorRole,/);
        expect(route).toContain('reconcileLateMovements(id, actorFromRequest(req))');
    });

    test('the button shows only with the warning, asks first and is exported', () => {
        const actions = opnameSrc.slice(opnameSrc.indexOf('export function renderOpnameRequestActions('), opnameSrc.indexOf('export function renderOpnameRequestActions(') + 900);
        expect(actions).toMatch(/afterCountWarning\(r\)/);
        expect(actions).toContain('window.reconcileDrugAuditLate(');
        expect(actions).toContain('terjadi sebelum hitungan');
        const fn = pageSrc.slice(pageSrc.indexOf('async function reconcileDrugAuditLate('), pageSrc.indexOf('window.getDrugAuditLoadedRequest'));
        expect(fn).toContain('window.confirm(');
        expect(fn).toContain("postDecision(r.id, 'late-movements')");
        expect(pageSrc).toContain('window.reconcileDrugAuditLate = reconcileDrugAuditLate;');
    });

    test('a request closed this way shows "Klop", not "Ditolak"', () => {
        expect(pageSrc).toMatch(/Klop setelah mutasi dicatat/);
        expect(pageSrc).toContain("'Klop'");
    });
});
