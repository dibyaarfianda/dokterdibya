// Tanggungan petugas: which staff bear an approved shortage and what has been paid.
// Record only: no stock, payroll or closing write; the approver names staff and amounts.
const fs = require('fs');
const path = require('path');
const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;
jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));

const Service = require('../../services/StaffLiabilityService');
const ACTOR = { id: 'D1', name: 'dr. Uji' };
const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

const request = (over = {}) => ({ id: 18, obat_id: 7, quantity_delta: -4, status: 'approved', ...over });
const OBAT = { name: 'Obat Uji', unit: 'box', sale_price: 85000, default_cost_price: 70000, latest_batch_cost: null };
const STAFF = [{ id: 'S1', name: 'Petugas Satu' }, { id: 'S2', name: 'Petugas Dua' }];

function createHandlers({ req = request(), staff = STAFF, existing = [] } = {}) {
    let nextId = 100;
    return [
        [/FROM stock_adjustment_requests WHERE id = \? FOR UPDATE/, [req ? [req] : []]],
        [/FROM obat o WHERE o.id = \?/, [[OBAT]]],
        [/FROM users\s+WHERE user_type = 'staff'/, (params) => [staff.filter((s) => params[0].includes(s.id))]],
        [/FROM staff_liabilities\s+WHERE adjustment_request_id = \?/, [existing]],
        [/INSERT INTO staff_liabilities/, () => [{ insertId: nextId++ }]]
    ];
}
function expectError(promise, statusCode, message) {
    return promise.then(() => { throw new Error('expected rejection'); }, (error) => {
        expect(error.statusCode).toBe(statusCode);
        expect(error.message).toBe(message);
    });
}
function use(handlers) {
    const fake = createFakeConnection(handlers);
    mockConnection = fake.connection;
    return fake;
}

describe('liabilityFigures', () => {
    test('shortage: default is purchase cost, ceiling is selling price', () => {
        expect(Service.liabilityFigures({ ...OBAT, quantity_delta: -4 })).toEqual({ suggested: 280000, cap: 340000 });
    });
    test('surplus or zero: nothing', () => {
        expect(Service.liabilityFigures({ ...OBAT, quantity_delta: 3 })).toEqual({ suggested: 0, cap: 0 });
        expect(Service.liabilityFigures({ ...OBAT, quantity_delta: 0 })).toEqual({ suggested: 0, cap: 0 });
    });
});

describe('createForRequest', () => {
    test('split over two staff, names and drug snapshot stored', async () => {
        const { connection, calls } = use(createHandlers());
        const result = await Service.createForRequest(18, { entries: [{ staff_id: 'S1', amount_idr: 140000 }, { staff_id: 'S2', amount_idr: '140000' }], note: ' dibagi dua ' }, ACTOR);
        expect(result).toEqual({ ids: [100, 101], total_idr: 280000 });
        const inserts = calls.filter((c) => /INSERT INTO staff_liabilities/.test(c.sql));
        expect(inserts[0].params).toEqual([18, 7, 'Obat Uji', 'box', 4, 'S1', 'Petugas Satu', 140000, 'dibagi dua', 'D1', 'dr. Uji']);
        expect(inserts[1].params.slice(5, 8)).toEqual(['S2', 'Petugas Dua', 140000]);
        expect(connection.commit).toHaveBeenCalled();
        expect(calls.some((c) => /UPDATE obat |stock_movements|obat_batches SET|staff_payroll/.test(c.sql))).toBe(false);
    });

    test('refusals', async () => {
        use(createHandlers({ req: null }));
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S1', amount_idr: 1 }] }, ACTOR), 404, 'Pengajuan tidak ditemukan');
        use(createHandlers({ req: request({ status: 'pending' }) }));
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S1', amount_idr: 1 }] }, ACTOR), 409, 'Tanggungan hanya untuk pengajuan yang sudah disetujui.');
        use(createHandlers({ req: request({ quantity_delta: 4 }) }));
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S1', amount_idr: 1 }] }, ACTOR), 409, 'Tanggungan hanya untuk selisih kurang.');
        use(createHandlers());
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S9', amount_idr: 1 }] }, ACTOR), 400, 'Petugas tidak ditemukan atau tidak aktif.');
        const { connection } = use(createHandlers({ existing: [{ staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 100000 }] }));
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S1', amount_idr: 1 }] }, ACTOR), 409, 'Petugas Satu sudah menanggung selisih ini.');
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('total of a request may not pass the selling value', async () => {
        use(createHandlers({ existing: [{ staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 300000 }] }));
        await expectError(Service.createForRequest(18, { entries: [{ staff_id: 'S2', amount_idr: 40001 }] }, ACTOR), 400, 'Total tanggungan melebihi nilai selisih (Rp340.000).');
        use(createHandlers({ existing: [{ staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 300000 }] }));
        await expect(Service.createForRequest(18, { entries: [{ staff_id: 'S2', amount_idr: 40000 }] }, ACTOR)).resolves.toEqual({ ids: [100], total_idr: 340000 });
    });

    test('bad input never reaches the database', async () => {
        const { calls } = use([]);
        const bad = [undefined, [], [{ staff_id: '', amount_idr: 5 }], [{ staff_id: 'S1', amount_idr: 0 }], [{ staff_id: 'S1', amount_idr: 1.5 }],
            [{ staff_id: 'S1', amount_idr: '1e5' }], [{ staff_id: 'S1', amount_idr: 5 }, { staff_id: 'S1', amount_idr: 5 }]];
        for (const entries of bad) {
            await expect(Service.createForRequest(18, { entries }, ACTOR)).rejects.toMatchObject({ statusCode: 400 });
        }
        expect(calls).toHaveLength(0);
    });
});

describe('payments and waiver', () => {
    const NOW = new Date(2026, 11, 18, 10, 0, 0);
    const liability = (over = {}) => ({ id: 3, amount_idr: 280000, status: 'active', ...over });
    const handlers = ({ row = liability(), paid = 0 } = {}) => [
        [/FROM staff_liabilities WHERE id = \? FOR UPDATE/, [row ? [row] : []]],
        [/SUM\(amount_idr\), 0\) AS paid_idr FROM staff_liability_payments/, [[{ paid_idr: String(paid) }]]],
        [/INSERT INTO staff_liability_payments/, [{ insertId: 9 }]],
        [/UPDATE staff_liabilities/, [{ affectedRows: 1 }]]
    ];

    test('instalment is recorded and the rest reported', async () => {
        const { calls } = use(handlers({ paid: 100000 }));
        const result = await Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 80000, method: 'potong_gaji', note: '' }, ACTOR, NOW);
        expect(result).toEqual({ id: 9, liability_id: 3, remaining_idr: 100000 });
        expect(calls.find((c) => /INSERT INTO staff_liability_payments/.test(c.sql)).params).toEqual([3, '2026-12-18', 80000, 'potong_gaji', null, 'D1', 'dr. Uji']);
    });

    test('payment refusals', async () => {
        use(handlers({ paid: 100000 }));
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 180001, method: 'tunai' }, ACTOR, NOW), 400, 'Jumlah melebihi sisa tanggungan (Rp180.000).');
        use(handlers({ paid: 280000 }));
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 1, method: 'tunai' }, ACTOR, NOW), 409, 'Tanggungan sudah lunas.');
        use(handlers({ row: liability({ status: 'waived' }) }));
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 1, method: 'tunai' }, ACTOR, NOW), 409, 'Tanggungan sudah dihapus.');
        use(handlers({ row: null }));
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 1, method: 'tunai' }, ACTOR, NOW), 404, 'Tanggungan tidak ditemukan');
        use([]);
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-19', amount_idr: 1, method: 'tunai' }, ACTOR, NOW), 400, 'Tanggal pembayaran tidak boleh di masa depan.');
        await expectError(Service.recordPayment(3, { paid_on: '2026-02-30', amount_idr: 1, method: 'tunai' }, ACTOR, NOW), 400, 'Tanggal pembayaran tidak valid.');
        await expectError(Service.recordPayment(3, { paid_on: '2026-12-18', amount_idr: 1, method: 'kartu' }, ACTOR, NOW), 400, 'Cara bayar tidak valid.');
    });

    test('waiver needs a reason and keeps the row', async () => {
        use([]);
        await expectError(Service.waiveLiability(3, { reason: '  ' }, ACTOR), 400, 'Alasan penghapusan wajib diisi.');
        const { calls } = use(handlers({ paid: 100000 }));
        await expect(Service.waiveLiability(3, { reason: 'Obat ditemukan' }, ACTOR)).resolves.toEqual({ id: 3, status: 'waived', waived_idr: 180000 });
        const update = calls.find((c) => /UPDATE staff_liabilities/.test(c.sql));
        expect(update.sql).toMatch(/status = 'waived'/);
        expect(update.params).toEqual(['Obat ditemukan', 'D1', 'dr. Uji', 3]);
        expect(calls.some((c) => /DELETE/.test(c.sql))).toBe(false);
    });
});

describe('lists', () => {
    const rows = [
        { id: 1, adjustment_request_id: 18, obat_id: 7, obat_name: 'Obat Uji', unit: 'box', quantity: 4, staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 140000, paid_idr: '40000', status: 'active', note: 'catatan dalam', created_by_name: 'dr. Uji', created_at: '2026-12-18 10:00:00' },
        { id: 2, adjustment_request_id: 18, obat_id: 7, obat_name: 'Obat Uji', unit: 'box', quantity: 4, staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 50000, paid_idr: '50000', status: 'active', created_by_name: 'dr. Uji', created_at: '2026-12-17 10:00:00' },
        { id: 3, adjustment_request_id: 19, obat_id: 8, obat_name: 'Obat Lain', unit: 'tablet', quantity: 2, staff_id: 'S1', staff_name: 'Petugas Satu', amount_idr: 9000, paid_idr: '0', status: 'waived', waived_reason: 'ditemukan', created_by_name: 'dr. Uji', created_at: '2026-12-16 10:00:00' }
    ];
    const handlers = [
        [/FROM staff_liabilities l/, [rows]],
        [/FROM staff_liability_payments WHERE liability_id IN/, [[{ id: 5, liability_id: 1, paid_on: '2026-12-18', amount_idr: 40000, method: 'tunai', note: null, recorded_by_name: 'dr. Uji' }]]]
    ];

    test('states: open, paid, waived; open filter keeps only what is still owed', async () => {
        use(handlers);
        const all = await Service.listLiabilities({ status: 'all' });
        expect(all.map((v) => [v.state, v.remaining_idr])).toEqual([['open', 100000], ['paid', 0], ['waived', 0]]);
        expect(all[0].payments).toHaveLength(1);
        use(handlers);
        expect((await Service.listLiabilities({ status: 'open' })).map((v) => v.id)).toEqual([1]);
    });

    test('a staff member sees her own rows without approver name or internal note', async () => {
        const { calls } = use(handlers);
        const mine = await Service.listMine('S1');
        expect(calls[0].sql).toMatch(/WHERE l\.staff_id = \?/);
        expect(calls[0].params).toEqual(['S1']);
        expect(Object.keys(mine[0]).sort()).toEqual(['amount_idr', 'created_at', 'id', 'obat_name', 'paid_idr', 'payments', 'quantity', 'remaining_idr', 'state', 'unit']);
        expect(Object.keys(mine[0].payments[0]).sort()).toEqual(['amount_idr', 'method', 'paid_on']);
    });
});

describe('wiring', () => {
    test('write routes are for the approver, the staff route returns only the caller', () => {
        const audit = read('staff', 'backend', 'routes', 'drug-audit.js');
        for (const route of ["router.get('/liabilities'", "router.post('/adjustment-requests/:id/liabilities'", "router.post('/liabilities/:id/payments'", "router.post('/liabilities/:id/waive'"]) {
            expect(audit).toContain(`${route}, verifyToken, requireDoctorRole,`);
        }
        const mine = read('staff', 'backend', 'routes', 'staff-liabilities.js');
        expect(mine).toContain('listMine(String(req.user.id))');
        expect(mine).not.toMatch(/req\.(query|params|body)/);
        expect(read('staff', 'backend', 'server.js')).toContain("app.use('/api/staff-liabilities', require('./routes/staff-liabilities'));");
        expect(read('staff', 'backend', 'security', 'patientRouteAccess.js')).not.toContain('staff-liabilities');
    });

    test('payroll only shows a reminder, it never writes a deduction', () => {
        const payroll = read('staff', 'public', 'scripts', 'staff-payroll.js');
        expect(payroll).toContain('Sisa tanggungan: ');
        const service = read('staff', 'backend', 'services', 'StaffLiabilityService.js');
        expect(service).not.toMatch(/staff_payroll|adjustment_amount|UPDATE obat|stock_movements/);
    });

    test('page: tab, question after Setuju, card button, dashboard card', () => {
        const fragment = read('staff', 'public', 'fragments', 'pages', 'content-drug-audit.html');
        expect(fragment).toContain('href="#drug-audit-tab-liabilities"');
        expect(fragment).toContain('id="drug-audit-liability-list"');
        const page = read('staff', 'public', 'scripts', 'pages', 'drug-audit-page.js');
        expect(page).toContain('Apakah selisih ini ditanggung petugas?');
        expect(page).toContain('window.openDrugAuditLiability =');
        const mod = read('staff', 'public', 'scripts', 'pages', 'drug-audit-liabilities.js');
        expect(mod).toContain('getAuthToken()');
        expect(mod).not.toContain('toISOString');
        expect(mod).toContain('Sistem tidak tahu siapa penyebab selisih.');
        expect(read('staff', 'public', 'scripts', 'shell', 'bootstrap.js')).toContain("import('./staff-liability-card.js')");
        expect(read('staff', 'public', 'scripts', 'shell', 'staff-liability-card.js')).toContain("'/api/staff-liabilities/mine'");
    });
});
