'use strict';

/** @jest-environment node */

const express = require('express');
const { createPatientIdentity } = require('../../services/PatientIdentity');
const { createNikCheckWorkerRouter } = require('../../routes/nik-check-worker');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');
const { fakeDb } = require('../fixtures/patient-identity-store');
const { compress, startBpjs } = require('../fixtures/bpjs-vclaim-mock');
const { decompress } = require('../../../../melinda-nik-check/bpjs-vclaim');
const { outcomeOf, sameName } = require('../../../../melinda-nik-check/compare');
const { DAILY_LIMIT, runOnce } = require('../../../../melinda-nik-check/nik-check');

const SECRET = 's'.repeat(40);
const NIK = n => `350601450790000${n}`;
const person = (full_name = 'Sari Contoh', birth_date = '1990-07-05') => ({ full_name, birth_date });
const open = { PATIENT_NIK_LIVE: 'true', PATIENT_NIK_BPJS_LIVE: 'true', PATIENT_NIK_BPJS_SECRET: SECRET };
let now;
const make = (db, env = open) => createPatientIdentity({ db, env, clock: () => now, reviewAccounts: { findReviewRow: async () => null } });
const later = minutes => { now = new Date(now.getTime() + minutes * 60000); };

beforeEach(() => { now = new Date('2026-12-31T03:00:00Z'); });

describe('consent and queue', () => {
    test('nothing is handed out without a tick, and only while the check is open', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        expect(await svc.saveByPatient('P1', { nik: NIK(1) })).toMatchObject({ bpjs_check: true, bpjs_consent: false });
        expect(await svc.claimBpjs()).toEqual([]);
        await svc.saveBpjsConsent('P1', true);
        const items = await svc.claimBpjs();
        expect(items).toEqual([{ ref: expect.stringMatching(/^[0-9a-f]{32}$/), nik: NIK(1), name: 'Sari Contoh', birth_date: '1990-07-05' }]);
        expect(await svc.claimBpjs()).toEqual([]);

        for (const env of [{ ...open, PATIENT_NIK_BPJS_LIVE: 'false' }, { ...open, PATIENT_NIK_BPJS_SECRET: 'short' },
            { ...open, PATIENT_NIK_BPJS_PATIENTS: 'P9' }, { ...open, PATIENT_NIK_LIVE: 'false' }]) {
            const other = fakeDb({ patients: { P1: person() }, identities: { P1: { nik: NIK(1), owner: 'self' } } });
            await expect(make(other, env).saveBpjsConsent('P1', true)).rejects.toMatchObject({ status: 403 });
            other.identities.P1.bpjs_consent_at = other.identities.P1.bpjs_next_at = now;
            expect(await make(other, env).claimBpjs()).toEqual([]);
        }
    });

    test('a tick while saving, a page without the box, a new NIK, and withdrawing', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        expect((await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true })).bpjs_consent).toBe(true);
        expect((await svc.saveByPatient('P1', { nik: NIK(1) })).bpjs_consent).toBe(true);
        const [{ ref }] = await svc.claimBpjs();
        expect(await svc.saveBpjsResult(ref, 'match')).toBe(true);
        expect((await svc.getForStaff('P1')).status).toBe('cocok_bpjs');
        expect((await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true }))).toMatchObject({ bpjs_consent: true });
        expect((await svc.getForStaff('P1')).status).toBe('cocok_bpjs');
        expect((await svc.saveByPatient('P1', { nik: NIK(2) })).bpjs_consent).toBe(false);
        expect(await svc.getForStaff('P1')).toMatchObject({ status: 'belum_dicek', bpjs_result: null, bpjs_waiting: false });
        await svc.saveBpjsConsent('P1', true);
        expect((await svc.saveBpjsConsent('P1', false)).bpjs_consent).toBe(false);
        expect(await svc.claimBpjs()).toEqual([]);
        await expect(svc.saveBpjsConsent('P1', 'yes')).rejects.toMatchObject({ status: 400 });
    });

    test('a NIK of the mother, no NIK, and a NIK typed by staff are never sent', async () => {
        const db = fakeDb({ patients: { P1: person('Anak', '2015-01-01'), P2: person(), P3: person() } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK(1), owner: 'mother', bpjs_consent: true });
        await svc.saveByPatient('P2', { owner: 'none', no_nik_reason: 'wna', bpjs_consent: true });
        await svc.saveByPatient('P3', { nik: NIK(3), bpjs_consent: true });
        await svc.saveByStaff('P3', { nik: NIK(4) }, 'Admin');
        expect(await svc.claimBpjs()).toEqual([]);
        await expect(svc.saveBpjsConsent('P1', true)).rejects.toMatchObject({ status: 409 });
    });

    test('registration carries the tick', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        await svc.saveAtRegistration('P1', await svc.checkRegistration('P1', { nik: NIK(1), owner: 'self', bpjs_consent: true }, '1990-07-05'));
        expect(await svc.claimBpjs()).toHaveLength(1);
    });
});

describe('results', () => {
    test('an answer for a NIK changed or withdrawn meanwhile is ignored, a lost answer is asked again', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true });
        const [first] = await svc.claimBpjs();
        await svc.saveByPatient('P1', { nik: NIK(2), bpjs_consent: true });
        expect(await svc.saveBpjsResult(first.ref, 'match')).toBe(false);
        const [second] = await svc.claimBpjs();
        later(14);
        expect(await svc.claimBpjs()).toEqual([]);
        later(2);
        const [third] = await svc.claimBpjs();
        expect(third.nik).toBe(NIK(2));
        expect(await svc.saveBpjsResult(second.ref, 'match')).toBe(false);
        expect(await svc.saveBpjsResult(third.ref, 'mismatch')).toBe(true);
        expect((await svc.getForStaff('P1')).status).toBe('beda_bpjs');
        for (const bad of [[third.ref, 'match'], ['x', 'match'], [undefined, 'match']]) expect(await svc.saveBpjsResult(...bad)).toBe(false);
    });

    test('errors are tried at most 10 times', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true });
        let tries = 0;
        for (let i = 0; i < 20; i += 1) {
            const items = await svc.claimBpjs();
            if (items.length) { tries += 1; await svc.saveBpjsResult(items[0].ref, 'error'); }
            later(1441);
        }
        expect(tries).toBe(10);
        expect((await svc.getForStaff('P1')).bpjs_waiting).toBe(false);
        expect((await svc.getForStaff('P1')).status).toBe('belum_dicek');
    });

    test('ticking off and on does not ask BPJS again at once', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true });
        let asked = 0;
        for (let i = 0; i < 24 * 60; i += 1) {
            await svc.saveBpjsConsent('P1', false);
            await svc.saveBpjsConsent('P1', true);
            for (const item of await svc.claimBpjs()) { asked += 1; await svc.saveBpjsResult(item.ref, 'match'); }
            later(1);
        }
        expect(asked).toBeLessThanOrEqual(4);
    });

    test('a new name makes the result outdated and puts her back in the queue; the KTP check wins over BPJS', async () => {
        const db = fakeDb({ patients: { P1: person() } });
        const svc = make(db);
        await svc.saveByPatient('P1', { nik: NIK(1), bpjs_consent: true });
        await svc.saveBpjsResult((await svc.claimBpjs())[0].ref, 'match');
        later(5000);
        expect(await svc.claimBpjs()).toEqual([]);
        db.patients.P1.full_name = 'Dewi Lain';
        expect((await svc.getForStaff('P1')).status).toBe('belum_dicek');
        const [again] = await svc.claimBpjs();
        expect(again.name).toBe('Dewi Lain');
        await svc.saveBpjsResult(again.ref, 'mismatch');
        expect((await svc.statusesFor(['P1'])).get('P1')).toBe('beda_bpjs');
        expect(await svc.setCheck('P1', 'ktp', 'Bidan')).toMatchObject({ status: 'dicek' });
        later(5000);
        expect(await svc.claimBpjs()).toEqual([]);
        db.patients.P1.full_name = 'Nama Ketiga';
        expect((await svc.claimBpjs())[0].name).toBe('Nama Ketiga');
    });
});

test('names: titles, order of marks and longer names agree; other people do not', () => {
    for (const [a, b] of [['Sari Contoh', 'SARI CONTOH'], ["dr. Hj. Siti Nur'aini, Sp.OG", 'SITI NURAINI'], ['Ny. Siti Nur Aini', 'SITI NURAINI'],
        ['Siti Aminah', 'SITI AMINAH PUTRI'], ['Setyaní Alfinuha', 'SETYANI ALFINUHA'],
        ['An Nisa Putri', 'ANNISA PUTRI'], ['An. Nisa Putri', 'NISA PUTRI']]) expect([a, b, sameName(a, b)]).toEqual([a, b, true]);
    for (const [a, b] of [['Siti', 'SITI AMINAH'], ['Siti Aminah', 'SITI AMALIA'], ['', ''], ['Sari Sari', 'SARI CONTOH'], ['Dr', 'SARI']]) {
        expect([a, b, sameName(a, b)]).toEqual([a, b, false]);
    }
    const item = { nik: NIK(1), name: 'Sari Contoh', birth_date: '1990-07-05' };
    const found = extra => ({ code: '200', person: { nama: 'SARI CONTOH', tglLahir: '1990-07-05', nik: NIK(1), ...extra } });
    expect(outcomeOf(item, found())).toBe('match');
    expect(outcomeOf(item, found({ tglLahir: '1990-07-06' }))).toBe('mismatch');
    expect(outcomeOf(item, found({ nik: NIK(2) }))).toBe('error');
    expect(outcomeOf(item, found({ tglLahir: null }))).toBe('error');
    expect(outcomeOf(item, { code: '201', note: 'kode 201 No.Kartu Tidak Sesuai' })).toBe('not_found');
    expect(outcomeOf(item, { code: '201', note: 'kode 201 Sistem sedang sibuk' })).toBe('error');
    expect(outcomeOf(item, { note: 'tidak tersambung' })).toBe('error');
});

test('LZString answers are read back', () => {
    expect(decompress('BYUwNmD2AEDukCcwBMg')).toBe('hello world');
    for (const text of ['{"a":1}', 'é–'.repeat(50), JSON.stringify(Array.from({ length: 300 }, (_, i) => `nilai ${i * 7}`))]) {
        expect(decompress(compress(text))).toBe(text);
    }
});

describe('the Melinda program against the real queue and a BPJS stand-in', () => {
    let portalServer;
    let bpjs;
    let svc;
    let db;
    let settings;
    const logs = [];
    let spy;

    beforeEach(async () => {
        db = fakeDb({ patients: { P1: person(), P2: person('Dewi Beda'), P3: person('Rina Luar'), P4: person('Tari Rusak') } });
        svc = make(db);
        for (const n of [1, 2, 3, 4]) await svc.saveByPatient(`P${n}`, { nik: NIK(n), bpjs_consent: true });
        bpjs = await startBpjs({
            [NIK(1)]: { nama: 'SARI CONTOH', tglLahir: '1990-07-05' },
            [NIK(2)]: { nama: 'ORANG LAIN', tglLahir: '1990-07-05' },
            [NIK(4)]: 'broken'
        });
        const app = express();
        app.use(express.json());
        const logger = { info: (...a) => logs.push(a), warn: (...a) => logs.push(a), error: (...a) => logs.push(a) };
        app.use('/api/nik-check', createNikCheckWorkerRouter({ service: svc, env: open, logger }));
        app.use('/closed', createNikCheckWorkerRouter({ service: svc, env: {}, logger }));
        portalServer = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        settings = { portalUrl: `http://127.0.0.1:${portalServer.address().port}`, portalSecret: SECRET, bpjs: bpjs.keys };
        logs.length = 0;
        spy = jest.spyOn(console, 'log').mockImplementation((...a) => logs.push(a));
    });
    afterEach(() => { spy.mockRestore(); portalServer.close(); bpjs.close(); });

    test('every outcome reaches the staff list, and no NIK, name or card number is logged', async () => {
        expect(await runOnce(settings, {}, { gapMs: 0 })).toEqual({ match: 1, mismatch: 1, not_found: 1, error: 1 });
        expect(Object.fromEntries(await svc.statusesFor(['P1', 'P2', 'P3', 'P4']))).toEqual({
            P1: 'cocok_bpjs', P2: 'beda_bpjs', P3: 'belum_dicek', P4: 'belum_dicek'
        });
        expect((await svc.getForStaff('P3')).bpjs_result).toBe('not_found');
        expect(await runOnce(settings, {}, { gapMs: 0 })).toEqual({});
        const text = JSON.stringify(logs);
        expect(text).not.toMatch(/35060145|SARI|Sari|0001112223334|ssssss|secret1234/);
        expect(JSON.stringify(db.identities)).not.toContain('0001112223334');
    });

    test('refused keys stop the round after one question and pause an hour', async () => {
        const state = {};
        expect(await runOnce({ ...settings, bpjs: { ...bpjs.keys, userKey: 'x' } }, state, { gapMs: 0 })).toEqual({ error: 4 });
        expect(state).toMatchObject({ used: 1, pausedUntil: expect.any(Number) });
        later(20);
        expect(await runOnce(settings, state, { gapMs: 0 })).toEqual({});
        expect(bpjs.asked).toEqual([]);

        // The pause also holds when the result could not be sent back.
        const second = {};
        svc.saveBpjsResult = async () => { throw new Error('down'); };
        await expect(runOnce({ ...settings, bpjs: { ...bpjs.keys, secretKey: 'x' } }, second, { gapMs: 0 })).rejects.toThrow('HTTP 500');
        later(2000);
        expect(await runOnce(settings, second, { gapMs: 0 })).toEqual({});
        expect(bpjs.asked).toEqual([]);
    });

    test('the daily limit takes nothing from the queue', async () => {
        const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
        expect(await runOnce(settings, { day, used: DAILY_LIMIT }, { gapMs: 0 })).toEqual({});
        expect(bpjs.asked).toEqual([]);
    });

    test('the queue refuses a wrong or missing secret and does not exist while closed', async () => {
        const post = (path, headers) => fetch(settings.portalUrl + path, { method: 'POST', headers });
        expect((await post('/api/nik-check/claim', {})).status).toBe(401);
        expect((await post('/api/nik-check/claim', { 'X-Nik-Check-Secret': 'x' })).status).toBe(401);
        expect((await post('/closed/claim', { 'X-Nik-Check-Secret': '' })).status).toBe(404);
        expect((await post('/closed/claim', {})).status).toBe(404);
        await expect(runOnce({ ...settings, portalSecret: 'x' }, {}, { gapMs: 0 })).rejects.toThrow('HTTP 401');
    });
});

test('a patient may use the consent route but not the queue', () => {
    expect(isPatientAllowedRoute('PUT', '/api/patient/identity/bpjs-consent')).toBe(true);
    expect(isPatientAllowedRoute('POST', '/api/nik-check/claim')).toBe(false);
});
