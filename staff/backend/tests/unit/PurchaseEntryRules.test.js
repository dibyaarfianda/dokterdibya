const fs = require('fs');
const path = require('path');
const { expiryProblem, findDuplicateBatch, EXPIRY_REQUIRED, DUPLICATE_MESSAGE } = require('../../services/PurchaseEntryRules');

describe('purchase entry: expiry date', () => {
    test('a date is accepted', () => {
        expect(expiryProblem({ expiry_date: '2028-03-31' })).toBeNull();
    });
    test('no date needs the explicit "Tidak ada tanggal" choice', () => {
        expect(expiryProblem({ expiry_date: null })).toBe(EXPIRY_REQUIRED);
        expect(expiryProblem({ expiry_date: '' })).toBe(EXPIRY_REQUIRED);
        expect(expiryProblem({})).toBe(EXPIRY_REQUIRED);
        expect(expiryProblem({ expiry_date: null, no_expiry: true })).toBeNull();
    });
    test('only a real true counts as the choice', () => {
        expect(expiryProblem({ no_expiry: 'false' })).toBe(EXPIRY_REQUIRED);
        expect(expiryProblem({ no_expiry: 1 })).toBe(EXPIRY_REQUIRED);
    });
    test('a date together with "Tidak ada tanggal" is refused', () => {
        expect(expiryProblem({ expiry_date: '2028-03-31', no_expiry: true })).toMatch(/salah satu/);
    });
    test('a value that is not a calendar date is refused', () => {
        expect(expiryProblem({ expiry_date: '31/03/2028' })).toMatch(/tidak valid/);
        expect(expiryProblem({ expiry_date: '2028-02-31' })).toMatch(/tidak valid/);
        expect(expiryProblem({ expiry_date: '0028-03-31' })).toMatch(/tidak valid/);
    });
});

describe('purchase entry: same batch already recorded', () => {
    test('looks for the same drug, batch number and purchase date', async () => {
        const calls = [];
        const db = { query: async (sql, params) => { calls.push([sql, params]); return [[{ id: 7, quantity_purchased: 20 }]]; } };
        const found = await findDuplicateBatch(db, { obatId: 3, batchNumber: ' A1 ', purchaseDate: '2026-12-17' });
        expect(found).toEqual({ id: 7, quantity_purchased: 20 });
        expect(calls[0][1]).toEqual([3, 'A1', '2026-12-17']);
        expect(calls[0][0]).toMatch(/obat_id = \?/);
        expect(calls[0][0]).toMatch(/batch_number = \?/);
        expect(calls[0][0]).toMatch(/purchase_date = \?/);
    });
    test('nothing found is null', async () => {
        const db = { query: async () => [[]] };
        expect(await findDuplicateBatch(db, { obatId: 3, batchNumber: 'A1', purchaseDate: '2026-12-17' })).toBeNull();
    });
    test('the message asks before saving again', () => {
        expect(DUPLICATE_MESSAGE).toBe('Batch ini sudah pernah dicatat pada tanggal pembelian yang sama. Simpan lagi?');
    });
});

describe('purchase route and form use the rules', () => {
    const route = fs.readFileSync(path.resolve(__dirname, '../../routes/inventory.js'), 'utf8');
    const page = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/legacy/patient-tools.js'), 'utf8');
    test('route checks expiry and duplicates before recording', () => {
        const purchase = route.slice(route.indexOf("router.post('/purchase'"), route.indexOf("router.get('/batches'"));
        expect(purchase.indexOf('expiryProblem(')).toBeGreaterThan(-1);
        expect(purchase.indexOf('findDuplicateBatch(')).toBeGreaterThan(purchase.indexOf('expiryProblem('));
        expect(purchase.indexOf('recordPurchase(')).toBeGreaterThan(purchase.indexOf('findDuplicateBatch('));
        expect(purchase).toMatch(/confirm_duplicate !== true/);
        expect(purchase).toMatch(/status\(409\)/);
        expect(purchase).toMatch(/DUPLICATE_BATCH/);
    });
    test('form sends the choice, asks on a duplicate and can keep the form open', () => {
        expect(page).toMatch(/no_expiry:/);
        expect(page).toMatch(/confirm_duplicate:/);
        expect(page).toMatch(/DUPLICATE_BATCH/);
        expect(page).toMatch(/Simpan &amp; tambah batch lain/);
        expect(page).toMatch(/Tidak ada tanggal/);
        expect(page).toMatch(/window\.submitPurchaseStockAndAdd = /);
    });
});
