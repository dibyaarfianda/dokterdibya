const fs = require('fs');
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
// Explicit opt-in integration check. Copies table structures only, writes synthetic data
// exclusively to a unique batch_cost_qa_* database, then drops that database.
const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');
const qaName = 'batch_cost_qa_' + Date.now();
function assertQaName(name) {
    if (!/^batch_cost_qa_\d+$/.test(name)) throw new Error('Unsafe QA database name');
}
const tables = ['obat', 'obat_batches', 'stock_movements', 'obat_sales', 'sunday_clinic_billing_returns'];
const socket = '/run/mysqld/mysqld.sock';

const WRONG = 6;
const RIGHT = 5648;
const DIFF = RIGHT - WRONG;
const sen = (value) => Math.round(Number(value) * 100);
const ok = (label) => console.log('ok - ' + label);

async function main() {
    assertQaName(qaName);
    const admin = await mysql.createConnection({ user: 'root', socketPath: socket, multipleStatements: true });
    let pool;
    try {
        await admin.query('CREATE DATABASE `' + qaName + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        for (const table of tables) await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        // Same session options as db.js, so the services see the same value types.
        pool = mysql.createPool({ user: 'root', socketPath: socket, database: qaName, connectionLimit: 8, timezone: '+07:00' });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        assert.equal(current.name, qaName);
        await pool.query(fs.readFileSync(path.join(root, 'migrations/20261224_batch_cost_corrections.sql'), 'utf8'));

        // Database, log files and cache are replaced before any service loads.
        const cleared = [];
        const quiet = () => {};
        require.cache[req.resolve('./db')] = { exports: pool };
        require.cache[req.resolve('./utils/logger')] = { exports: { info: quiet, warn: quiet, debug: quiet, error: console.error } };
        require.cache[req.resolve('./utils/cache')] = { exports: { delPattern: (pattern) => cleared.push(pattern) } };
        const ledger = req('./services/StockLedgerService');
        const inventory = req('./services/InventoryService');
        const corrections = req('./services/BatchCostCorrectionService');

        async function insert(table, values) {
            const [columns] = await pool.query('SHOW COLUMNS FROM `' + table + '`');
            const row = { ...values };
            for (const c of columns) {
                if (row[c.Field] !== undefined || c.Null === 'YES' || c.Default !== null || c.Extra.includes('auto_increment')) continue;
                if (c.Type.startsWith('enum(')) row[c.Field] = c.Type.match(/'([^']+)'/)[1];
                else if (/int|decimal|float|double/.test(c.Type)) row[c.Field] = 0;
                else if (/date|timestamp/.test(c.Type)) row[c.Field] = '2026-01-01';
                else row[c.Field] = 'QA';
            }
            const [result] = await pool.query('INSERT INTO `' + table + '` SET ?', row);
            return result.insertId;
        }
        const one = async (sql, params) => (await pool.query(sql, params))[0][0];
        const snapshot = async () => {
            const data = {};
            for (const table of tables) {
                data[table] = (await pool.query({ sql: 'SELECT * FROM `' + table + '` ORDER BY id', dateStrings: true }))[0];
            }
            return data;
        };
        const requestRow = (id) => one('SELECT * FROM batch_cost_corrections WHERE id = ?', [id]);
        const requestCount = async () => Number((await one('SELECT COUNT(*) AS n FROM batch_cost_corrections')).n);
        // call() fails with this code, changes no data row and leaves the request as it was.
        async function refused(call, code, statusCode, requestId) {
            const before = await snapshot();
            const requestBefore = requestId ? await requestRow(requestId) : null;
            let caught;
            await assert.rejects(call, (error) => { caught = error; return true; });
            assert.equal(caught.code, code, caught.stack);
            assert.equal(caught.statusCode, statusCode);
            assert.deepEqual(await snapshot(), before);
            if (requestId) assert.deepEqual(await requestRow(requestId), requestBefore);
            return caught;
        }
        const pendingView = async (id) => (await corrections.listCorrections({ status: 'pending' })).rows.find((r) => r.id === id);

        const staff = { id: 'QA-STAFF', name: 'QA Staff' };
        const doctor = { id: 'QA-DOC', name: 'QA Doctor' };
        const reason = 'Harga salah ketik saat input';

        // 1. Seed: base price 5925, an empty earlier batch at 5647.90, 600 units bought at 6.
        const PRICE = 8000;
        await insert('obat', { id: 1, code: 'QA1', name: 'QA Obat 1', price: PRICE, stock: 0, default_cost_price: 5925, is_active: 1 });
        const earlierId = await insert('obat_batches', {
            obat_id: 1, batch_number: 'QA-B0', purchase_date: '2026-12-16', cost_price: 5647.90, quantity_purchased: 120, quantity_remaining: 0
        });
        const { batchId } = await ledger.recordPurchase({
            obatId: 1, batchNumber: 'QA-B1', purchaseDate: '2026-12-18', costPrice: WRONG, quantity: 600, createdBy: 'QA'
        });

        // Real FIFO sales. extraCost: modal of other drugs on the same sale.
        async function sell(id, units, { extraCost = 0, ...sale }) {
            await insert('obat_sales', { id, sale_number: 'QA-' + id, status: 'draft', ...sale });
            const { totalCost } = await ledger.deductStockFIFO(1, units, 'obat_sale', id, 'QA');
            assert.equal(totalCost, units * WRONG);
            return totalCost + extraCost;
        }
        async function settle(id, costTotal, total) {
            await pool.query("UPDATE obat_sales SET status = 'paid', total = ?, cost_total = ?, profit = ? WHERE id = ?",
                [total, costTotal, total - costTotal, id]);
        }
        const saleUnits = { 1: 30, 2: 15, 3: 7 };
        await settle(1, await sell(1, 30, {}), 240000);
        await settle(2, await sell(2, 15, { extraCost: 1234.56 }), 150000.25);
        await settle(3, await sell(3, 7, {}), 56000);
        // A paid sale without a stored cost total: its movement is corrected, the row is not.
        await sell(5, 2, {});
        await pool.query("UPDATE obat_sales SET status = 'paid', cost_total = NULL, profit = NULL WHERE id = 5");
        await ledger.deductStockFIFO(1, 10, 'sunday_clinic_billing', 77, 'QA');
        const movement = (movement_type, quantity, reference_type) => insert('stock_movements', {
            obat_id: 1, batch_id: batchId, movement_type, quantity, cost_price: WRONG, reference_type, reference_id: 1
        });
        await movement('return', 4, 'sunday_clinic_billing_return');
        await movement('adjustment', 20, 'stock_adjustment');
        await movement('adjustment', -3, 'stock_adjustment');

        // Clinic returns: the other batch also has price 6, so only batch_id tells them apart.
        const allocation = (batch, quantity) => ({ sale_id: 900 + quantity, obat_id: 1, batch_id: batch, quantity, cost_price: WRONG });
        const mixedReturn = await insert('sunday_clinic_billing_returns', {
            billing_id: 77, kind: 'obat', quantity: 7, request_key: 'qa-mixed', stock_allocations: JSON.stringify([allocation(batchId, 4), allocation(earlierId, 3)])
        });
        const otherReturn = await insert('sunday_clinic_billing_returns', {
            billing_id: 78, kind: 'obat', quantity: 2, request_key: 'qa-other', stock_allocations: JSON.stringify([allocation(earlierId, 2)])
        });
        ok('seed: 600 units recorded at 6, sales, clinic usage, adjustments and returns');

        // 2. Odd price: 5648 is near the other purchases, 60000 is not.
        const preview = await corrections.previewCorrection(batchId, RIGHT);
        assert.equal(preview.odd_price, null);
        const odd = await refused(() => corrections.createCorrection(batchId, { new_cost: 60000, reason }, staff), 'PRICE_OUT_OF_RANGE', 409);
        assert.deepEqual(odd.data.comparator, { label: 'pembelian terakhir', cost: 5647.9 });
        assert.equal(await requestCount(), 0);
        ok('odd price refused with the last purchase as comparator, no request stored');

        // 3. Request. units_out: 30+15+7+2 sold, 10 clinic, 3 adjusted away, 4 returned.
        const created = await corrections.createCorrection(batchId, { new_cost: RIGHT, reason }, staff);
        assert.equal(created.status, 'pending');
        const impact = created.impact_at_request;
        assert.equal(impact.old_cost, WRONG);
        assert.equal(impact.units_out, 63);
        assert.equal(impact.hpp_delta, 63 * DIFF);
        assert.equal(impact.sales_cost_delta, 52 * DIFF);
        assert.deepEqual(impact.sales.map((s) => [s.id, s.quantity]), [[1, 30], [2, 15], [3, 7]]);
        assert.deepEqual(impact.returns, [{ id: mixedReturn, allocations: 1 }]);
        assert.deepEqual(impact.warnings.map((w) => [w.code, w.ids]), [['SALE_NO_COST_TOTAL', [5]]]);
        assert.equal(impact.default_cost_follows, false);
        assert.equal((await pendingView(created.id)).current_impact.fingerprint, impact.fingerprint);
        ok('request stored; units_out 63 leaves out the purchase and the inbound adjustment');
        await refused(() => corrections.createCorrection(batchId, { new_cost: RIGHT, reason }, staff), 'CORRECTION_PENDING', 409, created.id);
        ok('second request for the same batch refused');

        // 4. A sale still being confirmed blocks the approval.
        const cost4 = await sell(4, 5, {});
        const live = await pendingView(created.id);
        assert.deepEqual(live.current_impact.warnings.find((w) => w.code === 'SALE_IN_PROGRESS').ids, [4]);
        for (const fingerprint of [impact.fingerprint, live.current_impact.fingerprint]) {
            await refused(() => corrections.approveCorrection(created.id, doctor, { fingerprint }), 'SALE_IN_PROGRESS', 409, created.id);
        }
        assert.equal((await requestRow(created.id)).status, 'pending');
        ok('draft sale with movements -> SALE_IN_PROGRESS, nothing changed, still pending');

        // 5. The sale is paid; the fingerprint of the request is now stale.
        await settle(4, cost4, 40000);
        saleUnits[4] = 5;
        const stale = await refused(() => corrections.approveCorrection(created.id, doctor, { fingerprint: impact.fingerprint }), 'IMPACT_CHANGED', 409, created.id);
        assert.equal((await requestRow(created.id)).status, 'pending');
        const fresh = (await pendingView(created.id)).current_impact;
        assert.equal(stale.data.impact.fingerprint, fresh.fingerprint);
        ok('stale fingerprint -> IMPACT_CHANGED, nothing changed, still pending');

        // 6. Approve.
        const before = await snapshot();
        cleared.length = 0;
        const approved = await corrections.approveCorrection(created.id, doctor, { fingerprint: fresh.fingerprint, decision_note: 'QA ok' });
        const after = await snapshot();
        assert.equal(approved.status, 'approved');
        assert.equal(approved.decided_by_id, doctor.id);
        assert.equal(approved.decision_note, 'QA ok');
        assert.deepEqual(cleared, ['obat:']);

        // What the tables must look like, built from the state before the approval.
        const money = (value) => (value / 100).toFixed(2);
        const expected = structuredClone(before);
        expected.obat_batches.find((b) => b.id === batchId).cost_price = '5648.00';
        for (const m of expected.stock_movements) if (m.batch_id === batchId) m.cost_price = '5648.00';
        for (const sale of expected.obat_sales) {
            if (!saleUnits[sale.id]) continue;
            const delta = saleUnits[sale.id] * DIFF * 100;
            sale.cost_total = money(sen(sale.cost_total) + delta);
            sale.profit = money(sen(sale.profit) - delta);
            sale.updated_at = after.obat_sales.find((s) => s.id === sale.id).updated_at;
        }
        expected.sunday_clinic_billing_returns.find((r) => r.id === mixedReturn).stock_allocations =
            JSON.stringify([{ ...allocation(batchId, 4), cost_price: RIGHT }, allocation(earlierId, 3)]);

        assert.deepEqual(after.obat_batches, expected.obat_batches);
        ok('batch price is 5648, quantity_remaining and the earlier batch unchanged');
        assert.deepEqual(after.stock_movements, expected.stock_movements);
        assert.equal(after.stock_movements.filter((m) => m.batch_id === batchId && sen(m.cost_price) === sen(WRONG)).length, 0);
        ok('every movement of the batch is at 5648');
        assert.deepEqual(after.obat_sales, expected.obat_sales);
        ok('cost_total and profit of each sale moved by quantity x 5642; sale without cost_total untouched');
        assert.deepEqual(after.sunday_clinic_billing_returns, expected.sunday_clinic_billing_returns);
        assert.equal(JSON.parse(after.sunday_clinic_billing_returns.find((r) => r.id === otherReturn).stock_allocations)[0].cost_price, WRONG);
        ok('return allocation of the batch is 5648, allocations of the other batch untouched');
        assert.deepEqual(after.obat, before.obat);
        ok('obat.stock and default_cost_price 5925 unchanged');

        const applied = approved.applied_json;
        assert.deepEqual(applied.batch, { id: batchId, before: WRONG, after: RIGHT });
        assert.equal(applied.movements.length, after.stock_movements.length);
        assert.deepEqual(applied.sales.map((s) => [s.id, sen(s.cost_total_before), sen(s.cost_total_after), sen(s.profit_before), sen(s.profit_after)]),
            Object.keys(saleUnits).map((id) => {
                const [b, a] = [before, after].map((data) => data.obat_sales.find((s) => s.id === Number(id)));
                return [b.id, sen(b.cost_total), sen(a.cost_total), sen(b.profit), sen(a.profit)];
            }));
        assert.deepEqual(applied.returns.map((r) => r.id), [mixedReturn]);
        assert.equal(applied.default_cost, null);
        ok('applied_json holds the before and after of every change');

        // 7. Profit report: 59 units on obat sales and 10 at the clinic.
        const { from, to } = await one(
            "SELECT DATE_FORMAT(NOW() - INTERVAL 1 DAY, '%Y-%m-%d') AS `from`, DATE_FORMAT(NOW() + INTERVAL 1 DAY, '%Y-%m-%d') AS `to`");
        const report = (await inventory.calculateProfit(from, to)).items.find((i) => i.obat_id === 1);
        const units = 59 + 10;
        assert.equal(Number(report.qty_sold), units);
        assert.equal(sen(report.revenue), sen(units * PRICE));
        assert.equal(sen(report.profit), sen(units * PRICE - units * RIGHT));
        ok('profit report equals revenue minus 69 units x 5648');

        // 8. Decided once.
        await refused(() => corrections.approveCorrection(created.id, doctor, { fingerprint: fresh.fingerprint }), 'ALREADY_DECIDED', 409, created.id);
        ok('second approval -> ALREADY_DECIDED');

        // 9. The base price follows only when it equals the old price exactly.
        for (const [obatId, base, follows] of [[2, '6.00', true], [3, '6.01', false]]) {
            await insert('obat', { id: obatId, code: 'QA' + obatId, name: 'QA Obat ' + obatId, price: PRICE, stock: 0, default_cost_price: base, is_active: 1 });
            const only = await ledger.recordPurchase({ obatId, purchaseDate: '2026-12-18', costPrice: WRONG, quantity: 10, createdBy: 'QA' });
            const count = await requestCount();
            const error = await refused(() => corrections.createCorrection(only.batchId, { new_cost: RIGHT, reason }, staff), 'PRICE_OUT_OF_RANGE', 409);
            assert.deepEqual(error.data.comparator, { label: 'harga dasar', cost: Number(base) });
            assert.equal(await requestCount(), count);
            const asked = await corrections.createCorrection(only.batchId, { new_cost: RIGHT, reason, confirm_price: true }, staff);
            assert.equal(asked.impact_at_request.default_cost_follows, follows);
            const done = await corrections.approveCorrection(asked.id, doctor, { fingerprint: asked.impact_at_request.fingerprint });
            assert.deepEqual(done.applied_json.default_cost, follows ? { before: WRONG, after: RIGHT } : null);
            const row = await one('SELECT stock, default_cost_price FROM obat WHERE id = ?', [obatId]);
            assert.deepEqual([row.stock, row.default_cost_price], [10, follows ? '5648.00' : base]);
            assert.equal((await one('SELECT cost_price FROM obat_batches WHERE id = ?', [only.batchId])).cost_price, '5648.00');
            ok(`base price ${base}: asks for confirm_price, then default_cost_price ${follows ? 'follows to 5648' : 'stays'}`);
        }

        // 10. The remaining decisions; none of them touches a price.
        const ask = () => corrections.createCorrection(batchId, { new_cost: 5700, reason }, staff);
        const prices = await snapshot();
        const cancelled = await ask();
        await refused(() => corrections.cancelCorrection(cancelled.id, doctor), 'NOT_REQUESTER', 403, cancelled.id);
        assert.equal((await corrections.cancelCorrection(cancelled.id, staff)).status, 'rejected');
        assert.equal((await corrections.rejectCorrection((await ask()).id, doctor, 'tidak cocok')).decision_note, 'tidak cocok');
        assert.deepEqual(await snapshot(), prices);
        const outdated = await ask();
        await pool.query('UPDATE obat_batches SET cost_price = 5650 WHERE id = ?', [batchId]);
        assert.equal((await pendingView(outdated.id)).stale, true);
        const changed = await snapshot();
        await assert.rejects(
            corrections.approveCorrection(outdated.id, doctor, { fingerprint: outdated.impact_at_request.fingerprint }),
            { code: 'BATCH_COST_CHANGED', statusCode: 409 });
        assert.equal((await requestRow(outdated.id)).status, 'rejected');
        assert.deepEqual(await snapshot(), changed);
        ok('cancel, reject and automatic rejection change no price');

        console.log('batch cost correction isolated verification OK');
    } finally {
        try {
            if (pool) await pool.end();
        } catch (error) {
            console.error('pool.end failed (continuing to drop QA database):', error && error.message || error);
        }
        assertQaName(qaName);
        await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
        try {
            await admin.end();
        } catch (error) {
            console.error('admin.end failed:', error && error.message || error);
        }
        console.log('Isolated QA database removed');
    }
}
main().then(() => process.exit(0)).catch(error => { console.error(error && error.stack || error); process.exit(1); });
