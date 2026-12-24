const crypto = require('crypto');
const { createFakeConnection } = require('../helpers/fakeConnection');
const { SALE_IDS, movement, fixture } = require('../helpers/batchCostFixture');

// The service file also holds the transactional functions; loading the real db.js would connect.
jest.mock('../../db', () => ({}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { computeImpact } = require('../../services/BatchCostCorrectionService');

function connectionFor(data) {
    return createFakeConnection([
        [/FROM obat_batches/, (params) => [data.batch && params[0] === data.batch.id ? [data.batch] : []]],
        [/FROM stock_movements/, () => [data.movements]],
        [/FROM obat_sales/, (params) => [data.sales.filter((s) => params[0].includes(s.id))]],
        [/FROM sunday_clinic_billing_returns/, () => [data.returns]]
    ]);
}

const run = (data, newCost = 5648) => computeImpact(connectionFor(data).connection, 292, newCost);

describe('computeImpact', () => {
    test('works out every stored copy of the price for batch 292', async () => {
        const impact = await run(fixture());

        expect(impact.batch).toEqual({
            id: 292, obat_id: 77, obat_name: 'Obat Uji', unit: 'tablet', batch_number: 'B292',
            invoice_number: 'INV-292', quantity_remaining: 366
        });
        expect(impact.old_cost).toBe(5.65);
        expect(impact.new_cost).toBe(5648);
        expect(impact.movements).toHaveLength(15);
        expect(impact.movements[0]).toEqual({ id: 9001, movement_type: 'purchase', reference_type: 'purchase', reference_id: 292, quantity: 600 });
        expect(impact.movement_summary).toEqual([
            { movement_type: 'purchase', reference_type: 'purchase', count: 1, quantity: 600 },
            { movement_type: 'sale', reference_type: 'obat_sale', count: 11, quantity: -196 },
            { movement_type: 'sale', reference_type: 'sunday_clinic_billing', count: 3, quantity: -38 }
        ]);
        expect(impact.units_out).toBe(234);
        expect(impact.sales).toHaveLength(11);
        expect(impact.hpp_delta).toBeCloseTo(1320309.90, 2);
        expect(impact.sales_cost_delta).toBeCloseTo(1105900.60, 2);
        expect(impact.sales.find((s) => s.id === 1360)).toEqual({ id: 1360, quantity: 1, delta: 5642.35 });
        expect(impact.returns).toEqual([]);
        expect(impact.default_cost_follows).toBe(false);
        expect(impact.warnings).toEqual([]);
        expect(impact.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    });

    test('the fingerprint hashes the documented fields in the documented order', async () => {
        const data = fixture();
        data.movements.reverse();
        const impact = await run(data, '5648.00');
        const expected = JSON.stringify({
            batch_id: 292, old: '5.65', new: 5648,
            movements: Array.from({ length: 15 }, (_, i) => 9001 + i),
            sales: SALE_IDS, returns: [], default_cost_follows: false
        });
        expect(impact.fingerprint).toBe(crypto.createHash('sha256').update(expected).digest('hex'));
        expect(impact.new_cost).toBe(5648);
    });

    test('a movement with another cost stays untouched and is warned about', async () => {
        const data = fixture();
        data.movements.push(movement(9100, 'sale', -4, 'obat_sale', 1400, '5880.74'));
        const impact = await run(data);
        expect(impact.movements.map((m) => m.id)).not.toContain(9100);
        expect(impact.units_out).toBe(234);
        expect(impact.sales.map((s) => s.id)).not.toContain(1400);
        expect(impact.warnings).toEqual([{ code: 'MOVEMENT_OTHER_COST', message: expect.any(String), ids: [9100] }]);
    });

    test('a sale still being confirmed is left out and warned about, its movement stays', async () => {
        const data = fixture();
        data.movements.push(movement(9400, 'sale', -2, 'obat_sale', 1400));
        data.sales.push({ id: 1400, cost_total: '0.00', status: 'draft' });
        const impact = await run(data);
        expect(impact.sales.map((s) => s.id)).toEqual(SALE_IDS);
        expect(impact.sales_cost_delta).toBeCloseTo(1105900.60, 2);
        expect(impact.movements.map((m) => m.id)).toContain(9400);
        expect(impact.warnings).toEqual([{
            code: 'SALE_IN_PROGRESS', message: 'Ada penjualan obat yang sedang dikonfirmasi.', ids: [1400]
        }]);
    });

    test('a sale without cost_total is left out and warned about', async () => {
        const data = fixture();
        data.sales.find((s) => s.id === 1360).cost_total = null;
        const impact = await run(data);
        expect(impact.sales).toHaveLength(10);
        expect(impact.sales.map((s) => s.id)).not.toContain(1360);
        expect(impact.sales_cost_delta).toBeCloseTo(1100258.25, 2);
        expect(impact.warnings).toEqual([{ code: 'SALE_NO_COST_TOTAL', message: expect.any(String), ids: [1360] }]);
    });

    test('the base price follows when it equals the wrong price', async () => {
        const data = fixture();
        data.batch.default_cost_price = '5.65';
        expect((await run(data)).default_cost_follows).toBe(true);
    });

    test('a return row counts only the allocations of this batch at the old price', async () => {
        const data = fixture();
        data.movements.push(movement(9200, 'return', 2, 'sunday_clinic_return', 31));
        data.returns = [
            {
                id: 31,
                stock_allocations: JSON.stringify([
                    { batch_id: 292, cost_price: 5.65, quantity: 2 },
                    { batch_id: 291, cost_price: 5647.9, quantity: 1 }
                ])
            },
            { id: 32, stock_allocations: [{ batch_id: 292, cost_price: '5880.74', quantity: 1 }] },
            { id: 33, stock_allocations: '[]' }
        ];
        const impact = await run(data);
        expect(impact.returns).toEqual([{ id: 31, allocations: 1 }]);
        expect(impact.units_out).toBe(232);
    });

    test('the fingerprint is stable for the same data and changes with one more sale movement', async () => {
        const first = await run(fixture());
        expect((await run(fixture())).fingerprint).toBe(first.fingerprint);
        const data = fixture();
        data.movements.push(movement(9016, 'sale', -1, 'obat_sale', 1366));
        const changed = await run(data);
        expect(changed.fingerprint).not.toBe(first.fingerprint);
        expect(changed.sales.find((s) => s.id === 1366).quantity).toBe(16);
    });

    test('a batch nothing was sold from has no sales and does not query obat_sales', async () => {
        const data = fixture();
        data.movements = [data.movements[0]];
        const { connection, calls } = connectionFor(data);
        const impact = await computeImpact(connection, 292, 5648);
        expect(impact.units_out).toBe(0);
        expect(impact.sales).toEqual([]);
        expect(impact.sales_cost_delta).toBe(0);
        expect(calls.some((c) => /FROM obat_sales/.test(c.sql))).toBe(false);
    });

    test('only reads, without locks', async () => {
        const { connection, calls } = connectionFor(fixture());
        await computeImpact(connection, 292, 5648);
        for (const { sql } of calls) {
            expect(sql.trim()).toMatch(/^SELECT/);
            expect(sql).not.toMatch(/FOR UPDATE|LOCK IN SHARE MODE/);
        }
    });

    test('stock that came in through the adjustment that created the batch is not counted as out', async () => {
        const data = fixture();
        data.movements = [
            movement(9300, 'adjustment', 20, 'stock_adjustment_request', 12),
            movement(9301, 'sale', -5, 'sunday_clinic_billing', 601)
        ];
        const impact = await run(data);
        expect(impact.units_out).toBe(5);
        expect(impact.hpp_delta).toBeCloseTo(5 * 5642.35, 2);
        expect(impact.movements.map((m) => m.id)).toEqual([9300, 9301]);
    });

    test('a negative adjustment and expired stock count as out', async () => {
        const data = fixture();
        data.movements = [
            movement(9300, 'adjustment', 20, 'stock_adjustment_request', 12),
            movement(9302, 'adjustment', -3, 'stock_adjustment_request', 13),
            movement(9303, 'expired', -2, null, null)
        ];
        expect((await run(data)).units_out).toBe(5);
    });

    test('movement quantities that arrive as strings are summed as numbers', async () => {
        const data = fixture();
        data.movements = data.movements.map((m) => ({ ...m, quantity: String(m.quantity) }));
        const impact = await run(data);
        expect(impact.movements[0].quantity).toBe(600);
        expect(impact.movement_summary[1].quantity).toBe(-196);
        expect(impact.units_out).toBe(234);
    });

    test('a sales-only batch changes the report profit by exactly the HPP change', async () => {
        const impact = await run(fixture());
        expect(impact.report_profit_delta).toBe(-impact.hpp_delta);
        expect(impact.report_profit_delta).toBe(-1320309.9);
    });

    test('the report profit counts sale movements only, not write-offs or returns', async () => {
        const data = fixture();
        data.movements = [
            data.movements[0],
            movement(9301, 'sale', -10, 'sunday_clinic_billing', 601),
            movement(9302, 'adjustment', -3, 'stock_adjustment_request', 13),
            movement(9303, 'return', 2, 'sunday_clinic_return', 31)
        ];
        const impact = await run(data);
        expect(impact.units_out).toBe(11);
        expect(impact.hpp_delta).toBe(62065.85); // 11 x 5.642,35
        expect(impact.report_profit_delta).toBe(-56423.5); // 10 sold x 5.642,35
        expect((await run(data, 5)).report_profit_delta).toBe(6.5); // 10 x 0,65 cheaper
    });

    test('nothing sold leaves the report profit at zero, not minus zero', async () => {
        const data = fixture();
        data.movements = [data.movements[0]];
        expect((await run(data)).report_profit_delta).toBe(0);
    });

    test('rejects the current price and an unknown batch', async () => {
        await expect(run(fixture(), 5.65)).rejects.toMatchObject({
            code: 'SAME_COST', statusCode: 400, message: 'Harga baru sama dengan harga sekarang.'
        });
        await expect(computeImpact(connectionFor(fixture()).connection, 999, 5648))
            .rejects.toMatchObject({ code: 'BATCH_NOT_FOUND', statusCode: 404 });
    });
});
