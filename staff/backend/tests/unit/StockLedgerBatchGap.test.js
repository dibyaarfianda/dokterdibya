const { createFakeConnection } = require('../helpers/fakeConnection');

jest.mock('../../db', () => ({ getConnection: jest.fn(), query: jest.fn() }));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { planAdjustmentAllocation, applyAdjustmentInTransaction } = require('../../services/StockLedgerService');

const batches40 = [{ id: 1, quantity_remaining: 25, cost_price: 1000 }, { id: 2, quantity_remaining: 15, cost_price: 1100 }];

describe('planAdjustmentAllocation: increases fill the batch gap first', () => {
    test('stock 0, batches 40, +40 -> all 40 fill the gap, no new batch', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 40, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 0 });
        expect(plan).toEqual({ deductions: [], legacyQuantity: 0, legacyCostPrice: 1200, gapFillQuantity: 40, newBatchQuantity: 0 });
    });

    test('stock 30, batches 40, +25 -> 10 fill the gap, 15 new batch', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 25, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 30 });
        expect(plan.gapFillQuantity).toBe(10);
        expect(plan.newBatchQuantity).toBe(15);
    });

    test('stock 40, batches 40, +5 -> no gap, 5 new batch', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 5, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 40 });
        expect(plan.gapFillQuantity).toBe(0);
        expect(plan.newBatchQuantity).toBe(5);
    });

    test('batch total below stock: whole increase becomes a new batch', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 5, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 90 });
        expect(plan).toMatchObject({ gapFillQuantity: 0, newBatchQuantity: 5 });
    });

    test('stockBefore missing keeps the old behaviour', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 5, batches: batches40, batchId: null, unitCost: 1200 });
        expect(plan).toMatchObject({ gapFillQuantity: 0, newBatchQuantity: 5 });
    });

    test('a decrease is unchanged', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: -30, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 0 });
        expect(plan.deductions).toEqual([{ batchId: 1, quantity: 25, costPrice: 1000 }, { batchId: 2, quantity: 5, costPrice: 1100 }]);
        expect(plan.newBatchQuantity).toBe(0);
        expect(plan.gapFillQuantity).toBe(0);
        expect(plan.legacyQuantity).toBe(0);
    });
});

describe('applyAdjustmentInTransaction with a batch gap', () => {
    function handlers(stock) {
        let nextId = 700;
        return [
            [/FROM obat WHERE id = \? FOR UPDATE/, [[{ id: 7, stock, default_cost_price: 1200 }]]],
            [/FROM obat_batches[\s\S]*FOR UPDATE/, [batches40]],
            [/FROM obat_batches[\s\S]*LIMIT 1/, [[{ cost_price: 1100 }]]],
            [/INSERT INTO obat_batches/, () => [{ affectedRows: 1, insertId: 88 }]],
            [/INSERT INTO stock_movements/, () => [{ affectedRows: 1, insertId: nextId++ }]],
            [/UPDATE obat SET stock = stock \+ \?/, [{ affectedRows: 1 }]]
        ];
    }

    test('gap only: one movement with no batch, no new batch, stock still moves by the full delta', async () => {
        const { connection, calls } = createFakeConnection(handlers(0));
        const result = await applyAdjustmentInTransaction(connection, {
            requestId: 31, obatId: 7, batchId: null, quantityDelta: 40, reasonCategory: 'opname', actorName: 'dr. Uji'
        });
        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movements).toHaveLength(1);
        // obat_id, batch_id, quantity, cost_price, request id, notes, actor
        expect(movements[0].params[1]).toBeNull();
        expect(movements[0].params[2]).toBe(40);
        expect(movements[0].params[5]).toMatch(/mengisi selisih batch$/);
        expect(calls.some((c) => /INSERT INTO obat_batches/.test(c.sql))).toBe(false);
        const stockUpdate = calls.find((c) => /UPDATE obat SET stock = stock \+ \?/.test(c.sql));
        expect(stockUpdate.params).toEqual([40, 7]);
        expect(result).toEqual({ stockBefore: 0, stockAfter: 40, movementIds: [700] });
    });

    test('gap and rest: gap movement without batch, then a new batch for the rest', async () => {
        const { connection, calls } = createFakeConnection(handlers(30));
        await applyAdjustmentInTransaction(connection, {
            requestId: 32, obatId: 7, batchId: null, quantityDelta: 25, reasonCategory: 'opname', actorName: 'dr. Uji'
        });
        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movements.map((m) => [m.params[1], m.params[2]])).toEqual([[null, 10], [88, 15]]);
        expect(movements[0].params[5]).toMatch(/mengisi selisih batch$/);
        expect(movements[1].params[5]).not.toMatch(/mengisi selisih batch/);
        const batchInsert = calls.find((c) => /INSERT INTO obat_batches/.test(c.sql));
        expect(batchInsert.params.slice(2, 4)).toEqual([15, 15]);
        expect(calls.find((c) => /UPDATE obat SET stock = stock \+ \?/.test(c.sql)).params).toEqual([25, 7]);
    });

    test('no gap: unchanged behaviour, one new batch for the whole increase', async () => {
        const { connection, calls } = createFakeConnection(handlers(40));
        await applyAdjustmentInTransaction(connection, {
            requestId: 33, obatId: 7, batchId: null, quantityDelta: 5, reasonCategory: 'lainnya', actorName: 'dr. Uji'
        });
        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movements.map((m) => [m.params[1], m.params[2]])).toEqual([[88, 5]]);
        expect(movements[0].params[5]).toBe('Penyesuaian #33 (lainnya)');
    });
});

describe('the gap is the true sum over every batch of the drug (review finding 3)', () => {
    test('planner: batchTotal, when given, is the gap base instead of the FIFO list', () => {
        const plan = planAdjustmentAllocation({ quantityDelta: 40, batches: batches40, batchId: null, unitCost: 1200, stockBefore: 0, batchTotal: 30 });
        expect(plan).toMatchObject({ gapFillQuantity: 30, newBatchQuantity: 10 });
    });

    // The fake honours the positive-only filter, so a negative batch is seen only by a query over all batches.
    const allBatches = [...batches40, { id: 3, quantity_remaining: -10, cost_price: 900 }, { id: 4, quantity_remaining: 0, cost_price: 900 }];
    function filteringHandlers(stock) {
        let nextId = 700;
        return [
            [/FROM obat WHERE id = \? FOR UPDATE/, [[{ id: 7, stock, default_cost_price: 1200 }]]],
            [/FROM obat_batches[\s\S]*FOR UPDATE/, (params, sql) => [/quantity_remaining > 0/.test(sql)
                ? allBatches.filter((b) => b.quantity_remaining > 0) : allBatches]],
            [/FROM obat_batches[\s\S]*LIMIT 1/, [[{ cost_price: 1100 }]]],
            [/UPDATE obat_batches/, [{ affectedRows: 1 }]],
            [/INSERT INTO obat_batches/, () => [{ affectedRows: 1, insertId: 88 }]],
            [/INSERT INTO stock_movements/, () => [{ affectedRows: 1, insertId: nextId++ }]],
            [/UPDATE obat SET stock = stock \+ \?/, [{ affectedRows: 1 }]]
        ];
    }

    test('increase: a negative batch lowers the gap (batches 25+15-10 = 30, stock 0, +40 -> 30 gap, 10 new batch)', async () => {
        const { connection, calls } = createFakeConnection(filteringHandlers(0));
        await applyAdjustmentInTransaction(connection, {
            requestId: 34, obatId: 7, batchId: null, quantityDelta: 40, reasonCategory: 'opname', actorName: 'dr. Uji'
        });
        const movements = calls.filter((c) => /INSERT INTO stock_movements/.test(c.sql));
        expect(movements.map((m) => [m.params[1], m.params[2]])).toEqual([[null, 30], [88, 10]]);
        const batchRead = calls.find((c) => /FROM obat_batches[\s\S]*FOR UPDATE/.test(c.sql));
        expect(batchRead.sql).not.toMatch(/quantity_remaining > 0/);
    });

    test('decrease: batches are still picked from those with stock only; a zero batch cannot be chosen', async () => {
        const { connection, calls } = createFakeConnection(filteringHandlers(40));
        await applyAdjustmentInTransaction(connection, {
            requestId: 35, obatId: 7, batchId: null, quantityDelta: -30, reasonCategory: 'opname', actorName: 'dr. Uji'
        });
        const deductions = calls.filter((c) => /UPDATE obat_batches/.test(c.sql)).map((c) => [c.params[1], c.params[0]]);
        expect(deductions).toEqual([[1, 25], [2, 5]]);

        const chosen = createFakeConnection(filteringHandlers(40));
        await expect(applyAdjustmentInTransaction(chosen.connection, {
            requestId: 36, obatId: 7, batchId: 4, quantityDelta: -1, reasonCategory: 'opname', actorName: 'dr. Uji'
        })).rejects.toMatchObject({ statusCode: 409, message: 'Batch tidak ditemukan untuk obat ini' });
    });
});
