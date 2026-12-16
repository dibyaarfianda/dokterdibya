const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const readRepoFile = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8');

describe('Sunday Clinic additional billing implementation', () => {
    test('creates isolated additional billing, item, and audit tables', () => {
        const migration = readRepoFile(
            'staff',
            'backend',
            'migrations',
            '20260712_create_sunday_clinic_additional_billings.sql'
        );

        expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS sunday_clinic_additional_billings/i);
        expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS sunday_clinic_additional_billing_items/i);
        expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS sunday_clinic_additional_billing_audit_logs/i);
        expect(migration).toMatch(/sequence_number INT UNSIGNED NOT NULL/i);
        expect(migration).toMatch(/reference_number VARCHAR\(80\) NOT NULL/i);
        expect(migration).toMatch(/status ENUM\('draft', 'confirmed', 'paid'\)/i);
        expect(migration).toMatch(/FOREIGN KEY \(parent_billing_id\) REFERENCES sunday_clinic_billings/i);
    });

    test('only permits a separate bill after the main bill is paid and keeps draft-only editing', () => {
        const route = readRepoFile('staff', 'backend', 'routes', 'sunday-clinic', 'billing.js');
        const service = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'billing.js');

        expect(route).toContain("router.post('/billing/:mrId/additional'");
        expect(route).toContain("router.put('/billing/:mrId/additional/:additionalBillingId'");
        expect(route).toContain("router.post('/billing/:mrId/additional/:additionalBillingId/confirm'");
        expect(service).toContain("parentBilling.status !== 'paid'");
        expect(service).toContain("additionalBilling.parent_billing_status !== 'paid'");
        expect(service).toContain("additionalBilling.status !== 'draft'");
        expect(service).toContain("additionalBilling.status !== 'confirmed'");
        expect(service).toContain("additionalBilling.status === 'paid'");
    });

    test('validates prices from server-side medicine and approved add-on catalogs', () => {
        const route = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'billing.js');
        const shared = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'shared.js');

        // Surat/buku prices come from the active ADMINISTRATIF tindakan, never a hardcoded list.
        expect(shared).not.toContain('ADDITIONAL_BILLING_ADD_ONS');
        expect(shared).toContain("const ADDITIONAL_BILLING_ADMIN_FEE_CODE = 'S01';");
        expect(shared).toContain("AND UPPER(COALESCE(category, '')) = 'ADMINISTRATIF'");
        expect(shared).toContain('price: Number(addOn.price || 0),');
        const implementation = `${shared}\n${route}`;
        expect(implementation).toContain('WHERE id = ? AND is_active = 1');
        expect(implementation).toContain('const price = Number(obat.price || 0);');
    });

    test('records immutable audit history and deducts additional medicine stock with its own reference', () => {
        const route = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'billing.js');
        const auditService = readRepoFile(
            'staff',
            'backend',
            'services',
            'SundayClinicBillingAuditService.js'
        );

        expect(route).toContain('getAdditionalBillingSnapshot');
        expect(route).toContain('writeAdditionalBillingAudit');
        expect(route).toContain("action: 'additional_billing_created'");
        expect(route).toContain("action: 'additional_billing_updated'");
        expect(route).toContain("action: 'additional_billing_confirmed'");
        expect(route).toContain("action: 'additional_billing_marked_paid'");
        expect(route).toContain("'sunday_clinic_additional_billing'");
        expect(route).toContain('InventoryService.deductStockFIFO(');
        expect(auditService).toContain('async function getAdditionalBillingSnapshot');
        expect(auditService).toContain('async function logAdditionalBillingAudit');
    });

    test('normalizes legacy medicine collations before resolving additional billing items', () => {
        const billing = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'billing.js');
        const service = readRepoFile('staff', 'backend', 'services', 'sunday-clinic', 'billing-obat-sql.js');

        expect(billing).toContain('${ADDITIONAL_BILL_ITEM_OBAT_ID_SQL} AS obat_id');
        expect(service).toContain(
            'o.code COLLATE utf8mb4_unicode_ci = abi.item_code COLLATE utf8mb4_unicode_ci'
        );
        expect(service).toContain(
            'LOWER(TRIM(o.name)) COLLATE utf8mb4_unicode_ci = LOWER(TRIM(abi.item_name)) COLLATE utf8mb4_unicode_ci'
        );
    });

    test('renders the staff panel, manual payment flow, and unique document references', () => {
        const billingJs = readRepoFile(
            'staff',
            'public',
            'scripts',
            'sunday-clinic',
            'components',
            'shared',
            'billing.js'
        );
        const pdfGenerator = readRepoFile('staff', 'backend', 'utils', 'pdf-generator.js');
        const adminHtml = readRepoFile('staff', 'public', 'index-adminlte.html');

        expect(billingJs).toContain('Buat Tagihan Tambahan');
        expect(billingJs).toContain('/api/obat?active=true');
        expect(billingJs).toContain('additional-billing-payment-method');
        expect(billingJs).toContain("value=\"transfer\"");
        expect(billingJs).toContain('print-etiket');
        expect(billingJs).toContain('renderAdditionalBillingPanel');
        expect(pdfGenerator).toContain('const invoiceReference = recordData.invoiceReference || recordData.mrId;');
        expect(pdfGenerator).toContain("item.item_type === 'tindakan' || item.item_type === 'konsultasi' || item.item_type === 'admin'");
        expect(pdfGenerator).toContain('recordData.invoiceReference || recordData.mrId');
        expect(adminHtml).toMatch(/window\.STAFF_CACHE_VERSION = 'v\d+';/);
    });
});

// ---------------------------------------------------------------------------
// markAdditionalBillingPaid core: cashier "Saldo pasien" and system auto-pay.
// ---------------------------------------------------------------------------

const mockDb = { query: jest.fn(), getConnection: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => {
    const actual = jest.requireActual('../../services/sunday-clinic/shared');
    return {
        ...actual,
        db: mockDb,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        getAdditionalBillingSnapshot: jest.fn(async () => ({ billing: { id: 7, status: 'paid' }, items: [] })),
        writeAdditionalBillingAudit: jest.fn(async () => {}),
        activityLogger: { logFromRequest: jest.fn(), ACTIONS: {} }
    };
});
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../utils/pdf-generator', () => ({}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/InventoryService', () => ({ deductStockFIFO: jest.fn() }));

describe('markAdditionalBillingPaid core', () => {
    const sqlOf = sql => String(sql).replace(/\s+/g, ' ').trim();
    let InventoryService;
    let shared;
    let billing;

    function setup({ total = 120000, status = 'confirmed', balances = [], hold = 0, obat = [], chosen = true } = {}) {
        const state = { ledgerReads: 0, inserts: [], updates: [] };
        const additional = {
            id: 7, mr_id: 'DRD1600', patient_id: 'P1', parent_billing_id: 55, reference_number: 'DRD1600-T01',
            status, total, parent_billing_status: 'paid', patient_cash_chosen_at: chosen ? new Date('2026-12-10T09:00:00+07:00') : null
        };
        const lockConnection = {
            beginTransaction: jest.fn().mockResolvedValue(),
            commit: jest.fn().mockResolvedValue(),
            rollback: jest.fn().mockResolvedValue(),
            release: jest.fn(),
            query: jest.fn(async (sql, params) => {
                const query = sqlOf(sql);
                if (query.startsWith('SELECT GET_LOCK')) return [[{ acquired: 1 }]];
                if (query.startsWith('SELECT RELEASE_LOCK')) return [[{}]];
                if (query.startsWith('SELECT id FROM sunday_clinic_billings')) return [[{ id: 55 }]];
                if (query.includes('FROM sunday_clinic_additional_billings ab')) return [[additional]];
                if (query.includes('FROM patient_credit_ledger') && query.startsWith('SELECT')) {
                    state.ledgerReads += 1;
                    return [balances.map((entry, index) => ({
                        category: entry.category, amount_idr: entry.amount_idr,
                        created_at: new Date(2026, 10, 1 + index)
                    }))];
                }
                if (query.includes('FROM patient_credit_refund_requests')) {
                    return [hold ? [{ id: 1, amount_idr: hold, request_key: 'k' }] : []];
                }
                if (query.startsWith('INSERT INTO patient_credit_ledger')) { state.inserts.push(params); return [{ affectedRows: 1 }]; }
                if (query.startsWith('UPDATE sunday_clinic_additional_billings')) {
                    state.updates.push(params);
                    return [{ affectedRows: 1 }];
                }
                return [[]];
            })
        };
        mockDb.getConnection.mockResolvedValue(lockConnection);
        mockDb.query.mockImplementation(async sql => {
            const query = sqlOf(sql);
            if (query.includes('FROM sunday_clinic_additional_billings WHERE id = ? AND mr_id = ?')) return [[{ id: 7 }]];
            if (query.startsWith('SELECT abi.item_code')) return [obat];
            if (query.startsWith('SELECT id, name, stock FROM obat')) return [[{ id: 103, name: 'Ossovit', stock: 500 }]];
            return [[]];
        });
        return { lockConnection, state };
    }

    const OBAT = [{ item_code: 'OB1', item_name: 'Ossovit', quantity: 1, obat_id: 103 }];
    const run = (body, extra = {}) => billing.markAdditionalBillingPaid({
        mrId: 'DRD1600', additionalBillingId: '7', user: { name: 'Kasir', role: 'admin' }, body, ...extra
    });

    beforeEach(() => {
        jest.clearAllMocks();
        InventoryService = require('../../services/InventoryService');
        shared = require('../../services/sunday-clinic/shared');
        billing = require('../../services/sunday-clinic/billing');
        InventoryService.deductStockFIFO.mockResolvedValue({ success: true });
    });

    test('cashier path without a recorded payment choice is refused (CHOICE_REQUIRED)', async () => {
        const { state } = setup({ chosen: false, obat: OBAT });
        const result = await run({ payment_method: 'cash' });
        expect(result).toEqual({ status: 409, code: 'CHOICE_REQUIRED', body: { success: false, message: 'Pasien belum memilih cara bayar. Pakai "Pasien mengganti pembayaran" bila pasien membayar di kasir.' } });
        expect(state.updates).toHaveLength(0);
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
    });

    test('saldo method pays the whole bill from saldo, tagihan category first', async () => {
        const { lockConnection, state } = setup({
            balances: [{ category: 'obstetri', amount_idr: 100000 }, { category: 'tagihan', amount_idr: 150000 }],
            hold: 100000,
            obat: OBAT
        });

        const result = await run({ payment_method: 'saldo', expected_saldo_idr: 150000 });

        expect(result.status).toBe(200);
        expect(result.body).toEqual(expect.objectContaining({ success: true, message: 'Pembayaran tagihan tambahan berhasil dicatat.' }));
        expect(state.inserts).toHaveLength(1);
        expect(state.inserts[0].slice(0, 6)).toEqual(['P1', 'tagihan', 'usage', -120000, 'sc_additional_billing', '7:tagihan']);
        expect(state.updates).toHaveLength(1);
        expect(state.updates[0][0]).toBe('saldo');
        expect(lockConnection.commit).toHaveBeenCalled();
        expect(InventoryService.deductStockFIFO).toHaveBeenCalledWith(103, 1, 'sunday_clinic_additional_billing', 7, 'Kasir');
        expect(shared.activityLogger.logFromRequest).toHaveBeenCalled();
    });

    test('saldo below the total is refused before any stock movement', async () => {
        const { lockConnection, state } = setup({ balances: [{ category: 'tagihan', amount_idr: 100000 }], obat: OBAT });

        const result = await run({ payment_method: 'saldo' });

        expect(result).toEqual({
            status: 409,
            code: 'INSUFFICIENT_SALDO',
            body: { success: false, message: 'Saldo pasien tidak cukup untuk tagihan tambahan ini.' }
        });
        expect(state.updates).toHaveLength(0);
        expect(state.inserts).toHaveLength(0);
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
        expect(lockConnection.rollback).toHaveBeenCalled();
        expect(lockConnection.release).toHaveBeenCalled();
    });

    test('a pending withdrawal hold counts against the usable saldo', async () => {
        const { state } = setup({ balances: [{ category: 'tagihan', amount_idr: 150000 }], hold: 50000 });

        const result = await run({ payment_method: 'saldo' });

        expect(result.code).toBe('INSUFFICIENT_SALDO');
        expect(state.updates).toHaveLength(0);
    });

    test('expected saldo different from the usable saldo returns SALDO_CHANGED', async () => {
        const { state } = setup({ balances: [{ category: 'tagihan', amount_idr: 150000 }], obat: OBAT });

        const result = await run({ payment_method: 'saldo', expected_saldo_idr: 90000 });

        expect(result).toEqual({
            status: 409,
            code: 'SALDO_CHANGED',
            body: { success: false, message: 'Saldo pasien berubah. Muat ulang tagihan.' }
        });
        expect(state.updates).toHaveLength(0);
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
    });

    test('cash path never reads or locks saldo', async () => {
        const { state } = setup({ balances: [{ category: 'tagihan', amount_idr: 150000 }] });

        const result = await run({ payment_method: 'cash' });

        expect(result.status).toBe(200);
        expect(state.ledgerReads).toBe(0);
        expect(state.inserts).toHaveLength(0);
        expect(state.updates[0][0]).toBe('cash');
    });

    test('system actor with requireFullSaldo stores saldo and writes no activity log', async () => {
        const { state } = setup({ balances: [{ category: 'tagihan', amount_idr: 120000 }] });

        const result = await billing.markAdditionalBillingPaid({
            mrId: 'DRD1600', additionalBillingId: 7,
            user: { id: null, name: 'Sistem (VA BNI)', role: 'system' },
            body: { payment_method: 'va_bni', notes: 'VA PO-1' },
            requireFullSaldo: true
        });

        expect(result.status).toBe(200);
        expect(state.updates[0].slice(0, 3)).toEqual(['saldo', 'VA PO-1', 'Sistem (VA BNI)']);
        expect(state.inserts[0][3]).toBe(-120000);
        expect(shared.activityLogger.logFromRequest).not.toHaveBeenCalled();
    });

    test('result codes for an unknown method, an already paid and an unconfirmed bill', async () => {
        setup();
        expect((await run({ payment_method: 'qris' })).code).toBe('INVALID_METHOD');
        setup({ status: 'paid' });
        expect(await run({ payment_method: 'cash' })).toEqual({
            status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan tambahan sudah dibayar.' }
        });
        setup({ status: 'draft' });
        expect((await run({ payment_method: 'cash' })).code).toBe('NOT_CONFIRMED');
    });

    test('the route keeps its HTTP contract and delegates to the core', async () => {
        setup({ status: 'paid' });
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };
        const next = jest.fn();

        await billing.postBillingByMrIdAdditionalByAdditionalBillingIdMarkPaid(
            { params: { mrId: 'DRD1600', additionalBillingId: '7' }, body: { payment_method: 'cash' }, user: { name: 'Kasir' } },
            res, next
        );

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(400);
        expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Tagihan tambahan sudah dibayar.' });
    });

    test('the additional bill list carries portal_shown_at, patient_cash_chosen_at and each bill\'s own va_payment', async () => {
        const shown = new Date('2026-12-10T03:00:00Z');
        const future = new Date(Date.now() + 30 * 60 * 1000);
        mockDb.query.mockImplementation(async sql => {
            const query = sqlOf(sql);
            if (query.startsWith('SELECT id, patient_id FROM sunday_clinic_billings')) return [[{ id: 55, patient_id: 'P1' }]];
            if (query.includes('FROM sunday_clinic_additional_billings')) {
                return [[{ id: 7, portal_shown_at: shown, patient_cash_chosen_at: null }, { id: 8, portal_shown_at: null, patient_cash_chosen_at: null }]];
            }
            if (query.includes('FROM payment_orders')) {
                return [[
                    { order_ref: 'DPK-7', status: 'pending', payment_method: 'qris', amount_idr: 50000, created_at: new Date(), expires_at: future, paid_at: null,
                        qr_string: 'QR7', item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1600', additional_billing_id: 7 }) },
                    { order_ref: 'DPK-main', status: 'pending', payment_method: 'qris', amount_idr: 90000, created_at: new Date(), expires_at: future, paid_at: null,
                        qr_string: 'QRMAIN', item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1600' }) }
                ]];
            }
            return [[]];
        });
        shared.getAdditionalBillingSnapshot.mockImplementation(async (_db, id) => ({ billing: { id, status: 'confirmed' }, items: [] }));
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };

        await billing.getBillingByMrIdAdditional({ params: { mrId: 'DRD1600' }, user: { name: 'Kasir', role: 'admin' } }, res, jest.fn());

        const [seven, eight] = res.json.mock.calls[0][0].data;
        expect(seven.portal_shown_at).toEqual(shown);
        expect(seven.patient_cash_chosen_at).toBeNull();
        expect(seven.va_payment).toEqual(expect.objectContaining({ order_ref: 'DPK-7', method_type: 'qris', qr_string: 'QR7' }));
        expect(eight.portal_shown_at).toBeNull();
        expect(eight.va_payment).toBeNull();
    });

    test('a paid additional bill: the snapshot paid_at drives bill_paid_by_va ("Lunas otomatis, dibayar online")', async () => {
        const orderPaid = new Date('2026-12-10T03:47:00Z');
        mockDb.query.mockImplementation(async sql => {
            const query = sqlOf(sql);
            if (query.startsWith('SELECT id, patient_id FROM sunday_clinic_billings')) return [[{ id: 55, patient_id: 'P1' }]];
            if (query.includes('FROM sunday_clinic_additional_billings')) return [[{ id: 7, portal_shown_at: orderPaid, patient_cash_chosen_at: null }]];
            if (query.includes('FROM payment_orders')) {
                return [[{ order_ref: 'DPK-7', status: 'paid', payment_method: 'qris', amount_idr: 50000, created_at: orderPaid, expires_at: orderPaid,
                    paid_at: orderPaid, qr_string: 'QR7', item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1600', additional_billing_id: 7 }) }]];
            }
            return [[]];
        });
        shared.getAdditionalBillingSnapshot.mockImplementation(async (_db, id) => ({
            billing: { id, status: 'paid', paid_at: new Date('2026-12-10T03:47:01Z') }, items: []
        }));
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };

        await billing.getBillingByMrIdAdditional({ params: { mrId: 'DRD1600' }, user: { name: 'Kasir', role: 'admin' } }, res, jest.fn());

        const [seven] = res.json.mock.calls[0][0].data;
        expect(seven.va_payment).toEqual(expect.objectContaining({ status: 'paid', bill_paid_by_va: true, method_type: 'qris', qr_string: null }));
    });

    test('getAdditionalBillingSnapshot selects paid_at (needed for bill_paid_by_va on additional rows)', () => {
        const audit = require('fs').readFileSync(require('path').join(__dirname, '../../services/SundayClinicBillingAuditService.js'), 'utf8');
        const start = audit.indexOf('async function getAdditionalBillingSnapshot');
        const select = audit.slice(start, audit.indexOf('FROM sunday_clinic_additional_billings', start));
        expect(select).toMatch(/\bpaid_at\b/);
    });

    test('the additional bill list exposes usable saldo and saldo used per bill', async () => {
        mockDb.query.mockImplementation(async sql => {
            const query = sqlOf(sql);
            if (query.startsWith('SELECT id, patient_id FROM sunday_clinic_billings')) return [[{ id: 55, patient_id: 'P1' }]];
            if (query.includes('FROM sunday_clinic_additional_billings')) return [[{ id: 7 }, { id: 8 }]];
            if (query.includes('FROM patient_credit_ledger') && query.includes('source_type')) {
                return [[{ id: 1, source_id: '7:tagihan', category: 'tagihan', amount_idr: -120000 }]];
            }
            if (query.includes('FROM patient_credit_ledger')) return [[{ category: 'tagihan', amount_idr: 200000, created_at: new Date() }]];
            if (query.includes('FROM patient_credit_refund_requests')) return [[{ id: 1, amount_idr: 50000, request_key: 'k' }]];
            return [[]];
        });
        shared.getAdditionalBillingSnapshot.mockImplementation(async (_db, id) => ({ billing: { id, status: 'paid' }, items: [] }));
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };

        await billing.getBillingByMrIdAdditional({ params: { mrId: 'DRD1600' }, user: { name: 'Kasir', role: 'admin' } }, res, jest.fn());

        const payload = res.json.mock.calls[0][0];
        expect(payload.saldo_usable_idr).toBe(150000);
        expect(payload.data.map(bill => [bill.id, bill.saldo_used_idr])).toEqual([[7, 120000], [8, 0]]);
    });
});
