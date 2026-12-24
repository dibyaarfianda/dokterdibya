const { createFakeConnection } = require('../helpers/fakeConnection');
const { SALE_IDS, movement, fixture } = require('../helpers/batchCostFixture');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: async () => mockConnection,
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const cache = require('../../utils/cache');
const logger = require('../../utils/logger');
const Service = require('../../services/BatchCostCorrectionService');

const STAFF = { id: 'S1', name: 'Staf Uji' };
const DOCTOR = { id: 'D1', name: 'dr. Uji' };

const pendingRequest = (overrides = {}) => ({
    id: 5, batch_id: 292, obat_id: 77, old_cost: '5.65', new_cost: '5648.00', reason: 'Salah ketik harga',
    status: 'pending', impact_at_request: '{"fingerprint":"lama"}', applied_json: null,
    requested_by_id: 'S1', requested_by_name: 'Staf Uji', decision_note: null, ...overrides
});

// A tiny stateful stand-in for the tables the service touches.
function world({ request = null, data = fixture(), affected = {} } = {}) {
    const state = { request, data };
    if (!state.data.keepSales) {
        state.data.sales = SALE_IDS.map((id) => ({
            id, cost_total: id === 1360 ? '81263.15' : '100.00', profit: id === 1360 ? '10000.00' : '50.00', status: 'paid'
        }));
    }
    const view = () => ({
        ...state.request, obat_name: 'Obat Uji', unit: 'tablet', batch_number: 'B292',
        invoice_number: 'INV-292', batch_cost_price: state.data.batch.cost_price
    });
    const update = (key, rows) => () => [{ affectedRows: affected[key] ?? rows }];
    const { connection, calls } = createFakeConnection([
        [/^\s*UPDATE batch_cost_corrections/, (params, sql) => {
            const status = /status = 'approved'/.test(sql) ? 'approved' : 'rejected';
            state.request.status = status;
            if (status === 'approved') state.request.applied_json = params[0];
            state.request.decision_note = params[params.length - 2];
            return [{ affectedRows: 1 }];
        }],
        [/^\s*UPDATE obat_batches/, update('batch', 1)],
        [/^\s*UPDATE stock_movements/, (params) => [{ affectedRows: affected.movements ?? params[1].length }]],
        [/^\s*UPDATE obat_sales/, update('sale', 1)],
        [/^\s*UPDATE sunday_clinic_billing_returns/, update('return', 1)],
        [/^\s*UPDATE obat\s/, update('obat', 1)],
        [/INSERT INTO batch_cost_corrections/, (params) => {
            const [batch_id, obat_id, old_cost, new_cost, reason, impact_at_request, requested_by_id, requested_by_name] = params;
            state.request = {
                id: 5, batch_id, obat_id, old_cost, new_cost, reason, status: 'pending',
                impact_at_request, applied_json: null, requested_by_id, requested_by_name, decision_note: null
            };
            return [{ insertId: 5 }];
        }],
        [/COUNT\(\*\) AS total/, () => [[{ total: state.request ? 1 : 0 }]]],
        [/FROM batch_cost_corrections c\b/, () => [state.request ? [view()] : []]],
        [/SELECT \* FROM batch_cost_corrections WHERE id = \? FOR UPDATE/, () => [state.request ? [{ ...state.request }] : []]],
        [/SELECT id FROM batch_cost_corrections/, () => [state.request?.status === 'pending' ? [{ id: 5 }] : []]],
        [/FROM obat WHERE id = \? FOR UPDATE/, () => [[{ id: 77, stock: 366, default_cost_price: state.data.batch.default_cost_price }]]],
        [/SELECT obat_id FROM obat_batches/, (params) => [Number(params[0]) === 292 ? [{ obat_id: 77 }] : []]],
        [/FROM obat_batches WHERE id = \? FOR UPDATE/, () => [[{ id: 292, cost_price: state.data.batch.cost_price }]]],
        [/FROM obat_batches b/, () => [[state.data.batch]]],
        [/SELECT cost_price FROM obat_batches/, () => [state.data.comparators || []]],
        [/SELECT default_cost_price FROM obat/, () => [[{ default_cost_price: state.data.batch.default_cost_price }]]],
        [/FROM stock_movements/, () => [state.data.movements]],
        [/FROM obat_sales/, (params) => [state.data.sales.filter((s) => params[0].includes(s.id)).map((s) => ({ ...s }))]],
        [/FROM sunday_clinic_billing_returns/, () => [state.data.returns]]
    ]);
    mockConnection = connection;
    return { connection, calls, state };
}

const updates = (calls, table) => calls.filter((c) => new RegExp(`^\\s*UPDATE ${table}\\b`).test(c.sql));
const allUpdates = (calls) => calls.filter((c) => /^\s*UPDATE /.test(c.sql));
const createInput = (overrides = {}) => ({ new_cost: 5648, reason: '  Salah ketik harga  ', ...overrides });

async function currentFingerprint() {
    return (await Service.previewCorrection(292, 5648)).fingerprint;
}

// A world with a pending request and the fingerprint the doctor saw.
async function approvable(options = {}) {
    world(options.data ? { data: options.data } : {});
    const fingerprint = await currentFingerprint();
    const w = world({ request: pendingRequest(), ...options });
    return { ...w, fingerprint, approve: () => Service.approveCorrection(5, DOCTOR, { fingerprint, decision_note: ' cocok faktur ' }) };
}

beforeEach(() => jest.clearAllMocks());

describe('previewCorrection', () => {
    test('returns the impact with the odd price, without locks or writes', async () => {
        const data = fixture();
        data.comparators = [{ cost_price: '5647.90' }];
        const { calls, connection } = world({ data });
        const preview = await Service.previewCorrection(292, 6);
        expect(preview.units_out).toBe(234);
        expect(preview.odd_price).toEqual({ label: 'pembelian terakhir', cost: 5647.9, direction: 'di bawah' });
        expect(calls.some((c) => /FOR UPDATE|^\s*(UPDATE|INSERT)/.test(c.sql))).toBe(false);
        expect(connection.release).toHaveBeenCalledTimes(1);
    });

    test('rejects a price that is not whole rupiah', async () => {
        world();
        await expect(Service.previewCorrection(292, '5648')).rejects.toMatchObject({ code: 'PRICE_NOT_WHOLE_RUPIAH' });
    });
});

describe('createCorrection', () => {
    test('stores a pending request with the impact and changes no money row', async () => {
        const { calls, connection, state } = world();
        const view = await Service.createCorrection(292, createInput(), STAFF);
        expect(state.request).toMatchObject({
            batch_id: 292, obat_id: 77, old_cost: 5.65, new_cost: 5648, status: 'pending',
            reason: 'Salah ketik harga', requested_by_id: 'S1', requested_by_name: 'Staf Uji'
        });
        expect(view.impact_at_request.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(view).toMatchObject({ obat_name: 'Obat Uji', unit: 'tablet', batch_number: 'B292', invoice_number: 'INV-292', applied_json: null });
        expect(view).not.toHaveProperty('batch_cost_price');
        expect(allUpdates(calls)).toEqual([]);
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.release).toHaveBeenCalledTimes(1);
    });

    test('locks the obat then the batch before any read in the transaction', async () => {
        const { calls } = world();
        await Service.createCorrection(292, createInput(), STAFF);
        // calls[0] reads the obat id before the transaction starts.
        expect(calls[1].sql).toMatch(/FROM obat WHERE id = \? FOR UPDATE/);
        expect(calls[2].sql).toMatch(/FROM obat_batches WHERE id = \? FOR UPDATE/);
    });

    test('an odd price needs a confirmation, compared without this batch', async () => {
        const data = fixture();
        data.comparators = [{ cost_price: '5647.90' }];
        const { calls, connection } = world({ data });
        await expect(Service.createCorrection(292, createInput({ new_cost: 6 }), STAFF)).rejects.toMatchObject({
            code: 'PRICE_OUT_OF_RANGE', statusCode: 409,
            message: 'Harga Rp6 jauh di bawah pembelian terakhir Rp5.648. Yakin?'
        });
        expect(calls.find((c) => /SELECT cost_price FROM obat_batches/.test(c.sql)).params).toEqual([77, 292]);
        expect(connection.rollback).toHaveBeenCalledTimes(1);
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);

        await expect(Service.createCorrection(292, createInput({ new_cost: 6, confirm_price: true }), STAFF))
            .resolves.toMatchObject({ status: 'pending', new_cost: 6 });
    });

    test('rejects a short or long reason and a price as a string', async () => {
        world();
        for (const reason of ['ok', '  abcd  ', 'x'.repeat(1001), undefined]) {
            await expect(Service.createCorrection(292, createInput({ reason }), STAFF))
                .rejects.toMatchObject({ statusCode: 400, message: 'Alasan wajib diisi (5-1000 karakter).' });
        }
        await expect(Service.createCorrection(292, createInput({ new_cost: '5648' }), STAFF))
            .rejects.toMatchObject({ statusCode: 400, message: 'Harga harus rupiah bulat tanpa koma.' });
    });

    test('one pending request per batch', async () => {
        const { connection } = world();
        await Service.createCorrection(292, createInput(), STAFF);
        await expect(Service.createCorrection(292, createInput(), STAFF)).rejects.toMatchObject({
            code: 'CORRECTION_PENDING', statusCode: 409, message: 'Batch ini sudah punya pengajuan koreksi yang menunggu.'
        });
        expect(connection.rollback).toHaveBeenCalledTimes(1);
        expect(connection.release).toHaveBeenCalledTimes(2);
    });

    test('an unknown batch is 404', async () => {
        world();
        await expect(Service.createCorrection(999, createInput(), STAFF)).rejects.toMatchObject({ code: 'BATCH_NOT_FOUND', statusCode: 404 });
    });
});

describe('approveCorrection', () => {
    test('applies the correction to every stored copy of the price', async () => {
        const { calls, connection, approve } = await approvable();
        const view = await approve();

        expect(updates(calls, 'obat_batches')).toHaveLength(1);
        expect(updates(calls, 'obat_batches')[0].sql).toMatch(/AND cost_price = \?/);
        expect(updates(calls, 'obat_batches')[0].params).toEqual([5648, 292, 5.65]);
        const [movementUpdate, ...others] = updates(calls, 'stock_movements');
        expect(others).toEqual([]);
        expect(movementUpdate.sql).toMatch(/AND cost_price = \?/);
        expect(movementUpdate.params).toEqual([5648, Array.from({ length: 15 }, (_, i) => 9001 + i), 5.65]);
        expect(updates(calls, 'obat_sales')).toHaveLength(11);
        const sale1360 = updates(calls, 'obat_sales').find((c) => c.params[2] === 1360);
        expect(sale1360.sql).toMatch(/cost_total = cost_total \+ \?, profit = profit - \?/);
        expect(sale1360.sql).toMatch(/AND cost_total = \?/);
        expect(sale1360.params).toEqual([5642.35, 5642.35, 1360, 81263.15, 10000]);
        expect(updates(calls, 'sunday_clinic_billing_returns')).toHaveLength(0);
        expect(updates(calls, 'obat')).toHaveLength(0);

        const applied = view.applied_json;
        expect(applied.batch).toEqual({ id: 292, before: 5.65, after: 5648 });
        expect(applied.movements).toHaveLength(15);
        for (const entry of applied.movements) expect(entry).toEqual({ id: expect.any(Number), before: 5.65, after: 5648 });
        expect(applied.sales).toHaveLength(11);
        expect(applied.sales.find((s) => s.id === 1360)).toEqual({
            id: 1360, cost_total_before: 81263.15, cost_total_after: 86905.5, profit_before: 10000, profit_after: 4357.65
        });
        expect(applied.returns).toEqual([]);
        expect(applied.default_cost).toBeNull();
        expect(view).toMatchObject({ status: 'approved', decision_note: 'cocok faktur' });

        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.rollback).not.toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalledTimes(1);
        expect(cache.delPattern).toHaveBeenCalledWith('obat:');
        expect(connection.commit.mock.invocationCallOrder[0]).toBeLessThan(cache.delPattern.mock.invocationCallOrder[0]);
    });

    test('locks request, obat, batch before reading anything else', async () => {
        const { calls, approve } = await approvable();
        await approve();
        expect(calls[0].sql).toMatch(/FROM batch_cost_corrections WHERE id = \? FOR UPDATE/);
        expect(calls[0].sql).not.toMatch(/JOIN/);
        expect(calls[1].sql).toMatch(/FROM obat WHERE id = \? FOR UPDATE/);
        expect(calls[2].sql).toMatch(/FROM obat_batches WHERE id = \? FOR UPDATE/);
    });

    test('a stale fingerprint changes nothing and returns the new impact', async () => {
        const { calls, connection } = await approvable();
        const error = await Service.approveCorrection(5, DOCTOR, { fingerprint: 'lama' }).catch((e) => e);
        expect(error).toMatchObject({ code: 'IMPACT_CHANGED', statusCode: 409 });
        expect(error.data.impact.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(allUpdates(calls)).toEqual([]);
        expect(connection.rollback).toHaveBeenCalledTimes(1);
        expect(connection.commit).not.toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalledTimes(1);
        expect(cache.delPattern).not.toHaveBeenCalled();
    });

    test('a batch price that changed meanwhile rejects the request and commits that', async () => {
        const data = fixture();
        data.batch.cost_price = '5648.00';
        const { calls, connection, state } = world({ request: pendingRequest(), data });
        await expect(Service.approveCorrection(5, DOCTOR, { fingerprint: 'x' }))
            .rejects.toMatchObject({ code: 'BATCH_COST_CHANGED', statusCode: 409 });
        expect(state.request).toMatchObject({ status: 'rejected', decision_note: 'harga batch sudah berubah' });
        expect(allUpdates(calls)).toHaveLength(1);
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(connection.rollback).not.toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalledTimes(1);
        expect(cache.delPattern).not.toHaveBeenCalled();
    });

    test.each([['batch', 0], ['movements', 14], ['sale', 0], ['obat', 0]])(
        'a %s UPDATE with %i affected rows rolls everything back', async (key, rows) => {
            const data = fixture();
            data.batch.default_cost_price = '5.65';
            const { connection, state, approve } = await approvable({ data, affected: { [key]: rows } });
            await expect(approve()).rejects.toMatchObject({ code: 'APPLY_MISMATCH', statusCode: 500 });
            expect(connection.rollback).toHaveBeenCalledTimes(1);
            expect(connection.commit).not.toHaveBeenCalled();
            expect(connection.release).toHaveBeenCalledTimes(1);
            expect(state.request.status).toBe('pending');
            expect(cache.delPattern).not.toHaveBeenCalled();
        }
    );

    test('a return UPDATE with 0 affected rows rolls everything back', async () => {
        const data = fixture();
        data.returns = [{ id: 31, stock_allocations: JSON.stringify([{ batch_id: 292, cost_price: 5.65, quantity: 2 }]) }];
        const { connection, state, approve } = await approvable({ data, affected: { return: 0 } });
        await expect(approve()).rejects.toMatchObject({ code: 'APPLY_MISMATCH', statusCode: 500 });
        expect(connection.rollback).toHaveBeenCalledTimes(1);
        expect(connection.commit).not.toHaveBeenCalled();
        expect(state.request.status).toBe('pending');
        expect(cache.delPattern).not.toHaveBeenCalled();
    });

    test('a row count mismatch carries the counts and the batch for the log', async () => {
        const { approve } = await approvable({ affected: { movements: 14 } });
        await expect(approve()).rejects.toMatchObject({
            code: 'APPLY_MISMATCH', data: { expected: 15, actual: 14, batchId: 292 }
        });
    });

    test('a sale without a stored profit keeps it empty', async () => {
        const { calls, state, approve } = await approvable();
        state.data.sales.find((s) => s.id === 1360).profit = null;
        const view = await approve();
        expect(updates(calls, 'obat_sales').find((c) => c.params[2] === 1360).params[4]).toBeNull();
        expect(view.applied_json.sales.find((s) => s.id === 1360)).toMatchObject({ profit_before: null, profit_after: null });
    });

    test('the base price follows when it held the wrong price', async () => {
        const data = fixture();
        data.batch.default_cost_price = '5.65';
        const { calls, approve } = await approvable({ data });
        const view = await approve();
        const [obatUpdate] = updates(calls, 'obat');
        expect(obatUpdate.sql).toMatch(/SET default_cost_price = \? WHERE id = \? AND default_cost_price = \?/);
        expect(obatUpdate.params).toEqual([5648, 77, 5.65]);
        expect(view.applied_json.default_cost).toEqual({ before: 5.65, after: 5648 });
    });

    test('rewrites only the matching allocations of a return row', async () => {
        const data = fixture();
        const allocations = [
            { sale_id: 1, batch_id: 292, cost_price: 5.65, quantity: 2, extra: 'x' },
            { sale_id: 2, batch_id: 291, cost_price: 5.65, quantity: 1 },
            { sale_id: 3, batch_id: 292, cost_price: 5880.74, quantity: 1 }
        ];
        const raw = JSON.stringify(allocations);
        data.returns = [{ id: 31, stock_allocations: raw }];
        const { calls, approve } = await approvable({ data });
        const view = await approve();
        const after = [{ ...allocations[0], cost_price: 5648 }, allocations[1], allocations[2]];
        const [returnUpdate] = updates(calls, 'sunday_clinic_billing_returns');
        expect(returnUpdate.sql).toMatch(/WHERE id = \? AND stock_allocations = \?/);
        expect(returnUpdate.params).toEqual([JSON.stringify(after), 31, raw]);
        expect(view.applied_json.returns).toEqual([{ id: 31, before: allocations, after }]);
    });

    test('a sale still being confirmed blocks approval before any sale row is locked', async () => {
        const { calls, connection, state, approve } = await approvable();
        state.data.movements.push(movement(9400, 'sale', -2, 'obat_sale', 1400));
        state.data.sales.push({ id: 1400, cost_total: '0.00', profit: null, status: 'draft' });
        await expect(approve()).rejects.toMatchObject({
            code: 'SALE_IN_PROGRESS', statusCode: 409,
            message: 'Ada penjualan obat yang sedang dikonfirmasi. Coba lagi sebentar.'
        });
        expect(connection.rollback).toHaveBeenCalledTimes(1);
        expect(connection.commit).not.toHaveBeenCalled();
        expect(allUpdates(calls)).toEqual([]);
        expect(calls.some((c) => /FROM obat_sales[\s\S]*FOR UPDATE/.test(c.sql))).toBe(false);
        expect(state.request.status).toBe('pending');
    });

    test('a failing rollback does not hide the original error', async () => {
        const { connection } = world({ request: pendingRequest({ status: 'approved' }) });
        connection.rollback.mockRejectedValueOnce(new Error('connection lost'));
        await expect(Service.approveCorrection(5, DOCTOR, {})).rejects.toMatchObject({ code: 'ALREADY_DECIDED' });
        expect(logger.error).toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalledTimes(1);
    });

    test('an already approved request is not applied again', async () => {
        const { calls, connection } = world({ request: pendingRequest({ status: 'approved' }) });
        await expect(Service.approveCorrection(5, DOCTOR, { fingerprint: 'x' }))
            .rejects.toMatchObject({ code: 'ALREADY_DECIDED', statusCode: 409 });
        expect(allUpdates(calls)).toEqual([]);
        expect(connection.rollback).toHaveBeenCalledTimes(1);
    });

    test('an unknown request is 404', async () => {
        world();
        await expect(Service.approveCorrection(9, DOCTOR, {})).rejects.toMatchObject({ statusCode: 404 });
    });
});

describe('self approval', () => {
    const own = async (actor) => {
        const { calls, connection, state, fingerprint } = await approvable();
        const run = Service.approveCorrection(5, actor, { fingerprint });
        return { calls, connection, state, run };
    };

    test.each([
        ['isDoctor false', { id: 'S1', name: 'Staf Uji', isDoctor: false }],
        ['no isDoctor flag', STAFF]
    ])('a requester who is not a doctor cannot approve their own request (%s)', async (_name, actor) => {
        const { calls, connection, state, run } = await own(actor);
        await expect(run).rejects.toMatchObject({
            code: 'SELF_APPROVAL', statusCode: 403, message: 'Permintaan Anda sendiri harus disetujui dokter.'
        });
        expect(allUpdates(calls)).toEqual([]);
        expect(state.request.status).toBe('pending');
        expect(connection.commit).not.toHaveBeenCalled();
        expect(connection.rollback).toHaveBeenCalledTimes(1);
    });

    test('it is refused before a changed batch price would auto-reject the request', async () => {
        const data = fixture();
        data.batch.cost_price = '9.00';
        const { calls, state } = world({ request: pendingRequest(), data });
        await expect(Service.approveCorrection(5, STAFF, {})).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
        expect(allUpdates(calls)).toEqual([]);
        expect(state.request.status).toBe('pending');
    });

    test('a doctor may approve their own request', async () => {
        const { run } = await own({ id: 'S1', name: 'dr. Uji', isDoctor: true });
        await expect(run).resolves.toMatchObject({ status: 'approved' });
    });

    test('someone who is not a doctor may approve another person\'s request', async () => {
        const { run } = await own({ id: 'F1', name: 'Keuangan', isDoctor: false });
        await expect(run).resolves.toMatchObject({ status: 'approved' });
    });
});

describe('rejectCorrection and cancelCorrection', () => {
    test('a doctor rejects, with or without a note', async () => {
        world({ request: pendingRequest() });
        await expect(Service.rejectCorrection(5, DOCTOR, '  faktur berbeda ')).resolves
            .toMatchObject({ status: 'rejected', decision_note: 'faktur berbeda' });
        world({ request: pendingRequest() });
        await expect(Service.rejectCorrection(5, DOCTOR)).resolves.toMatchObject({ status: 'rejected', decision_note: null });
    });

    test('only the requester cancels', async () => {
        const { calls } = world({ request: pendingRequest() });
        await expect(Service.cancelCorrection(5, DOCTOR))
            .rejects.toMatchObject({ statusCode: 403, message: 'Hanya pengaju yang bisa membatalkan.' });
        expect(allUpdates(calls)).toEqual([]);
        await expect(Service.cancelCorrection(5, STAFF)).resolves
            .toMatchObject({ status: 'rejected', decision_note: 'dibatalkan pengaju' });
    });

    test('a decided request can be neither cancelled nor rejected', async () => {
        world({ request: pendingRequest({ status: 'approved' }) });
        await expect(Service.cancelCorrection(5, STAFF)).rejects.toMatchObject({ code: 'ALREADY_DECIDED' });
        await expect(Service.rejectCorrection(5, DOCTOR, 'x')).rejects.toMatchObject({ code: 'ALREADY_DECIDED' });
    });
});

describe('listCorrections', () => {
    test('a pending row carries the current impact', async () => {
        world({ request: pendingRequest() });
        const { rows, total } = await Service.listCorrections();
        expect(total).toBe(1);
        expect(rows[0].current_impact.units_out).toBe(234);
        expect(rows[0].impact_at_request).toEqual({ fingerprint: 'lama' });
        expect(rows[0]).not.toHaveProperty('stale');
        expect(rows[0]).not.toHaveProperty('batch_cost_price');
    });

    test('a pending row whose batch price changed is stale', async () => {
        const data = fixture();
        data.batch.cost_price = '5648.00';
        world({ request: pendingRequest(), data });
        const { rows } = await Service.listCorrections({ status: 'all' });
        expect(rows[0]).toMatchObject({ current_impact: null, stale: true });
    });

    test('rejects an unknown status', async () => {
        world();
        await expect(Service.listCorrections({ status: 'x' }))
            .rejects.toMatchObject({ statusCode: 400, message: 'Status tidak valid' });
    });
});
