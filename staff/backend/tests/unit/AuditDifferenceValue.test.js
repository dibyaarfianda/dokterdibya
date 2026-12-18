// Audit Obat values a stock difference at the selling price (user decision 18 Dec 2026).
// Example that started it: Vipalbumin, 4 sachets missing, sale 85.000, cost 70.763 -> -340.000.
const fs = require('fs');
const path = require('path');
const { differenceUnitValue, effectiveUnitCost } = require('../../services/StockLedgerService');
const Requests = require('../../services/StockAdjustmentRequestService');

const source = (name) => fs.readFileSync(path.join(__dirname, '../../services', name), 'utf8');

describe('difference value uses the selling price', () => {
    test('selling price first, purchase cost only without one', () => {
        expect(differenceUnitValue({ salePrice: '85000.00', defaultCostPrice: '70763.00', latestBatchCost: 70763 })).toBe(85000);
        expect(differenceUnitValue({ salePrice: 0, defaultCostPrice: '70763.00' })).toBe(70763);
        expect(differenceUnitValue({ salePrice: null, defaultCostPrice: 0, latestBatchCost: 900 })).toBe(900);
        expect(differenceUnitValue({})).toBe(0);
    });

    test('the ledger cost is unchanged', () => {
        expect(effectiveUnitCost({ defaultCostPrice: '70763.00', latestBatchCost: 1 })).toBe(70763);
    });

    test('a request for 4 missing sachets shows -340.000', () => {
        const view = Requests.toRequestView({
            quantity_delta: -4, status: 'pending', age_days: 0,
            sale_price: '85000.00', default_cost_price: '70763.00', latest_batch_cost: '70763.00'
        });
        expect(view.value).toBe(-340000);
    });

    test('every audit query reads the selling price', () => {
        expect(source('StockAdjustmentRequestService.js')).toContain('o.price AS sale_price');
        expect(source('StockOpnameBaselineService.js')).toContain('o.price AS sale_price');
        const sessions = source('StockOpnameSessionService.js');
        expect(sessions.match(/CASE WHEN o\.price > 0 THEN o\.price/g)).toHaveLength(2);
        expect(sessions).not.toMatch(/CASE WHEN o\.default_cost_price/);
    });

    test('applying an adjustment still books the purchase cost', () => {
        const ledger = source('StockLedgerService.js');
        const apply = ledger.slice(ledger.indexOf('async function applyAdjustmentInTransaction'));
        expect(apply).toContain('effectiveUnitCost(');
        expect(apply).not.toContain('differenceUnitValue(');
    });
});
