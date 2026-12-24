const crypto = require('crypto');
const { createFakeConnection } = require('../helpers/fakeConnection');
const { computeImpact } = require('../../services/BatchCostCorrectionService');

// Batch 292 as in production. Sale ids between 1352 and 1366 are picked for the test.
const SALE_IDS = [1352, 1353, 1354, 1355, 1357, 1358, 1359, 1360, 1362, 1364, 1366];
const SALE_QTY = [30, 30, 15, 30, 15, 15, 15, 1, 15, 15, 15];

const movement = (id, movement_type, quantity, reference_type, reference_id, cost_price = '5.65') =>
    ({ id, movement_type, reference_type, reference_id, quantity, cost_price });

function fixture() {
    return {
        batch: {
            id: 292, obat_id: 77, obat_name: 'Obat Uji', unit: 'tablet', batch_number: 'B292',
            invoice_number: 'INV-292', quantity_remaining: 366, cost_price: '5.65', default_cost_price: '5925.00'
        },
        movements: [
            movement(9001, 'purchase', 600, 'purchase', 292),
            ...SALE_IDS.map((saleId, i) => movement(9002 + i, 'sale', -SALE_QTY[i], 'obat_sale', saleId)),
            movement(9013, 'sale', -15, 'sunday_clinic_billing', 501),
            movement(9014, 'sale', -15, 'sunday_clinic_billing', 502),
            movement(9015, 'sale', -8, 'sunday_clinic_billing', 503)
        ],
        sales: SALE_IDS.map((id) => ({ id, cost_total: '100.00' })),
        returns: []
    };
}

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

    test('rejects the current price and an unknown batch', async () => {
        await expect(run(fixture(), 5.65)).rejects.toMatchObject({
            code: 'SAME_COST', statusCode: 400, message: 'Harga baru sama dengan harga sekarang.'
        });
        await expect(computeImpact(connectionFor(fixture()).connection, 999, 5648))
            .rejects.toMatchObject({ code: 'BATCH_NOT_FOUND', statusCode: 404 });
    });
});
