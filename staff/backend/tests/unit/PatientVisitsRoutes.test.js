'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientVisitsRouter } = require('../../routes/patient-visits');
const { createPatientVisitHistory } = require('../../services/PatientVisitHistory');
const { PremiumError } = require('../../services/PremiumPaymentService');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function buildApp(service) {
    const app = express();
    app.use('/api/patient/visits', createPatientVisitsRouter({ service, verifyPatientToken: patientAuth, logger }));
    return app;
}

describe('patient visits routes', () => {
    beforeEach(() => jest.clearAllMocks());

    test.each([
        '/api/patient/visits',
        '/api/patient/visits/DRD1700/bill'
    ])('GET %s requires a patient session', async url => {
        expect((await request(buildApp({})).get(url)).status).toBe(401);
    });

    test('list reads the session patient only and is never cached', async () => {
        const service = { listVisits: jest.fn().mockResolvedValue([{ mr_id: 'DRD1700', bill: null }]) };
        const res = await request(buildApp(service)).get('/api/patient/visits?patient_id=P9999').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, count: 1, data: [{ mr_id: 'DRD1700', bill: null }] });
        expect(service.listVisits).toHaveBeenCalledWith('P0001');
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers.pragma).toBe('no-cache');
        expect(res.headers.expires).toBe('0');
    });

    test("another patient's visit is a 404 with no-store headers", async () => {
        const service = { getVisitBill: jest.fn().mockRejectedValue(new PremiumError('VISIT_NOT_FOUND', 'Kunjungan tidak ditemukan', 404)) };
        const res = await request(buildApp(service)).get('/api/patient/visits/DRD0001/bill').set('x-test-patient', 'P0002');
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ success: false, code: 'VISIT_NOT_FOUND', message: 'Kunjungan tidak ditemukan' });
        expect(service.getVisitBill).toHaveBeenCalledWith('P0002', 'DRD0001');
        expect(res.headers['cache-control']).toMatch(/no-store/);
    });

    test('unexpected errors answer 500 without leaking the message', async () => {
        const service = { listVisits: jest.fn().mockRejectedValue(new Error('db down')) };
        const res = await request(buildApp(service)).get('/api/patient/visits').set('x-test-patient', 'P0001');
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/db down/);
    });
});

describe('PatientVisitHistory service', () => {
    function build({ record, billing, items = [], additional = [], usable = 0, usage = new Map() }) {
        const db = {
            query: jest.fn(async sql => {
                if (/FROM sunday_clinic_records/.test(sql)) return [record ? [record] : []];
                if (/FROM sunday_clinic_billing_items/.test(sql)) return [items];
                if (/FROM sunday_clinic_billings/.test(sql)) return [billing ? [billing] : []];
                if (/FROM sunday_clinic_additional_billings/.test(sql)) return [additional];
                throw new Error(`unexpected sql ${sql}`);
            })
        };
        const prepay = {
            usableLiveSaldo: jest.fn().mockResolvedValue(usable),
            billAmounts: jest.fn((row, saldo) => {
                const total = Math.ceil(Number(row.total) || 0);
                return { total, saldoUsed: Math.min(total, saldo), amountDue: Math.max(0, total - saldo) };
            }),
            getBillForPatient: jest.fn().mockResolvedValue({
                mr_id: 'DRD1700', status: billing && billing.status, paid_at: billing && billing.paid_at, total_idr: 100000,
                saldo_used_idr: 30000, amount_due_idr: 70000, paid_order: null
            }),
            getAdditionalBillForPatient: jest.fn(async (p, mr, id) => ({ additional_billing_id: id }))
        };
        const ledger = { getUsageForBillings: jest.fn().mockResolvedValue(usage) };
        return { db, prepay, ledger, service: createPatientVisitHistory({ db, prepay, ledger, logger }) };
    }

    test('unknown or foreign visit is VISIT_NOT_FOUND and the lookup is scoped to the patient', async () => {
        const { db, service } = build({ record: null });
        await expect(service.getVisitBill('P0002', 'DRD0001')).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND', status: 404 });
        expect(db.query.mock.calls[0][1]).toEqual(['DRD0001', 'P0002']);
    });

    test('a draft main bill shows only the draft status and hides additional bills', async () => {
        const { service, prepay } = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'draft', total: 100000 }
        });
        const data = await service.getVisitBill('P0001', 'DRD1700');
        expect(data).toEqual({ mr_id: 'DRD1700', main: { status: 'draft' }, additional: [] });
        expect(prepay.getAdditionalBillForPatient).not.toHaveBeenCalled();
    });

    test('a visit at another location has no bill', async () => {
        const { service, db } = build({ record: { mr_id: 'DRD1701', visit_location: 'rsia_melinda' } });
        expect(await service.getVisitBill('P0001', 'DRD1701')).toEqual({ mr_id: 'DRD1701', main: null, additional: [] });
        expect(db.query).toHaveBeenCalledTimes(1);
    });

    test('a cancelled main bill shows items and total without saldo or amount due', async () => {
        const { service, prepay } = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'cancelled', portal_shown_at: 'ts', total: '100000.40' },
            items: [{ item_name: 'Konsul', quantity: 1, price: '50000.20', total: '50000.20' }]
        });
        const data = await service.getVisitBill('P0001', 'DRD1700');
        expect(data.main).toEqual({
            status: 'cancelled', status_label: 'Dibatalkan', total_idr: 100001,
            items: [{ name: 'Konsul', quantity: 1, price_idr: 50001, total_idr: 50001 }]
        });
        expect(prepay.getBillForPatient).not.toHaveBeenCalled();
    });

    test('a confirmed main bill reuses getBillForPatient amounts; additional bills come from the service', async () => {
        const { service, prepay } = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'confirmed', portal_shown_at: 'ts', total: 100000 },
            items: [{ item_name: 'USG', quantity: 2, price: 50000, total: 100000 }],
            additional: [{ id: 5 }, { id: 6 }]
        });
        const data = await service.getVisitBill('P0001', 'DRD1700');
        expect(data.main).toMatchObject({
            status: 'confirmed', total_idr: 100000, saldo_used_idr: 30000, amount_due_idr: 70000, payment_method_label: null,
            items: [{ name: 'USG', quantity: 2, price_idr: 50000, total_idr: 100000 }]
        });
        expect(prepay.getAdditionalBillForPatient.mock.calls.map(call => call.slice(0, 3))).toEqual([
            ['P0001', 'DRD1700', 5], ['P0001', 'DRD1700', 6]
        ]);
        expect(data.additional).toEqual([
            expect.objectContaining({ additional_billing_id: 5 }),
            expect.objectContaining({ additional_billing_id: 6 })
        ]);
    });

    test('a paid main bill shows the saldo actually spent from the ledger and nothing due', async () => {
        const { service } = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'paid', total: 100000, paid_at: '2026-12-05 10:00:00' },
            usage: new Map([['7', { used_idr: 100000 }]])
        });
        const data = await service.getVisitBill('P0001', 'DRD1700');
        expect(data.main).toMatchObject({ status: 'paid', saldo_used_idr: 100000, amount_due_idr: 0 });
    });

    test('list builds summaries per visit and only for Klinik Privat', async () => {
        const db = {
            query: jest.fn(async sql => {
                if (/FROM sunday_clinic_records/.test(sql)) {
                    return [[
                        { mr_id: 'DRD3', mr_category: 'obstetri', visit_location: 'klinik_private', status: 'finalized', visit_date: 'd3' },
                        { mr_id: 'DRD2', mr_category: 'obstetri', visit_location: 'rsia_melinda', status: 'finalized', visit_date: 'd2' },
                        { mr_id: 'DRD1', mr_category: 'ginekologi', visit_location: 'klinik_private', status: 'finalized', visit_date: 'd1' }
                    ]];
                }
                if (/FROM sunday_clinic_billings/.test(sql)) return [[{ mr_id: 'DRD3', total: 100000, status: 'confirmed', portal_shown_at: 'ts', paid_at: null }]];
                if (/FROM sunday_clinic_additional_billings/.test(sql)) return [[{ mr_id: 'DRD3', status: 'confirmed', portal_shown_at: 'ts' }, { mr_id: 'DRD3', status: 'paid' }, { mr_id: 'DRD3', status: 'cancelled', portal_shown_at: 'ts' }, { mr_id: 'DRD3', status: 'confirmed', portal_shown_at: null }]];
                throw new Error('unexpected');
            })
        };
        const prepay = {
            usableLiveSaldo: jest.fn().mockResolvedValue(40000),
            billAmounts: (row, saldo) => ({ total: row.total, saldoUsed: saldo, amountDue: row.total - saldo })
        };
        const service = createPatientVisitHistory({ db, prepay, ledger: {}, logger });
        const list = await service.listVisits('P0001');
        expect(list.map(v => v.mr_id)).toEqual(['DRD3', 'DRD2', 'DRD1']);
        expect(list[0].bill).toEqual({ status: 'confirmed', status_label: 'Belum dibayar', payment_label: null, total_idr: 100000, amount_due_idr: 60000, paid_at: null, additional_count: 2, additional_unpaid_count: 1 });
        expect(list[1].bill).toBeNull();
        expect(list[2].bill).toBeNull();
        expect(list[1]).toMatchObject({ location_short: 'RSIA Melinda', location_color: '#e91e63' });
        expect(db.query.mock.calls[0][1]).toEqual(['P0001']);
        expect(db.query.mock.calls[1][1][1]).toEqual(['DRD3', 'DRD1']);
    });
    test('the main bill detail carries va_allowed/va_reason from getBillForPatient (M1)', async () => {
        const { service, prepay } = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'confirmed', portal_shown_at: 'ts', total: 100000 }
        });
        prepay.getBillForPatient.mockResolvedValue({
            mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', paid_at: null, total_idr: 100000, saldo_used_idr: 0, amount_due_idr: 100000,
            va_allowed: false, va_reason: 'other_bill_va_open', paid_order: null
        });
        const data = await service.getVisitBill('P0001', 'DRD1700');
        expect(data.main).toMatchObject({ va_allowed: false, va_reason: 'other_bill_va_open' });

        prepay.getBillForPatient.mockResolvedValue({
            mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', paid_at: null, total_idr: 100000, saldo_used_idr: 0, amount_due_idr: 100000,
            va_allowed: true, va_reason: null, paid_order: null
        });
        expect((await service.getVisitBill('P0001', 'DRD1700')).main).toMatchObject({ va_allowed: true, va_reason: null });
    });

    test('payment_method_label names the VA only when that VA paid the bill (M3)', async () => {
        const paidAt = '2026-12-05T03:00:00.000Z';
        const viaVa = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'paid', total: 100000, paid_at: paidAt }
        });
        viaVa.prepay.getBillForPatient.mockResolvedValue({
            mr_id: 'DRD1700', status: 'paid', paid_at: paidAt, total_idr: 100000, saldo_used_idr: 100000, amount_due_idr: 0,
            va_allowed: false, va_reason: 'paid',
            paid_order: { method_label: 'VA BNI', paid_at: '2026-12-05T02:59:59.500Z' }
        });
        expect((await viaVa.service.getVisitBill('P0001', 'DRD1700')).main.payment_method_label).toBe('VA BNI');

        // Bill paid in cash first, the VA was paid an hour later: the VA only became saldo.
        const cashFirst = build({
            record: { mr_id: 'DRD1700', visit_location: 'klinik_private' },
            billing: { id: 7, status: 'paid', total: 100000, paid_at: paidAt }
        });
        cashFirst.prepay.getBillForPatient.mockResolvedValue({
            mr_id: 'DRD1700', status: 'paid', paid_at: paidAt, total_idr: 100000, saldo_used_idr: 0, amount_due_idr: 0,
            va_allowed: false, va_reason: 'paid',
            paid_order: { method_label: 'VA BNI', paid_at: '2026-12-05T04:00:00.000Z' }
        });
        expect((await cashFirst.service.getVisitBill('P0001', 'DRD1700')).main.payment_method_label).toBeNull();
    });

    test('list previews the full usable saldo per bill, same as the bill detail and VA page', async () => {
        const db = {
            query: jest.fn(async sql => {
                if (/FROM sunday_clinic_records/.test(sql)) {
                    return [[
                        { mr_id: 'DRD3', visit_location: 'klinik_private', status: 'finalized', visit_date: 'd3' },
                        { mr_id: 'DRD2', visit_location: 'klinik_private', status: 'finalized', visit_date: 'd2' },
                        { mr_id: 'DRD1', visit_location: 'klinik_private', status: 'finalized', visit_date: 'd1' }
                    ]];
                }
                if (/FROM sunday_clinic_billings/.test(sql)) {
                    return [[
                        { mr_id: 'DRD3', total: '50000.40', status: 'confirmed', portal_shown_at: 'ts', paid_at: null },
                        { mr_id: 'DRD2', total: 80000, status: 'paid', paid_at: 'p2' },
                        { mr_id: 'DRD1', total: 60000, status: 'confirmed', portal_shown_at: 'ts', paid_at: null }
                    ]];
                }
                if (/FROM sunday_clinic_additional_billings/.test(sql)) return [[]];
                throw new Error('unexpected');
            })
        };
        const prepay = {
            usableLiveSaldo: jest.fn().mockResolvedValue(80000),
            billAmounts: (row, saldo) => {
                const total = Math.ceil(Number(row.total) || 0);
                return { total, saldoUsed: Math.min(total, saldo), amountDue: Math.max(0, total - saldo) };
            }
        };
        const list = await createPatientVisitHistory({ db, prepay: { ...prepay, getBillForPatient: jest.fn() }, ledger: { getUsageForBillings: async () => new Map() }, logger }).listVisits('P0001');
        // Each confirmed bill previews all 80.000 (whichever is paid first spends it), matching getVisitBill.
        expect(list.find(v => v.mr_id === 'DRD1').bill).toMatchObject({ total_idr: 60000, amount_due_idr: 0 });
        expect(list.find(v => v.mr_id === 'DRD3').bill).toMatchObject({ total_idr: 50001, amount_due_idr: 0 });
        expect(list.find(v => v.mr_id === 'DRD2').bill).toMatchObject({ status: 'paid', total_idr: 80000, amount_due_idr: 0 });
        expect(prepay.usableLiveSaldo).toHaveBeenCalledTimes(1);
    });
});

describe('PatientVisitHistory: bills are shown only after the first invoice print', () => {
    const record = { mr_id: 'DRD1700', visit_location: 'klinik_private' };
    function build({ billing, additional = [] }) {
        const db = {
            query: jest.fn(async sql => {
                if (/FROM sunday_clinic_records/.test(sql)) return [[{ ...record, mr_category: 'obstetri', status: 'finalized', visit_date: 'd' }]];
                if (/FROM sunday_clinic_billing_items/.test(sql)) return [[]];
                if (/FROM sunday_clinic_billings/.test(sql)) return [billing ? [billing] : []];
                if (/FROM sunday_clinic_additional_billings/.test(sql)) return [additional];
                throw new Error(`unexpected sql ${sql}`);
            })
        };
        const prepay = {
            usableLiveSaldo: jest.fn().mockResolvedValue(0),
            billAmounts: (row, saldo) => ({ total: Math.ceil(Number(row.total) || 0), saldoUsed: 0, amountDue: Math.ceil(Number(row.total) || 0) }),
            getBillForPatient: jest.fn(),
            getAdditionalBillForPatient: jest.fn(async (p, mr, id) => ({ additional_billing_id: id }))
        };
        return { db, prepay, service: createPatientVisitHistory({ db, prepay, ledger: { getUsageForBillings: async () => new Map() }, logger }) };
    }

    test('list: a confirmed main bill that was not printed has no bill summary; its additional bills are not counted', async () => {
        const { service, db } = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'confirmed', paid_at: null, portal_shown_at: null },
            additional: [{ mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: null }]
        });
        const list = await service.listVisits('P0001');
        expect(list[0].bill).toBeNull();
        expect(db.query.mock.calls.some(call => /portal_shown_at/.test(call[0]))).toBe(true);
    });

    test('list: only shown additional bills are counted; a paid main bill is shown even without the marker', async () => {
        const { service } = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'paid', paid_at: 'p', portal_shown_at: null },
            additional: [
                { mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts' },
                { mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: null },
                { mr_id: 'DRD1700', status: 'paid', portal_shown_at: null }
            ]
        });
        const list = await service.listVisits('P0001');
        expect(list[0].bill).toMatchObject({ status: 'paid', additional_count: 2, additional_unpaid_count: 1 });
    });

    test('bill detail: a confirmed or cancelled main bill that was not printed is a draft and hides additional bills', async () => {
        for (const status of ['confirmed', 'cancelled']) {
            const { service, prepay } = build({ billing: { id: 7, mr_id: 'DRD1700', total: 100000, status, portal_shown_at: null } });
            expect(await service.getVisitBill('P0001', 'DRD1700')).toEqual({ mr_id: 'DRD1700', main: { status: 'draft' }, additional: [] });
            expect(prepay.getBillForPatient).not.toHaveBeenCalled();
            expect(prepay.getAdditionalBillForPatient).not.toHaveBeenCalled();
        }
    });
});

describe('patient invoice routes', () => {
    test.each([
        '/api/patient/visits/DRD1700/invoice',
        '/api/patient/visits/DRD1700/additional/5/invoice'
    ])('GET %s requires a patient session', async url => {
        expect((await request(buildApp({})).get(url)).status).toBe(401);
    });

    test('main invoice: session patient only, JSON with downloadUrl, never cached', async () => {
        const service = { getVisitInvoice: jest.fn().mockResolvedValue({ downloadUrl: 'https://r2/signed', filename: 'DRD1700inv.pdf' }) };
        const res = await request(buildApp(service)).get('/api/patient/visits/DRD1700/invoice?patient_id=P9999').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, downloadUrl: 'https://r2/signed', filename: 'DRD1700inv.pdf' });
        expect(service.getVisitInvoice).toHaveBeenCalledWith('P0001', 'DRD1700', null);
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers.pragma).toBe('no-cache');
    });

    test('additional invoice passes the numeric id', async () => {
        const service = { getVisitInvoice: jest.fn().mockResolvedValue({ downloadUrl: 'u', filename: 'f.pdf' }) };
        const res = await request(buildApp(service)).get('/api/patient/visits/DRD1700/additional/5/invoice').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(service.getVisitInvoice).toHaveBeenCalledWith('P0001', 'DRD1700', 5);
    });

    test('a non-numeric additional id is a 404 without calling the service', async () => {
        const service = { getVisitInvoice: jest.fn() };
        const res = await request(buildApp(service)).get('/api/patient/visits/DRD1700/additional/abc/invoice').set('x-test-patient', 'P0001');
        expect(res.status).toBe(404);
        expect(service.getVisitInvoice).not.toHaveBeenCalled();
    });

    test("another patient's bill is a 404", async () => {
        const service = { getVisitInvoice: jest.fn().mockRejectedValue(new PremiumError('VISIT_NOT_FOUND', 'Kunjungan tidak ditemukan', 404)) };
        const res = await request(buildApp(service)).get('/api/patient/visits/DRD0001/invoice').set('x-test-patient', 'P0002');
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ success: false, code: 'VISIT_NOT_FOUND' });
    });
});

describe('PatientVisitHistory.getVisitInvoice', () => {
    const SHOWN = new Date('2026-12-10T09:00:00');
    const ITEM = { id: 1, item_name: 'USG', quantity: 1, price: 100000, total: 100000, item_data: '{"x":1}' };
    function build({ record = { mr_id: 'DRD1700', visit_location: 'klinik_private' }, billing, additional = null } = {}) {
        const state = { billing, additional, items: [ITEM], now: new Date(2026, 11, 10, 9, 0, 0) };
        const db = {
            query: jest.fn(async sql => {
                const query = String(sql).replace(/\s+/g, ' ');
                if (/^\s*(UPDATE|INSERT|DELETE)/i.test(query)) throw new Error(`write not allowed: ${query}`);
                if (query.includes('FROM sunday_clinic_records')) return [record ? [record] : []];
                if (query.includes('FROM sunday_clinic_additional_billing_items')) return [[{ id: 1, item_name: 'Obat', quantity: 1, price: 20000, total: 20000, item_data: '{"a":1}' }]];
                if (query.includes('FROM sunday_clinic_additional_billings')) return [state.additional ? [state.additional] : []];
                if (query.includes('FROM sunday_clinic_billing_items')) return [state.items];
                if (query.includes('FROM sunday_clinic_billings')) return [state.billing ? [state.billing] : []];
                if (query.includes('FROM patients')) return [[{ full_name: 'Test Pasien', birth_date: '1990-01-01', phone: '08' }]];
                throw new Error(`unexpected sql ${query}`);
            })
        };
        const pdfGenerator = { generateInvoice: jest.fn(async (bill, patient, rec) => ({ r2Key: `invoices/10122026/${rec.invoiceReference || rec.mrId}inv-${bill.updated_at}.pdf`, filename: `${rec.invoiceReference || rec.mrId}inv.pdf` })) };
        const r2Storage = { getSignedDownloadUrl: jest.fn(async (key, ttl) => `https://signed/${key}?ttl=${ttl}`) };
        const forBilling = jest.fn(async () => ({ mode: 'preview', deduct_idr: 30000 }));
        const service = createPatientVisitHistory({ db, prepay: {}, ledger: {}, logger, pdfGenerator, r2Storage, forBilling, now: () => state.now });
        return { db, state, pdfGenerator, r2Storage, forBilling, service };
    }
    const mainBill = extra => ({ id: 7, mr_id: 'DRD1700', patient_id: 'P0001', total: 100000, status: 'confirmed', portal_shown_at: SHOWN, updated_at: 'u1', ...extra });

    test('own shown bill: generated once from current data, repeat views reuse the file; nothing is written', async () => {
        const { db, service, pdfGenerator, r2Storage, forBilling } = build({ billing: mainBill() });
        const first = await service.getVisitInvoice('P0001', 'DRD1700');
        const second = await service.getVisitInvoice('P0001', 'DRD1700');
        expect(first).toEqual({ downloadUrl: 'https://signed/invoices/10122026/DRD1700inv-u1.pdf?ttl=3600', filename: 'DRD1700inv.pdf' });
        expect(second).toEqual(first);
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(1);
        const [bill, patient, rec] = pdfGenerator.generateInvoice.mock.calls[0];
        expect(bill).toMatchObject({ id: 7, status: 'confirmed', items: [expect.objectContaining({ item_name: 'USG', item_data: { x: 1 } })] });
        expect(patient).toEqual({ fullName: 'Test Pasien', birthDate: '1990-01-01', phone: '08' });
        expect(rec).toMatchObject({ mrId: 'DRD1700', status: 'confirmed', prepay: { mode: 'preview', deduct_idr: 30000 } });
        expect(rec.invoiceTitle).toBeUndefined();
        expect(Object.keys(rec)).not.toEqual(expect.arrayContaining(['qris']));
        expect(forBilling).toHaveBeenCalledWith(db, expect.objectContaining({ id: 7 }));
        expect(r2Storage.getSignedDownloadUrl).toHaveBeenCalledTimes(2);
        expect(db.query.mock.calls.some(call => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(call[0]))).toBe(false);
        // Every bill lookup is scoped to the session patient.
        const billQuery = db.query.mock.calls.find(call => /FROM sunday_clinic_billings/.test(call[0]));
        expect(billQuery[1]).toEqual(['DRD1700', 'P0001']);
    });

    test('a bill paid by QRIS: the PDF gets the online part (label without bracket note, amount)', async () => {
        const paidAt = new Date('2026-12-10T03:25:01');
        const { db, service, pdfGenerator } = build({ billing: mainBill({ status: 'paid', paid_at: paidAt }) });
        const prepay = { getBillForPatient: jest.fn(async () => ({ paid_order: { method_label: 'VA Maybank (bisa dari bank lain)', amount_idr: 30000, paid_at: paidAt } })) };
        const withPrepay = createPatientVisitHistory({ db, prepay, ledger: {}, logger, pdfGenerator,
            r2Storage: { getSignedDownloadUrl: async key => key }, forBilling: async () => ({ mode: 'used', deduct_idr: 30000, remaining_due_idr: 0 }), now: () => new Date(2026, 11, 10, 9) });
        await withPrepay.getVisitInvoice('P0001', 'DRD1700');
        const rec = pdfGenerator.generateInvoice.mock.calls[0][2];
        expect(rec.prepay).toEqual({ mode: 'used', deduct_idr: 30000, remaining_due_idr: 0, online: { label: 'VA Maybank', amount: 30000 } });
        expect(prepay.getBillForPatient).toHaveBeenCalledWith('P0001', 'DRD1700');
        // The bill row must carry paid_at, or the order can never be matched to it.
        expect(db.query.mock.calls.find(call => /FROM sunday_clinic_billings/.test(call[0]))[0]).toMatch(/paid_at/);
    });

    test('a changed bill (status or updated_at) builds a new PDF', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill() });
        await service.getVisitInvoice('P0001', 'DRD1700');
        state.billing = mainBill({ status: 'paid', updated_at: 'u2' });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(2);
        expect(pdfGenerator.generateInvoice.mock.calls[1][2]).toMatchObject({ status: 'paid' });
    });

    test('a saldo change alone (bill row unchanged) builds a new PDF with the new deduction', async () => {
        const { service, pdfGenerator, forBilling } = build({ billing: mainBill() });
        await service.getVisitInvoice('P0001', 'DRD1700');
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(1);
        forBilling.mockResolvedValue({ mode: 'preview', deduct_idr: 80000 });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(2);
        expect(pdfGenerator.generateInvoice.mock.calls[1][2].prepay).toEqual({ mode: 'preview', deduct_idr: 80000 });
    });

    test('items swapped with the same updated_at and total build a new PDF', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill() });
        await service.getVisitInvoice('P0001', 'DRD1700');
        state.items = [{ id: 2, item_name: 'Konsul', quantity: 2, price: 50000, total: 100000, item_data: '{}' }];
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(2);
        expect(pdfGenerator.generateInvoice.mock.calls[1][0].items).toEqual([expect.objectContaining({ id: 2, item_name: 'Konsul' })]);
    });

    test('the same WIB day reuses the PDF; the next day builds a new one (the PDF prints the date)', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill() });
        await service.getVisitInvoice('P0001', 'DRD1700');
        state.now = new Date(2026, 11, 10, 23, 59, 0);
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(1);
        state.now = new Date(2026, 11, 11, 0, 1, 0);
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(2);
    });

    test('bad item_data JSON is logged and printed with empty data', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill() });
        state.items = [{ ...ITEM, item_data: '{bad' }];
        logger.warn.mockClear();
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice.mock.calls[0][0].items[0].item_data).toEqual({});
        expect(logger.warn).toHaveBeenCalledWith('Patient invoice: bad item_data JSON', expect.objectContaining({ kind: 'main', billId: 7, itemId: 1 }));
    });

    test("another patient's visit is VISIT_NOT_FOUND", async () => {
        const { service, pdfGenerator } = build({ record: null, billing: mainBill() });
        await expect(service.getVisitInvoice('P0002', 'DRD1700')).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND', status: 404 });
        expect(pdfGenerator.generateInvoice).not.toHaveBeenCalled();
    });

    test('draft, confirmed-but-unprinted and missing bills are BILL_NOT_FOUND', async () => {
        for (const billing of [mainBill({ status: 'draft' }), mainBill({ portal_shown_at: null }), mainBill({ status: 'cancelled', portal_shown_at: null }), null]) {
            const { service, pdfGenerator } = build({ billing });
            await expect(service.getVisitInvoice('P0001', 'DRD1700')).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
            expect(pdfGenerator.generateInvoice).not.toHaveBeenCalled();
        }
    });

    test('a visit at another location has no invoice', async () => {
        const { service } = build({ record: { mr_id: 'DRD1700', visit_location: 'rsia_melinda' }, billing: mainBill() });
        await expect(service.getVisitInvoice('P0001', 'DRD1700')).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
    });

    test('a shown cancelled bill and a paid bill without the marker are allowed', async () => {
        const cancelled = build({ billing: mainBill({ status: 'cancelled', cancellation_reason: 'salah input', cancelled_by_name: 'Kasir' }) });
        await cancelled.service.getVisitInvoice('P0001', 'DRD1700');
        expect(cancelled.pdfGenerator.generateInvoice.mock.calls[0][2]).toMatchObject({ status: 'cancelled', cancellation_reason: 'salah input', cancelled_by_name: 'Kasir' });

        const paid = build({ billing: mainBill({ status: 'paid', portal_shown_at: null }) });
        await expect(paid.service.getVisitInvoice('P0001', 'DRD1700')).resolves.toMatchObject({ filename: 'DRD1700inv.pdf' });
    });

    test('additional bill: title and reference like the staff print, no prepay, scoped to the patient', async () => {
        const { db, service, pdfGenerator, forBilling } = build({
            billing: mainBill({ status: 'paid' }),
            additional: { id: 5, mr_id: 'DRD1700', patient_id: 'P0001', reference_number: 'DRD1700-T1', status: 'confirmed', portal_shown_at: SHOWN, updated_at: 'a1', total: 20000 }
        });
        const result = await service.getVisitInvoice('P0001', 'DRD1700', 5);
        expect(result.filename).toBe('DRD1700-T1inv.pdf');
        const [bill, , rec] = pdfGenerator.generateInvoice.mock.calls[0];
        expect(bill.items).toEqual([expect.objectContaining({ item_name: 'Obat', item_data: { a: 1 } })]);
        expect(rec).toMatchObject({ mrId: 'DRD1700', invoiceReference: 'DRD1700-T1', invoiceTitle: 'Invoice Tagihan Tambahan', status: 'confirmed' });
        expect(rec.prepay).toBeUndefined();
        expect(forBilling).not.toHaveBeenCalled();
        const query = db.query.mock.calls.find(call => /FROM sunday_clinic_additional_billings/.test(call[0]));
        expect(query[1]).toEqual([5, 'DRD1700', 'P0001']);
    });

    test('additional bill not yet printed (or draft, or missing) is BILL_NOT_FOUND', async () => {
        for (const additional of [
            { id: 5, reference_number: 'R', status: 'confirmed', portal_shown_at: null, updated_at: 'a1' },
            { id: 5, reference_number: 'R', status: 'draft', portal_shown_at: SHOWN, updated_at: 'a1' },
            null
        ]) {
            const { service, pdfGenerator } = build({ billing: mainBill({ status: 'paid' }), additional });
            await expect(service.getVisitInvoice('P0001', 'DRD1700', 5)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
            expect(pdfGenerator.generateInvoice).not.toHaveBeenCalled();
        }
    });

    test('main and additional with the same id and status do not share a cache entry', async () => {
        const { service, pdfGenerator } = build({
            billing: mainBill({ id: 5, updated_at: 'same' }),
            additional: { id: 5, reference_number: 'R', status: 'confirmed', portal_shown_at: SHOWN, updated_at: 'same' }
        });
        await service.getVisitInvoice('P0001', 'DRD1700');
        await service.getVisitInvoice('P0001', 'DRD1700', 5);
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(2);
    });

    test('the cache is bounded: the oldest entry is dropped beyond 500', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill({ updated_at: 'v0' }) });
        await service.getVisitInvoice('P0001', 'DRD1700');
        for (let i = 1; i <= 500; i += 1) {
            state.billing = mainBill({ updated_at: `v${i}` });
            await service.getVisitInvoice('P0001', 'DRD1700');
        }
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(501);
        // v500 is still cached, v0 was dropped.
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(501);
        state.billing = mainBill({ updated_at: 'v0' });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateInvoice).toHaveBeenCalledTimes(502);
    });
});
