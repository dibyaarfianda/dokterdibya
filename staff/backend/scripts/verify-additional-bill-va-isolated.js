const fs = require('fs');
const path = require('path');
const Module = require('module');
// Tagihan tambahan dibayar VA (2026-12-05) — explicit opt-in integration check on real MySQL.
// Copies schemas only (CREATE TABLE ... LIKE dibyaklinik.*), writes synthetic data exclusively to a
// unique codex_addbill_va_qa_* database, then drops that database. Only the Duitku gateway, the
// realtime broadcast and the staff notifier are stubbed; ordering, the paid callback, saldo, stock,
// closing and the portal visit history run through the real services.
// 1. Day open: VA order for a confirmed additional bill -> paid callback credits 'tagihan' saldo ->
//    auto lunas spends it (payment_method 'saldo', usage row, stock out, closing shows the saldo).
// 2. Day closed after the VA was opened: the paid callback credits saldo, the bill stays confirmed.
// 3. Portal visit history shows the paid additional bill; another patient gets VISIT_NOT_FOUND.
// 4. Cashier "Saldo pasien" (staff user): pays from saldo; a withdrawal hold -> INSUFFICIENT_SALDO;
//    expected_saldo_idr mismatch -> SALDO_CHANGED; cash leaves the ledger untouched.
// 5. One open bill VA per patient (BILL_VA_OPEN, other_bill_va_open); a VA whose bill was paid in cash
//    stops blocking; that VA paid later lands as saldo with the already_paid alert.
// The billing services load the auth middleware, which exits the process without a JWT secret
// (that would skip the DROP below). This script never signs or checks a token.
process.env.JWT_SECRET ||= 'codex-addbill-va-qa-only';
const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');
const SCRATCH_DB = /^codex_addbill_va_qa_\d+$/;
const qaName = 'codex_addbill_va_qa_' + Date.now();
if (!SCRATCH_DB.test(qaName)) throw new Error('Unsafe QA database name');
const tables = ['sunday_clinic_billings', 'sunday_clinic_records', 'sunday_clinic_billing_items', 'sunday_clinic_additional_billings',
    'sunday_clinic_additional_billing_items', 'sunday_clinic_billing_audit_logs', 'sunday_clinic_additional_billing_audit_logs', 'obat',
    'obat_batches', 'stock_movements', 'sunday_clinic_closings', 'sunday_clinic_closing_entries', 'sunday_clinic_billing_revisions',
    'patients', 'sunday_appointments', 'tagihan_payments', 'sunday_clinic_billing_returns', 'patient_credit_ledger',
    'patient_credit_refund_requests', 'patient_credit_refunds', 'payment_orders', 'premium_payment_events'];

const results = [];
function check(name, fn) {
    try {
        fn();
        results.push({ name, ok: true });
        console.log('PASS ' + name);
    } catch (error) {
        results.push({ name, ok: false });
        console.log('FAIL ' + name + ' -- ' + (error && error.message));
    }
}
function expect(condition, message) {
    if (!condition) throw new Error(message);
}
function equal(actual, expected, label) {
    if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

(async () => {
    const admin = await mysql.createConnection({ user: 'root', socketPath: '/run/mysqld/mysqld.sock', multipleStatements: true });
    let pool;
    let fatal = null;
    try {
        await admin.query('CREATE DATABASE `' + qaName + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        for (const table of tables) await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        pool = mysql.createPool({ user: 'root', socketPath: '/run/mysqld/mysqld.sock', database: qaName, connectionLimit: 8, multipleStatements: true });
        // Never write anywhere but the scratch database.
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        if (!current || !SCRATCH_DB.test(String(current.name))) throw new Error('Refusing to run: not a scratch database: ' + (current && current.name));
        // Twice: the migration must be safe to run again.
        const migration = fs.readFileSync(path.join(root, 'migrations/20261205_additional_billing_saldo.sql'), 'utf8');
        await pool.query(migration);
        await pool.query(migration);
        require.cache[req.resolve('./db')] = { exports: pool };

        const quiet = () => {};
        const quietLogger = { info: quiet, warn: quiet, error: quiet, debug: quiet };
        const ledger = req('./services/PatientCreditLedger');
        const closing = req('./services/SundayClinicClosingService');
        const realDuitku = req('./utils/duitku-payment');
        const { createCheckupPrepayService } = req('./services/CheckupPrepayService');
        const { createPremiumPaymentService, createPrepayPaidHook } = req('./services/PremiumPaymentService');
        const { createClinicBillAutoPay } = req('./services/ClinicBillAutoPay');
        const { createPatientVisitHistory } = req('./services/PatientVisitHistory');
        const { formatDateLocal } = req('./utils/date');
        const date = formatDateLocal();
        const yesterday = formatDateLocal(new Date(Date.now() - 24 * 60 * 60 * 1000));

        async function insert(table, values) {
            const [columns] = await pool.query('SHOW COLUMNS FROM `' + table + '`');
            const row = { ...values };
            for (const c of columns) {
                if (row[c.Field] !== undefined || c.Null === 'YES' || c.Default !== null || c.Extra.includes('auto_increment')) continue;
                if (c.Type.startsWith('enum(')) row[c.Field] = c.Type.match(/'([^']+)'/)[1];
                else if (/int|decimal|float|double/.test(c.Type)) row[c.Field] = 0;
                else if (/date|timestamp/.test(c.Type)) row[c.Field] = date;
                else row[c.Field] = c.Type === 'json' ? '{}' : 'QA';
            }
            await pool.query('INSERT INTO `' + table + '` SET ?', row);
        }
        const scalar = async (sql, params = []) => Number(Object.values((await pool.query(sql, params))[0][0] || { v: 0 })[0] || 0);
        const one = async (sql, params = []) => (await pool.query(sql, params))[0][0] || null;
        const liveBalance = async patientId => (await ledger.getLiveBalances(pool, patientId)).reduce((sum, entry) => sum + entry.balance_idr, 0);

        // Gateway stub: production mode, VA BNI, no network.
        let vaCounter = 0;
        const duitku = {
            PAYMENT_METHODS: realDuitku.PAYMENT_METHODS,
            enabledPaymentMethods: () => realDuitku.PAYMENT_METHODS,
            isConfigured: () => true,
            isProduction: () => true,
            createTransaction: async ({ orderRef }) => {
                vaCounter += 1;
                return { reference: 'QA-REF-' + orderRef, vaNumber: '88000000' + vaCounter, qrString: null, paymentUrl: null };
            },
            getPaymentFees: async () => []
        };
        const env = { CHECKUP_PREPAY_LIVE: 'true', CLINIC_BILL_PAY_LIVE: 'true' };
        const prepay = createCheckupPrepayService({ db: pool, duitku, estimates: null, reviewAccounts: null, ledger, logger: quietLogger, env });

        // Paid callback = the Duitku webhook path (applyPaidOrder + default prepay hook + real auto-pay).
        const broadcasts = [];
        const autoPay = createClinicBillAutoPay({ realtime: { broadcast: event => broadcasts.push(event) }, logger: quietLogger, sleep: async () => {} });
        const autoPayResults = [];
        const hook = createPrepayPaidHook({
            notify: async () => {},
            getAutoPay: () => ({ handlePaidOrder: async order => { autoPayResults.push(await autoPay.handlePaidOrder(order)); } }),
            logger: quietLogger
        });
        let hookDone = null;
        let resolveHook = null;
        const payments = createPremiumPaymentService({
            db: pool,
            duitku,
            entitlements: null,
            logger: quietLogger,
            fulfillers: { checkup_prepay: ledger.creditFromPaidOrder },
            onPrepayPaid: async (order, grant) => {
                try { await hook(order, grant); } finally { resolveHook(); }
            }
        });
        async function payCallback(orderRef, amount) {
            hookDone = new Promise(resolve => { resolveHook = resolve; });
            const result = await payments.applyPaidOrder(orderRef, { source: 'qa_callback', amount, reference: 'QA-REF-' + orderRef });
            if (result.status === 'activated') await hookDone;
            return result;
        }

        // ---- Seed: one obat with stock, two patients, two Klinik Privat visits (today, yesterday). ----
        await insert('obat', { id: 2, code: 'QAOBAT', name: 'Obat QA', price: 30000, stock: 10, is_active: 1 });
        await insert('obat_batches', { id: 3, obat_id: 2, cost_price: 10000, quantity_purchased: 10, quantity_remaining: 10, purchase_date: date });
        const patient1 = { id: 'QA0001', name: 'Synthetic QA 1', email: null, phone: null };
        const patient2 = { id: 'QA0002', name: 'Synthetic QA 2', email: null, phone: null };
        await insert('patients', { id: patient1.id, full_name: patient1.name });
        await insert('patients', { id: patient2.id, full_name: patient2.name });

        await insert('sunday_clinic_records', { id: 1, mr_id: 'QA001', patient_id: patient1.id, visit_location: 'klinik_private', mr_category: 'obstetri', status: 'draft', created_at: `${date} 09:00:00` });
        await insert('sunday_clinic_billings', { id: 1, mr_id: 'QA001', patient_id: patient1.id, subtotal: 100000, total: 100000, status: 'paid', paid_at: `${date} 09:30:00`, paid_by: 'QA Kasir', accounting_date: date, pending_changes: 0 });
        await insert('sunday_clinic_billing_items', { id: 11, billing_id: 1, item_type: 'tindakan', item_code: 'T40', item_name: 'Layanan QA', quantity: 1, price: 100000, total: 100000 });
        await insert('sunday_clinic_additional_billings', { id: 11, parent_billing_id: 1, mr_id: 'QA001', patient_id: patient1.id, reference_number: 'QA-ADD-11', subtotal: 60000, total: 60000, status: 'confirmed', confirmed_at: `${date} 10:00:00`, confirmed_by: 'QA Kasir', accounting_date: date });
        await insert('sunday_clinic_additional_billing_items', { id: 111, additional_billing_id: 11, item_type: 'obat', item_code: 'QAOBAT', item_name: 'Obat QA', quantity: 2, price: 30000, total: 60000, item_data: JSON.stringify({ obatId: 2 }) });

        await insert('sunday_clinic_records', { id: 2, mr_id: 'QA002', patient_id: patient2.id, visit_location: 'klinik_private', mr_category: 'obstetri', status: 'draft', created_at: `${yesterday} 09:00:00` });
        await insert('sunday_clinic_billings', { id: 2, mr_id: 'QA002', patient_id: patient2.id, subtotal: 100000, total: 100000, status: 'paid', paid_at: `${yesterday} 09:30:00`, paid_by: 'QA Kasir', accounting_date: yesterday, pending_changes: 0 });
        await insert('sunday_clinic_billing_items', { id: 21, billing_id: 2, item_type: 'tindakan', item_code: 'T40', item_name: 'Layanan QA', quantity: 1, price: 100000, total: 100000 });
        await insert('sunday_clinic_additional_billings', { id: 12, parent_billing_id: 2, mr_id: 'QA002', patient_id: patient2.id, reference_number: 'QA-ADD-12', subtotal: 30000, total: 30000, status: 'confirmed', confirmed_at: `${yesterday} 10:00:00`, confirmed_by: 'QA Kasir', accounting_date: yesterday });
        await insert('sunday_clinic_additional_billing_items', { id: 121, additional_billing_id: 12, item_type: 'obat', item_code: 'QAOBAT', item_name: 'Obat QA', quantity: 1, price: 30000, total: 30000, item_data: JSON.stringify({ obatId: 2 }) });

        const [[methodColumn]] = await pool.query("SHOW COLUMNS FROM sunday_clinic_additional_billings LIKE 'payment_method'");
        check('migration: ENUM is cash/debit/transfer/saldo', () => equal(methodColumn.Type, "enum('cash','debit','transfer','saldo')", 'payment_method type'));

        // ================= Scenario 1: day open =================
        const order1Public = await prepay.createAdditionalBillOrder({ patient: patient1, mrId: 'QA001', additionalId: 11, paymentMethod: 'va_bni' });
        const order1 = await one('SELECT * FROM payment_orders WHERE order_ref = ?', [order1Public.order_ref]);
        const snapshot1 = order1 ? JSON.parse(typeof order1.item_snapshot === 'string' ? order1.item_snapshot : JSON.stringify(order1.item_snapshot)) : null;
        check('S1 order created pending, live, 60000, VA number stored', () => {
            expect(order1, 'order row missing');
            equal(order1.status, 'pending', 'status');
            equal(order1.gateway_mode, 'live', 'gateway_mode');
            equal(Number(order1.amount_idr), 60000, 'amount_idr');
            equal(order1.product_code, 'tagihan_klinik', 'product_code');
            expect(order1.va_number, 'va_number missing');
        });
        check('S1 order snapshot names additional_billing_id 11', () => {
            equal(snapshot1 && snapshot1.kind, 'clinic_bill', 'snapshot.kind');
            equal(snapshot1 && snapshot1.additional_billing_id, 11, 'snapshot.additional_billing_id');
            equal(snapshot1 && snapshot1.mr_id, 'QA001', 'snapshot.mr_id');
            equal(snapshot1 && snapshot1.credit_idr, 60000, 'snapshot.credit_idr');
        });
        const reused = await prepay.createAdditionalBillOrder({ patient: patient1, mrId: 'QA001', additionalId: 11, paymentMethod: 'va_bri' });
        check('S1 a second checkout reuses the open VA', () => equal(reused.order_ref, order1Public.order_ref, 'order_ref'));

        const paid1 = await payCallback(order1.order_ref, 60000);
        check('S1 paid callback activated with tagihan credit', () => {
            equal(paid1.status, 'activated', 'applyPaidOrder status');
            equal(paid1.grant && paid1.grant.category, 'tagihan', 'grant.category');
            equal(paid1.grant && paid1.grant.credit_idr, 60000, 'grant.credit_idr');
        });
        check('S1 auto-pay outcome paid', () => equal(autoPayResults[0] && autoPayResults[0].outcome, 'paid', 'auto-pay outcome'));
        const credit1 = await scalar("SELECT COALESCE(SUM(amount_idr), 0) FROM patient_credit_ledger WHERE patient_id = ? AND category = 'tagihan' AND entry_type = 'prepay' AND gateway_mode = 'live' AND source_type = 'payment_order' AND source_id = ?", [patient1.id, String(order1.id)]);
        check('S1 ledger credit tagihan +60000', () => equal(credit1, 60000, 'credit'));
        const bill11 = await one('SELECT status, payment_method FROM sunday_clinic_additional_billings WHERE id = 11');
        check('S1 additional bill paid with payment_method saldo', () => {
            equal(bill11.status, 'paid', 'status');
            equal(bill11.payment_method, 'saldo', 'payment_method');
        });
        const usage11 = await one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_idr), 0) AS total FROM patient_credit_ledger WHERE entry_type = 'usage' AND source_type = 'sc_additional_billing' AND source_id = '11:tagihan'");
        check('S1 usage row sc_additional_billing 11:tagihan -60000', () => {
            equal(Number(usage11.n), 1, 'usage row count');
            equal(Number(usage11.total), -60000, 'usage amount');
        });
        const balance1 = await liveBalance(patient1.id);
        check('S1 live balance is 0 after auto lunas', () => equal(balance1, 0, 'live balance'));
        const stockAfter1 = await scalar('SELECT stock FROM obat WHERE id = 2');
        const moved11 = await scalar("SELECT COALESCE(SUM(quantity), 0) FROM stock_movements WHERE reference_type = 'sunday_clinic_additional_billing' AND reference_id = 11 AND movement_type = 'sale'");
        check('S1 stock deducted (10 -> 8, movement -2)', () => {
            equal(stockAfter1, 8, 'obat.stock');
            equal(moved11, -2, 'stock movement');
        });
        check('S1 billing_updated broadcast for the additional bill', () => expect(
            broadcasts.some(event => event.type === 'billing_updated' && event.mrId === 'QA001' && /additional/.test(event.action)),
            'no billing_updated event: ' + JSON.stringify(broadcasts)
        ));
        const preview1 = await closing.getClosingPreview(pool, date);
        const additionalSource = (preview1.transactions || []).find(t => t.source_type === 'additional' && Number(t.source_id) === 11);
        check('S1 closing preview saldo_paid_total = 60000', () => equal(Number(preview1.summary.saldo_paid_total || 0), 60000, 'saldo_paid_total'));
        const mainView1 = await prepay.getBillForPatient(patient1.id, 'QA001');
        check('S1 main bill view ignores the additional VA order of the same mr', () => {
            equal(mainView1.status, 'paid', 'main status');
            equal(mainView1.paid_order, null, 'main paid_order');
            equal(mainView1.open_order, null, 'main open_order');
        });
        check('S1 closing preview additional source carries saldo_amount 60000', () => {
            expect(additionalSource, 'additional source 11 missing from preview transactions');
            equal(Number(additionalSource.saldo_amount || 0), 60000, 'saldo_amount');
        });
        const repeat1 = await payCallback(order1.order_ref, 60000);
        const creditCount1 = await scalar("SELECT COUNT(*) FROM patient_credit_ledger WHERE patient_id = ? AND entry_type = 'prepay'", [patient1.id]);
        check('S1 repeated callback is already_paid, credited once', () => {
            equal(repeat1.status, 'already_paid', 'repeat status');
            equal(creditCount1, 1, 'prepay rows');
        });

        // ================= Scenario 2: day closed after the VA was opened =================
        const order2Public = await prepay.createAdditionalBillOrder({ patient: patient2, mrId: 'QA002', additionalId: 12, paymentMethod: 'va_bni' });
        const order2 = await one('SELECT * FROM payment_orders WHERE order_ref = ?', [order2Public.order_ref]);
        check('S2 order created pending for additional 12', () => {
            expect(order2, 'order row missing');
            equal(order2.status, 'pending', 'status');
            equal(Number(order2.amount_idr), 30000, 'amount_idr');
        });
        // Close yesterday the way createClosing does: one sunday_clinic_closings header for the date.
        await insert('sunday_clinic_closings', {
            clinic_date: yesterday, main_total: 100000, additional_total: 0, grand_total: 100000, patient_count: 1, transaction_count: 1,
            summary_json: '{}', breakdown_json: '{}', source_fingerprint: 'a'.repeat(64),
            closed_by_user_id: 'qa', closed_by_name: 'QA Dokter', closed_by_role: 'dokter'
        });
        const broadcastsBefore2 = broadcasts.length;
        const paid2 = await payCallback(order2.order_ref, 30000);
        check('S2 paid callback activated (money accepted)', () => equal(paid2.status, 'activated', 'applyPaidOrder status'));
        check('S2 auto-pay failed on the closed day', () => {
            const outcome = autoPayResults[1] || {};
            equal(outcome.outcome, 'failed', 'auto-pay outcome');
            equal(outcome.code, 'SUNDAY_CLINIC_CLOSED', 'auto-pay code');
        });
        check('S2 staff alert clinic_bill_autopay_failed sent', () => expect(
            broadcasts.slice(broadcastsBefore2).some(event => event.type === 'clinic_bill_autopay_failed' && event.mrId === 'QA002'),
            'no alert: ' + JSON.stringify(broadcasts.slice(broadcastsBefore2))
        ));
        const bill12 = await one('SELECT status, payment_method FROM sunday_clinic_additional_billings WHERE id = 12');
        check('S2 additional bill stays confirmed, no method', () => {
            equal(bill12.status, 'confirmed', 'status');
            equal(bill12.payment_method, null, 'payment_method');
        });
        const credit2 = await scalar("SELECT COALESCE(SUM(amount_idr), 0) FROM patient_credit_ledger WHERE patient_id = ? AND category = 'tagihan' AND entry_type = 'prepay' AND source_id = ?", [patient2.id, String(order2.id)]);
        const usage12 = await scalar("SELECT COUNT(*) FROM patient_credit_ledger WHERE source_type = 'sc_additional_billing' AND source_id LIKE '12:%'");
        const balance2 = await liveBalance(patient2.id);
        check('S2 saldo credited and unspent (balance 30000, no usage row)', () => {
            equal(credit2, 30000, 'credit');
            equal(usage12, 0, 'usage rows');
            equal(balance2, 30000, 'live balance');
        });
        const stockAfter2 = await scalar('SELECT stock FROM obat WHERE id = 2');
        const moved12 = await scalar("SELECT COUNT(*) FROM stock_movements WHERE reference_type = 'sunday_clinic_additional_billing' AND reference_id = 12");
        check('S2 no stock left for the unpaid bill', () => {
            equal(stockAfter2, 8, 'obat.stock');
            equal(moved12, 0, 'stock movements');
        });

        // ================= Scenario 3: portal visit history =================
        const history = createPatientVisitHistory({ db: pool, prepay, ledger, logger: quietLogger });
        const visits = await history.listVisits(patient1.id);
        const visit1 = visits.find(visit => visit.mr_id === 'QA001');
        check('S3 listVisits shows QA001 with a paid bill and its additional bill', () => {
            expect(visit1 && visit1.bill, 'visit QA001 or its bill missing');
            equal(visit1.bill.status, 'paid', 'bill.status');
            equal(visit1.bill.additional_count, 1, 'additional_count');
            equal(visit1.bill.additional_unpaid_count, 0, 'additional_unpaid_count');
        });
        check('S3 listVisits does not leak the other patient visit', () => expect(!visits.some(visit => visit.mr_id === 'QA002'), 'QA002 listed for QA0001'));
        const detail = await history.getVisitBill(patient1.id, 'QA001');
        const additional11 = (detail.additional || []).find(entry => entry.additional_billing_id === 11);
        check('S3 getVisitBill shows the paid additional bill with saldo used', () => {
            expect(additional11, 'additional 11 missing');
            equal(additional11.status, 'paid', 'status');
            equal(additional11.total_idr, 60000, 'total_idr');
            equal(additional11.saldo_used_idr, 60000, 'saldo_used_idr');
            equal(additional11.amount_due_idr, 0, 'amount_due_idr');
            equal(additional11.va_allowed, false, 'va_allowed');
            expect(additional11.paid_order && additional11.paid_order.order_ref === order1.order_ref, 'paid_order missing');
        });
        check('S3 getVisitBill main bill paid', () => equal(detail.main && detail.main.status, 'paid', 'main.status'));
        let foreignError = null;
        try {
            await history.getVisitBill(patient2.id, 'QA001');
        } catch (error) {
            foreignError = error;
        }
        check('S3 another patient gets 404 VISIT_NOT_FOUND', () => {
            expect(foreignError, 'no error thrown');
            equal(foreignError.code, 'VISIT_NOT_FOUND', 'code');
            equal(foreignError.status, 404, 'status');
        });
        const detail2 = await history.getVisitBill(patient2.id, 'QA002');
        const additional12 = (detail2.additional || []).find(entry => entry.additional_billing_id === 12);
        check('S3 closed-day bill: still confirmed, VA hidden (day_closed)', () => {
            expect(additional12, 'additional 12 missing');
            equal(additional12.status, 'confirmed', 'status');
            equal(additional12.va_allowed, false, 'va_allowed');
            equal(additional12.va_reason, 'day_closed', 'va_reason');
        });

        // ================= Scenario 4: cashier "Saldo pasien" (staff user, not system) =================
        const billingCore = req('./services/sunday-clinic/billing');
        const kasir = { id: 'qa-kasir', name: 'QA Kasir', role: 'admin' };
        const patient3 = { id: 'QA0003', name: 'Synthetic QA 3', email: null, phone: null };
        await insert('patients', { id: patient3.id, full_name: patient3.name });
        await insert('sunday_clinic_records', { id: 3, mr_id: 'QA003', patient_id: patient3.id, visit_location: 'klinik_private', mr_category: 'obstetri', status: 'draft', created_at: `${date} 11:00:00` });
        await insert('sunday_clinic_billings', { id: 3, mr_id: 'QA003', patient_id: patient3.id, subtotal: 100000, total: 100000, status: 'paid', paid_at: `${date} 11:30:00`, paid_by: 'QA Kasir', accounting_date: date, pending_changes: 0 });
        await insert('sunday_clinic_billing_items', { id: 31, billing_id: 3, item_type: 'tindakan', item_code: 'T40', item_name: 'Layanan QA', quantity: 1, price: 100000, total: 100000 });
        for (const [id, total] of [[13, 40000], [14, 25000]]) {
            await insert('sunday_clinic_additional_billings', { id, parent_billing_id: 3, mr_id: 'QA003', patient_id: patient3.id, reference_number: 'QA-ADD-' + id, sequence_number: id - 12, subtotal: total, total, status: 'confirmed', confirmed_at: `${date} 12:00:00`, confirmed_by: 'QA Kasir', accounting_date: date });
            await insert('sunday_clinic_additional_billing_items', { id: id * 10 + 1, additional_billing_id: id, item_type: 'tindakan', item_code: 'T41', item_name: 'Tindakan QA', quantity: 1, price: total, total });
        }
        await insert('patient_credit_ledger', { patient_id: patient3.id, category: 'tagihan', entry_type: 'prepay', amount_idr: 70000, gateway_mode: 'live', source_type: 'payment_order', source_id: 'QA-SEED-3' });
        const ledgerRows3 = () => scalar('SELECT COUNT(*) FROM patient_credit_ledger WHERE patient_id = ?', [patient3.id]);
        const markCashier = (id, body) => billingCore.markAdditionalBillingPaid({ mrId: 'QA003', additionalBillingId: id, user: kasir, body });

        const cashierSaldo = await markCashier(13, { payment_method: 'saldo', expected_saldo_idr: 70000 });
        const bill13 = await one('SELECT status, payment_method FROM sunday_clinic_additional_billings WHERE id = 13');
        const usage13 = await one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_idr), 0) AS total FROM patient_credit_ledger WHERE entry_type = 'usage' AND source_type = 'sc_additional_billing' AND source_id = '13:tagihan'");
        check('S4 cashier saldo mark-paid succeeds and writes the usage row', () => {
            equal(cashierSaldo.status, 200, 'status');
            equal(bill13.status, 'paid', 'bill status');
            equal(bill13.payment_method, 'saldo', 'payment_method');
            equal(Number(usage13.n), 1, 'usage rows');
            equal(Number(usage13.total), -40000, 'usage amount');
        });
        const balance3 = await liveBalance(patient3.id);
        check('S4 live balance 70000 - 40000 = 30000', () => equal(balance3, 30000, 'live balance'));

        // Pending withdrawal hold 10000: live 30000 covers 25000, usable 20000 does not.
        await insert('patient_credit_refund_requests', { patient_id: patient3.id, amount_idr: 10000, bank_name: 'QA', account_number: '0000', account_holder: 'QA', status: 'pending', request_key: 'qa-hold-' + qaName });
        const rowsBeforeHold = await ledgerRows3();
        const held = await markCashier(14, { payment_method: 'saldo' });
        const bill14Held = await one('SELECT status, payment_method FROM sunday_clinic_additional_billings WHERE id = 14');
        const rowsAfterHold = await ledgerRows3();
        check('S4 withdrawal hold -> 409 INSUFFICIENT_SALDO, nothing written', () => {
            equal(held.status, 409, 'status');
            equal(held.code, 'INSUFFICIENT_SALDO', 'code');
            equal(bill14Held.status, 'confirmed', 'bill status');
            equal(rowsAfterHold, rowsBeforeHold, 'ledger rows');
        });

        await pool.query("UPDATE patient_credit_refund_requests SET status = 'cancelled' WHERE patient_id = ?", [patient3.id]);
        const changed = await markCashier(14, { payment_method: 'saldo', expected_saldo_idr: 99999 });
        const bill14Changed = await one('SELECT status FROM sunday_clinic_additional_billings WHERE id = 14');
        const rowsAfterChanged = await ledgerRows3();
        check('S4 expected_saldo_idr mismatch -> 409 SALDO_CHANGED, nothing written', () => {
            equal(changed.status, 409, 'status');
            equal(changed.code, 'SALDO_CHANGED', 'code');
            equal(bill14Changed.status, 'confirmed', 'bill status');
            equal(rowsAfterChanged, rowsBeforeHold, 'ledger rows');
        });

        const cash = await markCashier(14, { payment_method: 'cash' });
        const bill14Cash = await one('SELECT status, payment_method FROM sunday_clinic_additional_billings WHERE id = 14');
        const rowsAfterCash = await ledgerRows3();
        const balanceAfterCash = await liveBalance(patient3.id);
        check('S4 cash mark-paid leaves the ledger untouched', () => {
            equal(cash.status, 200, 'status');
            equal(bill14Cash.status, 'paid', 'bill status');
            equal(bill14Cash.payment_method, 'cash', 'payment_method');
            equal(rowsAfterCash, rowsBeforeHold, 'ledger rows');
            equal(balanceAfterCash, 30000, 'live balance');
        });

        // ================= Scenario 5: one open bill VA per patient; VA paid after cash =================
        const patient4 = { id: 'QA0004', name: 'Synthetic QA 4', email: null, phone: null };
        await insert('patients', { id: patient4.id, full_name: patient4.name });
        await insert('sunday_clinic_records', { id: 4, mr_id: 'QA004', patient_id: patient4.id, visit_location: 'klinik_private', mr_category: 'obstetri', status: 'draft', created_at: `${date} 08:00:00` });
        await insert('sunday_clinic_billings', { id: 4, mr_id: 'QA004', patient_id: patient4.id, subtotal: 100000, total: 100000, status: 'paid', paid_at: `${date} 08:30:00`, paid_by: 'QA Kasir', accounting_date: date, pending_changes: 0 });
        await insert('sunday_clinic_billing_items', { id: 41, billing_id: 4, item_type: 'tindakan', item_code: 'T40', item_name: 'Layanan QA', quantity: 1, price: 100000, total: 100000 });
        await insert('sunday_clinic_additional_billings', { id: 15, parent_billing_id: 4, mr_id: 'QA004', patient_id: patient4.id, reference_number: 'QA-ADD-15', subtotal: 40000, total: 40000, status: 'confirmed', confirmed_at: `${date} 09:00:00`, confirmed_by: 'QA Kasir', accounting_date: date });
        await insert('sunday_clinic_additional_billing_items', { id: 151, additional_billing_id: 15, item_type: 'tindakan', item_code: 'T41', item_name: 'Tindakan QA', quantity: 1, price: 40000, total: 40000 });
        await insert('sunday_clinic_records', { id: 5, mr_id: 'QA005', patient_id: patient4.id, visit_location: 'klinik_private', mr_category: 'obstetri', status: 'draft', created_at: `${date} 13:00:00` });
        await insert('sunday_clinic_billings', { id: 5, mr_id: 'QA005', patient_id: patient4.id, subtotal: 50000, total: 50000, status: 'confirmed', accounting_date: date, pending_changes: 0 });
        await insert('sunday_clinic_billing_items', { id: 51, billing_id: 5, item_type: 'tindakan', item_code: 'T40', item_name: 'Layanan QA', quantity: 1, price: 50000, total: 50000 });

        const order15Public = await prepay.createAdditionalBillOrder({ patient: patient4, mrId: 'QA004', additionalId: 15, paymentMethod: 'va_bni' });
        let vaOpenError = null;
        try {
            await prepay.createBillOrder({ patient: patient4, mrId: 'QA005', paymentMethod: 'va_bni' });
        } catch (error) {
            vaOpenError = error;
        }
        const view5Blocked = await prepay.getBillForPatient(patient4.id, 'QA005');
        check('S5 second bill checkout while another bill VA is open -> 409 BILL_VA_OPEN', () => {
            expect(vaOpenError, 'no error thrown');
            equal(vaOpenError.code, 'BILL_VA_OPEN', 'code');
            equal(vaOpenError.status, 409, 'status');
        });
        check('S5 main bill view says other_bill_va_open', () => {
            equal(view5Blocked.va_allowed, false, 'va_allowed');
            equal(view5Blocked.va_reason, 'other_bill_va_open', 'va_reason');
        });

        // Cashier takes cash for additional 15 while its VA is still open: that VA no longer blocks.
        const cash15Result = await billingCore.markAdditionalBillingPaid({ mrId: 'QA004', additionalBillingId: 15, user: kasir, body: { payment_method: 'cash' } });
        check('S5 cash payment of additional 15 recorded', () => equal(cash15Result.status, 200, 'status'));
        const order5Public = await prepay.createBillOrder({ patient: patient4, mrId: 'QA005', paymentMethod: 'va_bni' });
        check('S5 after the cash payment the main bill VA of QA005 opens', () => {
            equal(order5Public.mr_id, 'QA005', 'mr_id');
            equal(order5Public.status, 'pending', 'status');
        });

        // The patient still pays the old VA of 15: the money lands as saldo and staff get the already_paid alert.
        const broadcastsBefore5 = broadcasts.length;
        const resultsBefore5 = autoPayResults.length;
        const paid15 = await payCallback(order15Public.order_ref, 40000);
        const alert15 = broadcasts.slice(broadcastsBefore5).find(event => event.type === 'clinic_bill_autopay_failed' && event.mrId === 'QA004');
        const usage15 = await scalar("SELECT COUNT(*) FROM patient_credit_ledger WHERE source_type = 'sc_additional_billing' AND source_id LIKE '15:%'");
        check('S5 VA paid after cash: activated, auto-pay skipped ALREADY_PAID, already_paid alert, saldo kept', () => {
            equal(paid15.status, 'activated', 'applyPaidOrder status');
            const outcome = autoPayResults[resultsBefore5] || {};
            equal(outcome.outcome, 'skipped', 'auto-pay outcome');
            equal(outcome.code, 'ALREADY_PAID', 'auto-pay code');
            expect(alert15, 'no alert: ' + JSON.stringify(broadcasts.slice(broadcastsBefore5)));
            equal(alert15.kind, 'already_paid', 'alert kind');
            equal(usage15, 0, 'usage rows for 15');
        });
        const balance4 = await liveBalance(patient4.id);
        check('S5 late VA money stays as saldo (live balance 40000)', () => equal(balance4, 40000, 'live balance'));
    } catch (error) {
        fatal = error;
        console.log('FAIL fatal -- ' + (error && (error.stack || error.message)));
    } finally {
        if (pool) await pool.end();
        await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
        await admin.end();
        console.log('Isolated QA database removed: ' + qaName);
    }
    const failed = results.filter(result => !result.ok).length;
    console.log(JSON.stringify({ passed: !fatal && failed === 0, checks: results.length, failed, fatal: fatal ? fatal.message : null, clinicalWrites: 0 }));
    return !fatal && failed === 0;
})().then(ok => process.exit(ok ? 0 : 1)).catch(error => { console.error(error.stack || error.message); process.exit(1); });
