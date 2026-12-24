const request = require('supertest');
const express = require('express');

jest.mock('../../middleware/auth', () => {
    const pass = (req, res, next) => next();
    const factory = () => pass;
    return {
        verifyToken: (req, res, next) => {
            req.user = { id: 'U1', name: 'Staf Uji' };
            next();
        },
        requireMenuAccessOrAccountPermission: factory,
        requirePermission: factory
    };
});
jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/InventoryService', () => ({ recordPurchase: jest.fn() }));
jest.mock('../../services/StockAdjustmentRequestService', () => ({
    createAdjustmentRequest: jest.fn(),
    actorFromRequest: jest.fn()
}));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));

const db = require('../../db');
const InventoryService = require('../../services/InventoryService');

const app = express();
app.use(express.json());
app.use('/api/inventory', require('../../routes/inventory'));

const body = (extra) => ({
    obat_id: 3,
    batch_number: 'A1',
    purchase_date: '2026-12-24',
    expiry_date: '2028-03-31',
    quantity: 10,
    ...extra
});
const purchase = (extra) => request(app).post('/api/inventory/purchase').send(body(extra));

let duplicateRows;

beforeEach(() => {
    jest.clearAllMocks();
    duplicateRows = [];
    db.query.mockImplementation(async (sql) => {
        if (/batch_number = \?/.test(sql)) return [duplicateRows];
        if (/FROM obat_batches/.test(sql)) return [[{ cost_price: '5647.90' }]];
        return [[{ default_cost_price: '5925.00' }]];
    });
    InventoryService.recordPurchase.mockResolvedValue({ success: true, batchId: 12 });
});

test.each([['5648'], [5647.9], [0], [undefined]])('cost_price %p is refused with 400', async (cost) => {
    const res = await purchase({ cost_price: cost, confirm_price: true });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
        success: false,
        code: 'PRICE_NOT_WHOLE_RUPIAH',
        message: 'Harga harus rupiah bulat tanpa koma.'
    });
    expect(InventoryService.recordPurchase).not.toHaveBeenCalled();
});

test('the whole-rupiah check comes before the other field checks', async () => {
    const res = await purchase({ cost_price: '5648', quantity: 0 });
    expect(res.body.code).toBe('PRICE_NOT_WHOLE_RUPIAH');
});

test('an odd price asks for confirmation', async () => {
    const res = await purchase({ cost_price: 6 });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
        success: false,
        code: 'PRICE_OUT_OF_RANGE',
        message: 'Harga Rp6 jauh di bawah pembelian terakhir Rp5.648. Yakin?',
        comparator: { label: 'pembelian terakhir', cost: 5647.9 }
    });
    expect(InventoryService.recordPurchase).not.toHaveBeenCalled();
});

test('a much higher price is formatted with dots', async () => {
    const res = await purchase({ cost_price: 56480 });
    expect(res.body.message).toBe('Harga Rp56.480 jauh di atas pembelian terakhir Rp5.648. Yakin?');
});

test('the odd price is asked before the duplicate batch', async () => {
    duplicateRows = [{ id: 7, quantity_purchased: 10 }];
    const res = await purchase({ cost_price: 6 });
    expect(res.body.code).toBe('PRICE_OUT_OF_RANGE');
    const confirmed = await purchase({ cost_price: 6, confirm_price: true });
    expect(confirmed.body.code).toBe('DUPLICATE_BATCH');
    expect(InventoryService.recordPurchase).not.toHaveBeenCalled();
});

test('only a real true confirms the price', async () => {
    const res = await purchase({ cost_price: 6, confirm_price: 'true' });
    expect(res.status).toBe(409);
    expect(InventoryService.recordPurchase).not.toHaveBeenCalled();
});

test('a confirmed odd price is recorded', async () => {
    const res = await purchase({ cost_price: 6, confirm_price: true });
    expect(res.status).toBe(201);
    expect(InventoryService.recordPurchase).toHaveBeenCalledWith(expect.objectContaining({ costPrice: 6 }));
});

test('a normal price needs no confirmation', async () => {
    const res = await purchase({ cost_price: 5648 });
    expect(res.status).toBe(201);
    expect(InventoryService.recordPurchase).toHaveBeenCalledWith(expect.objectContaining({ costPrice: 5648 }));
});
