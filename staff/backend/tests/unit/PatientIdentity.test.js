const express = require('express');
const http = require('http');
const { createPatientIdentity } = require('../../services/PatientIdentity');
const { createPatientIdentityRouter } = require('../../routes/patient-identity');
const { createPatientIdentitiesRouter } = require('../../routes/patient-identities');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');
const { fakeDb } = require('../fixtures/patient-identity-store');

const NIK = '3506014507900001'; // invented: woman born 5 July 1990
const OTHER = '3506014507900002';
const LIVE = { PATIENT_NIK_LIVE: 'true', PATIENT_NIK_BOOKING_LIVE: 'true' };
const now = { value: new Date('2026-12-30T03:00:00Z') };

const noReview = { findReviewRow: async () => null };
const make = (db, env = LIVE, reviewAccounts = noReview, onPatientChanged) =>
    createPatientIdentity({ db, env, reviewAccounts, clock: () => now.value, ...(onPatientChanged ? { onPatientChanged } : {}) });
const adult = () => ({ full_name: 'Sari Contoh', birth_date: '1990-07-05' });

beforeEach(() => { now.value = new Date('2026-12-30T03:00:00Z'); });

describe('gates', () => {
    test('closed: nothing is asked, blocked or read', async () => {
        const db = fakeDb();
        const svc = make(db, {});
        expect(await svc.getForPatient('P1')).toEqual({ enabled: false });
        expect(await svc.getForStaff('P1')).toEqual({ enabled: false });
        expect(await svc.bookingBlocked('P1')).toBe(false);
        expect(await svc.checkRegistration('P1', {}, '1990-07-05')).toBeNull();
        await expect(svc.saveByPatient('P1', { nik: NIK })).rejects.toMatchObject({ status: 403 });
        expect(db.calls).toHaveLength(0);
    });

    test('pilot list limits it; the booking switch is separate', async () => {
        const db = fakeDb({ patients: { P1: adult(), P2: adult() } });
        const pilot = make(db, { ...LIVE, PATIENT_NIK_PATIENTS: 'P1, P9' });
        expect(await pilot.bookingBlocked('P1')).toBe(true);
        expect(await pilot.bookingBlocked('P2')).toBe(false);
        expect(await make(db, { PATIENT_NIK_LIVE: 'true' }).bookingBlocked('P1')).toBe(false);
    });

    test('a review account is not forced unless the pilot list names it', async () => {
        const db = fakeDb({ patients: { P1: adult() } });
        const review = { findReviewRow: async () => ({ id: 1 }) };
        expect(await make(db, LIVE, review).bookingBlocked('P1')).toBe(false);
        expect(await make(db, LIVE, review).checkRegistration('P1', {}, '1990-07-05')).toBeNull();
        expect(await make(db, { ...LIVE, PATIENT_NIK_PATIENTS: 'P1' }, review).bookingBlocked('P1')).toBe(true);
    });
});

describe('patient', () => {
    test('saves, reads back masked, unblocks the booking; the full NIK is never in the answer', async () => {
        const db = fakeDb({ patients: { P1: adult() } });
        const svc = make(db);
        const view = await svc.saveByPatient('P1', { nik: '3506 0145 0790 0001' });
        expect(view).toEqual({
            enabled: true, complete: true, booking_required: true, birth_date: '1990-07-05',
            owner: 'self', nik_masked: '3506********0001', no_nik_reason: null,
            bpjs_check: false, bpjs_consent: false
        });
        expect(JSON.stringify(view)).not.toContain(NIK);
        expect(await svc.bookingBlocked('P1')).toBe(false);
        expect(db.committed).toBe(1);
    });

    test('three changes a day; the same value is no change; the next day is open again', async () => {
        const db = fakeDb({ patients: { P1: adult() } });
        const svc = make(db);
        for (const nik of [NIK, NIK, OTHER, NIK, OTHER]) await svc.saveByPatient('P1', { nik });
        await svc.saveByPatient('P1', { nik: OTHER });
        await expect(svc.saveByPatient('P1', { nik: NIK })).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_CHANGES' });
        expect(db.identities.P1.nik).toBe(OTHER);
        now.value = new Date('2026-12-30T17:30:00Z'); // 31 Dec 00:30 WIB
        await svc.saveByPatient('P1', { nik: NIK });
        expect(db.identities.P1).toMatchObject({ nik: NIK, change_count: 1, change_day: '2026-12-31' });
    });

    test('missing birth date: asked, validated, saved with the age; the cache is told', async () => {
        const db = fakeDb({ patients: { P1: { full_name: 'Sari', birth_date: '0000-00-00' } } });
        const changed = jest.fn();
        const svc = make(db, LIVE, noReview, changed);
        for (const birth_date of [undefined, '2027-01-01', '1990-02-31', '05/07/1990']) {
            await expect(svc.saveByPatient('P1', { nik: NIK, birth_date })).rejects.toMatchObject({ field: 'birth_date' });
        }
        expect(db.identities.P1).toBeUndefined();
        await svc.saveByPatient('P1', { nik: NIK, birth_date: '1990-07-05' });
        expect(db.patients.P1).toMatchObject({ birth_date: '1990-07-05', age: 36 });
        expect(changed).toHaveBeenCalledWith('P1');
    });

    test('an existing birth date is never changed from this form', async () => {
        const db = fakeDb({ patients: { P1: adult() } });
        await make(db).saveByPatient('P1', { nik: NIK, birth_date: '2015-01-01' });
        expect(db.patients.P1.birth_date).toBe('1990-07-05');
        await expect(make(db).saveByPatient('P1', { nik: NIK, owner: 'mother', birth_date: '2015-01-01' })).rejects.toMatchObject({ field: 'nik' });
    });

    test('NIK ibu is enough until the day she turns 17', async () => {
        const db = fakeDb({ patients: { P1: { full_name: 'Nina', birth_date: '2009-12-31' } } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK, owner: 'mother' });
        expect(await svc.bookingBlocked('P1')).toBe(false);
        now.value = new Date('2026-12-30T17:30:00Z');
        expect(await svc.bookingBlocked('P1')).toBe(true);
        expect((await svc.getForPatient('P1')).complete).toBe(false);
    });

    test('"Tidak punya NIK" is complete', async () => {
        const db = fakeDb({ patients: { P1: adult() } });
        const view = await make(db).saveByPatient('P1', { owner: 'none', no_nik_reason: 'wna' });
        expect(view).toMatchObject({ complete: true, owner: 'none', nik_masked: null, no_nik_reason: 'wna' });
    });
});

describe('registration', () => {
    test('required: a missing NIK is refused before anything is written', async () => {
        const db = fakeDb({ patients: { P1: { full_name: 'Sari', birth_date: null } } });
        const svc = make(db);
        await expect(svc.checkRegistration('P1', {}, '1990-07-05')).rejects.toMatchObject({ status: 400, code: 'NIK_REQUIRED', field: 'nik' });
        const value = await svc.checkRegistration('P1', { nik: NIK, owner: 'self' }, '1990-07-05');
        expect(db.calls).toHaveLength(0);
        await svc.saveAtRegistration('P1', value);
        expect(db.identities.P1.nik).toBe(NIK);
        await svc.saveAtRegistration('P1', null);
        for (const nik of [OTHER, NIK, OTHER]) await svc.saveAtRegistration('P1', { nik, owner: 'self', no_nik_reason: null });
        await expect(svc.saveAtRegistration('P1', value)).rejects.toMatchObject({ code: 'TOO_MANY_CHANGES' });
    });
});

describe('staff', () => {
    test('status of many patients for the list: one query that never reads the NIK', async () => {
        const db = fakeDb({
            patients: { P1: adult(), P2: adult(), P3: adult(), P4: adult(), P5: { ...adult(), birth_date: '2015-01-01' }, P6: adult(), P7: adult() },
            identities: {
                P2: { nik: NIK, owner: 'self' },
                P3: { owner: 'none', no_nik_reason: 'wna' },
                P4: { nik: NIK, owner: 'mother' },
                P5: { nik: NIK, owner: 'mother' }
            }
        });
        const svc = make(db);
        await svc.saveByPatient('P6', { nik: NIK });
        await svc.setCheck('P6', 'ktp', 'Bidan');
        await svc.saveByPatient('P7', { nik: NIK });
        await svc.setCheck('P7', 'kk', 'Bidan');
        db.patients.P7.full_name = 'Nama Lain';
        db.calls.length = 0;
        const statuses = await svc.statusesFor(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P1']);
        expect(Object.fromEntries(statuses)).toEqual({
            P1: 'kosong', P2: 'belum_dicek', P3: 'tanpa_nik', P4: 'perlu_diganti', P5: 'belum_dicek', P6: 'dicek', P7: 'belum_dicek'
        });
        expect(db.calls).toHaveLength(1);
        expect(db.calls[0].sql).not.toMatch(/\bnik\b/);
        for (const [id, status] of statuses) expect((await svc.getForStaff(id)).status).toBe(status);
    });

    test('check, stale after a name change, cleared by a new NIK, cancel', async () => {
        const db = fakeDb({ patients: { P1: adult(), P2: adult() }, identities: { P2: { nik: NIK, owner: 'self' } } });
        const svc = make(db);
        expect(await svc.getForStaff('P1')).toMatchObject({ filled: false, complete: false });
        await expect(svc.setCheck('P1', 'ktp', 'Bidan')).rejects.toMatchObject({ status: 409 });
        await svc.saveByPatient('P1', { nik: NIK });
        const view = await svc.setCheck('P1', 'ktp', 'Bidan Contoh');
        expect(view).toMatchObject({ checked: true, checked_by: 'Bidan Contoh', check_method: 'ktp', duplicate_patient_ids: ['P2'], birth_date_matches: true, nik_masked: '3506********0001' });
        expect(JSON.stringify(view)).not.toContain(NIK);
        db.patients.P1.full_name = 'sari  contoh';
        expect((await svc.getForStaff('P1')).checked).toBe(true);
        db.patients.P1.full_name = 'Dewi Contoh';
        expect(await svc.getForStaff('P1')).toMatchObject({ checked: false, checked_by: null });
        db.patients.P1.full_name = 'Sari Contoh';
        await svc.saveByStaff('P1', { nik: OTHER }, 'Admin');
        expect(await svc.getForStaff('P1')).toMatchObject({ checked: false, entered_by_staff: 'Admin', duplicate_patient_ids: [] });
        await svc.setCheck('P1', 'kk', 'Admin');
        expect((await svc.setCheck('P1', null, 'Admin')).checked).toBe(false);
        await expect(svc.setCheck('P1', 'sim', 'Admin')).rejects.toMatchObject({ field: 'method' });
        expect(await svc.reveal('P1')).toBe(OTHER);
    });
});

describe('routes', () => {
    let server;
    afterEach(() => server && server.close());
    async function request(router, method, path, body) {
        const app = express();
        app.use(express.json());
        app.use('/x', router);
        server = http.createServer(app).listen(0);
        await new Promise(resolve => server.once('listening', resolve));
        const res = await fetch(`http://127.0.0.1:${server.address().port}/x${path}`, {
            method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
    }
    const asPatient = (req, _res, next) => { req.patient = { id: 'P1' }; next(); };
    const asStaff = (req, _res, next) => { req.user = { id: 'S1', name: 'Admin' }; next(); };
    const quiet = { error: jest.fn(), warn: jest.fn() };

    test('the patient id comes from the token, answers are not cached, both methods are whitelisted', async () => {
        const service = { saveByPatient: jest.fn(async () => ({ enabled: true })) };
        const res = await request(createPatientIdentityRouter({ service, verifyPatientToken: asPatient, logger: quiet }), 'PUT', '/', { nik: NIK, patient_id: 'P2' });
        expect(res.status).toBe(200);
        expect(res.cache).toMatch(/no-store/);
        expect(service.saveByPatient).toHaveBeenCalledWith('P1', { nik: NIK, owner: undefined, no_nik_reason: undefined, birth_date: undefined });
        for (const method of ['GET', 'PUT']) expect(isPatientAllowedRoute(method, '/api/patient/identity')).toBe(true);
        expect(isPatientAllowedRoute('GET', '/api/patient-identities/P1')).toBe(false);
    });

    test('an unexpected failure logs no NIK', async () => {
        const service = { saveByPatient: async () => { throw new Error(`Duplicate ${NIK}`); } };
        const res = await request(createPatientIdentityRouter({ service, verifyPatientToken: asPatient, logger: quiet }), 'PUT', '/', { nik: NIK });
        expect(res.status).toBe(500);
        expect(JSON.stringify([quiet.error.mock.calls, res.body])).not.toContain(NIK);
    });

    test('reveal is logged without the number, and refused when the log fails', async () => {
        const service = { reveal: async () => NIK };
        const activityLogger = { log: jest.fn(async () => ({ id: 1 })) };
        const router = createPatientIdentitiesRouter({ service, activityLogger, verifyStaffToken: asStaff, logger: quiet });
        expect((await request(router, 'POST', '/P1/reveal')).body).toEqual({ success: true, data: { nik: NIK } });
        expect(activityLogger.log).toHaveBeenCalledWith('S1', 'Admin', 'Lihat NIK Pasien', '{"patient_id":"P1"}');
        server.close();
        activityLogger.log.mockResolvedValue(null);
        const refused = await request(router, 'POST', '/P1/reveal');
        expect(refused.status).toBe(500);
        expect(JSON.stringify(refused.body)).not.toContain(NIK);
    });
});
