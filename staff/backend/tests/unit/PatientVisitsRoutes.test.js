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

    test('list: unpaid_bill points at the main bill first, then the lowest shown unpaid additional bill', async () => {
        const mainUnpaid = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'confirmed', paid_at: null, portal_shown_at: 'ts' },
            additional: [{ mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', additional_billing_id: 4 }]
        });
        expect((await mainUnpaid.service.listVisits('P0001'))[0].unpaid_bill).toEqual({ mr_id: 'DRD1700', additional_billing_id: null });

        const additionalUnpaid = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'paid', paid_at: 'p', portal_shown_at: 'ts' },
            additional: [
                { mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', additional_billing_id: 9 },
                { mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: null, additional_billing_id: 2 },
                { mr_id: 'DRD1700', status: 'paid', portal_shown_at: 'ts', additional_billing_id: 1 },
                { mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', additional_billing_id: 5 }
            ]
        });
        expect((await additionalUnpaid.service.listVisits('P0001'))[0].unpaid_bill).toEqual({ mr_id: 'DRD1700', additional_billing_id: 5 });

        const allPaid = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'paid', paid_at: 'p', portal_shown_at: 'ts' },
            additional: [{ mr_id: 'DRD1700', status: 'paid', portal_shown_at: 'ts', additional_billing_id: 3 }]
        });
        expect((await allPaid.service.listVisits('P0001'))[0].unpaid_bill).toBeNull();

        const notShown = build({
            billing: { mr_id: 'DRD1700', total: 100000, status: 'confirmed', paid_at: null, portal_shown_at: null },
            additional: [{ mr_id: 'DRD1700', status: 'confirmed', portal_shown_at: 'ts', additional_billing_id: 4 }]
        });
        expect((await notShown.service.listVisits('P0001'))[0].unpaid_bill).toBeNull();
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


describe('PatientVisitHistory.getVisitInvoice (one combined PDF per visit)', () => {
    const SHOWN = new Date('2026-12-10T09:00:00');
    const ITEM = { id: 1, item_type: 'tindakan', item_name: 'USG', quantity: 1, price: 100000, total: 100000, item_data: '{"x":1}' };
    const mainBill = extra => ({ id: 7, mr_id: 'DRD1700', patient_id: 'P0001', total: 100000, status: 'confirmed', portal_shown_at: SHOWN, updated_at: 'u1', payment_method: null, ...extra });
    const additionalBill = (id, extra) => ({ id, parent_billing_id: 7, mr_id: 'DRD1700', patient_id: 'P0001', reference_number: `DRD1700-T${String(id).padStart(2, '0')}`, total: 20000, status: 'confirmed', portal_shown_at: SHOWN, updated_at: `a${id}`, payment_method: null, ...extra });

    function build({ record = { mr_id: 'DRD1700', visit_location: 'klinik_private', visit_date: new Date(2026, 11, 10, 8) }, billing, additional = [] } = {}) {
        const state = { billing, additional, items: [ITEM], now: new Date(2026, 11, 10, 9, 0, 0) };
        const db = {
            query: jest.fn(async (sql, params) => {
                const query = String(sql).replace(/\s+/g, ' ');
                if (/^\s*(UPDATE|INSERT|DELETE)/i.test(query)) throw new Error(`write not allowed: ${query}`);
                if (query.includes('FROM sunday_clinic_records')) return [record ? [record] : []];
                if (query.includes('FROM sunday_clinic_additional_billing_items')) {
                    return [[{ id: 10 + params[0], item_type: 'obat', item_name: `Obat ${params[0]}`, quantity: 1, price: 20000, total: 20000, item_data: '{"a":1}' }]];
                }
                if (query.includes('FROM sunday_clinic_additional_billings ab')) {
                    const row = state.additional.find(entry => entry.id === params[0]);
                    return [row ? [row] : []];
                }
                if (query.includes('FROM sunday_clinic_additional_billings')) {
                    // List query: the SQL carries the visibility rule; emulate it here.
                    const visible = state.additional.filter(row => ['confirmed', 'paid'].includes(row.status)
                        && (row.status === 'paid' || row.portal_shown_at));
                    return [visible.map(row => ({ id: row.id }))];
                }
                if (query.includes('FROM sunday_clinic_billing_items')) return [state.items];
                if (query.includes('FROM sunday_clinic_billings')) return [state.billing ? [state.billing] : []];
                if (query.includes('FROM patients')) return [[{ full_name: 'Test Pasien', birth_date: '1990-01-01', phone: '08' }]];
                throw new Error(`unexpected sql ${query}`);
            })
        };
        const pdfGenerator = {
            generateInvoice: jest.fn(),
            generateVisitInvoice: jest.fn(async visit => ({ r2Key: `invoices/10122026/${visit.mrId}-kunjungan-${pdfGenerator.generateVisitInvoice.mock.calls.length}.pdf`, filename: `${visit.mrId}-kunjungan-inv.pdf` }))
        };
        const r2Storage = { getSignedDownloadUrl: jest.fn(async (key, ttl) => `https://signed/${key}?ttl=${ttl}`) };
        const forBilling = jest.fn(async () => ({ mode: 'none', deduct_idr: 0 }));
        const prepay = {
            getBillForPatient: jest.fn(async () => ({ paid_order: null })),
            getAdditionalBillForPatient: jest.fn(async (p, mr, id) => {
                const row = state.additional.find(entry => entry.id === id);
                return { status: row.status, paid_at: row.paid_at || null, payment_method: row.payment_method || null, saldo_used_idr: row.saldo_used || 0, paid_order: row.paid_order || null };
            })
        };
        const service = createPatientVisitHistory({ db, prepay, ledger: {}, logger, pdfGenerator, r2Storage, forBilling, now: () => state.now });
        return { db, state, pdfGenerator, r2Storage, forBilling, prepay, service };
    }
    const sectionsOf = pdfGenerator => pdfGenerator.generateVisitInvoice.mock.calls[0][0].sections;

    test('paid main + paid additional + cancelled + unshown additional: two sections, nothing written, scoped to the patient', async () => {
        const { db, service, pdfGenerator, r2Storage } = build({
            billing: mainBill({ status: 'paid', payment_method: 'cash', paid_at: new Date(2026, 11, 10, 10) }),
            additional: [
                additionalBill(1, { status: 'paid', payment_method: 'saldo', saldo_used: 20000, paid_at: new Date(2026, 11, 10, 11) }),
                additionalBill(2, { status: 'cancelled' }),
                additionalBill(3, { portal_shown_at: null })
            ]
        });
        const result = await service.getVisitInvoice('P0001', 'DRD1700');
        expect(result).toEqual({ downloadUrl: 'https://signed/invoices/10122026/DRD1700-kunjungan-1.pdf?ttl=3600', filename: 'DRD1700-kunjungan-inv.pdf' });
        expect(pdfGenerator.generateInvoice).not.toHaveBeenCalled();
        const [visit, patient] = pdfGenerator.generateVisitInvoice.mock.calls[0];
        expect(patient).toEqual({ fullName: 'Test Pasien', birthDate: '1990-01-01', phone: '08' });
        expect(visit).toMatchObject({ mrId: 'DRD1700', grandTotal: 120000 });
        expect(visit.visitDate).toEqual(new Date(2026, 11, 10, 8));
        expect(visit.sections).toEqual([
            {
                title: 'Tagihan Utama', reference: 'DRD1700', status: 'paid', total: 100000, saldoUsed: 0,
                paymentLabel: 'Tunai', paidAt: new Date(2026, 11, 10, 10),
                items: [{ name: 'USG', qty: 1, subtotal: 100000 }]
            },
            {
                title: 'Tagihan Tambahan T01', reference: 'DRD1700-T01', status: 'paid', total: 20000, saldoUsed: 20000,
                paymentLabel: 'Saldo', paidAt: new Date(2026, 11, 10, 11),
                items: [{ name: 'Obat 1', qty: 1, subtotal: 20000 }]
            }
        ]);
        expect(r2Storage.getSignedDownloadUrl).toHaveBeenCalledWith('invoices/10122026/DRD1700-kunjungan-1.pdf', 3600);
        expect(db.query.mock.calls.some(call => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(call[0]))).toBe(false);
        const billQuery = db.query.mock.calls.find(call => /FROM sunday_clinic_billings/.test(call[0]));
        expect(billQuery[1]).toEqual(['DRD1700', 'P0001']);
        const listQuery = db.query.mock.calls.find(call => /FROM sunday_clinic_additional_billings\s+WHERE/.test(call[0]));
        expect(listQuery[0]).toMatch(/portal_shown_at IS NOT NULL/);
        expect(listQuery[1]).toEqual(['DRD1700', 'P0001']);
    });

    test('a confirmed, shown additional bill is a "Belum dibayar" section even when the main bill is unpaid', async () => {
        const { service, pdfGenerator } = build({ billing: mainBill(), additional: [additionalBill(1)] });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(sectionsOf(pdfGenerator).map(s => [s.title, s.status, s.paymentLabel, s.saldoUsed, s.paidAt])).toEqual([
            ['Tagihan Utama', 'confirmed', null, 0, null],
            ['Tagihan Tambahan T01', 'confirmed', null, 0, null]
        ]);
    });

    test('a cancelled or unshown main bill is left out; its shown additional bills remain', async () => {
        for (const billing of [mainBill({ status: 'cancelled' }), mainBill({ portal_shown_at: null }), null]) {
            const { service, pdfGenerator } = build({ billing, additional: [additionalBill(4)] });
            await service.getVisitInvoice('P0001', 'DRD1700');
            expect(sectionsOf(pdfGenerator).map(s => s.title)).toEqual(['Tagihan Tambahan T04']);
        }
    });

    test('main bill paid by VA after part saldo: online part named, saldo shown is the saldo part only', async () => {
        const paidAt = new Date('2026-12-10T03:25:01');
        const { service, pdfGenerator, prepay, forBilling } = build({ billing: mainBill({ status: 'paid', paid_at: paidAt, payment_method: 'online' }) });
        prepay.getBillForPatient.mockResolvedValue({ paid_order: { method_label: 'VA BNI', amount_idr: 70000, paid_at: paidAt } });
        // Ledger usage of the paid bill = 100000 (30000 own saldo + 70000 VA credit).
        forBilling.mockResolvedValue({ mode: 'used', deduct_idr: 100000, remaining_due_idr: 0 });
        await service.getVisitInvoice('P0001', 'DRD1700');
        const [main] = sectionsOf(pdfGenerator);
        expect(main).toMatchObject({ status: 'paid', saldoUsed: 30000, paymentLabel: 'Saldo Rp30.000 + Virtual Account BNI Rp70.000' });
        // One order lookup per bill, not one for the saldo split and another for the label.
        expect(prepay.getBillForPatient).toHaveBeenCalledTimes(1);
    });

    test('additional bill paid fully by QRIS: label QRIS, no saldo line', async () => {
        const paidAt = new Date('2026-12-10T04:00:00');
        const { service, pdfGenerator } = build({
            billing: mainBill({ status: 'paid', payment_method: 'cash' }),
            additional: [additionalBill(1, { status: 'paid', paid_at: paidAt, payment_method: 'online', saldo_used: 20000, paid_order: { method_label: 'QRIS', amount_idr: 20000, paid_at: paidAt } })]
        });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(sectionsOf(pdfGenerator)[1]).toMatchObject({ paymentLabel: 'QRIS', saldoUsed: 0 });
    });

    test('a failed paid-order lookup prints no label and no saldo, and is not cached', async () => {
        const { service, pdfGenerator, prepay, forBilling } = build({ billing: mainBill({ status: 'paid', payment_method: 'online' }) });
        forBilling.mockResolvedValue({ mode: 'used', deduct_idr: 100000, remaining_due_idr: 0 });
        prepay.getBillForPatient.mockRejectedValue(new Error('db down'));
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(sectionsOf(pdfGenerator)[0]).toMatchObject({ paymentLabel: null, saldoUsed: 0 });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(2);
    });

    test('only unshown or cancelled bills (or none) reject with 404', async () => {
        for (const setup of [
            { billing: mainBill({ portal_shown_at: null }), additional: [additionalBill(1, { portal_shown_at: null })] },
            { billing: mainBill({ status: 'cancelled' }), additional: [additionalBill(1, { status: 'cancelled' })] },
            { billing: mainBill({ status: 'draft' }) },
            { billing: null }
        ]) {
            const { service, pdfGenerator } = build(setup);
            await expect(service.getVisitInvoice('P0001', 'DRD1700')).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
            expect(pdfGenerator.generateVisitInvoice).not.toHaveBeenCalled();
        }
    });

    test('the same call twice on the same day is generated once (cache)', async () => {
        const { service, pdfGenerator, r2Storage } = build({ billing: mainBill(), additional: [additionalBill(1)] });
        const first = await service.getVisitInvoice('P0001', 'DRD1700');
        const second = await service.getVisitInvoice('P0001', 'DRD1700');
        expect(second).toEqual(first);
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(1);
        expect(r2Storage.getSignedDownloadUrl).toHaveBeenCalledTimes(2);
    });

    test('getVisitInvoice(p, mr, 31) gives the same sections as getVisitInvoice(p, mr)', async () => {
        const a = build({ billing: mainBill(), additional: [additionalBill(31)] });
        await a.service.getVisitInvoice('P0001', 'DRD1700', 31);
        const b = build({ billing: mainBill(), additional: [additionalBill(31)] });
        await b.service.getVisitInvoice('P0001', 'DRD1700');
        expect(sectionsOf(a.pdfGenerator)).toEqual(sectionsOf(b.pdfGenerator));
        // ...and both share one cache entry.
        await a.service.getVisitInvoice('P0001', 'DRD1700');
        expect(a.pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(1);
    });

    test('a changed bill (status, updated_at, saldo or items) or the next WIB day builds a new PDF', async () => {
        const { state, service, pdfGenerator, forBilling } = build({ billing: mainBill(), additional: [additionalBill(1)] });
        await service.getVisitInvoice('P0001', 'DRD1700');
        state.now = new Date(2026, 11, 10, 23, 59, 0);
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(1);

        state.additional = [additionalBill(1, { updated_at: 'changed' })];
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(2);

        state.items = [{ id: 2, item_type: 'tindakan', item_name: 'Konsul', quantity: 2, price: 50000, total: 100000, item_data: '{}' }];
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(3);

        state.billing = mainBill({ status: 'paid', payment_method: 'cash' });
        forBilling.mockResolvedValue({ mode: 'used', deduct_idr: 40000, remaining_due_idr: 60000 });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(4);
        forBilling.mockResolvedValue({ mode: 'used', deduct_idr: 50000, remaining_due_idr: 50000 });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(5);

        state.now = new Date(2026, 11, 11, 0, 1, 0);
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(6);
    });

    test('bad item_data JSON is logged and the item still prints', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill() });
        state.items = [{ ...ITEM, item_data: '{bad' }];
        logger.warn.mockClear();
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(sectionsOf(pdfGenerator)[0].items).toEqual([{ name: 'USG', qty: 1, subtotal: 100000 }]);
        expect(logger.warn).toHaveBeenCalledWith('Patient invoice: bad item_data JSON', expect.objectContaining({ kind: 'main', billId: 7, itemId: 1 }));
    });

    test("another patient's visit is VISIT_NOT_FOUND; a visit at another location has no invoice", async () => {
        const other = build({ record: null, billing: mainBill() });
        await expect(other.service.getVisitInvoice('P0002', 'DRD1700')).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND', status: 404 });
        const melinda = build({ record: { mr_id: 'DRD1700', visit_location: 'rsia_melinda' }, billing: mainBill() });
        await expect(melinda.service.getVisitInvoice('P0001', 'DRD1700')).rejects.toMatchObject({ code: 'BILL_NOT_FOUND', status: 404 });
        expect(other.pdfGenerator.generateVisitInvoice).not.toHaveBeenCalled();
        expect(melinda.pdfGenerator.generateVisitInvoice).not.toHaveBeenCalled();
    });

    test('the cache is bounded: the oldest entry is dropped beyond 500', async () => {
        const { state, service, pdfGenerator } = build({ billing: mainBill({ updated_at: 'v0' }) });
        await service.getVisitInvoice('P0001', 'DRD1700');
        for (let i = 1; i <= 500; i += 1) {
            state.billing = mainBill({ updated_at: `v${i}` });
            await service.getVisitInvoice('P0001', 'DRD1700');
        }
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(501);
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(501);
        state.billing = mainBill({ updated_at: 'v0' });
        await service.getVisitInvoice('P0001', 'DRD1700');
        expect(pdfGenerator.generateVisitInvoice).toHaveBeenCalledTimes(502);
    });
});
