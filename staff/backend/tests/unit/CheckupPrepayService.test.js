'use strict';

jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { createCheckupPrepayService, ORDER_TYPE } = require('../../services/CheckupPrepayService');

const T0 = new Date('2026-11-18T10:00:00+07:00');
const PATIENT = { id: 'P2026001', email: 'uji@example.com', name: 'AKUN UJI DUITKU', phone: '081234567890' };

const PAYMENT_METHODS = {
    qris: { code: 'NQ', type: 'qris', label: 'QRIS' },
    va_bni: { code: 'I1', type: 'va', label: 'VA BNI' }
};

function estimate(overrides = {}) {
    return {
        code: 'obstetri',
        name: 'Kehamilan (Obstetri)',
        label: 'Kehamilan (Obstetri)',
        category: 'obstetri',
        is_active: true,
        ready: true,
        amount_idr: 115000,
        raw_total: 115000,
        issues: [],
        items: [{ tindakan_id: 1, code: 'ADM', name: 'Biaya Admin', unit_price: 15000, quantity: 1, subtotal: 15000 }],
        ...overrides
    };
}

function fakeDb() {
    const state = { orders: [], events: [], log: [], liveBalances: [], billings: [], billingItems: [], additionals: [], additionalItems: [] };
    let nextId = 1;
    const handle = async (sqlText, params = []) => {
            const sql = sqlText.replace(/\s+/g, ' ').trim();
            if (/^SELECT \* FROM payment_orders WHERE patient_id = \? AND status = 'pending' AND expires_at > \?/.test(sql)) {
                return [state.orders.filter(o => o.patient_id === params[0] && o.status === 'pending' && o.expires_at > params[1])];
            }
            if (/^INSERT INTO payment_orders \(order_ref, order_type, product_code, patient_id, amount_idr, payment_method, gateway_mode, status, expires_at, item_snapshot\)/.test(sql)) {
                const [orderRef, orderType, productCode, patientId, amount, method, mode, expiresAt, snapshot] = params;
                state.orders.push({ id: nextId++, order_ref: orderRef, order_type: orderType, product_code: productCode, patient_id: patientId, amount_idr: amount, payment_method: method, gateway_mode: mode, status: 'pending', expires_at: expiresAt, item_snapshot: snapshot, created_at: new Date(T0.getTime() + nextId) });
                return [{}];
            }
            if (/^UPDATE payment_orders SET status = 'failed' WHERE order_ref = \?/.test(sql)) {
                state.orders.filter(o => o.order_ref === params[0]).forEach(o => { o.status = 'failed'; });
                return [{}];
            }
            if (/^UPDATE payment_orders SET gateway_reference = \?/.test(sql)) {
                Object.assign(state.orders.find(o => o.order_ref === params[4]), { gateway_reference: params[0], va_number: params[1], qr_string: params[2], payment_url: params[3] });
                return [{}];
            }
            if (/^SELECT \* FROM payment_orders WHERE order_ref = \? LIMIT 1/.test(sql)) {
                return [state.orders.filter(o => o.order_ref === params[0])];
            }
            if (/^SELECT \* FROM payment_orders WHERE order_ref = \? AND patient_id = \? AND order_type = \? LIMIT 1/.test(sql)) {
                return [state.orders.filter(o => o.order_ref === params[0] && o.patient_id === params[1] && o.order_type === params[2])];
            }
            if (/^SELECT \* FROM payment_orders WHERE patient_id = \? AND order_type = \? ORDER BY created_at DESC LIMIT 5/.test(sql)) {
                return [state.orders.filter(o => o.patient_id === params[0] && o.order_type === params[1])];
            }
            if (/^SELECT id, mr_id, patient_id, total, status, pending_changes, paid_at, portal_shown_at, patient_cash_chosen_at FROM sunday_clinic_billings WHERE mr_id = \? AND patient_id = \? AND status IN \('confirmed', 'paid'\) AND \(status = 'paid' OR \(status IN \('confirmed','cancelled'\) AND portal_shown_at IS NOT NULL\)\)/.test(sql)) {
                // A fixture without portal_shown_at counts as shown; an explicit null hides a confirmed bill.
                return [state.billings.filter(b => b.mr_id === params[0] && b.patient_id === params[1] && ['confirmed', 'paid'].includes(b.status) && (b.status === 'paid' || b.portal_shown_at !== null)).slice(0, 1)];
            }
            if (/^SELECT ab\.id, ab\.parent_billing_id, ab\.mr_id, ab\.patient_id, ab\.reference_number, ab\.total, ab\.status, ab\.paid_at, ab\.payment_method, ab\.portal_shown_at, ab\.patient_cash_chosen_at, b\.status AS parent_status FROM sunday_clinic_additional_billings ab LEFT JOIN sunday_clinic_billings b ON b\.id = ab\.parent_billing_id WHERE ab\.id = \? AND ab\.mr_id = \? AND ab\.patient_id = \? AND ab\.status IN \('confirmed', 'paid', 'cancelled'\) AND \(ab\.status = 'paid' OR \(ab\.status IN \('confirmed','cancelled'\) AND ab\.portal_shown_at IS NOT NULL\)\) LIMIT 1$/.test(sql)) {
                return [state.additionals
                    .filter(a => a.id === params[0] && a.mr_id === params[1] && a.patient_id === params[2] && ['confirmed', 'paid', 'cancelled'].includes(a.status) && (a.status === 'paid' || a.portal_shown_at !== null))
                    .slice(0, 1)
                    .map(a => ({ ...a, parent_status: (state.billings.find(b => b.id === a.parent_billing_id) || {}).status || null }))];
            }
            if (/^SELECT item_name, quantity, price, total FROM sunday_clinic_additional_billing_items WHERE additional_billing_id = \? ORDER BY id$/.test(sql)) {
                return [state.additionalItems.filter(i => i.additional_billing_id === params[0])];
            }
            if (/^SELECT item_name, quantity, total FROM sunday_clinic_billing_items WHERE billing_id = \?/.test(sql)) {
                return [state.billingItems.filter(i => i.billing_id === params[0])];
            }
            if (/^SELECT \* FROM payment_orders WHERE patient_id = \? AND order_type = \? AND product_code = \? ORDER BY created_at DESC LIMIT 50/.test(sql)) {
                return [state.orders.filter(o => o.patient_id === params[0] && o.order_type === params[1] && o.product_code === params[2]).slice().reverse()];
            }
            if (/^SELECT status FROM sunday_clinic_additional_billings WHERE id = \? AND patient_id = \? LIMIT 1$/.test(sql)) {
                return [state.additionals.filter(a => a.id === params[0] && a.patient_id === params[1]).slice(0, 1).map(a => ({ status: a.status }))];
            }
            if (/^SELECT status FROM sunday_clinic_billings WHERE mr_id = \? AND patient_id = \? ORDER BY created_at DESC LIMIT 1$/.test(sql)) {
                return [state.billings.filter(b => b.mr_id === params[0] && b.patient_id === params[1]).slice(0, 1).map(b => ({ status: b.status }))];
            }
            if (/^UPDATE sunday_clinic_billings SET patient_cash_chosen_at = COALESCE\(patient_cash_chosen_at, NOW\(\)\) WHERE id = \? AND patient_id = \? AND status = 'confirmed'$/.test(sql)) {
                state.billings.filter(b => b.id === params[0] && b.patient_id === params[1] && b.status === 'confirmed').forEach(b => { b.patient_cash_chosen_at = b.patient_cash_chosen_at || T0; });
                return [{}];
            }
            if (/^UPDATE sunday_clinic_additional_billings SET patient_cash_chosen_at = COALESCE\(patient_cash_chosen_at, NOW\(\)\) WHERE id = \? AND patient_id = \? AND status = 'confirmed'$/.test(sql)) {
                state.additionals.filter(a => a.id === params[0] && a.patient_id === params[1] && a.status === 'confirmed').forEach(a => { a.patient_cash_chosen_at = a.patient_cash_chosen_at || T0; });
                return [{}];
            }
            if (/^UPDATE sunday_clinic_billings SET patient_cash_chosen_at = NULL WHERE id = \? AND patient_id = \? AND patient_cash_chosen_at IS NOT NULL$/.test(sql)) {
                state.billings.filter(b => b.id === params[0] && b.patient_id === params[1] && b.patient_cash_chosen_at).forEach(b => { b.patient_cash_chosen_at = null; });
                return [{}];
            }
            if (/^UPDATE sunday_clinic_additional_billings SET patient_cash_chosen_at = NULL WHERE id = \? AND patient_id = \? AND patient_cash_chosen_at IS NOT NULL$/.test(sql)) {
                state.additionals.filter(a => a.id === params[0] && a.patient_id === params[1] && a.patient_cash_chosen_at).forEach(a => { a.patient_cash_chosen_at = null; });
                return [{}];
            }
            if (/^SELECT id FROM patients WHERE id = \? FOR UPDATE$/.test(sql)) {
                return [state.missingPatient ? [] : [{ id: params[0] }]];
            }
            if (/^INSERT INTO premium_payment_events/.test(sql)) {
                state.events.push({ order_ref: params[0], event_type: params[2], detail: params[3] ? JSON.parse(params[3]) : null });
                return [{}];
            }
            throw new Error(`unexpected SQL: ${sql}`);
    };
    // A pooled connection shares the same rows; transaction steps and its queries are logged in order.
    const connection = {
        query: jest.fn(async (sqlText, params) => {
            const sql = sqlText.replace(/\s+/g, ' ').trim();
            state.log.push(/^SELECT \* FROM payment_orders WHERE patient_id = \?/.test(sql) ? 'select_open_orders'
                : /^SELECT id FROM patients WHERE id = \? FOR UPDATE$/.test(sql) ? `lock_patient:${params[0]}`
                    : /^INSERT INTO payment_orders/.test(sql) ? 'insert_order' : `query:${sql.slice(0, 40)}`);
            return handle(sqlText, params);
        }),
        beginTransaction: jest.fn(async () => { state.log.push('begin'); }),
        commit: jest.fn(async () => { state.log.push('commit'); }),
        rollback: jest.fn(async () => { state.log.push('rollback'); }),
        release: jest.fn(() => { state.log.push('release'); })
    };
    const db = {
        query: jest.fn(handle),
        getConnection: jest.fn(async () => connection)
    };
    return { db, state, connection };
}

const TOPUP_METHODS = {
    ...PAYMENT_METHODS,
    va_bri: { code: 'BR', type: 'va', label: 'VA BRI' },
    va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' }
};

function setup({ configured = true, production = false, live = false, topupLive = false, reviewer = true, category = estimate(), methods = PAYMENT_METHODS, ledger: ledgerOverrides = {}, envExtra = {}, accountingGuard = jest.fn(async () => '2026-11-18'), autoPay = null, broadcast = jest.fn() } = {}) {
    const fake = fakeDb();
    const duitku = {
        PAYMENT_METHODS: methods,
        getPaymentFees: jest.fn(async () => ({ I1: 3000, BR: 3000, M2: 4000 })),
        isConfigured: jest.fn(() => configured),
        isProduction: jest.fn(() => production),
        createTransaction: jest.fn(async ({ methodCode }) => ({
            reference: 'DS-PRE-1',
            vaNumber: methodCode === 'NQ' ? null : '8888000011112222',
            qrString: methodCode === 'NQ' ? '000201...' : null,
            paymentUrl: 'https://pay.example/x'
        }))
    };
    const estimates = {
        pricePackageByCode: jest.fn(async code => (category && category.code === code ? category : null)),
        priceAll: jest.fn(async () => ({ packages: [category, estimate({ code: 'gyn_repro', name: 'Program Hamil (Reproduksi)', label: 'Program Hamil (Reproduksi)', ready: false, amount_idr: null, items: [] })] }))
    };
    const reviewAccounts = { isActiveReviewPatient: jest.fn(async () => reviewer) };
    const ledger = {
        getBalances: jest.fn(async () => [{ category: 'obstetri', gateway_mode: 'sandbox', balance_idr: 115000 }]),
        getPendingRefundHold: jest.fn(async () => 0),
        getUsageForAdditionalBillings: jest.fn(async () => new Map()),
        getLiveBalances: jest.fn(async () => fake.state.liveBalances),
        hasSaldoHistory: jest.fn(async () => false),
        lockLiveBalances: jest.fn(async (connection, patientId) => {
            if (connection !== fake.connection) throw new Error('lock must run on the transaction connection');
            fake.state.log.push(`lock:${patientId}`);
            return fake.state.liveBalances;
        }),
        ...ledgerOverrides
    };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    let counter = 0;
    const service = createCheckupPrepayService({
        db: fake.db,
        duitku,
        estimates,
        reviewAccounts,
        ledger,
        logger,
        assertAccountingDateOpen: accountingGuard,
        ...(autoPay ? { clinicBillAutoPay: () => autoPay } : {}),
        broadcast,
        env: { CHECKUP_PREPAY_LIVE: live ? 'true' : 'false', CHECKUP_TOPUP_LIVE: topupLive ? 'true' : 'false', PATIENT_PORTAL_ORIGIN: 'https://sisiwanita.id/', ...envExtra },
        clock: () => T0,
        uuid: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
    });
    return { service, fake, duitku, estimates, reviewAccounts, ledger, accountingGuard, broadcast };
}

describe('getAvailability', () => {
    test.each([
        ['gateway not configured', { configured: false }, { available: false, mode: null, reason: 'gateway_not_configured' }],
        ['sandbox, active review account', { reviewer: true }, { available: true, mode: 'sandbox', reason: null }],
        ['sandbox, any other patient', { reviewer: false }, { available: false, mode: 'sandbox', reason: 'review_only' }],
        ['production before CHECKUP_PREPAY_LIVE', { production: true, live: false }, { available: false, mode: 'live', reason: 'not_open_yet' }],
        ['production with CHECKUP_PREPAY_LIVE', { production: true, live: true }, { available: true, mode: 'live', reason: null }]
    ])('%s', async (_name, options, expected) => {
        const { service } = setup(options);
        await expect(service.getAvailability('P2026001')).resolves.toEqual(expected);
    });

    test('production never asks the review-account table', async () => {
        const { service, reviewAccounts } = setup({ production: true, live: true });
        await service.getAvailability('P2026001');
        expect(reviewAccounts.isActiveReviewPatient).not.toHaveBeenCalled();
    });

    test('a missing review-account dependency keeps sandbox checkout closed', async () => {
        const fake = fakeDb();
        const service = createCheckupPrepayService({
            db: fake.db,
            duitku: { PAYMENT_METHODS, isConfigured: () => true, isProduction: () => false },
            estimates: {},
            ledger: {},
            logger: { error: jest.fn() }
        });
        await expect(service.getAvailability('P1')).resolves.toMatchObject({ available: false, reason: 'review_only' });
    });
});

describe('createOrder', () => {
    test('prices the order on the server and stores a sandbox checkup_prepay order', async () => {
        const { service, fake, duitku } = setup();
        const order = await service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });

        const ref = 'DPK-00000000-0000-4000-8000-000000000001';
        expect(ref.length).toBeLessThanOrEqual(50);
        expect(duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            orderRef: ref,
            amount: 115000,
            methodCode: 'NQ',
            expiryMinutes: 60,
            productDetails: 'Estimasi kunjungan Klinik Privat - Kehamilan (Obstetri)',
            returnUrl: `https://sisiwanita.id/bayar-estimasi.html?order=${encodeURIComponent(ref)}`
        }));
        expect(fake.state.orders[0]).toMatchObject({ order_type: ORDER_TYPE, product_code: 'obstetri', amount_idr: 115000, gateway_mode: 'sandbox', status: 'pending' });
        expect(JSON.parse(fake.state.orders[0].item_snapshot)).toEqual({
            package_code: 'obstetri',
            package_name: 'Kehamilan (Obstetri)',
            category: 'obstetri',
            items: [expect.objectContaining({ name: 'Biaya Admin' })],
            amount_idr: 115000,
            priced_at: T0.toISOString()
        });
        expect(order).toMatchObject({ order_ref: ref, category: 'obstetri', category_label: 'Kehamilan (Obstetri)', amount_idr: 115000, method_type: 'qris', gateway_mode: 'sandbox', qr_string: '000201...' });
        expect(order).not.toHaveProperty('patient_id');
        expect(order).not.toHaveProperty('item_snapshot');
        expect(fake.state.events.map(e => e.event_type)).toEqual(['order_created']);
    });

    test.each([
        ['a patient who is not a review account in sandbox', { reviewer: false }, 'PREPAY_NOT_AVAILABLE', 403],
        ['production before the live flag', { production: true, live: false }, 'PREPAY_NOT_AVAILABLE', 403],
        ['an unconfigured gateway', { configured: false }, 'GATEWAY_NOT_CONFIGURED', 503],
        ['a package that turned not ready', { category: estimate({ ready: false, amount_idr: null }) }, 'PACKAGE_UNAVAILABLE', 404],
        ['a package that is inactive', { category: estimate({ is_active: false }) }, 'PACKAGE_UNAVAILABLE', 404]
    ])('refuses %s without writing an order or calling Duitku', async (_name, options, code, status) => {
        const { service, fake, duitku } = setup(options);
        await expect(service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' })).rejects.toMatchObject({ code, status });
        expect(fake.state.orders).toHaveLength(0);
        expect(duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('a missing package is unavailable (404), not an invalid category', async () => {
        const { service, fake, duitku } = setup();
        await expect(service.createOrder({ patient: PATIENT, category: 'pkg_99', paymentMethod: 'qris' }))
            .rejects.toMatchObject({ code: 'PACKAGE_UNAVAILABLE', status: 404, message: 'Paket tidak tersedia' });
        expect(fake.state.orders).toHaveLength(0);
        expect(duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('an editable package orders at the fresh server price, labelled by its own name and category', async () => {
        const { service, fake, duitku, estimates } = setup({
            category: estimate({ code: 'pkg_7', name: 'Paket Trimester 1', label: 'Paket Trimester 1', category: 'gyn_repro', amount_idr: 410000, raw_total: 408500 })
        });
        const order = await service.createOrder({ patient: PATIENT, category: 'pkg_7', paymentMethod: 'qris', amount_idr: 1 });

        expect(estimates.pricePackageByCode).toHaveBeenCalledWith('pkg_7');
        expect(duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            amount: 410000,
            productDetails: 'Estimasi kunjungan Klinik Privat - Paket Trimester 1'
        }));
        expect(fake.state.orders[0]).toMatchObject({ product_code: 'pkg_7', amount_idr: 410000 });
        expect(JSON.parse(fake.state.orders[0].item_snapshot)).toMatchObject({ package_code: 'pkg_7', package_name: 'Paket Trimester 1', category: 'gyn_repro', amount_idr: 410000 });
        expect(fake.state.events[0].detail).toMatchObject({ category: 'gyn_repro', product: 'pkg_7', amount: 410000 });
        expect(order).toMatchObject({ product: 'pkg_7', category: 'gyn_repro', category_label: 'Paket Trimester 1', saldo_label: 'Program Hamil (Reproduksi)', amount_idr: 410000 });
    });

    test('an old order without a package name keeps its legacy label; bad snapshot JSON does not break it', () => {
        const { toPublicOrder } = require('../../services/CheckupPrepayService');
        const base = { order_ref: 'DPK-1', product_code: 'obstetri_usg4d', amount_idr: 365000, payment_method: 'qris', status: 'paid' };
        expect(toPublicOrder({ ...base, item_snapshot: '{"raw_total":1}' }, PAYMENT_METHODS))
            .toMatchObject({ category: 'obstetri', category_label: 'Kehamilan + USG 4D', saldo_label: 'Kehamilan (Obstetri)' });
        expect(toPublicOrder({ ...base, item_snapshot: '{not json' }, PAYMENT_METHODS))
            .toMatchObject({ category: 'obstetri', category_label: 'Kehamilan + USG 4D' });
    });

    test.each([
        ['a malformed code', { category: '../x', paymentMethod: 'qris' }, 'INVALID_CATEGORY'],
        ['an uppercase code', { category: 'A', paymentMethod: 'qris' }, 'INVALID_CATEGORY'],
        ['an unknown method', { category: 'obstetri', paymentMethod: 'gopay' }, 'INVALID_METHOD']
    ])('rejects %s', async (_name, input, code) => {
        const { service } = setup();
        await expect(service.createOrder({ patient: PATIENT, ...input })).rejects.toMatchObject({ code, status: 400 });
    });

    test('the USG 4D product is its own order but is labelled as Kehamilan saldo', async () => {
        const { service, fake, duitku } = setup({ category: estimate({ code: 'obstetri_usg4d', name: 'Kehamilan + USG 4D', label: 'Kehamilan + USG 4D', amount_idr: 365000, raw_total: 365000 }) });
        const order = await service.createOrder({ patient: PATIENT, category: 'obstetri_usg4d', paymentMethod: 'va_bni' });

        expect(fake.state.orders[0]).toMatchObject({ product_code: 'obstetri_usg4d', amount_idr: 365000 });
        expect(duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ amount: 365000, productDetails: 'Estimasi kunjungan Klinik Privat - Kehamilan + USG 4D' }));
        expect(order).toMatchObject({ product: 'obstetri_usg4d', category: 'obstetri', category_label: 'Kehamilan + USG 4D', saldo_label: 'Kehamilan (Obstetri)' });
    });

    test('a second tap returns the open order; a changed price creates a new one', async () => {
        const ctx = setup();
        const first = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        const second = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        expect(second.order_ref).toBe(first.order_ref);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);

        ctx.estimates.pricePackageByCode.mockResolvedValueOnce(estimate({ amount_idr: 125000 }));
        const third = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        expect(third.order_ref).not.toBe(first.order_ref);
        expect(third.amount_idr).toBe(125000);
    });

    test('shares the five-unpaid-invoices cap with every Duitku order', async () => {
        const ctx = setup();
        for (let i = 0; i < 5; i += 1) {
            ctx.fake.state.orders.push({ id: 100 + i, order_ref: `PRM-${i}`, order_type: 'premium', patient_id: PATIENT.id, status: 'pending', expires_at: new Date(T0.getTime() + 3600000) });
        }
        await expect(ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' }))
            .rejects.toMatchObject({ code: 'TOO_MANY_PENDING', status: 429 });
    });

    test('marks the order failed and hides gateway details when Duitku refuses', async () => {
        const ctx = setup();
        ctx.duitku.createTransaction.mockRejectedValue(new Error('Wrong signature from upstream'));
        const attempt = ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_bni' });
        await expect(attempt).rejects.toMatchObject({ code: 'GATEWAY_ERROR', status: 502 });
        await expect(attempt).rejects.not.toThrow(/signature/i);
        expect(ctx.fake.state.orders[0].status).toBe('failed');
    });
});

describe('reading orders and status', () => {
    test('a patient reads only their own prepay orders', async () => {
        const ctx = setup();
        const order = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        await expect(ctx.service.getOrderForPatient(PATIENT.id, order.order_ref)).resolves.toMatchObject({ order_ref: order.order_ref });
        await expect(ctx.service.getOrderForPatient('P9999', order.order_ref)).resolves.toBeNull();
    });

    test('status hides packages that are not ready (spec section 2)', async () => {
        const ctx = setup();
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.estimates.map(item => item.code)).toEqual(['obstetri']);
        expect(status.estimates.every(item => item.ready)).toBe(true);
    });

    test('status combines availability, public estimates, saldo and recent orders', async () => {
        const ctx = setup();
        await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.availability).toEqual({ available: true, mode: 'sandbox', reason: null });
        expect(status.estimates[0]).toMatchObject({ code: 'obstetri', name: 'Kehamilan (Obstetri)', label: 'Kehamilan (Obstetri)', ready: true, amount_idr: 115000, items: [{ name: 'Biaya Admin', quantity: 1, subtotal_idr: 15000 }] });
        expect(status.balances).toEqual([{ category: 'obstetri', gateway_mode: 'sandbox', balance_idr: 115000, category_label: 'Kehamilan (Obstetri)' }]);
        expect(status.orders).toHaveLength(1);
        expect(status.payment_methods).toEqual([{ key: 'qris', label: 'QRIS', type: 'qris' }, { key: 'va_bni', label: 'VA BNI', type: 'va' }]);
        expect(JSON.stringify(status)).not.toMatch(/tindakan_id|NQ"|I1"/);
    });
});

describe('disabled payment methods (DUITKU_DISABLED_METHODS)', () => {
    function withEnabled(ctx, keys) {
        ctx.duitku.enabledPaymentMethods = jest.fn(() => Object.fromEntries(keys.map(key => [key, PAYMENT_METHODS[key]])));
        return ctx;
    }

    test('status lists only enabled methods', async () => {
        const ctx = withEnabled(setup(), ['va_bni']);
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.payment_methods).toEqual([{ key: 'va_bni', label: 'VA BNI', type: 'va' }]);
    });

    test('checkout with a disabled method is refused before any order is made', async () => {
        const ctx = withEnabled(setup(), ['va_bni']);
        await expect(ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' }))
            .rejects.toMatchObject({ code: 'INVALID_METHOD', status: 400 });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('an existing order paid with a now-disabled method keeps its label', async () => {
        const ctx = setup();
        await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'qris' });
        withEnabled(ctx, ['va_bni']);
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.orders[0]).toMatchObject({ payment_method: 'qris', method_label: 'QRIS', method_type: 'qris' });
    });

    test('an ATM Bersama order tells the portal to show interbank steps; other VA orders do not', async () => {
        const ATM_BERSAMA = { code: 'A1', type: 'va', label: 'ATM Bersama (bank lain)', interbank: { code: '016', bank: 'Maybank' } };
        const ctx = setup({ methods: { ...PAYMENT_METHODS, va_atm_bersama: ATM_BERSAMA } });
        const order = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_atm_bersama' });
        expect(order).toMatchObject({ payment_method: 'va_atm_bersama', method_type: 'va', method_interbank: { code: '016', bank: 'Maybank' } });
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ methodCode: 'A1' }));
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.orders[0].method_interbank).toEqual({ code: '016', bank: 'Maybank' });
        const bni = await setup().service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_bni' });
        expect(bni.method_interbank).toBeNull();
    });
});

describe('OVO (spec 2026-12-21)', () => {
    const METHODS = { ...PAYMENT_METHODS, ovo: { code: 'OV', type: 'ewallet', label: 'OVO' } };

    function ovoSetup(options = {}) {
        const ctx = setup({ methods: METHODS, ...options });
        ctx.duitku.enabledPaymentMethods = jest.fn(id => (id === PATIENT.id ? METHODS : PAYMENT_METHODS));
        return ctx;
    }

    test('a package order lives 60 minutes and carries the payment page', async () => {
        const ctx = ovoSetup();
        const order = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'ovo' });
        expect(order).toMatchObject({ method_type: 'ewallet', method_label: 'OVO', payment_url: 'https://pay.example/x' });
        expect(new Date(order.expires_at).getTime() - T0.getTime()).toBe(60 * 60 * 1000);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ methodCode: 'OV', expiryMinutes: 60 }));
        const bni = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_bni' });
        expect(bni.payment_url).toBeNull();
    });

    test('a bill can be paid with OVO for 60 minutes', async () => {
        const ctx = ovoSetup({ production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } });
        ctx.fake.state.billings.push({ id: 9, mr_id: 'DRD0009', patient_id: PATIENT.id, total: 155000, status: 'confirmed', pending_changes: null });
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0009', paymentMethod: 'ovo' });
        expect(order).toMatchObject({ kind: 'clinic_bill', method_type: 'ewallet', amount_idr: 155000 });
        expect(new Date(order.expires_at).getTime() - T0.getTime()).toBe(60 * 60 * 1000);
    });

    test('a patient outside the pilot neither sees nor uses it', async () => {
        const ctx = ovoSetup();
        const keys = list => list.map(method => method.key);
        expect(keys((await ctx.service.getStatus(PATIENT.id)).payment_methods)).toContain('ovo');
        expect(keys((await ctx.service.getStatus('P9')).payment_methods)).not.toContain('ovo');
        expect(keys(ctx.service.billPaymentMethodList(PATIENT.id))).toContain('ovo');
        expect(keys(ctx.service.billPaymentMethodList('P9'))).not.toContain('ovo');
        await expect(ctx.service.createOrder({ patient: { ...PATIENT, id: 'P9' }, category: 'obstetri', paymentMethod: 'ovo' }))
            .rejects.toMatchObject({ code: 'INVALID_METHOD' });
    });

    test('Isi saldo never offers or accepts OVO', async () => {
        const ctx = ovoSetup({ production: true, live: true, topupLive: true });
        ctx.duitku.enabledPaymentMethods = jest.fn(() => METHODS);
        ctx.duitku.getPaymentFees = jest.fn(async () => ({ I1: 3000, OV: 900 }));
        expect((await ctx.service.getTopupFees()).map(method => method.key)).toEqual(['va_bni']);
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 50000, paymentMethod: 'ovo' }))
            .rejects.toMatchObject({ code: 'INVALID_METHOD' });
    });
});

describe('getStatus: available saldo and the Saldo Deposit menu (Tahap 3)', () => {
    test('a pending withdrawal request is not available: live 255000 - hold 200000', async () => {
        const ctx = setup({
            production: true,
            live: true,
            ledger: {
                getBalances: jest.fn(async () => [
                    { category: 'obstetri', gateway_mode: 'live', balance_idr: 255000 },
                    { category: 'obstetri', gateway_mode: 'sandbox', balance_idr: 115000 }
                ]),
                getPendingRefundHold: jest.fn(async () => 200000)
            }
        });
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.available_idr).toBe(55000);
        expect(ctx.ledger.getPendingRefundHold).toHaveBeenCalledWith(ctx.fake.db, PATIENT.id);
        expect(status.saldo_menu_visible).toBe(true);
    });

    test('a hold larger than the live saldo never goes below zero; sandbox saldo is never available', async () => {
        const ctx = setup({
            ledger: {
                getBalances: jest.fn(async () => [{ category: 'obstetri', gateway_mode: 'live', balance_idr: 10000 }]),
                getPendingRefundHold: jest.fn(async () => 20000)
            }
        });
        expect((await ctx.service.getStatus(PATIENT.id)).available_idr).toBe(0);
        const sandboxOnly = setup();
        expect((await sandboxOnly.service.getStatus(PATIENT.id)).available_idr).toBe(0);
    });

    test('a Google patient with no history in production mode does not see the menu', async () => {
        const ctx = setup({ production: true, live: false, reviewer: false, ledger: { getBalances: jest.fn(async () => []) } });
        const status = await ctx.service.getStatus('P0000777');
        expect(status.availability.available).toBe(false);
        expect(status.saldo_menu_visible).toBe(false);
        expect(ctx.ledger.hasSaldoHistory).toHaveBeenCalledWith(ctx.fake.db, 'P0000777');
    });

    test('a review account in sandbox sees the menu', async () => {
        const ctx = setup({ reviewer: true, ledger: { getBalances: jest.fn(async () => []) } });
        const status = await ctx.service.getStatus(PATIENT.id);
        expect(status.availability).toMatchObject({ available: true, mode: 'sandbox' });
        expect(status.saldo_menu_visible).toBe(true);
    });

    test('a patient whose only history is an old refund request sees the menu', async () => {
        const ctx = setup({
            production: true,
            live: false,
            ledger: { getBalances: jest.fn(async () => []), hasSaldoHistory: jest.fn(async () => true) }
        });
        const status = await ctx.service.getStatus('P0000778');
        expect(status.availability.available).toBe(false);
        expect(status.saldo_menu_visible).toBe(true);
    });
});

describe('saldo top-up (isi saldo)', () => {
    const topupSetup = (options = {}) => setup({ methods: TOPUP_METHODS, ...options });
    const pendingOrders = ctx => ctx.fake.state.orders.filter(order => order.status === 'pending');

    test('top-up of 100000 by va_mandiri charges 104000 and snapshots credit 100000 and fee 4000', async () => {
        const ctx = topupSetup();
        const order = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' });

        const ref = 'DPK-00000000-0000-4000-8000-000000000001';
        expect(ctx.duitku.getPaymentFees).toHaveBeenCalledWith(100000);
        const insert = ctx.fake.connection.query.mock.calls.find(([sql]) => /INSERT INTO payment_orders/.test(sql));
        expect(insert).toBeDefined();
        const params = insert[1];
        expect(params.slice(0, 7)).toEqual([ref, ORDER_TYPE, 'isi_saldo', PATIENT.id, 104000, 'va_mandiri', 'sandbox']);
        expect(JSON.parse(params[8])).toEqual({
            kind: 'topup', category: 'isi_saldo', credit_idr: 100000, fee_charged_idr: 4000, method: 'va_mandiri', priced_at: T0.toISOString()
        });
        expect(ctx.fake.state.log).toEqual(['begin', `lock:${PATIENT.id}`, `lock_patient:${PATIENT.id}`, 'select_open_orders', 'insert_order', 'commit', 'release']);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            returnUrl: `https://sisiwanita.id/bayar-estimasi.html?isi=1&order=${ref}`
        }));
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            orderRef: ref,
            amount: 104000,
            methodCode: 'M2',
            productDetails: 'Isi saldo Klinik Privat',
            returnUrl: `https://sisiwanita.id/bayar-estimasi.html?isi=1&order=${encodeURIComponent(ref)}`
        }));
        expect(order).toMatchObject({
            order_ref: ref, kind: 'topup', product: 'isi_saldo', category: 'isi_saldo', category_label: 'Isi saldo', saldo_label: 'Isi saldo',
            amount_idr: 104000, credit_idr: 100000, fee_charged_idr: 4000, method_label: 'VA Mandiri', gateway_mode: 'sandbox', va_number: '8888000011112222'
        });
        expect(ctx.fake.state.events.map(e => e.event_type)).toEqual(['order_created']);
        expect(ctx.fake.state.events[0].detail).toMatchObject({ product: 'isi_saldo', amount: 104000, credit_idr: 100000, fee_idr: 4000 });
    });

    test.each([
        [49999, 'INVALID_AMOUNT', 400],
        [50000.5, 'INVALID_AMOUNT', 400],
        [50500, 'INVALID_AMOUNT', 400],
        ['100000', 'INVALID_AMOUNT', 400],
        ['100.000', 'INVALID_AMOUNT', 400],
        ['1e5', 'INVALID_AMOUNT', 400],
        [NaN, 'INVALID_AMOUNT', 400],
        [null, 'INVALID_AMOUNT', 400],
        [1e7, 'SALDO_CAP', 409]
    ])('amount %p is refused with %s and no order', async (amountIdr, code, status) => {
        const ctx = topupSetup();
        const attempt = ctx.service.createTopupOrder({ patient: PATIENT, amountIdr, paymentMethod: 'va_bni' });
        await expect(attempt).rejects.toMatchObject({ code, status });
        if (code === 'INVALID_AMOUNT') await expect(attempt).rejects.toThrow('Nominal isi saldo minimal Rp50.000, kelipatan Rp1.000.');
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('an unknown or disabled method is refused (400)', async () => {
        const ctx = topupSetup();
        ctx.duitku.enabledPaymentMethods = jest.fn(() => ({ va_bni: TOPUP_METHODS.va_bni }));
        for (const paymentMethod of ['gopay', 'va_mandiri']) {
            await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod }))
                .rejects.toMatchObject({ code: 'INVALID_METHOD', status: 400 });
        }
        expect(ctx.fake.state.orders).toHaveLength(0);
    });

    test('production without CHECKUP_TOPUP_LIVE refuses top-up (403) while packages stay available', async () => {
        const ctx = topupSetup({ production: true, live: true, topupLive: false });
        await expect(ctx.service.getTopupAvailability(PATIENT.id)).resolves.toEqual({ available: false, mode: 'live', reason: 'topup_not_open_yet' });
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'TOPUP_NOT_AVAILABLE', status: 403, message: 'Isi saldo belum tersedia.' });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.getPaymentFees).not.toHaveBeenCalled();

        const pkg = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_bni' });
        expect(pkg).toMatchObject({ kind: 'package', gateway_mode: 'live', amount_idr: 115000 });

        const open = topupSetup({ production: true, live: true, topupLive: true });
        await expect(open.service.getTopupAvailability(PATIENT.id)).resolves.toEqual({ available: true, mode: 'live', reason: null });
        await expect(open.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ kind: 'topup', gateway_mode: 'live', amount_idr: 103000, credit_idr: 100000 });
    });

    test.each([
        ['packages closed in production', { production: true, live: false, topupLive: true }, { available: false, mode: 'live', reason: 'not_open_yet' }],
        ['sandbox non-reviewer', { reviewer: false }, { available: false, mode: 'sandbox', reason: 'review_only' }],
        ['sandbox reviewer (no top-up flag needed)', { reviewer: true }, { available: true, mode: 'sandbox', reason: null }],
        ['gateway not configured', { configured: false }, { available: false, mode: null, reason: 'gateway_not_configured' }]
    ])('top-up availability: %s', async (_name, options, expected) => {
        const ctx = topupSetup(options);
        await expect(ctx.service.getTopupAvailability(PATIENT.id)).resolves.toEqual(expected);
    });

    test('cap counts live saldo and open top-ups; the lock runs before the sum', async () => {
        const ctx = topupSetup({ production: true, live: true, topupLive: true });
        ctx.fake.state.liveBalances = [
            { category: 'obstetri', balance_idr: 4000000 },
            { category: 'isi_saldo', balance_idr: 900000 }
        ];

        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 101000, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'SALDO_CAP', status: 409, message: 'Saldo maksimal Rp5.000.000. Anda masih dapat mengisi Rp100.000.' });
        expect(ctx.fake.state.log).toEqual(['begin', `lock:${PATIENT.id}`, `lock_patient:${PATIENT.id}`, 'select_open_orders', 'rollback', 'release']);
        expect(ctx.fake.state.orders).toHaveLength(0);

        ctx.fake.state.log.length = 0;
        const ok = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' });
        expect(ok).toMatchObject({ credit_idr: 100000, amount_idr: 103000 });
        expect(ctx.fake.state.log.indexOf(`lock:${PATIENT.id}`)).toBeLessThan(ctx.fake.state.log.indexOf(`lock_patient:${PATIENT.id}`));
        expect(ctx.fake.state.log.indexOf(`lock_patient:${PATIENT.id}`)).toBeLessThan(ctx.fake.state.log.indexOf('select_open_orders'));

        // The open (unpaid) top-up of 100.000 now fills the room, so the next top-up is refused.
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 50000, paymentMethod: 'va_bri' }))
            .rejects.toMatchObject({ code: 'SALDO_CAP', message: 'Saldo maksimal Rp5.000.000. Anda masih dapat mengisi Rp0.' });
        expect(pendingOrders(ctx)).toHaveLength(1);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);
    });

    test('a first-ever top-up (no live ledger rows) still takes the patient row lock on the transaction connection before the sums', async () => {
        const ctx = topupSetup({ production: true, live: true, topupLive: true });
        ctx.fake.state.liveBalances = [];
        await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 5000000, paymentMethod: 'va_bni' });
        const lockCall = ctx.fake.connection.query.mock.calls.find(([sql]) => /FROM patients WHERE id = \? FOR UPDATE/.test(sql));
        expect(lockCall[1]).toEqual([PATIENT.id]);
        expect(ctx.fake.db.query.mock.calls.some(([sql]) => /FROM patients/.test(sql))).toBe(false);
        expect(ctx.fake.state.log.slice(0, 4)).toEqual(['begin', `lock:${PATIENT.id}`, `lock_patient:${PATIENT.id}`, 'select_open_orders']);

        // The same patient right after: the committed open top-up of 5.000.000 fills the room.
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 50000, paymentMethod: 'va_bri' }))
            .rejects.toMatchObject({ code: 'SALDO_CAP', message: 'Saldo maksimal Rp5.000.000. Anda masih dapat mengisi Rp0.' });
    });

    test('a missing patient row refuses the top-up and rolls back', async () => {
        const ctx = topupSetup();
        ctx.fake.state.missingPatient = true;
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.fake.state.log.slice(-2)).toEqual(['rollback', 'release']);
    });

    test('open top-ups of another gateway mode do not count, in checkout and in status room', async () => {
        const topupRow = (id, mode, credit) => ({
            id, order_ref: `DPK-${mode}-${id}`, order_type: ORDER_TYPE, product_code: 'isi_saldo', patient_id: PATIENT.id,
            amount_idr: credit + 3000, payment_method: 'va_bni', gateway_mode: mode, status: 'pending',
            expires_at: new Date(T0.getTime() + 3600000), created_at: T0,
            item_snapshot: JSON.stringify({ kind: 'topup', category: 'isi_saldo', credit_idr: credit, fee_charged_idr: 3000 })
        });
        const ctx = topupSetup({
            production: true, live: true, topupLive: true,
            ledger: { getBalances: jest.fn(async () => [{ category: 'obstetri', gateway_mode: 'live', balance_idr: 4800000 }]) }
        });
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 4800000 }];
        ctx.fake.state.orders.push(topupRow(90, 'sandbox', 2000000), topupRow(91, 'live', 100000));
        expect((await ctx.service.getStatus(PATIENT.id)).topup.room_idr).toBe(100000);
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' }))
            .resolves.toMatchObject({ credit_idr: 100000, gateway_mode: 'live' });
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 50000, paymentMethod: 'va_bri' }))
            .rejects.toMatchObject({ code: 'SALDO_CAP', message: 'Saldo maksimal Rp5.000.000. Anda masih dapat mengisi Rp0.' });

        // Sandbox checkout ignores the live open top-up.
        const sandbox = topupSetup();
        sandbox.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 4800000 }];
        sandbox.fake.state.orders.push(topupRow(92, 'live', 200000));
        await expect(sandbox.service.createTopupOrder({ patient: PATIENT, amountIdr: 200000, paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ credit_idr: 200000, gateway_mode: 'sandbox' });
    });

    test('an expired or failed top-up does not count against the cap; neither does an open package order', async () => {
        const ctx = topupSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 4900000 }];
        ctx.fake.state.orders.push(
            { id: 90, order_ref: 'DPK-old', order_type: ORDER_TYPE, product_code: 'isi_saldo', patient_id: PATIENT.id, amount_idr: 103000, payment_method: 'va_bni', gateway_mode: 'sandbox', status: 'pending', expires_at: new Date(T0.getTime() - 1000), item_snapshot: JSON.stringify({ kind: 'topup', category: 'isi_saldo', credit_idr: 100000, fee_charged_idr: 3000 }) },
            { id: 91, order_ref: 'DPK-pkg', order_type: ORDER_TYPE, product_code: 'obstetri', patient_id: PATIENT.id, amount_idr: 115000, payment_method: 'va_bni', gateway_mode: 'sandbox', status: 'pending', expires_at: new Date(T0.getTime() + 3600000), item_snapshot: '{}' }
        );
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ credit_idr: 100000 });
    });

    test.each([
        ['the lookup fails', async () => { throw new Error('Duitku down'); }],
        ['the method is missing from the answer', async () => ({ I1: 3000, BR: 3000 })],
        ['the fee is zero', async () => ({ I1: 3000, BR: 3000, M2: 0 })],
        ['the fee is not an integer', async () => ({ M2: 4000.5 })]
    ])('fee unavailable when %s: checkout refused with FEE_UNAVAILABLE and no order', async (_name, impl) => {
        const ctx = topupSetup();
        ctx.duitku.getPaymentFees.mockImplementation(impl);
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' }))
            .rejects.toMatchObject({ code: 'FEE_UNAVAILABLE', status: 503, message: 'Biaya pembayaran belum dapat dihitung. Silakan coba lagi.' });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('a second tap reuses the open top-up order; another amount or method makes a new one', async () => {
        const ctx = topupSetup();
        const first = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' });
        const second = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' });
        expect(second.order_ref).toBe(first.order_ref);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);
        expect(ctx.fake.connection.release).toHaveBeenCalledTimes(2);

        const third = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' });
        expect(third.order_ref).not.toBe(first.order_ref);

        // A changed fee means a different amount to pay: new order.
        ctx.duitku.getPaymentFees.mockResolvedValueOnce({ M2: 4500 });
        const fourth = await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_mandiri' });
        expect(fourth.order_ref).not.toBe(first.order_ref);
        expect(fourth.amount_idr).toBe(104500);
    });

    test('shares the five-unpaid-invoices cap (429)', async () => {
        const ctx = topupSetup();
        for (let i = 0; i < 5; i += 1) {
            ctx.fake.state.orders.push({ id: 100 + i, order_ref: `PRM-${i}`, order_type: 'premium', patient_id: PATIENT.id, status: 'pending', expires_at: new Date(T0.getTime() + 3600000) });
        }
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'TOO_MANY_PENDING', status: 429 });
        expect(ctx.fake.state.log).toContain('rollback');
        expect(ctx.fake.state.log[ctx.fake.state.log.length - 1]).toBe('release');
    });

    test('Duitku refusing the top-up marks the order failed after commit', async () => {
        const ctx = topupSetup();
        ctx.duitku.createTransaction.mockRejectedValue(new Error('Wrong signature'));
        await expect(ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 100000, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'GATEWAY_ERROR', status: 502 });
        expect(ctx.fake.state.log).toEqual(['begin', `lock:${PATIENT.id}`, `lock_patient:${PATIENT.id}`, 'select_open_orders', 'insert_order', 'commit', 'release']);
        expect(ctx.fake.state.orders[0].status).toBe('failed');
        expect(ctx.fake.state.events.map(e => e.event_type)).toEqual(['order_failed']);
    });

    test('package checkout with category isi_saldo is refused', async () => {
        const ctx = topupSetup({ category: estimate({ code: 'isi_saldo' }) });
        await expect(ctx.service.createOrder({ patient: PATIENT, category: 'isi_saldo', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'INVALID_CATEGORY', status: 400 });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.estimates.pricePackageByCode).not.toHaveBeenCalled();
    });

    test('a package order exposes kind package, credit_idr = amount_idr, fee_charged_idr 0', async () => {
        const ctx = topupSetup();
        const order = await ctx.service.createOrder({ patient: PATIENT, category: 'obstetri', paymentMethod: 'va_bni' });
        expect(order).toMatchObject({ kind: 'package', amount_idr: 115000, credit_idr: 115000, fee_charged_idr: 0, category_label: 'Kehamilan (Obstetri)', saldo_label: 'Kehamilan (Obstetri)' });

        const { toPublicOrder } = require('../../services/CheckupPrepayService');
        const legacy = toPublicOrder({ order_ref: 'DPK-1', product_code: 'obstetri_usg4d', amount_idr: 365000, payment_method: 'qris', status: 'paid', item_snapshot: null }, PAYMENT_METHODS);
        expect(legacy).toMatchObject({ kind: 'package', credit_idr: 365000, fee_charged_idr: 0, category_label: 'Kehamilan + USG 4D' });
        // product_code isi_saldo without a top-up snapshot is not a top-up.
        expect(toPublicOrder({ order_ref: 'DPK-2', product_code: 'isi_saldo', amount_idr: 100000, payment_method: 'qris', status: 'paid', item_snapshot: '{}' }, PAYMENT_METHODS))
            .toMatchObject({ kind: 'package', credit_idr: 100000, fee_charged_idr: 0 });
    });

    test('getTopupFees lists enabled methods with a positive integer fee from the minimum amount', async () => {
        const ctx = topupSetup();
        ctx.duitku.getPaymentFees.mockResolvedValue({ I1: 3000, BR: 0, M2: 4000 });
        ctx.duitku.enabledPaymentMethods = jest.fn(() => ({ qris: TOPUP_METHODS.qris, va_bni: TOPUP_METHODS.va_bni, va_bri: TOPUP_METHODS.va_bri, va_mandiri: TOPUP_METHODS.va_mandiri }));
        await expect(ctx.service.getTopupFees()).resolves.toEqual([
            { key: 'va_bni', label: 'VA BNI', type: 'va', fee_idr: 3000 },
            { key: 'va_mandiri', label: 'VA Mandiri', type: 'va', fee_idr: 4000 }
        ]);
        expect(ctx.duitku.getPaymentFees).toHaveBeenCalledWith(50000);
    });

    test('status exposes topup availability, limits and room', async () => {
        const ctx = topupSetup({
            production: true,
            live: true,
            topupLive: true,
            ledger: {
                getBalances: jest.fn(async () => [
                    { category: 'isi_saldo', gateway_mode: 'live', balance_idr: 1000000 },
                    { category: 'obstetri', gateway_mode: 'live', balance_idr: 500000 },
                    { category: 'obstetri', gateway_mode: 'sandbox', balance_idr: 115000 }
                ]),
                getPendingRefundHold: jest.fn(async () => 200000)
            }
        });
        await ctx.service.createTopupOrder({ patient: PATIENT, amountIdr: 300000, paymentMethod: 'va_bni' });
        const status = await ctx.service.getStatus(PATIENT.id);
        // Held saldo still counts toward the cap: 5.000.000 - 1.500.000 - 300.000 open.
        expect(status.topup).toEqual({ available: true, reason: null, min_idr: 50000, step_idr: 1000, max_balance_idr: 5000000, room_idr: 3200000 });
        expect(status.balances[0]).toMatchObject({ category: 'isi_saldo', category_label: 'Isi saldo' });
        expect(status.orders[0]).toMatchObject({ kind: 'topup', credit_idr: 300000, fee_charged_idr: 3000 });

        const closed = topupSetup({ production: true, live: true, topupLive: false, ledger: { getBalances: jest.fn(async () => [{ category: 'obstetri', gateway_mode: 'live', balance_idr: 6000000 }]) } });
        expect((await closed.service.getStatus(PATIENT.id)).topup).toEqual({ available: false, reason: 'topup_not_open_yet', min_idr: 50000, step_idr: 1000, max_balance_idr: 5000000, room_idr: 0 });
    });
});

describe('clinic bill VA (tagihan klinik)', () => {
    const BILL_METHODS = { ...PAYMENT_METHODS, va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' } };
    const billSetup = (options = {}) => {
        const ctx = setup({ methods: BILL_METHODS, ...options });
        ctx.fake.state.billings.push({ id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, total: '300000.00', status: 'confirmed', pending_changes: 0, created_at: T0 });
        ctx.fake.state.billingItems.push(
            { billing_id: 77, item_name: 'Konsultasi', quantity: 1, total: '200000.00' },
            { billing_id: 77, item_name: 'USG', quantity: 1, total: '100000.00' }
        );
        return ctx;
    };
    const liveEnv = { production: true, live: true };
    const pendingOrders = ctx => ctx.fake.state.orders.filter(order => order.status === 'pending');

    test.each([
        ['live, flag off', { ...liveEnv, envExtra: {} }, { available: false, mode: 'live', reason: 'bill_pay_not_open_yet' }],
        ['live, flag on, pilot list lacks the id', { ...liveEnv, envExtra: { CLINIC_BILL_PAY_LIVE: 'true', CLINIC_BILL_PAY_PATIENTS: 'P1,P2' } }, { available: false, mode: 'live', reason: 'bill_pay_pilot_only' }],
        ['live, flag on, pilot list has the id', { ...liveEnv, envExtra: { CLINIC_BILL_PAY_LIVE: 'true', CLINIC_BILL_PAY_PATIENTS: `P1, ${PATIENT.id}` } }, { available: true, mode: 'live', reason: null }],
        ['live, flag on, no pilot list', { ...liveEnv, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } }, { available: true, mode: 'live', reason: null }],
        ['sandbox reviewer regardless of flags', { envExtra: {} }, { available: true, mode: 'sandbox', reason: null }],
        ['sandbox non-reviewer', { reviewer: false }, { available: false, mode: 'sandbox', reason: 'review_only' }],
        ['packages closed in production', { production: true, live: false, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } }, { available: false, mode: 'live', reason: 'not_open_yet' }]
    ])('bill availability: %s', async (_name, options, expected) => {
        const ctx = billSetup(options);
        await expect(ctx.service.getBillPayAvailability(PATIENT.id)).resolves.toEqual(expected);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
        expect(ctx.duitku.getPaymentFees).not.toHaveBeenCalled();
    });

    test("another patient's bill, a draft or an unknown mr is 404", async () => {
        const ctx = billSetup();
        ctx.fake.state.billings.push({ id: 78, mr_id: 'DRD0043', patient_id: 'P-OTHER', total: '100000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        ctx.fake.state.billings.push({ id: 79, mr_id: 'DRD0044', patient_id: PATIENT.id, total: '100000', status: 'draft', pending_changes: 0, created_at: T0 });
        for (const mrId of ['DRD0043', 'DRD0044', 'DRD9999']) {
            await expect(ctx.service.getBillForPatient(PATIENT.id, mrId)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404, message: 'Tagihan tidak ditemukan' });
            await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId, paymentMethod: 'va_bni' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        }
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('bill 300000 with usable live saldo 100000 owes 200000; hold and sandbox saldo are respected', async () => {
        const ctx = billSetup(liveEnv);
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 130000 }];
        ctx.ledger.getPendingRefundHold.mockResolvedValue(30000);
        ctx.fake.state.billingItems[0].total = '200000.00';
        const bill = await ctx.service.getBillForPatient(PATIENT.id, 'DRD0042');
        expect(ctx.ledger.getLiveBalances).toHaveBeenCalledWith(ctx.fake.db, PATIENT.id);
        expect(bill).toMatchObject({
            mr_id: 'DRD0042', status: 'confirmed', total_idr: 300000, saldo_used_idr: 100000, amount_due_idr: 200000,
            pending_changes: false, va_allowed: false, va_reason: 'not_available', open_order: null, paid_order: null
        });
        expect(bill.items).toEqual([
            { name: 'Konsultasi', quantity: 1, total_idr: 200000 },
            { name: 'USG', quantity: 1, total_idr: 100000 }
        ]);
    });

    test('va_reason: allowed, below minimum, covered by saldo, pending changes, paid', async () => {
        const open = { production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } };
        const read = async (ctx, balance) => {
            ctx.fake.state.liveBalances = balance === null ? [] : [{ category: 'obstetri', balance_idr: balance }];
            return ctx.service.getBillForPatient(PATIENT.id, 'DRD0042');
        };
        await expect(read(billSetup(open), 100000)).resolves.toMatchObject({ amount_due_idr: 200000, va_allowed: true, va_reason: null });
        await expect(read(billSetup(open), 295000)).resolves.toMatchObject({ amount_due_idr: 5000, va_allowed: false, va_reason: 'below_minimum' });
        await expect(read(billSetup(open), 300000)).resolves.toMatchObject({ saldo_used_idr: 300000, amount_due_idr: 0, va_reason: 'covered_by_saldo' });
        await expect(read(billSetup(open), 450000)).resolves.toMatchObject({ saldo_used_idr: 300000, amount_due_idr: 0, va_reason: 'covered_by_saldo' });

        const pending = billSetup(open);
        pending.fake.state.billings[0].pending_changes = 1;
        await expect(read(pending, null)).resolves.toMatchObject({ pending_changes: true, va_allowed: false, va_reason: 'pending_changes' });

        const paid = billSetup(open);
        paid.fake.state.billings[0].status = 'paid';
        await expect(read(paid, null)).resolves.toMatchObject({ status: 'paid', va_allowed: false, va_reason: 'paid' });
    });

    test('the view still returns the open order when va_allowed is false (pending changes), main and additional', async () => {
        const open = { production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } };
        const ctx = billSetup(open);
        ctx.fake.state.liveBalances = [];
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        ctx.fake.state.billings[0].pending_changes = 1;
        const bill = await ctx.service.getBillForPatient(PATIENT.id, 'DRD0042');
        expect(bill).toMatchObject({ va_allowed: false, va_reason: 'pending_changes', open_order: { order_ref: order.order_ref } });
    });

    test('cents in the total are rounded up before the saldo is deducted (R2)', async () => {
        const ctx = billSetup({ production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } });
        ctx.fake.state.billings[0].total = '300000.40';
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ total_idr: 300001, saldo_used_idr: 100000, amount_due_idr: 200001 });
    });

    test('creates a 200000 VA order: expiry +180 min, snapshot, no fee, return url and product detail', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [];
        // sandbox: the saldo that counts is live only, so 100000 live is set explicitly
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_mandiri' });

        const ref = 'DPK-00000000-0000-4000-8000-000000000001';
        const insert = ctx.fake.connection.query.mock.calls.find(([sql]) => /INSERT INTO payment_orders/.test(sql));
        expect(insert[1].slice(0, 7)).toEqual([ref, ORDER_TYPE, 'tagihan_klinik', PATIENT.id, 200000, 'va_mandiri', 'sandbox']);
        expect(insert[1][7]).toEqual(new Date(T0.getTime() + 180 * 60 * 1000));
        expect(JSON.parse(insert[1][8])).toEqual({
            kind: 'clinic_bill', billing_id: 77, mr_id: 'DRD0042', credit_idr: 200000, bill_total_idr: 300000, saldo_used_idr: 100000
        });
        expect(ctx.duitku.getPaymentFees).not.toHaveBeenCalled();
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            orderRef: ref,
            amount: 200000,
            methodCode: 'M2',
            expiryMinutes: 180,
            productDetails: 'Tagihan Klinik Privat DRD0042',
            returnUrl: `https://sisiwanita.id/bayar-estimasi.html?tagihan=DRD0042&order=${encodeURIComponent(ref)}`
        }));
        expect(order).toMatchObject({
            order_ref: ref, kind: 'clinic_bill', mr_id: 'DRD0042', product: 'tagihan_klinik', amount_idr: 200000,
            credit_idr: 200000, fee_charged_idr: 0, gateway_mode: 'sandbox', va_number: '8888000011112222', status: 'pending'
        });
        expect(ctx.fake.state.events.map(e => e.event_type)).toEqual(['order_created']);
    });

    test('the same call twice returns the same order_ref and creates one invoice', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const first = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        const second = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(second.order_ref).toBe(first.order_ref);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);
        expect(ctx.fake.state.orders).toHaveLength(1);
        const bill = await ctx.service.getBillForPatient(PATIENT.id, 'DRD0042');
        expect(bill.open_order).toMatchObject({ order_ref: first.order_ref, kind: 'clinic_bill' });
    });

    test('one open VA per bill: another method or a changed amount returns the open order, no second VA (R5)', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const first = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        const otherMethod = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_mandiri' });
        // Saldo changed: the amount due is now 250000, the open 200000 VA is still returned.
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 50000 }];
        const otherAmount = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(otherMethod.order_ref).toBe(first.order_ref);
        expect(otherAmount.order_ref).toBe(first.order_ref);
        expect(otherMethod).toMatchObject({ payment_method: 'va_bni', amount_idr: 200000 });
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);
        expect(ctx.fake.state.orders).toHaveLength(1);
    });

    test('an expired bill VA does not block a new one', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const first = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        ctx.fake.state.orders[0].expires_at = new Date(T0.getTime() - 1000);
        const second = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_mandiri' });
        expect(second.order_ref).not.toBe(first.order_ref);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(2);
    });

    test('a bill order reports saldo category tagihan (Minor 5)', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(order.category).toBe('tagihan');
    });

    test('the bill view carries the bill paid_at only once the bill is paid', async () => {
        const ctx = billSetup();
        const paidAt = new Date('2026-12-05T04:00:00Z');
        ctx.fake.state.billings[0].paid_at = paidAt;
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ status: 'confirmed', paid_at: null });
        ctx.fake.state.billings[0].status = 'paid';
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ status: 'paid', paid_at: paidAt });
    });

    test.each([
        ['pending_changes', bill => { bill.pending_changes = 1; }, [], 'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.'],
        ['paid', bill => { bill.status = 'paid'; }, [], 'Tagihan ini sudah lunas. Terima kasih.'],
        ['covered_by_saldo', () => {}, [{ category: 'obstetri', balance_idr: 300000 }], 'Saldo Anda cukup untuk tagihan ini.'],
        ['below_minimum', () => {}, [{ category: 'obstetri', balance_idr: 295000 }], 'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.']
    ])('a bill that is %s is refused with 409 and no order', async (_name, mutate, balances, message) => {
        const ctx = billSetup();
        mutate(ctx.fake.state.billings[0]);
        ctx.fake.state.liveBalances = balances;
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('gate closed -> 403; unknown method -> 400; gateway not configured -> 503', async () => {
        const closed = billSetup({ production: true, live: true });
        await expect(closed.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_PAY_NOT_AVAILABLE', status: 403 });
        const ctx = billSetup();
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'gopay' }))
            .rejects.toMatchObject({ code: 'INVALID_METHOD', status: 400 });
        const off = billSetup({ configured: false });
        await expect(off.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'GATEWAY_NOT_CONFIGURED', status: 503 });
        expect(ctx.fake.state.orders).toHaveLength(0);
    });

    test('bills offer and accept QRIS when it is enabled (Boss decision 2026-12-10), with the 60-minute QRIS expiry', async () => {
        const ctx = billSetup({ methods: { ...BILL_METHODS, qris: { code: 'SQ', type: 'qris', label: 'QRIS' } } });
        const billMethods = ctx.service.billPaymentMethodList();
        expect(billMethods.map(method => method.key)).toEqual(ctx.service.paymentMethodList().map(method => method.key));
        expect(billMethods.map(method => method.key)).toContain('qris');
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'qris' });
        expect(order).toMatchObject({ payment_method: 'qris', amount_idr: 200000, kind: 'clinic_bill' });
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ amount: 200000, expiryMinutes: 60 }));
        expect(new Date(ctx.fake.state.orders[0].expires_at).getTime() - T0.getTime()).toBe(60 * 60 * 1000);
    });

    test('a bill VA keeps the 180-minute bill expiry', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ expiryMinutes: 180 }));
        expect(new Date(ctx.fake.state.orders[0].expires_at).getTime() - T0.getTime()).toBe(180 * 60 * 1000);
    });

    test('a gateway refusal marks the inserted order failed (502)', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        ctx.duitku.createTransaction.mockRejectedValueOnce(new Error('boom'));
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'GATEWAY_ERROR', status: 502 });
        expect(ctx.fake.state.orders.map(o => o.status)).toEqual(['failed']);
        expect(ctx.fake.state.events.map(e => e.event_type)).toEqual(['order_failed']);
    });

    test('the pending cap of 5 is shared with packages and top-ups: the sixth is 429', async () => {
        const ctx = billSetup();
        ctx.fake.state.liveBalances = [{ category: 'obstetri', balance_idr: 100000 }];
        for (let index = 0; index < 5; index += 1) {
            ctx.fake.state.orders.push({
                id: 900 + index, order_ref: `DPK-OLD-${index}`, order_type: ORDER_TYPE, product_code: index % 2 ? 'isi_saldo' : 'obstetri',
                patient_id: PATIENT.id, amount_idr: 115000, payment_method: 'va_bni', gateway_mode: 'sandbox', status: 'pending',
                expires_at: new Date(T0.getTime() + 3600000), item_snapshot: '{}', created_at: new Date(T0.getTime() - index)
            });
        }
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'TOO_MANY_PENDING', status: 429 });
        expect(pendingOrders(ctx)).toHaveLength(5);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });
});

describe('additional bill VA (tagihan tambahan) and one open bill VA per patient', () => {
    const BILL_METHODS = { ...PAYMENT_METHODS, va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' } };
    const OPEN = { production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } };
    const REF = 'DRD0042-T1';
    const addSetup = (options = {}) => {
        const ctx = setup({ methods: BILL_METHODS, ...options });
        ctx.fake.state.billings.push({ id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, total: '300000.00', status: 'paid', pending_changes: 0, created_at: T0, paid_at: T0 });
        ctx.fake.state.additionals.push({ id: 7, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: REF, total: '150000.40', status: 'confirmed', paid_at: null });
        ctx.fake.state.additionalItems.push(
            { additional_billing_id: 7, item_name: 'Obat A', quantity: 2, price: '50000.00', total: '100000.00' },
            { additional_billing_id: 7, item_name: 'Obat B', quantity: 1, price: '50000.40', total: '50000.40' }
        );
        return ctx;
    };
    const mainOpenOrder = (ctx, overrides = {}) => ctx.fake.state.orders.push({
        id: 500, order_ref: 'DPK-MAIN', order_type: ORDER_TYPE, product_code: 'tagihan_klinik', patient_id: PATIENT.id,
        amount_idr: 200000, payment_method: 'va_bni', gateway_mode: 'sandbox', status: 'pending',
        expires_at: new Date(T0.getTime() + 3600000), created_at: T0,
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', billing_id: 77, mr_id: 'DRD0042', credit_idr: 200000, bill_total_idr: 300000, saldo_used_idr: 100000 }),
        ...overrides
    });

    test('view: amount due = ceil(total) - usable live saldo, items with unit price, guard called with the additional id', async () => {
        const ctx = addSetup(OPEN);
        ctx.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 60000 }];
        ctx.ledger.getPendingRefundHold.mockResolvedValue(10000);
        const bill = await ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', '7');
        expect(bill).toEqual({
            mr_id: 'DRD0042', additional_billing_id: 7, reference_number: REF, status: 'confirmed', paid_at: null, payment_method: null, portal_shown_at: null, cash_chosen_at: null,
            total_idr: 150001,
            items: [
                { name: 'Obat A', quantity: 2, price_idr: 50000, total_idr: 100000 },
                { name: 'Obat B', quantity: 1, price_idr: 50001, total_idr: 50001 }
            ],
            saldo_used_idr: 50000, amount_due_idr: 100001, va_allowed: true, va_reason: null, open_order: null, paid_order: null
        });
        expect(ctx.accountingGuard).toHaveBeenCalledWith(ctx.fake.db, { additionalBillingId: 7 });
    });

    test('view: unknown, other patient, other mr, draft or a non-numeric id is 404', async () => {
        const ctx = addSetup(OPEN);
        ctx.fake.state.additionals.push({ id: 8, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: 'X', total: '1', status: 'draft' });
        ctx.fake.state.additionals.push({ id: 9, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: 'P-OTHER', reference_number: 'Y', total: '1', status: 'confirmed' });
        for (const [mrId, id] of [['DRD0042', 8], ['DRD0042', 9], ['DRD0099', 7], ['DRD0042', 999], ['DRD0042', 'abc'], ['DRD0042', '0']]) {
            await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, mrId, id)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
            await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId, additionalId: id, paymentMethod: 'va_bni' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        }
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('va_reason: paid (saldo used from ledger usage), cancelled, day closed, gate off, covered, below minimum', async () => {
        const paid = addSetup(OPEN);
        Object.assign(paid.fake.state.additionals[0], { status: 'paid', paid_at: T0 });
        paid.ledger.getUsageForAdditionalBillings.mockResolvedValue(new Map([['7', { used_idr: 40000, rows: [] }]]));
        await expect(paid.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ status: 'paid', paid_at: T0, saldo_used_idr: 40000, amount_due_idr: 0, va_allowed: false, va_reason: 'paid' });
        expect(paid.ledger.getUsageForAdditionalBillings).toHaveBeenCalledWith(paid.fake.db, [7]);
        expect(paid.accountingGuard).not.toHaveBeenCalled();

        const cancelled = addSetup(OPEN);
        cancelled.fake.state.additionals[0].status = 'cancelled';
        await expect(cancelled.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ status: 'cancelled', saldo_used_idr: 0, amount_due_idr: 0, va_allowed: false, va_reason: 'not_confirmed' });

        const closed = addSetup(OPEN);
        closed.accountingGuard.mockRejectedValue(Object.assign(new Error('closed'), { code: 'SUNDAY_CLINIC_CLOSED' }));
        await expect(closed.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ va_allowed: false, va_reason: 'day_closed' });

        const broken = addSetup(OPEN);
        broken.accountingGuard.mockRejectedValue(Object.assign(new Error('schema'), { code: 'SUNDAY_CLINIC_CLOSING_SCHEMA_MISSING' }));
        await expect(broken.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ va_allowed: false, va_reason: 'day_closed' });

        const gateOff = addSetup({ production: true, live: true });
        await expect(gateOff.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ va_reason: 'not_available' });

        const covered = addSetup(OPEN);
        covered.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 200000 }];
        await expect(covered.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ saldo_used_idr: 150001, amount_due_idr: 0, va_reason: 'covered_by_saldo' });

        const below = addSetup(OPEN);
        below.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 145000 }];
        await expect(below.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ amount_due_idr: 5001, va_reason: 'below_minimum' });

        const parentUnpaid = addSetup(OPEN);
        parentUnpaid.fake.state.billings[0].status = 'confirmed';
        await expect(parentUnpaid.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ va_reason: 'not_available' });
    });

    test.each([
        ['paid', ctx => { ctx.fake.state.additionals[0].status = 'paid'; }, 'Tagihan ini sudah lunas. Terima kasih.'],
        ['not_confirmed', ctx => { ctx.fake.state.additionals[0].status = 'cancelled'; }, 'Tagihan tambahan belum dikonfirmasi.'],
        ['day_closed', ctx => { ctx.accountingGuard.mockRejectedValue(Object.assign(new Error('closed'), { code: 'SUNDAY_CLINIC_CLOSED' })); }, 'Silakan bayar di kasir.'],
        ['covered_by_saldo', ctx => { ctx.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 160000 }]; }, 'Saldo Anda cukup untuk tagihan ini.'],
        ['below_minimum', ctx => { ctx.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 145000 }]; }, 'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.']
    ])('checkout of an additional bill that is %s is 409 with no order', async (_name, mutate, message) => {
        const ctx = addSetup();
        mutate(ctx);
        await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message });
        expect(ctx.fake.state.orders).toHaveLength(0);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('checkout: gate closed -> 403, unknown method -> 400, unexpected guard error propagates with no order', async () => {
        const closed = addSetup({ production: true, live: true });
        await expect(closed.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_PAY_NOT_AVAILABLE', status: 403 });
        const unknown = addSetup();
        await expect(unknown.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'gopay' }))
            .rejects.toMatchObject({ code: 'INVALID_METHOD', status: 400 });
        const qris = addSetup({ methods: { ...BILL_METHODS, qris: { code: 'SQ', type: 'qris', label: 'QRIS' } } });
        const qrisOrder = await qris.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'qris' });
        expect(qrisOrder).toMatchObject({ payment_method: 'qris' });
        expect(qris.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ expiryMinutes: 60 }));
        const broken = addSetup();
        broken.accountingGuard.mockRejectedValue(Object.assign(new Error('schema'), { code: 'SUNDAY_CLINIC_CLOSING_SCHEMA_MISSING', status: 503 }));
        await expect(broken.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'SUNDAY_CLINIC_CLOSING_SCHEMA_MISSING' });
        expect(broken.fake.state.orders).toHaveLength(0);
    });

    test('creates the additional VA: snapshot, product detail, return url, expiry; the view shows it as open', async () => {
        const ctx = addSetup();
        ctx.fake.state.liveBalances = [{ category: 'tagihan', balance_idr: 50000 }];
        const order = await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: '7', paymentMethod: 'va_mandiri' });

        const ref = 'DPK-00000000-0000-4000-8000-000000000001';
        const insert = ctx.fake.connection.query.mock.calls.find(([sql]) => /INSERT INTO payment_orders/.test(sql));
        expect(insert[1].slice(0, 7)).toEqual([ref, ORDER_TYPE, 'tagihan_klinik', PATIENT.id, 100001, 'va_mandiri', 'sandbox']);
        expect(insert[1][7]).toEqual(new Date(T0.getTime() + 180 * 60 * 1000));
        expect(JSON.parse(insert[1][8])).toEqual({
            kind: 'clinic_bill', billing_id: 77, additional_billing_id: 7, reference_number: REF, mr_id: 'DRD0042',
            credit_idr: 100001, bill_total_idr: 150001, saldo_used_idr: 50000
        });
        expect(ctx.duitku.getPaymentFees).not.toHaveBeenCalled();
        expect(ctx.duitku.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
            orderRef: ref, amount: 100001, methodCode: 'M2', expiryMinutes: 180,
            productDetails: `Tagihan tambahan ${REF}`,
            returnUrl: `https://sisiwanita.id/bayar-estimasi.html?tagihan=DRD0042&tambahan=7&order=${encodeURIComponent(ref)}`
        }));
        expect(order).toMatchObject({ order_ref: ref, kind: 'clinic_bill', mr_id: 'DRD0042', amount_idr: 100001, credit_idr: 100001, category: 'tagihan', status: 'pending' });
        expect(ctx.fake.state.events.map(e => e.event_type)).toEqual(['order_created']);

        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ open_order: { order_ref: ref } });
    });

    test('the same additional checkout twice returns the same open order (another method too)', async () => {
        const ctx = addSetup();
        ctx.fake.state.liveBalances = [];
        const first = await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        const second = await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: '7', paymentMethod: 'va_mandiri' });
        expect(second.order_ref).toBe(first.order_ref);
        expect(ctx.duitku.createTransaction).toHaveBeenCalledTimes(1);
        expect(ctx.fake.state.orders).toHaveLength(1);
    });

    test('an open main bill VA is never reused for an additional bill: 409 BILL_VA_OPEN', async () => {
        const ctx = addSetup();
        ctx.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '220000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        mainOpenOrder(ctx, { item_snapshot: JSON.stringify({ kind: 'clinic_bill', billing_id: 90, mr_id: 'DRD0050', credit_idr: 200000, bill_total_idr: 220000, saldo_used_idr: 20000 }) });
        await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_VA_OPEN', status: 409, message: 'Selesaikan dulu pembayaran tagihan sebelumnya.' });
        expect(ctx.fake.state.orders).toHaveLength(1);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
        expect(ctx.fake.state.log).toContain('rollback');
    });

    test('an open additional VA blocks the main bill checkout and another additional bill: 409 BILL_VA_OPEN', async () => {
        const ctx = addSetup();
        ctx.fake.state.additionals.push({ id: 8, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: 'DRD0042-T2', total: '80000', status: 'confirmed', paid_at: null });
        await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 8, paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_VA_OPEN', status: 409 });

        const main = addSetup();
        main.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '120000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        await main.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        await expect(main.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0050', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_VA_OPEN', status: 409, message: 'Selesaikan dulu pembayaran tagihan sebelumnya.' });
        expect(main.fake.state.orders).toHaveLength(1);
    });

    test('a main bill VA of another visit blocks a main bill checkout; an open VA of the other gateway mode does not', async () => {
        const ctx = addSetup();
        ctx.fake.state.billings[0].status = 'confirmed'; // the open VA's own bill is still unpaid, so it blocks
        ctx.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '120000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        mainOpenOrder(ctx);
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0050', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_VA_OPEN', status: 409 });
        ctx.fake.state.orders[0].gateway_mode = 'live';
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0050', paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ mr_id: 'DRD0050', amount_idr: 120000 });
    });

    test('the main bill view and checkout ignore an additional order of the same mr', async () => {
        const ctx = addSetup();
        ctx.fake.state.billings[0].status = 'confirmed';
        ctx.fake.state.orders.push({
            id: 600, order_ref: 'DPK-ADD', order_type: ORDER_TYPE, product_code: 'tagihan_klinik', patient_id: PATIENT.id,
            amount_idr: 150001, payment_method: 'va_bni', gateway_mode: 'sandbox', status: 'paid', paid_at: T0,
            expires_at: new Date(T0.getTime() + 3600000), created_at: T0,
            item_snapshot: JSON.stringify({ kind: 'clinic_bill', billing_id: 77, additional_billing_id: 7, reference_number: REF, mr_id: 'DRD0042', credit_idr: 150001, bill_total_idr: 150001, saldo_used_idr: 0 })
        });
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ open_order: null, paid_order: null });
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ paid_order: { order_ref: 'DPK-ADD' } });

        ctx.fake.state.orders[0].status = 'pending';
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ open_order: null });
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' }))
            .rejects.toMatchObject({ code: 'BILL_VA_OPEN', status: 409 });
    });
    test('an open VA whose own bill is already lunas or cancelled no longer blocks another bill (I2)', async () => {
        // Main bill 77 is paid (cash at the cashier) while its VA is still open: the additional bill may open its VA.
        const ctx = addSetup();
        mainOpenOrder(ctx);
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ va_allowed: true, va_reason: null });
        await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ kind: 'clinic_bill', mr_id: 'DRD0042' });
        expect(ctx.fake.state.orders).toHaveLength(2);

        // An open additional VA whose bill was cancelled does not block a main bill of another visit.
        const cancelled = addSetup();
        cancelled.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '120000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        await cancelled.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        cancelled.fake.state.additionals[0].status = 'cancelled';
        await expect(cancelled.service.getBillForPatient(PATIENT.id, 'DRD0050')).resolves.toMatchObject({ va_allowed: true, va_reason: null });
        await expect(cancelled.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0050', paymentMethod: 'va_bni' }))
            .resolves.toMatchObject({ mr_id: 'DRD0050', amount_idr: 120000 });
    });

    test('views say other_bill_va_open while another bill VA still blocks (main and additional)', async () => {
        const ctx = addSetup();
        ctx.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '120000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0050'))
            .resolves.toMatchObject({ va_allowed: false, va_reason: 'other_bill_va_open', open_order: null });
        // The bill with the open VA itself stays allowed and shows its order.
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ va_allowed: true, va_reason: null, open_order: { mr_id: 'DRD0042' } });

        const other = addSetup();
        other.fake.state.billings.push({ id: 90, mr_id: 'DRD0050', patient_id: PATIENT.id, total: '220000', status: 'confirmed', pending_changes: 0, created_at: T0 });
        mainOpenOrder(other, { item_snapshot: JSON.stringify({ kind: 'clinic_bill', billing_id: 90, mr_id: 'DRD0050', credit_idr: 200000, bill_total_idr: 220000, saldo_used_idr: 20000 }) });
        await expect(other.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ va_allowed: false, va_reason: 'other_bill_va_open' });
        // An expired or other-mode order does not block.
        other.fake.state.orders[0].gateway_mode = 'live';
        await expect(other.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7))
            .resolves.toMatchObject({ va_allowed: true, va_reason: null });
    });
});

describe('portal visibility rule (shown after the first invoice print)', () => {
    const BILL_METHODS = { ...PAYMENT_METHODS, va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' } };
    const SHOWN_AT = new Date('2026-12-10T03:00:00.000Z');
    const ctxWith = ({ main = {}, additional = {} } = {}) => {
        const ctx = setup({ methods: BILL_METHODS, production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } });
        ctx.fake.state.billings.push({ id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, total: '300000.00', status: 'confirmed', pending_changes: 0, created_at: T0, ...main });
        ctx.fake.state.billingItems.push({ billing_id: 77, item_name: 'Konsultasi', quantity: 1, total: '300000.00' });
        ctx.fake.state.additionals.push({ id: 7, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: 'DRD0042-T1', total: '150000.00', status: 'confirmed', paid_at: null, ...additional });
        return ctx;
    };

    test('main bill: confirmed and not shown is 404 (view and checkout); the query carries the shown rule', async () => {
        const ctx = ctxWith({ main: { portal_shown_at: null } });
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        await expect(ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        const sqlTexts = ctx.fake.db.query.mock.calls.map(call => call[0]).filter(text => /FROM sunday_clinic_billings/.test(text));
        expect(sqlTexts.length).toBeGreaterThan(0);
        expect(sqlTexts.every(text => /portal_shown_at IS NOT NULL/.test(text))).toBe(true);
        expect(ctx.duitku.createTransaction).not.toHaveBeenCalled();
    });

    test('main bill: shown returns portal_shown_at and cash_chosen_at', async () => {
        const chosen = new Date('2026-12-10T03:30:00.000Z');
        const ctx = ctxWith({ main: { portal_shown_at: SHOWN_AT, patient_cash_chosen_at: chosen } });
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ status: 'confirmed', portal_shown_at: SHOWN_AT, cash_chosen_at: chosen });
        const plain = ctxWith({ main: { portal_shown_at: SHOWN_AT } });
        await expect(plain.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ portal_shown_at: SHOWN_AT, cash_chosen_at: null });
    });

    test('main bill: paid is visible even with portal_shown_at null', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0, portal_shown_at: null } });
        await expect(ctx.service.getBillForPatient(PATIENT.id, 'DRD0042')).resolves.toMatchObject({ status: 'paid', portal_shown_at: null, cash_chosen_at: null });
    });

    test('additional bill: confirmed and not shown is 404 (view and checkout); the query carries the shown rule', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 }, additional: { portal_shown_at: null } });
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        await expect(ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        const sqlTexts = ctx.fake.db.query.mock.calls.map(call => call[0]).filter(text => /FROM sunday_clinic_additional_billings ab/.test(text));
        expect(sqlTexts.length).toBeGreaterThan(0);
        expect(sqlTexts.every(text => /ab\.portal_shown_at IS NOT NULL/.test(text))).toBe(true);
    });

    test('additional bill: shown returns portal_shown_at and cash_chosen_at', async () => {
        const chosen = new Date('2026-12-10T03:30:00.000Z');
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 }, additional: { portal_shown_at: SHOWN_AT, patient_cash_chosen_at: chosen } });
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ status: 'confirmed', portal_shown_at: SHOWN_AT, cash_chosen_at: chosen });
    });

    test('additional bill: paid is visible even with portal_shown_at null', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 }, additional: { status: 'paid', paid_at: T0, portal_shown_at: null } });
        await expect(ctx.service.getAdditionalBillForPatient(PATIENT.id, 'DRD0042', 7)).resolves.toMatchObject({ status: 'paid', portal_shown_at: null, cash_chosen_at: null });
    });
});

describe('payBillWithSaldo ("Bayar dengan saldo" from the portal)', () => {
    const SHOWN_AT = new Date('2026-12-10T03:00:00.000Z');
    const ctxWith = ({ main = {}, additional = {}, result = { outcome: 'paid' }, saldo = 400000 } = {}) => {
        const autoPay = { payWithSaldo: jest.fn(async () => result) };
        const ctx = setup({ production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' }, autoPay });
        ctx.fake.state.liveBalances = saldo ? [{ category: 'obstetri', gateway_mode: 'live', balance_idr: saldo }] : [];
        ctx.fake.state.billings.push({ id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, total: '300000.00', status: 'confirmed', pending_changes: 0, created_at: T0, portal_shown_at: SHOWN_AT, ...main });
        ctx.fake.state.additionals.push({ id: 7, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: 'DRD0042-T1', total: '150000.00', status: 'confirmed', paid_at: null, portal_shown_at: SHOWN_AT, ...additional });
        return { ...ctx, autoPay };
    };

    test('saldo covering the main bill pays it through the system path', async () => {
        const ctx = ctxWith();
        await expect(ctx.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).resolves.toEqual({ paid: true });
        expect(ctx.autoPay.payWithSaldo).toHaveBeenCalledWith({ mrId: 'DRD0042', additionalId: null });
    });

    test('an additional bill (main paid) passes its id', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 } });
        await expect(ctx.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042', additionalId: 7 })).resolves.toEqual({ paid: true });
        expect(ctx.autoPay.payWithSaldo).toHaveBeenCalledWith({ mrId: 'DRD0042', additionalId: 7 });
    });

    test('saldo short of the bill (or under a withdrawal hold) is 409 SALDO_CHANGED and nothing is paid', async () => {
        const ctx = ctxWith({ saldo: 299000 });
        await expect(ctx.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'SALDO_CHANGED', status: 409, message: 'Saldo Anda berubah. Muat ulang tagihan.' });
        const held = ctxWith();
        held.ledger.getPendingRefundHold.mockResolvedValue(200000);
        await expect(held.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'SALDO_CHANGED' });
        expect(ctx.autoPay.payWithSaldo).not.toHaveBeenCalled();
        expect(held.autoPay.payWithSaldo).not.toHaveBeenCalled();
    });

    test('saldo spent between the check and the lock is still 409 SALDO_CHANGED', async () => {
        const ctx = ctxWith({ result: { outcome: 'refused', code: 'SALDO_SHORT' } });
        await expect(ctx.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'SALDO_CHANGED', status: 409 });
    });

    test('a closed visit day sends the patient to the cashier; a paid bill is 409; pending changes is 409', async () => {
        const closed = ctxWith({ result: { outcome: 'refused', code: 'SUNDAY_CLINIC_CLOSED' } });
        await expect(closed.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message: 'Tagihan ini tidak dapat dibayar dengan saldo sekarang. Silakan ke kasir.' });
        const paid = ctxWith({ main: { status: 'paid', paid_at: T0 } });
        await expect(paid.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ status: 409, message: 'Tagihan ini sudah lunas.' });
        const changing = ctxWith({ main: { pending_changes: 1 } });
        await expect(changing.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ status: 409, message: 'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.' });
        expect(paid.autoPay.payWithSaldo).not.toHaveBeenCalled();
        expect(changing.autoPay.payWithSaldo).not.toHaveBeenCalled();
    });

    test('a bill not shown in the portal, or of another patient, is 404', async () => {
        const hidden = ctxWith({ main: { portal_shown_at: null } });
        await expect(hidden.service.payBillWithSaldo({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        const ctx = ctxWith();
        await expect(ctx.service.payBillWithSaldo({ patientId: 'P9999999', mrId: 'DRD0042' })).rejects.toMatchObject({ status: 404 });
    });
});

describe('chooseCash (patient pays cash at the cashier)', () => {
    const SHOWN_AT = new Date('2026-12-10T03:00:00.000Z');
    const ctxWith = ({ main = {}, additional = {} } = {}) => {
        const ctx = setup({ methods: { ...PAYMENT_METHODS, va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' } }, production: true, live: true, envExtra: { CLINIC_BILL_PAY_LIVE: 'true' } });
        ctx.fake.state.billings.push({ id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, total: '300000.00', status: 'confirmed', pending_changes: 0, created_at: T0, portal_shown_at: SHOWN_AT, ...main });
        ctx.fake.state.additionals.push({ id: 7, parent_billing_id: 77, mr_id: 'DRD0042', patient_id: PATIENT.id, reference_number: 'DRD0042-T1', total: '150000.00', status: 'confirmed', paid_at: null, portal_shown_at: SHOWN_AT, ...additional });
        return ctx;
    };

    test('main bill: sets the choice on that bill row with the patient id, keeps the first time on a repeat', async () => {
        const ctx = ctxWith();
        const first = await ctx.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' });
        expect(first).toEqual({ cash_chosen_at: T0, open_order: null });
        const updates = ctx.fake.db.query.mock.calls.filter(call => /^\s*UPDATE sunday_clinic_billings/.test(call[0]));
        expect(updates).toHaveLength(1);
        expect(updates[0][1]).toEqual([77, PATIENT.id]);
        expect(updates[0][0].replace(/\s+/g, ' ')).toMatch(/SET patient_cash_chosen_at = COALESCE\(patient_cash_chosen_at, NOW\(\)\)/);
        const earlier = new Date('2026-12-10T01:00:00.000Z');
        const again = ctxWith({ main: { patient_cash_chosen_at: earlier } });
        await expect(again.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' })).resolves.toMatchObject({ cash_chosen_at: earlier });
    });

    test('additional bill: sets the choice on that additional row', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 } });
        await expect(ctx.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042', additionalId: 7 })).resolves.toEqual({ cash_chosen_at: T0, open_order: null });
        const updates = ctx.fake.db.query.mock.calls.filter(call => /^\s*UPDATE sunday_clinic_additional_billings/.test(call[0]));
        expect(updates).toHaveLength(1);
        expect(updates[0][1]).toEqual([7, PATIENT.id]);
        expect(ctx.fake.state.billings[0].patient_cash_chosen_at).toBeUndefined();
    });

    test('the cashier card refreshes: billing_updated after a cash choice and after an online order (spec: button follows the choice)', async () => {
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0 } });
        await ctx.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042', additionalId: 7 });
        expect(ctx.broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'billing_updated', mrId: 'DRD0042', action: 'patient_payment_choice' }));
        const main = ctxWith();
        main.fake.state.liveBalances = [];
        await main.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(main.broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'billing_updated', mrId: 'DRD0042', action: 'patient_payment_choice' }));
        const failing = ctxWith();
        failing.broadcast.mockImplementation(() => { throw new Error('socket down'); });
        await expect(failing.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' })).resolves.toMatchObject({ cash_chosen_at: T0 });
    });

    test('returns the open online order so the portal can warn, and does not cancel it', async () => {
        const ctx = ctxWith();
        ctx.fake.state.liveBalances = [];
        const order = await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        const result = await ctx.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' });
        expect(result.open_order).toMatchObject({ order_ref: order.order_ref });
        expect(ctx.fake.state.orders[0].status).toBe('pending');
    });

    test('paid is 409, nothing due is 409, cancelled additional and not shown are 404, other patient is 404', async () => {
        const paid = ctxWith({ main: { status: 'paid', paid_at: T0 } });
        await expect(paid.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message: 'Tagihan ini sudah lunas.' });
        const paidAdd = ctxWith({ main: { status: 'paid', paid_at: T0 }, additional: { status: 'paid', paid_at: T0 } });
        await expect(paidAdd.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042', additionalId: 7 })).rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message: 'Tagihan ini sudah lunas.' });

        const covered = ctxWith();
        covered.fake.state.liveBalances = [{ category: 'obstetri', gateway_mode: 'live', balance_idr: 400000 }];
        await expect(covered.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_PAYABLE', status: 409, message: 'Tidak ada yang perlu dibayar.' });

        const cancelled = ctxWith({ main: { status: 'paid', paid_at: T0 }, additional: { status: 'cancelled' } });
        await expect(cancelled.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042', additionalId: 7 })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });

        const hidden = ctxWith({ main: { portal_shown_at: null } });
        await expect(hidden.service.chooseCash({ patientId: PATIENT.id, mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });

        const other = ctxWith();
        await expect(other.service.chooseCash({ patientId: 'P9999', mrId: 'DRD0042' })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        await expect(other.service.chooseCash({ patientId: 'P9999', mrId: 'DRD0042', additionalId: 7 })).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        expect(other.fake.db.query.mock.calls.some(call => /^\s*UPDATE/.test(call[0]))).toBe(false);
    });

    test('a NEW online order clears the cash choice inside the same transaction; a reused order does not', async () => {
        const chosen = new Date('2026-12-10T01:00:00.000Z');
        const ctx = ctxWith({ main: { patient_cash_chosen_at: chosen } });
        ctx.fake.state.liveBalances = [];
        await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        expect(ctx.fake.state.billings[0].patient_cash_chosen_at).toBeNull();
        const log = ctx.fake.state.log;
        const clear = log.findIndex(entry => /^query:UPDATE sunday_clinic_billings SET/.test(entry));
        expect(clear).toBeGreaterThan(log.indexOf('insert_order'));
        expect(clear).toBeLessThan(log.lastIndexOf('commit'));

    });

    test('reusing the open main order clears the cash choice (latest choice wins)', async () => {
        const ctx = ctxWith();
        ctx.fake.state.liveBalances = [];
        await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        ctx.fake.state.billings[0].patient_cash_chosen_at = new Date('2026-12-10T01:00:00.000Z');
        await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_mandiri' });
        expect(ctx.fake.state.orders).toHaveLength(1);
        expect(ctx.fake.state.billings[0].patient_cash_chosen_at).toBeNull();
    });

    test('reusing the open additional order clears only that additional bill choice', async () => {
        const chosen = new Date('2026-12-10T01:00:00.000Z');
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0, patient_cash_chosen_at: chosen } });
        ctx.fake.state.liveBalances = [];
        await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        ctx.fake.state.additionals[0].patient_cash_chosen_at = chosen;
        await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_mandiri' });
        expect(ctx.fake.state.orders).toHaveLength(1);
        expect(ctx.fake.state.additionals[0].patient_cash_chosen_at).toBeNull();
        expect(ctx.fake.state.billings[0].patient_cash_chosen_at).toEqual(chosen);
    });

    test('the clear is one guarded update by bill row id (never matches on mr_id), so a bill with no choice is not written', async () => {
        const ctx = ctxWith();
        ctx.fake.state.liveBalances = [];
        await ctx.service.createBillOrder({ patient: PATIENT, mrId: 'DRD0042', paymentMethod: 'va_bni' });
        const sqls = ctx.fake.connection.query.mock.calls.map(call => call[0].replace(/\s+/g, ' ').trim()).filter(text => /SET patient_cash_chosen_at = NULL/.test(text));
        expect(sqls).toEqual(['UPDATE sunday_clinic_billings SET patient_cash_chosen_at = NULL WHERE id = ? AND patient_id = ? AND patient_cash_chosen_at IS NOT NULL']);
        const params = ctx.fake.connection.query.mock.calls.filter(call => /SET patient_cash_chosen_at = NULL/.test(call[0])).map(call => call[1]);
        expect(params).toEqual([[77, PATIENT.id]]);
    });

    test('a NEW additional order clears only that additional bill', async () => {
        const chosen = new Date('2026-12-10T01:00:00.000Z');
        const ctx = ctxWith({ main: { status: 'paid', paid_at: T0, patient_cash_chosen_at: chosen }, additional: { patient_cash_chosen_at: chosen } });
        ctx.fake.state.liveBalances = [];
        await ctx.service.createAdditionalBillOrder({ patient: PATIENT, mrId: 'DRD0042', additionalId: 7, paymentMethod: 'va_bni' });
        expect(ctx.fake.state.additionals[0].patient_cash_chosen_at).toBeNull();
        expect(ctx.fake.state.billings[0].patient_cash_chosen_at).toEqual(chosen);
    });
});
