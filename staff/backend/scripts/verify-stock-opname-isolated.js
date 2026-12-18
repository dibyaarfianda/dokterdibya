// Stok Opname (bagian 1) - explicit opt-in check on real MariaDB (run on the VPS as root).
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*), writes synthetic data
// exclusively to a unique stock_opname_qa_* database, runs migrations 20261216 and 20261217 (batch repair,
// shelf photos) inside it, calls the real services, then drops that database (also on failure). Never writes
// to dibyaklinik. Shelf photos go to an in-memory storage injected into StockOpnamePhotoService; the real R2
// module is wrapped and the script fails if it is ever called.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'stock_opname_qa_';
const qaName = PREFIX + Date.now();
if (!qaName.startsWith(PREFIX) || !/^stock_opname_qa_\d+$/.test(qaName)) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const tables = [
    'obat', 'obat_batches', 'stock_movements',
    'sunday_clinic_billings', 'sunday_clinic_billing_items',
    'sunday_clinic_additional_billings', 'sunday_clinic_additional_billing_items',
    'obat_sales', 'obat_sale_items'
];
// Keys the counter (staff) must never receive.
const HIDDEN_KEYS = ['system_qty_at_count', 'anchor_movement_id', 'pending_bill_qty', 'pending_bill_count',
    'draft_sale_qty', 'stock', 'difference', 'difference_value'];

const STAFF = { id: 'qa-staff', name: 'QA Staf', isDoctor: false };
const DOCTOR = { id: 'qa-doctor', name: 'QA Dokter', isDoctor: true };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// reference_type of stock_movements differs between installs (ENUM or VARCHAR). Use what
// verify-stock-ledger-isolated.js uses ('qa') unless the column is an ENUM without it.
function saleReferenceType(columnType) {
    const type = String(columnType || '');
    if (!/^enum\(/i.test(type)) return 'qa';
    const values = [...type.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    if (values.includes('qa')) return 'qa';
    if (values.includes('sale')) return 'sale';
    return values[0];
}

// Ctrl+C or a kill must not leave the scratch database behind.
let pool = null;
let qaCreated = false;
let signalHandled = false;
async function dropOnSignal(signal) {
    if (signalHandled) return;
    signalHandled = true;
    console.error(`${signal} received: dropping scratch database ${qaName}`);
    try {
        if (pool) await Promise.race([pool.end(), sleep(5000)]);
    } catch (_e) {
        // continue to the drop
    }
    let connection = null;
    try {
        if (!qaName.startsWith(PREFIX) || !/^stock_opname_qa_\d+$/.test(qaName)) throw new Error('refusing to drop ' + qaName);
        if (qaCreated) {
            connection = await mysql.createConnection({ user: 'root', socketPath: socket });
            await connection.query('DROP DATABASE IF EXISTS `' + qaName + '`');
            console.error('Isolated QA database removed: ' + qaName);
        }
    } catch (error) {
        console.error(`FAIL cleanup after ${signal}: ${error && error.message || error}`);
    } finally {
        try {
            if (connection) await connection.end();
        } catch (_e) {
            // exiting anyway
        }
        process.exit(1);
    }
}
process.on('SIGINT', () => { dropOnSignal('SIGINT'); });
process.on('SIGTERM', () => { dropOnSignal('SIGTERM'); });

let currentCheck = 'setup';
let checks = 0;
async function check(name, fn) {
    currentCheck = name;
    await fn();
    checks += 1;
    console.log('OK ' + name);
}

async function expectError(promise, statusCode, code) {
    let error = null;
    try {
        await promise;
    } catch (e) {
        error = e;
    }
    assert.ok(error, `expected error ${statusCode}${code ? ' ' + code : ''}, got success`);
    assert.equal(error.statusCode, statusCode, `expected statusCode ${statusCode}, got ${error.statusCode} (${error.message})`);
    if (code) assert.equal(error.code, code, `expected code ${code}, got ${error.code} (${error.message})`);
    return error;
}

async function main() {
    const admin = await mysql.createConnection({ user: 'root', socketPath: socket, multipleStatements: true });
    let failed = false;
    try {
        qaCreated = true; // set before CREATE: a signal during CREATE still drops (IF EXISTS)
        await admin.query('CREATE DATABASE `' + qaName + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        for (const table of tables) {
            await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        }
        // stock_adjustment_requests exists in production (20261106); copy its real structure. Fall back
        // to the 20261106 migration only when production does not have it.
        const [sarExists] = await admin.query(
            "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'dibyaklinik' AND TABLE_NAME = 'stock_adjustment_requests'"
        );
        const sarFromProduction = Number(sarExists[0].n) === 1;
        if (sarFromProduction) {
            await admin.query(`CREATE TABLE \`${qaName}\`.stock_adjustment_requests LIKE dibyaklinik.stock_adjustment_requests`);
        }

        pool = mysql.createPool({
            user: 'root', socketPath: socket, database: qaName, connectionLimit: 8,
            multipleStatements: true, timezone: '+07:00'
        });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        if (!current.name || !current.name.startsWith(PREFIX)) throw new Error('pool is not on a scratch database: ' + current.name);

        if (!sarFromProduction) {
            await pool.query(fs.readFileSync(path.join(root, 'migrations/20261106_stock_adjustment_requests.sql'), 'utf8'));
        }
        await pool.query(fs.readFileSync(path.join(root, 'migrations/20261216_stock_opname.sql'), 'utf8'));
        // Rapikan Batch: split rows per count, repair status columns, repair log (same scratch pool).
        await pool.query(fs.readFileSync(path.join(root, 'migrations/20261217_batch_repair.sql'), 'utf8'));
        // Shelf photos: every count needs one (table of 20261217_stock_opname_photos.sql).
        await pool.query(fs.readFileSync(path.join(root, 'migrations/20261217_stock_opname_photos.sql'), 'utf8'));
        // Tanggungan petugas (20261218): the request list reads staff_liabilities; staff come from users.
        await pool.query(fs.readFileSync(path.join(root, 'migrations/20261218_staff_liabilities.sql'), 'utf8'));
        await pool.query('CREATE TABLE IF NOT EXISTS users LIKE dibyaklinik.users');
        console.log(`scratch database ${qaName} ready (stock_adjustment_requests ${sarFromProduction ? 'LIKE dibyaklinik' : 'from 20261106'}, 20261216 + 20261217 x2 applied)`);
        const [refColumns] = await pool.query('SHOW COLUMNS FROM `' + qaName + "`.stock_movements LIKE 'reference_type'");
        const refType = refColumns && refColumns[0] ? refColumns[0].Type : null;
        const SALE_REF = saleReferenceType(refType);
        console.log(`stock_movements.reference_type Type: ${refType} -> QA sales use '${SALE_REF}'`);

        const dbId = req.resolve('./db');
        require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: pool };
        const ledger = req('./services/StockLedgerService');
        const sessions = req('./services/StockOpnameSessionService');
        const counts = req('./services/StockOpnameCountService');
        const baselineSvc = req('./services/StockOpnameBaselineService');
        const requests = req('./services/StockAdjustmentRequestService');
        const reconciliation = req('./services/DrugAuditReconciliationService');
        const batchRepair = req('./services/BatchRepairService');
        const photos = req('./services/StockOpnamePhotoService');
        const sharp = req('sharp');

        // In-memory storage with the r2Storage-shaped calls the photo service makes. The real R2
        // module is wrapped so any call to it is counted (and answered with an error): the script
        // must never reach R2.
        const memoryObjects = new Map();
        const memoryStorage = {
            isR2Configured: () => true,
            uploadBuffer: async (key, buffer, mimeType) => { memoryObjects.set(key, { buffer, mimeType }); return { success: true, key }; },
            getFileBuffer: async (key) => {
                if (!memoryObjects.has(key)) throw new Error('NoSuchKey');
                return memoryObjects.get(key).buffer;
            },
            deleteFile: async (key) => { memoryObjects.delete(key); return { success: true }; }
        };
        let realStorageCalls = 0;
        try {
            const realStorage = req('./services/r2Storage');
            for (const name of ['isR2Configured', 'uploadBuffer', 'getFileBuffer', 'deleteFile', 'getSignedDownloadUrl', 'uploadFile']) {
                if (typeof realStorage[name] !== 'function') continue;
                realStorage[name] = () => { realStorageCalls += 1; throw new Error('real R2 storage must not be used by this script'); };
            }
        } catch (_e) {
            // the real module cannot even load here: it cannot be called either
        }
        photos.setStorage(memoryStorage);

        // One phone-sized original (2000x1500 noise JPEG), so compression and resizing are exercised.
        const ORIGINAL_W = 2000;
        const ORIGINAL_H = 1500;
        const originalJpeg = await sharp(require('crypto').randomBytes(ORIGINAL_W * ORIGINAL_H * 3),
            { raw: { width: ORIGINAL_W, height: ORIGINAL_H, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();

        // ---- helpers (direct SQL only for synthetic seeding and assertions) ----
        async function insert(table, values) {
            const [columns] = await pool.query('SHOW COLUMNS FROM `' + table + '`');
            const row = { ...values };
            for (const c of columns) {
                if (row[c.Field] !== undefined || c.Null === 'YES' || c.Default !== null || c.Extra.includes('auto_increment')) continue;
                const type = c.Type.toLowerCase();
                if (type.startsWith('enum(') || type.startsWith('set(')) row[c.Field] = c.Type.match(/'([^']+)'/)[1];
                else if (/int|decimal|float|double|bit/.test(type)) row[c.Field] = 0;
                else if (/^(datetime|timestamp|date)/.test(type)) row[c.Field] = '2026-01-01';
                else if (/^time/.test(type)) row[c.Field] = '00:00:00';
                else if (/^year/.test(type)) row[c.Field] = 2026;
                else if (type === 'json' || type === 'longtext') row[c.Field] = '{}';
                else {
                    const len = Number((type.match(/\((\d+)\)/) || [])[1] || 0);
                    row[c.Field] = len > 0 && len < 2 ? 'Q' : 'QA';
                }
            }
            const [result] = await pool.query('INSERT INTO `' + table + '` SET ?', row);
            return result.insertId;
        }
        const one = async (sql, params = []) => (await pool.query(sql, params))[0][0];
        const stockOf = async (obatId) => Number((await one('SELECT stock FROM obat WHERE id = ?', [obatId])).stock);
        const batchesOf = async (obatId) => (await pool.query(
            'SELECT id, quantity_remaining FROM obat_batches WHERE obat_id = ? ORDER BY purchase_date, id', [obatId]
        ))[0].map((b) => Number(b.quantity_remaining));
        const movementState = async (obatId) => one(
            'SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS max_id, COALESCE(SUM(quantity), 0) AS total FROM stock_movements WHERE obat_id = ?',
            [obatId]
        );
        const tableCount = async (table) => Number((await one('SELECT COUNT(*) AS n FROM `' + table + '`')).n);
        const requestRow = async (id) => one('SELECT * FROM stock_adjustment_requests WHERE id = ?', [id]);
        const sessionRow = async (id) => one('SELECT * FROM stock_opname_sessions WHERE id = ?', [id]);
        const itemsByObat = async (sessionId) => {
            const view = await counts.getSessionForCounter(sessionId, { doctor: true });
            return new Map(view.items.map((item) => [Number(item.obat_id), item]));
        };
        const assertNoHiddenKeys = (obj, where) => {
            for (const key of HIDDEN_KEYS) assert.ok(!(key in obj), `${where} leaks ${key}`);
        };
        const recRow = (rec, obatId) => {
            const row = rec.rows.find((r) => r.obat_id === obatId);
            assert.ok(row, `obat ${obatId} missing from reconciliation`);
            return row;
        };

        // A count needs a shelf photo: add one (real addPhoto) when the item has none yet, so an item
        // never gets a second photo on a re-save.
        const photoCountOf = async (itemId) => Number((await one('SELECT COUNT(*) AS n FROM stock_opname_item_photos WHERE item_id = ?', [itemId])).n);
        const photoRowsOf = async (itemId) => (await pool.query(
            'SELECT id, r2_key, bytes, width, height, uploaded_by FROM stock_opname_item_photos WHERE item_id = ? ORDER BY id', [itemId]
        ))[0];
        async function addShelfPhoto(sessionId, itemId, actor, doctor) {
            return photos.addPhoto({ sessionId, itemId, buffer: originalJpeg, actor, doctor: Boolean(doctor) });
        }
        async function ensurePhoto(sessionId, itemId, actor, doctor) {
            if ((await photoCountOf(itemId)) === 0) await addShelfPhoto(sessionId, itemId, actor, doctor);
        }
        // Same signature as counts.saveItemCount; used by every count below except the photo checks.
        async function saveCount(sessionId, itemId, body, actor, opts) {
            await ensurePhoto(sessionId, itemId, actor, Boolean(opts && opts.doctor));
            return counts.saveItemCount(sessionId, itemId, body, actor, opts);
        }

        // ---- seed: three active obat, stock only through the real purchase path ----
        const A = await insert('obat', { code: 'QAOP-A', name: 'QA Opname A', price: 5000, stock: 0, default_cost_price: 0, is_active: 1 });
        const B = await insert('obat', { code: 'QAOP-B', name: 'QA Opname B', price: 3000, stock: 0, default_cost_price: 0, is_active: 1 });
        const C = await insert('obat', { code: 'QAOP-C', name: 'QA Opname C', price: 9000, stock: 0, default_cost_price: 0, is_active: 1 });
        const purchase = (obatId, batchNumber, purchaseDate, costPrice, quantity) => ledger.recordPurchase({
            obatId, supplierId: null, batchNumber, purchaseDate, expiryDate: null, costPrice, quantity,
            invoiceNumber: null, notes: 'QA seed', createdBy: 'QA'
        });
        await purchase(A, 'QA-A1', '2026-01-01', 1000, 4);
        await purchase(A, 'QA-A2', '2026-02-01', 1100, 6);
        await purchase(B, 'QA-B1', '2026-01-01', 500, 20);
        await purchase(C, 'QA-C1', '2026-01-01', 2000, 5);

        await check('seed: stock 10/20/5 via recordPurchase', async () => {
            assert.deepEqual([await stockOf(A), await stockOf(B), await stockOf(C)], [10, 20, 5]);
            assert.deepEqual(await batchesOf(A), [4, 6]);
        });

        // ---- (a) full count of 3 obat -> submit -> 2 requests with the right delta ----
        const now = new Date();
        const full = await sessions.createFullSession({ deadlineAt: new Date(now.getTime() + 2 * 24 * 3600 * 1000) }, DOCTOR, now);
        const S1 = full.id;
        let s1Items;
        await check('full session lists every active obat once', async () => {
            const [rows] = await pool.query('SELECT obat_id, selection_reason FROM stock_opname_items WHERE session_id = ? ORDER BY obat_id', [S1]);
            assert.deepEqual(rows.map((r) => [Number(r.obat_id), r.selection_reason]), [[A, 'full'], [B, 'full'], [C, 'full']]);
            await expectError(sessions.createFullSession({ deadlineAt: new Date(now.getTime() + 86400000) }, DOCTOR, now), 409);
            s1Items = await itemsByObat(S1);
        });

        await check('staff counter view hides system numbers', async () => {
            const open = await sessions.listOpenForStaff();
            assert.ok(open.some((s) => s.id === S1), 'full session missing from staff list');
            const view = await counts.getSessionForCounter(S1);
            assertNoHiddenKeys(view, 'session view');
            for (const item of view.items) assertNoHiddenKeys(item, 'item view');
        });

        await check('malformed counted_qty rejected 400 without UPDATE', async () => {
            for (const bad of ['2.5', '-1', '', null, 'abc', 1000001]) {
                await expectError(saveCount(S1, s1Items.get(A).id, { counted_qty: bad }, STAFF), 400);
            }
            const row = await one('SELECT counted_qty, counted_at FROM stock_opname_items WHERE id = ?', [s1Items.get(A).id]);
            assert.equal(row.counted_qty, null, 'item was written by a malformed count');
            assert.equal(row.counted_at, null, 'counted_at was written by a malformed count');
        });

        let reqA;
        let reqB;
        await check('(a) full count A=8 B=23 C=5 -> submit -> 2 delta requests', async () => {
            await saveCount(S1, s1Items.get(A).id, { counted_qty: 8 }, STAFF);
            await saveCount(S1, s1Items.get(B).id, { counted_qty: '23' }, STAFF);
            await saveCount(S1, s1Items.get(C).id, { counted_qty: 5 }, STAFF);
            const result = await counts.submitSession(S1, STAFF);
            assert.equal(result.status, 'submitted');
            assert.equal(result.requestIds.length, 2, 'expected 2 requests, got ' + result.requestIds.length);
            const [rows] = await pool.query(
                'SELECT * FROM stock_adjustment_requests WHERE id IN (?) ORDER BY obat_id', [result.requestIds]
            );
            assert.deepEqual(rows.map((r) => [Number(r.obat_id), Number(r.quantity_delta), Number(r.stock_at_request)]),
                [[A, -2, 10], [B, 3, 20]]);
            for (const r of rows) {
                assert.equal(r.source, 'opname');
                assert.equal(r.reason_category, 'opname');
                assert.equal(r.status, 'pending');
            }
            reqA = rows[0].id;
            reqB = rows[1].id;
            const session = await sessionRow(S1);
            assert.equal(session.status, 'submitted');
            assert.equal(Number(session.counted_by_is_doctor), 0);
        });

        await check('doctor session detail shows the differences', async () => {
            const detail = await sessions.getSessionDetailForDoctor(S1);
            const diffs = new Map(detail.items.map((i) => [Number(i.obat_id), i.difference]));
            assert.deepEqual([diffs.get(A), diffs.get(B), diffs.get(C)], [-2, 3, 0]);
            const list = await sessions.listForDoctor();
            const row = list.rows.find((r) => Number(r.id) === S1);
            assert.equal(row.diff_count, 2);
            assert.equal(row.diff_value, 19000);
        });

        // ---- (b) FIFO sale after the count, then approve -> delta applied, not the counted number ----
        await check('(b) sale after count then approve -> stock/batches follow the delta', async () => {
            await ledger.deductStockFIFO(A, 3, SALE_REF, 1, 'QA');
            assert.equal(await stockOf(A), 7);
            assert.deepEqual(await batchesOf(A), [1, 6]);
            await requests.approveAdjustmentRequest(reqA, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(A), 5, 'stock must be 7 + (-2) = 5, not the counted 8');
            assert.deepEqual(await batchesOf(A), [0, 5]);
            const mv = await movementState(A);
            assert.equal(Number(mv.total), 5, 'movement sum differs from stock');
            const r = await requestRow(reqA);
            assert.equal(r.status, 'approved');
            assert.equal(Number(r.stock_at_decision), 7);
        });

        // ---- ruling (i): a LATER unsubmitted count (by counted_at, then item id) blocks approval ----
        const D1 = (await sessions.createDoctorSession({ obatIds: [B] }, DOCTOR, new Date())).id;
        await check('doctor session is invisible to staff', async () => {
            await expectError(counts.getSessionForCounter(D1), 404);
            const open = await sessions.listOpenForStaff();
            assert.ok(!open.some((s) => s.id === D1), 'doctor_only session shown to staff');
        });
        await check('(i) approve with a newer unsubmitted count -> NEWER_COUNT_PENDING, nothing written', async () => {
            const d1Items = await itemsByObat(D1);
            await saveCount(D1, d1Items.get(B).id, { counted_qty: 22 }, DOCTOR, { doctor: true });
            const stockBefore = await stockOf(B);
            const batchesBefore = await batchesOf(B);
            const mvBefore = await movementState(B);
            const error = await expectError(requests.approveAdjustmentRequest(reqB, DOCTOR, 'QA'), 409, 'NEWER_COUNT_PENDING');
            assert.equal(error.message,
                `Ada hitungan lebih baru untuk obat ini yang belum dikirim (sesi #${D1}). Tunggu sampai sesi itu dikirim.`);
            assert.equal(await stockOf(B), stockBefore);
            assert.deepEqual(await batchesOf(B), batchesBefore);
            assert.deepEqual(await movementState(B), mvBefore);
            assert.equal((await requestRow(reqB)).status, 'pending');
        });

        // ---- (c) later count submitted -> pending opname request counted earlier rejected by Sistem ----
        let reqB2;
        await check('(c) recount submitted -> old request rejected by Sistem, new delta request', async () => {
            const result = await counts.submitSession(D1, DOCTOR, { doctor: true });
            assert.equal(result.status, 'submitted');
            assert.equal(result.requestIds.length, 1);
            reqB2 = result.requestIds[0];
            const old = await requestRow(reqB);
            assert.equal(old.status, 'rejected');
            assert.equal(old.decided_by_name, 'Sistem');
            assert.equal(old.decided_by_id, 'system');
            assert.equal(old.decision_note, `Digantikan hitungan sesi #${D1}`);
            const fresh = await requestRow(reqB2);
            assert.equal(Number(fresh.quantity_delta), 2);
            assert.equal(Number(fresh.stock_at_request), 20);
            assert.equal(Number((await sessionRow(D1)).counted_by_is_doctor), 1);
        });

        // ---- (d) all decided -> closed; baseline; direct tamper -> movement_mismatch for that obat only ----
        await check('(d) all requests decided -> both sessions closed', async () => {
            assert.equal((await sessionRow(S1)).status, 'closed', 'full session not closed after its last request was superseded');
            await requests.approveAdjustmentRequest(reqB2, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(B), 22);
            assert.deepEqual(await batchesOf(B), [20, 2]);
            assert.equal((await sessionRow(D1)).status, 'closed');
        });

        await check('(d) baseline only on a closed full session, value = 19000 (selling price)', async () => {
            await expectError(baselineSvc.setBaseline(D1, DOCTOR), 409);
            const result = await baselineSvc.setBaseline(S1, DOCTOR);
            assert.equal(result.baselineDiffValue, 19000);
            const info = await sessions.getBaselineInfo();
            assert.equal(info.id, S1);
            assert.equal(info.baseline_diff_value, 19000);
        });

        await check('(d) reconciliation after baseline: everything matches', async () => {
            const rec = await reconciliation.getReconciliation();
            assert.equal(rec.baseline.session_id, S1);
            for (const id of [A, B, C]) {
                const row = recRow(rec, id);
                assert.equal(row.status, 'match', `obat ${id}: ${JSON.stringify(row)}`);
            }
        });

        let stockBeforeTamper;
        await check('(f) stock card walks forward from the baseline to obat.stock', async () => {
            stockBeforeTamper = await stockOf(A);
            const card = await baselineSvc.getStockCard(A);
            assert.equal(card.verified, true);
            assert.equal(card.rows[0].balance, stockBeforeTamper,
                `card balance ${card.rows[0].balance} != stock ${stockBeforeTamper}`);
            assert.ok(card.counts.some((c) => c.session_id === S1 && c.counted_qty === 8));
        });

        await check('(d) direct UPDATE obat.stock -> movement_mismatch for that obat only', async () => {
            await pool.query('UPDATE obat SET stock = stock - 1 WHERE id = ?', [A]);
            const rec = await reconciliation.getReconciliation();
            const row = recRow(rec, A);
            assert.equal(row.status, 'movement_mismatch');
            assert.equal(row.expected_stock, stockBeforeTamper);
            assert.equal(row.stock, stockBeforeTamper - 1);
            assert.equal(recRow(rec, B).status, 'match');
            assert.equal(recRow(rec, C).status, 'match');
            assert.equal(rec.summary.movement_mismatch, 1);
        });

        await check('(f) after the tamper the card still ends at the pre-tamper stock', async () => {
            const card = await baselineSvc.getStockCard(A);
            assert.equal(card.obat.stock, stockBeforeTamper - 1);
            assert.equal(card.rows[0].balance, stockBeforeTamper);
            // Undo the deliberate tamper so the next checks start from a consistent ledger.
            await pool.query('UPDATE obat SET stock = stock + 1 WHERE id = ?', [A]);
            assert.equal(recRow(await reconciliation.getReconciliation(), A).status, 'match');
        });

        // ---- (e) bill snapshot: confirmed today counts, 20 days ago does not ----
        const billToday = await insert('sunday_clinic_billings', { mr_id: 'QAOPDRD1', patient_id: 'QA1', status: 'confirmed' });
        const billOld = await insert('sunday_clinic_billings', { mr_id: 'QAOPDRD2', patient_id: 'QA2', status: 'confirmed' });
        await pool.query('UPDATE sunday_clinic_billings SET confirmed_at = NOW() WHERE id = ?', [billToday]);
        await pool.query('UPDATE sunday_clinic_billings SET confirmed_at = NOW() - INTERVAL 20 DAY WHERE id = ?', [billOld]);
        const obatItem = (obatId, qty) => ({ item_type: 'obat', item_code: null, item_name: 'QA Opname B', quantity: qty, item_data: JSON.stringify({ obatId }) });
        await insert('sunday_clinic_billing_items', { billing_id: billToday, ...obatItem(B, 2) });
        await insert('sunday_clinic_billing_items', { billing_id: billOld, ...obatItem(B, 7) });
        const addToday = await insert('sunday_clinic_additional_billings', {
            parent_billing_id: billToday, mr_id: 'QAOPDRD1', patient_id: 'QA1', sequence_number: 1,
            reference_number: 'QAOP-ADD-1', status: 'confirmed'
        });
        await pool.query('UPDATE sunday_clinic_additional_billings SET confirmed_at = NOW() WHERE id = ?', [addToday]);
        await insert('sunday_clinic_additional_billing_items', { additional_billing_id: addToday, ...obatItem(B, 1) });
        const saleDraft = await insert('obat_sales', { sale_number: 'QAOP-SALE-1', patient_name: 'QA', status: 'draft' });
        await insert('obat_sale_items', { sale_id: saleDraft, obat_id: B, obat_code: 'QAOP-B', obat_name: 'QA Opname B', quantity: 4, price: 3000, total: 12000 });

        const S3 = (await sessions.createSpotNow(STAFF, new Date())).id;
        let s3Items;
        await check('spot session now: picks the active obat, open to staff', async () => {
            s3Items = await itemsByObat(S3);
            assert.deepEqual([...s3Items.keys()].sort((x, y) => x - y), [A, B, C]);
            const s = await sessionRow(S3);
            assert.equal(s.kind, 'spot');
            assert.equal(s.status, 'open');
            assert.equal(s.week_key, null);
        });

        await check('(e) confirmed bill of today in pending_bill_qty, 20-day-old bill not', async () => {
            await saveCount(S3, s3Items.get(A).id, { counted_qty: 5 }, STAFF);
            await saveCount(S3, s3Items.get(B).id, { counted_qty: 21 }, STAFF);
            await saveCount(S3, s3Items.get(C).id, { counted_qty: 5 }, STAFF);
            const rowB = await one(
                'SELECT pending_bill_qty, pending_bill_count, draft_sale_qty, system_qty_at_count FROM stock_opname_items WHERE id = ?',
                [s3Items.get(B).id]
            );
            assert.deepEqual([Number(rowB.pending_bill_qty), Number(rowB.pending_bill_count), Number(rowB.draft_sale_qty)], [3, 2, 4],
                'expected pending 3 (2 main + 1 additional, not the 7 of 20 days ago), 2 bills, draft 4; got ' + JSON.stringify(rowB));
            assert.equal(Number(rowB.system_qty_at_count), 22);
            const rowA = await one('SELECT pending_bill_qty, draft_sale_qty FROM stock_opname_items WHERE id = ?', [s3Items.get(A).id]);
            assert.deepEqual([Number(rowA.pending_bill_qty), Number(rowA.draft_sale_qty)], [0, 0]);
        });

        // ---- ruling (ii): sale between count and approval after the baseline -> no movement_mismatch ----
        await check('(ii) sale between count and approval keeps reconciliation matched', async () => {
            await ledger.deductStockFIFO(B, 2, SALE_REF, 2, 'QA');
            assert.equal(await stockOf(B), 20);
            const result = await counts.submitSession(S3, STAFF);
            assert.equal(result.requestIds.length, 1);
            const r = await requestRow(result.requestIds[0]);
            assert.equal(Number(r.quantity_delta), -1);
            assert.equal(Number(r.stock_at_request), 22);
            await requests.approveAdjustmentRequest(r.id, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(B), 19, 'stock must be 20 + (-1), not the counted 21');
            assert.equal((await sessionRow(S3)).status, 'closed');
            const rec = await reconciliation.getReconciliation();
            const row = recRow(rec, B);
            assert.notEqual(row.status, 'movement_mismatch', JSON.stringify(row));
            assert.equal(row.expected_stock, 19);
            assert.equal(rec.summary.movement_mismatch, 0);
        });

        await check('without a weekly session the week summary reports the cek acak sekarang session', async () => {
            assert.equal(await sessions.getCurrentWeekSpotStatus(new Date()), 'closed');
        });

        // ---- doctor mismatch (parent spec 6.3) and recount ----
        const D2 = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
        let reqC;
        await check('doctor count below a recent zero-difference staff count is flagged', async () => {
            await sleep(1100); // counted_at has second precision; the staff count must be strictly earlier
            const d2Items = await itemsByObat(D2);
            await saveCount(D2, d2Items.get(C).id, { counted_qty: 3 }, DOCTOR, { doctor: true });
            const result = await counts.submitSession(D2, DOCTOR, { doctor: true });
            reqC = result.requestIds[0];
            const flags = await baselineSvc.getDoctorMismatches();
            assert.equal(flags.length, 1, 'expected exactly one flag, got ' + JSON.stringify(flags));
            assert.equal(flags[0].obat_id, C);
            assert.equal(flags[0].doctor_qty, 3);
            assert.equal(flags[0].staff_qty, 5);
            assert.equal(flags[0].expected_qty, 5);
            assert.equal(flags[0].staff_session_id, S3);
        });

        await check('recount request: old request rejected, staff recount session opened', async () => {
            const result = await counts.requestRecount(reqC, { byDoctor: false }, DOCTOR);
            const old = await requestRow(reqC);
            assert.equal(old.status, 'rejected');
            assert.equal(old.decision_note, 'Hitung ulang diminta');
            assert.equal((await sessionRow(D2)).status, 'closed');
            const R = await sessionRow(result.sessionId);
            assert.equal(R.kind, 'spot');
            assert.equal(Number(R.doctor_only), 0);
            assert.equal(R.status, 'open');
            const [items] = await pool.query('SELECT obat_id, selection_reason FROM stock_opname_items WHERE session_id = ?', [R.id]);
            assert.deepEqual(items.map((i) => [Number(i.obat_id), i.selection_reason]), [[C, 'recount']]);
            const listed = (await sessions.listOpenForStaff()).find((s) => s.id === R.id);
            assert.ok(listed && listed.is_recount === true, 'recount session not marked for staff');
            await sessions.cancelSession(R.id, DOCTOR);
            assert.equal((await sessionRow(R.id)).status, 'cancelled');
            assert.equal(await stockOf(C), 5);
        });

        await check('random doctor check created and cancelled writes no request or movement', async () => {
            const sarBefore = await tableCount('stock_adjustment_requests');
            const mvBefore = await tableCount('stock_movements');
            const created = await sessions.createDoctorSession({ count: 2 }, DOCTOR, new Date());
            const [items] = await pool.query('SELECT selection_reason FROM stock_opname_items WHERE session_id = ?', [created.id]);
            assert.equal(items.length, 2);
            assert.ok(items.every((i) => i.selection_reason === 'random'));
            await sessions.cancelSession(created.id, DOCTOR);
            assert.equal((await sessionRow(created.id)).status, 'cancelled');
            assert.equal(await tableCount('stock_adjustment_requests'), sarBefore);
            assert.equal(await tableCount('stock_movements'), mvBefore);
        });

        // ---- newest count wins: an EARLIER open count neither blocks approval nor creates a request ----
        await check('(b) earlier count sent after a later approved one: no request, session closed', async () => {
            const E = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
            const eItem = (await itemsByObat(E)).get(C).id;
            await saveCount(E, eItem, { counted_qty: 4 }, DOCTOR, { doctor: true });
            // F is counted after E (same second -> higher item id is later).
            const F = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
            const fItem = (await itemsByObat(F)).get(C).id;
            assert.ok(fItem > eItem, 'F item must have the higher id');
            await saveCount(F, fItem, { counted_qty: 6 }, DOCTOR, { doctor: true });
            const fResult = await counts.submitSession(F, DOCTOR, { doctor: true });
            assert.equal(fResult.requestIds.length, 1);
            const reqF = fResult.requestIds[0];

            // E is still open but counted EARLIER than F's request: approval goes through.
            assert.equal((await sessionRow(E)).status, 'open');
            await requests.approveAdjustmentRequest(reqF, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(C), 6);

            // E sent now: F's approved request is newer, so C gets no request and E closes at once.
            const sarBefore = await tableCount('stock_adjustment_requests');
            const mvBefore = await movementState(C);
            const eResult = await counts.submitSession(E, DOCTOR, { doctor: true });
            assert.deepEqual(eResult, { status: 'closed', requestIds: [] });
            assert.equal(await tableCount('stock_adjustment_requests'), sarBefore);
            assert.equal((await sessionRow(E)).status, 'closed');
            assert.equal((await requestRow(reqF)).status, 'approved');
            assert.equal(await stockOf(C), 6);
            assert.deepEqual(await movementState(C), mvBefore);
        });

        // ---- newest count wins also without a request: a later zero-difference count covers ----
        await check('earlier count sent after a later zero-difference count: no request, session closed', async () => {
            const stockC = await stockOf(C);
            const G = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
            const gItem = (await itemsByObat(G)).get(C).id;
            await saveCount(G, gItem, { counted_qty: stockC + 3 }, DOCTOR, { doctor: true });
            const H = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
            const hItem = (await itemsByObat(H)).get(C).id;
            assert.ok(hItem > gItem, 'H item must have the higher id');
            await saveCount(H, hItem, { counted_qty: stockC }, DOCTOR, { doctor: true });
            assert.deepEqual(await counts.submitSession(H, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });

            const sarBefore = await tableCount('stock_adjustment_requests');
            const gResult = await counts.submitSession(G, DOCTOR, { doctor: true });
            assert.deepEqual(gResult, { status: 'closed', requestIds: [] });
            assert.equal(await tableCount('stock_adjustment_requests'), sarBefore);
            assert.equal((await sessionRow(G)).status, 'closed');
            assert.equal(await stockOf(C), stockC);
        });

        await check('recount request pending, then the full session is sent: no second request, recount still pending', async () => {
            const stockC = await stockOf(C);
            const S9 = (await sessions.createFullSession({ deadlineAt: new Date(Date.now() + 86400000) }, DOCTOR, new Date())).id;
            const s9Items = await itemsByObat(S9);
            // The full session counts C first (earlier than the recount below).
            await saveCount(S9, s9Items.get(C).id, { counted_qty: stockC + 4 }, STAFF);

            const K = (await sessions.createDoctorSession({ obatIds: [C] }, DOCTOR, new Date())).id;
            await saveCount(K, (await itemsByObat(K)).get(C).id, { counted_qty: stockC + 1 }, DOCTOR, { doctor: true });
            const reqK = (await counts.submitSession(K, DOCTOR, { doctor: true })).requestIds[0];
            assert.ok(reqK, 'K must create a request');
            const recount = await counts.requestRecount(reqK, { byDoctor: false }, DOCTOR);
            const rItem = (await itemsByObat(recount.sessionId)).get(C).id;
            assert.ok(rItem > s9Items.get(C).id, 'the recount item must be counted later');
            await saveCount(recount.sessionId, rItem, { counted_qty: stockC + 2 }, STAFF);
            const rResult = await counts.submitSession(recount.sessionId, STAFF);
            assert.equal(rResult.requestIds.length, 1);
            const reqR = rResult.requestIds[0];

            // The rest of the full session matches the system: only C could create a request.
            for (const [obatId, item] of s9Items) {
                if (obatId === C) continue;
                await saveCount(S9, item.id, { counted_qty: await stockOf(obatId) }, STAFF);
            }
            const sarBefore = await tableCount('stock_adjustment_requests');
            const s9Result = await counts.submitSession(S9, STAFF);
            assert.deepEqual(s9Result, { status: 'closed', requestIds: [] });
            assert.equal(await tableCount('stock_adjustment_requests'), sarBefore);
            assert.equal((await requestRow(reqR)).status, 'pending');
            const [pendingC] = await pool.query(
                "SELECT id FROM stock_adjustment_requests WHERE obat_id = ? AND status = 'pending'", [C]
            );
            assert.deepEqual(pendingC.map((r) => Number(r.id)), [reqR]);

            // Leave nothing pending for the scheduler checks below.
            await requests.rejectAdjustmentRequest(reqR, DOCTOR, 'QA selesai');
            assert.equal(await stockOf(C), stockC);
        });

        // ---- scheduler paths with an injected now ----
        const weekNow = new Date();
        let weekly;
        await check('weekly spot session is created once per week', async () => {
            const first = await sessions.ensureWeeklySpotSession(weekNow);
            const second = await sessions.ensureWeeklySpotSession(weekNow);
            assert.equal(first.created, true);
            assert.equal(second.created, false);
            const [rows] = await pool.query("SELECT * FROM stock_opname_sessions WHERE kind = 'spot' AND week_key IS NOT NULL");
            assert.equal(rows.length, 1);
            weekly = rows[0];
            assert.equal(weekly.status, 'scheduled');
            await expectError(sessions.createSpotNow(STAFF, weekNow), 409);
            const staffList = await sessions.listOpenForStaff();
            assert.ok(!staffList.some((s) => s.id === weekly.id), 'scheduled session shown to staff');
        });

        await check('openDueSessions opens a due session once and selects items once', async () => {
            const openNow = new Date(new Date(weekly.opens_at).getTime() + 60000);
            assert.deepEqual(await sessions.openDueSessions(openNow), { opened: 1 });
            assert.deepEqual(await sessions.openDueSessions(openNow), { opened: 0 });
            const [items] = await pool.query('SELECT COUNT(*) AS n FROM stock_opname_items WHERE session_id = ?', [weekly.id]);
            assert.equal(Number(items[0].n), 3);
            assert.equal((await sessionRow(weekly.id)).status, 'open');
        });

        await check('markMissedSessions marks the open spot session after its deadline', async () => {
            const before = await sessions.markMissedSessions(new Date(new Date(weekly.deadline_at).getTime() - 60000));
            assert.equal(before.missed, 0);
            const after = await sessions.markMissedSessions(new Date(new Date(weekly.deadline_at).getTime() + 1000));
            assert.equal(after.missed, 1);
            assert.equal((await sessionRow(weekly.id)).status, 'missed');
            assert.equal(await sessions.getCurrentWeekSpotStatus(weekNow), 'missed');
        });

        // ---- Rapikan Batch: split by expiry on a count, the doctor applies it (spec 2026-12-16) ----
        const [mtColumns] = await pool.query('SHOW COLUMNS FROM `' + qaName + "`.stock_movements LIKE 'movement_type'");
        const mtValues = [...String(mtColumns[0].Type).matchAll(/'([^']*)'/g)].map((m) => m[1]);
        const SEED_MOVEMENT = ['initial', 'adjustment', 'purchase'].find((v) => mtValues.includes(v)) || mtValues[0] || 'adjustment';
        const repairBatches = async (obatId) => (await pool.query(
            `SELECT id, quantity_remaining, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry, batch_number
             FROM obat_batches WHERE obat_id = ? ORDER BY purchase_date, id`, [obatId]
        ))[0].map((b) => ({ id: Number(b.id), qty: Number(b.quantity_remaining), expiry: b.expiry, batch: b.batch_number }));
        const batchTotalOf = async (obatId) => (await repairBatches(obatId)).reduce((s, b) => s + b.qty, 0);
        const itemRow = async (id) => one('SELECT * FROM stock_opname_items WHERE id = ?', [id]);
        const repairLogCount = async (obatId) => Number((await one('SELECT COUNT(*) AS n FROM batch_repair_log WHERE obat_id = ?', [obatId])).n);
        const candidateFor = async (itemId) => (await batchRepair.listRepairCandidates()).find((c) => c.item_id === Number(itemId)) || null;
        // Everything apply may touch, to prove a refused apply writes nothing.
        const repairSnapshot = async (obatId, itemId) => ({
            stock: await stockOf(obatId),
            batches: await repairBatches(obatId),
            movements: await movementState(obatId),
            log: await repairLogCount(obatId),
            status: (await itemRow(itemId)).batch_repair_status
        });
        const countOne = async (obatId, body) => {
            const sessionId = (await sessions.createDoctorSession({ obatIds: [obatId] }, DOCTOR, new Date())).id;
            const itemId = (await itemsByObat(sessionId)).get(obatId).id;
            if (body) await saveCount(sessionId, itemId, body, DOCTOR, { doctor: true });
            return { sessionId, itemId };
        };
        const STALE_TEXT = 'Rincian ini sudah tidak berlaku. Muat ulang.';
        const PENDING_TEXT = 'Putuskan dulu selisih hitungan ini.';
        const INCOMING_TEXT = 'Ada barang masuk setelah hitungan. Hitung ulang obat ini.';

        // D: stock 0, batches 40 (drift seeded directly, no movement), physical count 40.
        const D = await insert('obat', { code: 'QAOP-D', name: 'QA Rapikan D', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await insert('obat_batches', {
            obat_id: D, batch_number: 'QA-D-OLD', purchase_date: '2026-01-01', expiry_date: null,
            cost_price: 1000, quantity_purchased: 40, quantity_remaining: 40
        });
        const dCount = await countOne(D, null);
        let reqD;
        await check('split: a sum other than the count is refused 400 and nothing is stored', async () => {
            const error = await expectError(saveCount(dCount.sessionId, dCount.itemId,
                { counted_qty: 40, expiry_split: [{ quantity: 30, expiry_month: '2027-03' }] }, DOCTOR, { doctor: true }), 400);
            assert.equal(error.message, 'Jumlah rincian harus sama dengan jumlah hitungan.');
            await expectError(saveCount(dCount.sessionId, dCount.itemId,
                { not_found: true, expiry_split: [{ quantity: 1, expiry_month: null }] }, DOCTOR, { doctor: true }), 400);
            assert.equal((await itemRow(dCount.itemId)).counted_qty, null);
            assert.equal(Number((await one('SELECT COUNT(*) AS n FROM stock_opname_item_batches WHERE item_id = ?', [dCount.itemId])).n), 0);
        });

        await check('split: a re-save replaces the rows; months are stored as the last day; the view has only a yes/no flag', async () => {
            await saveCount(dCount.sessionId, dCount.itemId,
                { counted_qty: 40, expiry_split: [{ quantity: 40, expiry_month: '2027-03' }] }, DOCTOR, { doctor: true });
            await saveCount(dCount.sessionId, dCount.itemId,
                { counted_qty: '40', expiry_split: [{ quantity: 25, expiry_month: '2027-03', batch_number: 'QA-D-25' }, { quantity: 15, expiry_month: '2028-01' }] },
                DOCTOR, { doctor: true });
            const [rows] = await pool.query(
                "SELECT quantity, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry, batch_number FROM stock_opname_item_batches WHERE item_id = ? ORDER BY id",
                [dCount.itemId]
            );
            assert.deepEqual(rows.map((r) => [Number(r.quantity), r.expiry, r.batch_number]),
                [[25, '2027-03-31', 'QA-D-25'], [15, '2028-01-31', null]]);
            const view = await counts.getSessionForCounter(dCount.sessionId, { doctor: true });
            const item = view.items.find((i) => Number(i.obat_id) === D);
            assertNoHiddenKeys(item, 'item view with split');
            assert.deepEqual(Object.keys(item).sort(), ['code', 'counted_qty', 'expiry_split', 'id', 'name', 'needs_expiry_split', 'not_found', 'note', 'obat_id', 'photos', 'unit']);
            assert.equal(item.needs_expiry_split, true);
            assert.deepEqual(item.expiry_split, [
                { quantity: 25, expiry_month: '2027-03', batch_number: 'QA-D-25' },
                { quantity: 15, expiry_month: '2028-01', batch_number: null }
            ]);
        });

        await check('D: pending difference blocks Terapkan, nothing written', async () => {
            const result = await counts.submitSession(dCount.sessionId, DOCTOR, { doctor: true });
            assert.equal(result.requestIds.length, 1);
            reqD = result.requestIds[0];
            assert.equal(Number((await requestRow(reqD)).quantity_delta), 40);
            const candidate = await candidateFor(dCount.itemId);
            assert.ok(candidate, 'D is not a repair candidate');
            assert.equal(candidate.blocked_reason, PENDING_TEXT);
            const before = await repairSnapshot(D, dCount.itemId);
            const error = await expectError(batchRepair.applyRepair(dCount.itemId, DOCTOR), 409);
            assert.equal(error.message, PENDING_TEXT);
            assert.deepEqual(await repairSnapshot(D, dCount.itemId), before);
        });

        await check('D: approving +40 fills the batch gap: stock 40, no new batch, one movement without batch', async () => {
            const batchesBefore = await repairBatches(D);
            await requests.approveAdjustmentRequest(reqD, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(D), 40);
            assert.deepEqual(await repairBatches(D), batchesBefore, 'the gap fill must not create or change a batch');
            const [mv] = await pool.query('SELECT quantity, batch_id, notes FROM stock_movements WHERE obat_id = ? ORDER BY id', [D]);
            assert.equal(mv.length, 1);
            assert.equal(Number(mv[0].quantity), 40);
            assert.equal(mv[0].batch_id, null);
            assert.match(String(mv[0].notes), /mengisi selisih batch$/);
        });

        await check('D: Terapkan -> stock 40, batch total 40, every batch with stock has an expiry, no movement, one log row', async () => {
            const candidate = await candidateFor(dCount.itemId);
            assert.equal(candidate.blocked_reason, null);
            assert.equal(candidate.stock, 40);
            assert.deepEqual(candidate.proposed.map((p) => [p.batch_id, p.quantity, p.expiry_date]),
                [[null, 25, '2027-03-31'], [null, 15, '2028-01-31']]);
            const mvBefore = await movementState(D);
            const result = await batchRepair.applyRepair(dCount.itemId, DOCTOR);
            assert.deepEqual([result.kept, result.created, result.zeroed], [0, 2, 1]);
            assert.equal(await stockOf(D), 40);
            assert.deepEqual(await movementState(D), mvBefore, 'Terapkan wrote a stock movement');
            const batches = await repairBatches(D);
            assert.equal(batches.length, 3, 'a batch row was deleted or not created');
            assert.equal(batches.reduce((s, b) => s + b.qty, 0), 40);
            assert.ok(batches.filter((b) => b.qty > 0).every((b) => b.expiry), 'a batch holding stock has no expiry: ' + JSON.stringify(batches));
            assert.deepEqual(batches.map((b) => [b.qty, b.expiry, b.batch]),
                [[0, null, 'QA-D-OLD'], [25, '2027-03-31', 'QA-D-25'], [15, '2028-01-31', null]]);
            assert.equal(await repairLogCount(D), 1);
            const log = await one('SELECT * FROM batch_repair_log WHERE obat_id = ?', [D]);
            assert.equal(Number(log.opname_item_id), dCount.itemId);
            assert.equal(log.actor, DOCTOR.name);
            assert.deepEqual(JSON.parse(log.before_json).map((b) => b.quantity_remaining), [40]);
            assert.deepEqual(JSON.parse(log.after_json).map((b) => b.quantity_remaining), [0, 25, 15]);
            const item = await itemRow(dCount.itemId);
            assert.equal(item.batch_repair_status, 'applied');
            assert.equal(item.batch_repair_by, DOCTOR.name);
            const view = await counts.getSessionForCounter(dCount.sessionId, { doctor: true });
            assert.equal(view.items.find((i) => Number(i.obat_id) === D).needs_expiry_split, false);
        });

        await check('D: a second Terapkan (or Abaikan) is refused, nothing written, candidate gone', async () => {
            const before = await repairSnapshot(D, dCount.itemId);
            const error = await expectError(batchRepair.applyRepair(dCount.itemId, DOCTOR), 409);
            assert.equal(error.message, STALE_TEXT);
            await expectError(batchRepair.ignoreRepair(dCount.itemId, DOCTOR), 409);
            assert.deepEqual(await repairSnapshot(D, dCount.itemId), before);
            assert.equal(await candidateFor(dCount.itemId), null);
        });

        // E: stock above the batches (batch drift), count equals stock, one row without a date.
        const E = await insert('obat', { code: 'QAOP-E', name: 'QA Rapikan E', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await purchase(E, 'QA-E1', '2026-03-01', 800, 30);
        await pool.query('UPDATE obat_batches SET quantity_remaining = 10 WHERE obat_id = ?', [E]);
        let eCount;
        await check('E: stock 30 above batches 10 -> count 30 split 20 dated + 10 without date -> batches 30', async () => {
            eCount = await countOne(E, { counted_qty: 30, expiry_split: [
                { quantity: 20, expiry_month: '2027-06', batch_number: 'QA-E-NEW' }, { quantity: 10, expiry_month: null }
            ] });
            const view = await counts.getSessionForCounter(eCount.sessionId, { doctor: true });
            assert.equal(view.items.find((i) => Number(i.obat_id) === E).needs_expiry_split, true);
            assert.deepEqual(await counts.submitSession(eCount.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            const mvBefore = await movementState(E);
            const oldId = (await repairBatches(E))[0].id;
            const result = await batchRepair.applyRepair(eCount.itemId, DOCTOR);
            assert.deepEqual([result.kept, result.created, result.zeroed], [1, 1, 0]);
            assert.equal(await stockOf(E), 30);
            assert.deepEqual(await movementState(E), mvBefore);
            const batches = await repairBatches(E);
            assert.deepEqual(batches.map((b) => [b.id === oldId, b.qty, b.expiry]), [[true, 10, null], [false, 20, '2027-06-30']]);
            // "Tidak ada tanggal" is saved as no expiry, so the flag stays on for this obat.
            const after = await counts.getSessionForCounter(eCount.sessionId, { doctor: true });
            assert.equal(after.items.find((i) => Number(i.obat_id) === E).needs_expiry_split, true);
        });

        // F: stock without any batch (movement seeded, created before the baseline).
        const F = await insert('obat', { code: 'QAOP-F', name: 'QA Rapikan F', price: 4000, stock: 12, default_cost_price: 700, is_active: 1, created_at: '2026-01-01 00:00:00' });
        await insert('stock_movements', { obat_id: F, movement_type: SEED_MOVEMENT, quantity: 12, batch_id: null, reference_type: SALE_REF, reference_id: 0, notes: 'QA seed', created_by: 'QA' });
        await check('F: no batch at all -> count 12 split by expiry -> one new batch of 12 with expiry', async () => {
            assert.equal((await repairBatches(F)).length, 0);
            const fCount = await countOne(F, { counted_qty: 12, expiry_split: [{ quantity: 12, expiry_month: '2027-12' }] });
            assert.equal((await counts.getSessionForCounter(fCount.sessionId, { doctor: true })).items[0].needs_expiry_split, true);
            assert.deepEqual(await counts.submitSession(fCount.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            const result = await batchRepair.applyRepair(fCount.itemId, DOCTOR);
            assert.deepEqual([result.kept, result.created, result.zeroed], [0, 1, 0]);
            assert.equal(await stockOf(F), 12);
            assert.deepEqual((await repairBatches(F)).map((b) => [b.qty, b.expiry]), [[12, '2027-12-31']]);
            assert.equal((await counts.getSessionForCounter(fCount.sessionId, { doctor: true })).items[0].needs_expiry_split, false);
        });

        // G: a sale between the count and Terapkan is taken from the earliest expiry first.
        const G = await insert('obat', { code: 'QAOP-G', name: 'QA Rapikan G', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await ledger.recordPurchase({
            obatId: G, supplierId: null, batchNumber: 'QA-G1', purchaseDate: '2026-03-01', expiryDate: '2027-01-31',
            costPrice: 900, quantity: 20, invoiceNumber: null, notes: 'QA seed', createdBy: 'QA'
        });
        await check('G: sale of 7 after the count -> Terapkan takes it from the earliest expiry, stock = batches = 13', async () => {
            const gCount = await countOne(G, { counted_qty: 20, expiry_split: [
                { quantity: 5, expiry_month: '2027-01' }, { quantity: 15, expiry_month: '2028-06' }
            ] });
            assert.deepEqual(await counts.submitSession(gCount.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            await ledger.deductStockFIFO(G, 7, SALE_REF, 3, 'QA');
            assert.equal(await stockOf(G), 13);
            const candidate = await candidateFor(gCount.itemId);
            assert.equal(candidate.blocked_reason, null);
            assert.deepEqual(candidate.proposed.map((p) => [p.quantity, p.expiry_date]), [[13, '2028-06-30']]);
            const mvBefore = await movementState(G);
            await batchRepair.applyRepair(gCount.itemId, DOCTOR);
            assert.equal(await stockOf(G), 13);
            assert.deepEqual(await movementState(G), mvBefore);
            assert.deepEqual((await repairBatches(G)).map((b) => [b.qty, b.expiry]), [[0, '2027-01-31'], [13, '2028-06-30']]);
        });

        // H: a purchase between the count and Terapkan forces a new count; Abaikan closes the split.
        const H = await insert('obat', { code: 'QAOP-H', name: 'QA Rapikan H', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await purchase(H, 'QA-H1', '2026-03-01', 600, 10);
        await check('H: purchase after the count -> Terapkan refused, nothing written; Abaikan writes only the status', async () => {
            const hCount = await countOne(H, { counted_qty: 10, expiry_split: [{ quantity: 10, expiry_month: '2027-09' }] });
            assert.deepEqual(await counts.submitSession(hCount.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            await purchase(H, 'QA-H2', '2026-03-02', 600, 5);
            assert.equal((await candidateFor(hCount.itemId)).blocked_reason, INCOMING_TEXT);
            const before = await repairSnapshot(H, hCount.itemId);
            const error = await expectError(batchRepair.applyRepair(hCount.itemId, DOCTOR), 409);
            assert.equal(error.message, INCOMING_TEXT);
            assert.deepEqual(await repairSnapshot(H, hCount.itemId), before);
            await batchRepair.ignoreRepair(hCount.itemId, DOCTOR);
            assert.equal((await itemRow(hCount.itemId)).batch_repair_status, 'ignored');
            assert.deepEqual(await repairBatches(H), before.batches);
            assert.equal(await repairLogCount(H), 0);
            assert.equal(await candidateFor(hCount.itemId), null);
            await expectError(batchRepair.applyRepair(hCount.itemId, DOCTOR), 409);
        });

        // I: a kept batch receives more than it was bought with -> quantity_purchased follows, so a
        // patient return to that batch still passes billing-returns' quantity_remaining + ? <= quantity_purchased.
        const I = await insert('obat', { code: 'QAOP-I', name: 'QA Rapikan I', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await purchase(I, 'QA-I1', '2026-03-01', 700, 20);
        await check('I: kept batch bought with 20 gets 30 -> quantity_purchased 30, number kept, a return of 1 still fits', async () => {
            const iCount = await countOne(I, { counted_qty: 30, expiry_split: [{ quantity: 30, expiry_month: null, batch_number: 'QA-I-OTHER' }] });
            const submitted = await counts.submitSession(iCount.sessionId, DOCTOR, { doctor: true });
            assert.equal(submitted.requestIds.length, 1);
            await requests.approveAdjustmentRequest(submitted.requestIds[0], DOCTOR, 'QA setuju');
            assert.equal(await stockOf(I), 30);
            const oldId = (await repairBatches(I))[0].id;
            const candidate = await candidateFor(iCount.itemId);
            assert.equal(candidate.blocked_reason, null);
            assert.deepEqual(candidate.proposed.map((p) => [p.batch_id, p.is_existing, p.quantity, p.batch_number]),
                [[oldId, true, 30, 'QA-I1']]);
            const result = await batchRepair.applyRepair(iCount.itemId, DOCTOR);
            assert.deepEqual([result.kept, result.created, result.zeroed], [1, 0, 1]);
            const [rows] = await pool.query(
                'SELECT id, batch_number, quantity_purchased, quantity_remaining FROM obat_batches WHERE obat_id = ? ORDER BY purchase_date, id', [I]);
            const kept = rows.find((r) => Number(r.id) === oldId);
            assert.deepEqual([Number(kept.quantity_remaining), Number(kept.quantity_purchased), kept.batch_number], [30, 30, 'QA-I1']);
            const zeroed = rows.find((r) => Number(r.id) !== oldId);
            assert.deepEqual([Number(zeroed.quantity_remaining), Number(zeroed.quantity_purchased)], [0, 10], 'a zeroed batch keeps its quantity_purchased');
            for (const r of rows) assert.ok(Number(r.quantity_remaining) <= Number(r.quantity_purchased), 'remaining above purchased: ' + JSON.stringify(r));
            const log = await one('SELECT after_json FROM batch_repair_log WHERE obat_id = ?', [I]);
            assert.deepEqual(JSON.parse(log.after_json).find((b) => b.id === oldId).quantity_purchased, 30);
            // A sale of 1 from the kept batch, then the exact condition billing-returns uses to put it back.
            await ledger.deductStockFIFO(I, 1, SALE_REF, 4, 'QA');
            const fits = await one('SELECT COUNT(*) AS n FROM obat_batches WHERE id = ? AND obat_id = ? AND quantity_remaining + ? <= quantity_purchased', [oldId, I, 1]);
            assert.equal(Number(fits.n), 1, 'a return of 1 to the kept batch would be refused');
        });

        // J: a month holding an older batch at 0 and a stocked batch -> the stocked one is reused.
        const J = await insert('obat', { code: 'QAOP-J', name: 'QA Rapikan J', price: 4000, stock: 0, default_cost_price: 0, is_active: 1 });
        await ledger.recordPurchase({
            obatId: J, supplierId: null, batchNumber: 'QA-J1', purchaseDate: '2026-01-01', expiryDate: '2027-05-10',
            costPrice: 900, quantity: 5, invoiceNumber: null, notes: 'QA seed', createdBy: 'QA'
        });
        await ledger.deductStockFIFO(J, 5, SALE_REF, 5, 'QA');
        await ledger.recordPurchase({
            obatId: J, supplierId: null, batchNumber: 'QA-J2', purchaseDate: '2026-02-01', expiryDate: '2027-05-20',
            costPrice: 900, quantity: 8, invoiceNumber: null, notes: 'QA seed', createdBy: 'QA'
        });
        await check('J: zero batch + stocked batch in the same month -> the stocked batch is reused, the zero one untouched', async () => {
            const [j1, j2] = await repairBatches(J);
            assert.deepEqual([j1.qty, j2.qty], [0, 8]);
            const jCount = await countOne(J, { counted_qty: 8, expiry_split: [{ quantity: 8, expiry_month: '2027-05' }] });
            assert.deepEqual(await counts.submitSession(jCount.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            const candidate = await candidateFor(jCount.itemId);
            assert.deepEqual(candidate.proposed.map((p) => [p.batch_id, p.is_existing, p.quantity]), [[j2.id, true, 8]]);
            const result = await batchRepair.applyRepair(jCount.itemId, DOCTOR);
            assert.deepEqual([result.kept, result.created, result.zeroed], [1, 0, 0]);
            assert.deepEqual((await repairBatches(J)).map((b) => [b.id, b.qty, b.expiry]), [[j1.id, 0, '2027-05-10'], [j2.id, 8, '2027-05-20']]);
        });

        // ---- Late movements (18 Dec 2026): a sale written down after the count for goods that had
        // already left the shelf. The approver states it; the difference is measured against now. ----
        const L = await insert('obat', { code: 'QAOP-L', name: 'QA Late L', price: 6000, stock: 0, default_cost_price: 0, is_active: 1 });
        await purchase(L, 'QA-L1', '2026-01-01', 800, 20);
        await check('late: whole difference explained -> closed as Klop, stock untouched, session closed', async () => {
            const c = await countOne(L, { counted_qty: 15 });
            const submitted = await counts.submitSession(c.sessionId, DOCTOR, { doctor: true });
            const reqId = submitted.requestIds[0];
            assert.equal(Number((await requestRow(reqId)).quantity_delta), -5);
            await expectError(requests.reconcileLateMovements(reqId, DOCTOR), 409);
            await ledger.deductStockFIFO(L, 5, SALE_REF, 21, 'QA');
            const listed = (await requests.listAdjustmentRequests({ status: 'pending' })).rows.find((r) => Number(r.id) === reqId);
            assert.deepEqual([listed.out_after_count, listed.in_after_count, listed.stock_if_approved, listed.stock_matches_count], [5, 0, 10, true]);
            const movementsBefore = await movementState(L);
            const result = await requests.reconcileLateMovements(reqId, DOCTOR);
            assert.deepEqual([result.status, result.previousDelta, result.quantityDelta, result.stockNow], ['matched', -5, 0, 15]);
            assert.equal(await stockOf(L), 15);
            assert.deepEqual(await movementState(L), movementsBefore, 'a Klop must not write a movement');
            const row = await requestRow(reqId);
            assert.equal(row.status, 'rejected');
            assert.ok(String(row.decision_note).startsWith('Klop setelah mutasi dicatat. '));
            assert.equal(Number((await itemRow(c.itemId)).system_qty_at_count), 15);
            assert.equal((await sessionRow(c.sessionId)).status, 'closed');
            const detail = await sessions.getSessionDetailForDoctor(c.sessionId);
            assert.equal(detail.items[0].difference, 0);
            await expectError(requests.reconcileLateMovements(reqId, DOCTOR), 409);
        });

        const M = await insert('obat', { code: 'QAOP-M', name: 'QA Late M', price: 6000, stock: 0, default_cost_price: 0, is_active: 1 });
        await purchase(M, 'QA-M1', '2026-01-01', 800, 45);
        await check('late: part explained -> pending with the smaller difference, approval then lands on the count', async () => {
            const c = await countOne(M, { counted_qty: 32 });
            const reqId = (await counts.submitSession(c.sessionId, DOCTOR, { doctor: true })).requestIds[0];
            await ledger.deductStockFIFO(M, 5, SALE_REF, 22, 'QA');
            const result = await requests.reconcileLateMovements(reqId, DOCTOR);
            assert.deepEqual([result.status, result.previousDelta, result.quantityDelta, result.stockNow], ['pending', -13, -8, 40]);
            const row = await requestRow(reqId);
            assert.deepEqual([row.status, Number(row.quantity_delta), Number(row.stock_at_request)], ['pending', -8, 40]);
            assert.ok(String(row.reason_note).includes('Selisih -13 menjadi -8.'));
            const listed = (await requests.listAdjustmentRequests({ status: 'pending' })).rows.find((r) => Number(r.id) === reqId);
            assert.deepEqual([listed.out_after_count, listed.in_after_count, listed.stock_matches_count], [0, 0, false]);
            await expectError(requests.reconcileLateMovements(reqId, DOCTOR), 409);
            await requests.approveAdjustmentRequest(reqId, DOCTOR, 'QA setuju');
            assert.equal(await stockOf(M), 32);
            assert.equal((await sessionRow(c.sessionId)).status, 'closed');
        });

        // ---- Tanggungan petugas (18 Dec 2026): record only, on an approved shortage (M: -8, sale 6000, cost 800) ----
        await check('liability: two staff share an approved shortage; payments, waiver; stock and movements untouched', async () => {
            const liabilities = req('./services/StaffLiabilityService');
            await pool.query(
                `INSERT INTO users (email, name, role, is_active, new_id, user_type) VALUES
                 ('qa-s1@example.test', 'QA Petugas Satu', 'bidan', 1, 'QAS1', 'staff'),
                 ('qa-s2@example.test', 'QA Petugas Dua', 'bidan', 1, 'QAS2', 'staff'),
                 ('qa-s3@example.test', 'QA Nonaktif', 'bidan', 0, 'QAS3', 'staff')`
            );
            const [[approved]] = await pool.query("SELECT id FROM stock_adjustment_requests WHERE obat_id = ? AND status = 'approved'", [M]);
            const [[pendingReq]] = await pool.query("SELECT id FROM stock_adjustment_requests WHERE status <> 'approved' LIMIT 1");
            const stockBefore = await stockOf(M);
            const movementsBefore = await movementState(M);
            const listed = (await requests.listAdjustmentRequests({ status: 'approved' })).rows.find((r) => Number(r.id) === Number(approved.id));
            assert.deepEqual([listed.liability_total, listed.liability_suggested, listed.liability_cap], [0, 6400, 48000]);

            await expectError(liabilities.createForRequest(pendingReq.id, { entries: [{ staff_id: 'QAS1', amount_idr: 100 }] }, DOCTOR), 409, 'REQUEST_NOT_APPROVED');
            await expectError(liabilities.createForRequest(approved.id, { entries: [{ staff_id: 'QAS3', amount_idr: 100 }] }, DOCTOR), 400, 'STAFF_NOT_FOUND');
            await expectError(liabilities.createForRequest(approved.id, { entries: [{ staff_id: 'QAS1', amount_idr: 48001 }] }, DOCTOR), 400, 'OVER_CAP');
            const created = await liabilities.createForRequest(approved.id, {
                entries: [{ staff_id: 'QAS1', amount_idr: 3200 }, { staff_id: 'QAS2', amount_idr: 3200 }], note: 'QA bagi dua'
            }, DOCTOR);
            assert.equal(created.ids.length, 2);
            await expectError(liabilities.createForRequest(approved.id, { entries: [{ staff_id: 'QAS1', amount_idr: 100 }] }, DOCTOR), 409, 'ALREADY_LIABLE');
            const after = (await requests.listAdjustmentRequests({ status: 'approved' })).rows.find((r) => Number(r.id) === Number(approved.id));
            assert.equal(after.liability_total, 6400);

            const today = new Date();
            const pad = (x) => String(x).padStart(2, '0');
            const paidOn = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
            const [first, second] = created.ids;
            await expectError(liabilities.recordPayment(first, { paid_on: paidOn, amount_idr: 3201, method: 'tunai' }, DOCTOR), 400, 'OVER_REMAINING');
            assert.equal((await liabilities.recordPayment(first, { paid_on: paidOn, amount_idr: 1200, method: 'potong_gaji' }, DOCTOR)).remaining_idr, 2000);
            assert.equal((await liabilities.recordPayment(first, { paid_on: paidOn, amount_idr: 2000, method: 'tunai' }, DOCTOR)).remaining_idr, 0);
            await expectError(liabilities.recordPayment(first, { paid_on: paidOn, amount_idr: 1, method: 'tunai' }, DOCTOR), 409, 'LIABILITY_PAID');
            assert.deepEqual(await liabilities.outstandingByStaff(), { QAS2: 3200 });
            assert.deepEqual((await liabilities.listLiabilities({ status: 'open' })).map((v) => v.staff_id), ['QAS2']);

            const mine = await liabilities.listMine('QAS1');
            assert.deepEqual([mine.length, mine[0].state, mine[0].payments.length], [1, 'paid', 2]);
            assert.equal((await liabilities.listMine('QAS3')).length, 0);

            assert.equal((await liabilities.waiveLiability(second, { reason: 'QA obat ditemukan' }, DOCTOR)).waived_idr, 3200);
            await expectError(liabilities.waiveLiability(second, { reason: 'lagi' }, DOCTOR), 409, 'LIABILITY_WAIVED');
            assert.deepEqual(await liabilities.outstandingByStaff(), {});
            assert.deepEqual((await liabilities.listLiabilities({ status: 'all' })).map((v) => v.state).sort(), ['paid', 'waived']);
            // A waived share frees its part of the ceiling again.
            assert.equal((await requests.listAdjustmentRequests({ status: 'approved' })).rows.find((r) => Number(r.id) === Number(approved.id)).liability_total, 3200);

            assert.equal(await stockOf(M), stockBefore);
            assert.deepEqual(await movementState(M), movementsBefore, 'tanggungan must not write a movement');
        });

        // ---- Shelf photos (spec 2026-12-17): required for a count, server WebP, max 3, retention ----
        // J (stock 8 = batches 8): a count of 8 creates no request, so the session closes on submit.
        const photoSession = await countOne(J, null);
        const PHOTO_REQUIRED_TEXT = 'Foto rak wajib sebelum menyimpan hitungan.';
        let photoIds = [];
        await check('photo: a count without a shelf photo is refused 400, nothing stored', async () => {
            const error = await expectError(counts.saveItemCount(photoSession.sessionId, photoSession.itemId,
                { counted_qty: 8 }, DOCTOR, { doctor: true }), 400);
            assert.equal(error.message, PHOTO_REQUIRED_TEXT);
            const row = await itemRow(photoSession.itemId);
            assert.equal(row.counted_qty, null, 'count stored without a photo');
            assert.equal(row.counted_at, null);
            assert.equal(await photoCountOf(photoSession.itemId), 0);
            assert.equal(memoryObjects.size > 0, true, 'earlier counts should have stored photos');
        });

        await check('photo: stored file is WebP, long side <= 1280, smaller than the original, row has bytes/width/height', async () => {
            const before = memoryObjects.size;
            const added = await addShelfPhoto(photoSession.sessionId, photoSession.itemId, DOCTOR, true);
            photoIds.push(added.id);
            assert.equal(memoryObjects.size, before + 1);
            const [row] = await photoRowsOf(photoSession.itemId);
            assert.match(row.r2_key, new RegExp('^stock-opname-photos/' + photoSession.sessionId + '/' + photoSession.itemId + '-[0-9a-f]{16}\\.webp$'));
            const object = memoryObjects.get(row.r2_key);
            assert.ok(object, 'object missing from memory storage');
            assert.equal(object.mimeType, 'image/webp');
            const meta = await sharp(object.buffer).metadata();
            assert.equal(meta.format, 'webp');
            assert.ok(Math.max(meta.width, meta.height) <= 1280, `long side ${meta.width}x${meta.height}`);
            assert.ok(object.buffer.length < originalJpeg.length, `webp ${object.buffer.length} not smaller than original ${originalJpeg.length}`);
            assert.equal(Number(row.bytes), object.buffer.length);
            assert.equal(Number(row.width), meta.width);
            assert.equal(Number(row.height), meta.height);
            assert.ok(Number(row.bytes) > 0 && Number(row.width) > 0 && Number(row.height) > 0);
            assert.equal(row.uploaded_by, DOCTOR.name);
        });

        await check('photo: a 4th photo is refused 400 and stores nothing', async () => {
            photoIds.push((await addShelfPhoto(photoSession.sessionId, photoSession.itemId, DOCTOR, true)).id);
            photoIds.push((await addShelfPhoto(photoSession.sessionId, photoSession.itemId, DOCTOR, true)).id);
            assert.equal(await photoCountOf(photoSession.itemId), 3);
            const objectsBefore = memoryObjects.size;
            const error = await expectError(addShelfPhoto(photoSession.sessionId, photoSession.itemId, DOCTOR, true), 400);
            assert.equal(error.message, 'Maksimal 3 foto per obat.');
            assert.equal(await photoCountOf(photoSession.itemId), 3);
            assert.equal(memoryObjects.size, objectsBefore, 'a refused 4th photo left an object behind');
        });

        await check('photo: the last photo of a counted item stays; others can be removed and leave the storage', async () => {
            await counts.saveItemCount(photoSession.sessionId, photoSession.itemId, { counted_qty: 8 }, DOCTOR, { doctor: true });
            assert.equal(Number((await itemRow(photoSession.itemId)).counted_qty), 8);
            const keyOf = async (photoId) => (await one('SELECT r2_key FROM stock_opname_item_photos WHERE id = ?', [photoId])).r2_key;
            const removeArgs = (photoId) => ({ sessionId: photoSession.sessionId, itemId: photoSession.itemId, photoId, doctor: true });
            for (const photoId of [photoIds[2], photoIds[1]]) {
                const key = await keyOf(photoId);
                assert.ok(memoryObjects.has(key));
                assert.deepEqual(await photos.removePhoto(removeArgs(photoId)), { success: true });
                assert.equal(memoryObjects.has(key), false, 'removed photo object still in storage');
                assert.equal(await one('SELECT id FROM stock_opname_item_photos WHERE id = ?', [photoId]), undefined);
            }
            assert.equal(await photoCountOf(photoSession.itemId), 1);
            const lastKey = await keyOf(photoIds[0]);
            const error = await expectError(photos.removePhoto(removeArgs(photoIds[0])), 400);
            assert.equal(error.message, 'Minimal satu foto untuk hitungan ini.');
            assert.equal(await photoCountOf(photoSession.itemId), 1);
            assert.ok(memoryObjects.has(lastKey), 'last photo object was deleted');
        });

        await check('photo: upload after the session was sent is refused, nothing stored', async () => {
            assert.deepEqual(await counts.submitSession(photoSession.sessionId, DOCTOR, { doctor: true }), { status: 'closed', requestIds: [] });
            const objectsBefore = memoryObjects.size;
            const error = await expectError(addShelfPhoto(photoSession.sessionId, photoSession.itemId, DOCTOR, true), 409);
            assert.equal(error.message, 'Sesi sudah dikirim');
            assert.equal(await photoCountOf(photoSession.itemId), 1);
            assert.equal(memoryObjects.size, objectsBefore);
        });

        // A full session is visible to staff: photos on two uncounted items (no count is saved).
        const photoFull = (await sessions.createFullSession({ deadlineAt: new Date(Date.now() + 86400000) }, DOCTOR, new Date())).id;
        const photoFullItems = await itemsByObat(photoFull);
        let oldPhotoId;
        let freshPhotoId;
        await check('photo: staff session view has photos with only id and uploaded_at, still no hidden keys', async () => {
            oldPhotoId = (await addShelfPhoto(photoFull, photoFullItems.get(A).id, STAFF, false)).id;
            freshPhotoId = (await addShelfPhoto(photoFull, photoFullItems.get(B).id, STAFF, false)).id;
            const view = await counts.getSessionForCounter(photoFull);
            assertNoHiddenKeys(view, 'photo session view');
            const byObat = new Map(view.items.map((i) => [Number(i.obat_id), i]));
            for (const item of view.items) {
                assertNoHiddenKeys(item, 'photo item view');
                assert.ok(Array.isArray(item.photos), 'item has no photos array');
            }
            assert.deepEqual(byObat.get(A).photos.map((p) => Object.keys(p).sort()), [['id', 'uploaded_at']]);
            assert.equal(byObat.get(A).photos[0].id, oldPhotoId);
            assert.deepEqual(byObat.get(B).photos.map((p) => Object.keys(p).sort()), [['id', 'uploaded_at']]);
            assert.deepEqual(byObat.get(C).photos, []);
            assert.ok(!JSON.stringify(view).includes('stock-opname-photos'), 'view leaks a storage key');
        });

        await check('photo: purge removes a 7-month-old photo (and its object), keeps a 5-month-old one', async () => {
            const oldKey = (await one('SELECT r2_key FROM stock_opname_item_photos WHERE id = ?', [oldPhotoId])).r2_key;
            const freshKey = (await one('SELECT r2_key FROM stock_opname_item_photos WHERE id = ?', [freshPhotoId])).r2_key;
            await pool.query('UPDATE stock_opname_item_photos SET uploaded_at = NOW() - INTERVAL 7 MONTH WHERE id = ?', [oldPhotoId]);
            await pool.query('UPDATE stock_opname_item_photos SET uploaded_at = NOW() - INTERVAL 5 MONTH WHERE id = ?', [freshPhotoId]);
            assert.ok(memoryObjects.has(oldKey) && memoryObjects.has(freshKey));
            const result = await photos.purgeExpiredPhotos(new Date());
            assert.deepEqual(result, { deleted: 1, failed: 0 });
            assert.equal(await one('SELECT id FROM stock_opname_item_photos WHERE id = ?', [oldPhotoId]), undefined);
            assert.equal(memoryObjects.has(oldKey), false, 'expired object still in storage');
            assert.ok(await one('SELECT id FROM stock_opname_item_photos WHERE id = ?', [freshPhotoId]), 'recent photo was purged');
            assert.ok(memoryObjects.has(freshKey), 'recent object was deleted');
            // Clean up the uncounted full session the way staff would: drop the photo, cancel.
            await photos.removePhoto({ sessionId: photoFull, itemId: photoFullItems.get(B).id, photoId: freshPhotoId, doctor: true });
            await sessions.cancelSession(photoFull, DOCTOR);
            assert.equal((await sessionRow(photoFull)).status, 'cancelled');
        });

        await check('photo: the script never touched real R2; every stored object has a row', async () => {
            assert.equal(realStorageCalls, 0, `real R2 storage was called ${realStorageCalls} time(s)`);
            const [rows] = await pool.query('SELECT r2_key FROM stock_opname_item_photos');
            assert.deepEqual([...memoryObjects.keys()].sort(), rows.map((r) => r.r2_key).sort());
        });

        await check('final ledger: stock = movement sum = batch total for every obat', async () => {
            assert.equal(await batchTotalOf(D), await stockOf(D));
            for (const id of [A, B, C, D, E, F, G, H, I, J]) {
                const stock = await stockOf(id);
                const mv = await movementState(id);
                const batchTotal = (await batchesOf(id)).reduce((s, q) => s + q, 0);
                assert.equal(Number(mv.total), stock, `obat ${id}: movements ${mv.total} != stock ${stock}`);
                assert.equal(batchTotal, stock, `obat ${id}: batches ${batchTotal} != stock ${stock}`);
            }
            const rec = await reconciliation.getReconciliation();
            assert.equal(rec.summary.movement_mismatch, 0);
            assert.equal(rec.summary.batch_mismatch, 0);
        });

        console.log(`stock opname isolated verification OK (${checks} checks)`);
    } catch (error) {
        failed = true;
        console.error(`FAIL ${currentCheck}: ${error && error.message || error}`);
        if (error && error.stack) console.error(error.stack);
    } finally {
        try {
            if (pool) await pool.end();
        } catch (error) {
            console.error('pool.end failed (continuing to drop QA database):', error && error.message || error);
        }
        try {
            if (!qaName.startsWith(PREFIX)) throw new Error('refusing to drop ' + qaName);
            await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
            console.log('Isolated QA database removed: ' + qaName);
            const [left] = await admin.query("SHOW DATABASES LIKE 'stock\\_opname\\_qa\\_%'");
            const names = left.map((row) => Object.values(row)[0]);
            console.log('Remaining stock_opname_qa_* databases: ' + (names.length ? names.join(', ') : '(none)'));
            if (names.length > 0) failed = true;
        } catch (error) {
            failed = true;
            console.error('FAIL cleanup: ' + (error && error.message || error));
        }
        try {
            await admin.end();
        } catch (error) {
            console.error('admin.end failed:', error && error.message || error);
        }
    }
    return failed;
}

main()
    .then((failed) => process.exit(failed ? 1 : 0))
    .catch((error) => {
        console.error(error && error.stack || error);
        process.exit(1);
    });
