'use strict';

const fs = require('fs');
const path = require('path');
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const rules = require('../../services/PreAnamnesaRules');
const { RECORDER_NAME, buildAnamnesa, createPreAnamnesaRecorder } = require('../../services/PreAnamnesaRecorder');

const NOW = new Date(2026, 11, 12, 17, 5);
const SENT = new Date(2026, 11, 12, 11, 21);
const proposalOf = (category, complaints, answers = {}, extra = {}) => ({
    ...rules.buildProposal({ visitCategory: category, bookingCategory: category, complaints, answers, story: '', known: {}, ...extra }),
    submitted_at: SENT
});
const read = rel => fs.readFileSync(path.resolve(__dirname, '../../..', rel), 'utf8');

describe('buildAnamnesa', () => {
    test('obstetri: answers, dating and the sent time, in the shape the form saves', () => {
        const data = buildAnamnesa({
            proposal: proposalOf('obstetri', ['kontrol_rutin'], { hpht: '2026-07-17', gravida: 1, alergi_obat: '-', ektopik: 'tidak' }),
            visitCategory: 'obstetri', now: NOW
        });
        expect(data).toMatchObject({
            record_datetime: '2026-12-12T17:05', record_date: '2026-12-12', record_time: '17:05',
            patient_submitted_at: '2026-12-12T11:21', hpht: '2026-07-17', hpl: '2027-04-23', usia_kehamilan: '21 minggu 1 hari',
            gravida: '1', alergi_obat: '-', riwayat_ektopik: 'Tidak pernah', riwayat_persalinan: []
        });
        expect(data.keluhan_utama).toContain('Kontrol rutin');
        expect(data.lama_siklus).toBe('');
    });

    test('the saved keys are exactly the keys the staff forms save', () => {
        const keysIn = (file, from, to) => {
            const src = read(file); const start = src.indexOf(from);
            return [...src.slice(start, src.indexOf(to, start)).matchAll(/^\s+(?:data\.)?([a-z_]+)(?::| =) /gm)].map(m => m[1]);
        };
        const own = category => Object.keys(buildAnamnesa({ proposal: proposalOf(category, []), visitCategory: category, now: NOW }))
            .filter(k => !['patient_submitted_at', 'saved_at'].includes(k)).sort();
        const form = list => [...new Set(list)].filter(k => k !== 'saved_at' && k !== 'record_datetime').concat('record_datetime').sort();
        expect(own('obstetri')).toEqual(form(keysIn('public/scripts/sunday-clinic/main.js', '            // Collect all field values\n'.trim(), '// Get MR ID and token')).filter(k => k !== 'data'));
        const gyn = read('public/scripts/sunday-clinic/components/gyn_repro/anamnesa-gyn_repro.js');
        own('gyn_repro').forEach(k => expect(gyn).toContain(k));
    });

    test('USG dating wins over the answered HPHT', () => {
        const data = buildAnamnesa({
            proposal: proposalOf('obstetri', ['kontrol_rutin'], { hpht: '2026-07-17' }), visitCategory: 'obstetri',
            dating: { hpht: '2026-07-24', hpl: '2027-04-30' }, now: NOW
        });
        expect([data.hpht, data.hpl]).toEqual(['2026-07-24', '2027-04-30']);
    });

    test('an HPHT of more than 45 weeks ago is left empty and noted', () => {
        const data = buildAnamnesa({ proposal: proposalOf('obstetri', ['kontrol_rutin'], { hpht: '2025-10-01' }), visitCategory: 'obstetri', now: NOW });
        expect([data.hpht, data.hpl, data.usia_kehamilan]).toEqual(['', '', '']);
        expect(data.riwayat_kehamilan_saat_ini).toContain('01-10-2025, perlu dicek');
    });

    test('nothing the old panel showed is lost: danger, forgotten HPHT, added story, earlier pregnancies', () => {
        const base = proposalOf('gyn_repro', ['lainnya'], { lainnya_detail: 'Perut sebah', hpht: 'lupa' }, { story: 'Tambahan cerita' });
        const data = buildAnamnesa({
            proposal: { ...base, danger: [{ label: 'Demam', answer: 'Ya' }], history: [{ display: '2023 · Keguguran' }] },
            visitCategory: 'gyn_repro', now: NOW
        });
        expect(data.keluhan_utama).toBe('Perut sebah\nTambahan cerita');
        expect(data.catatan).toContain('TANDA BAHAYA dijawab pasien: Demam: Ya');
        expect(data.catatan).toContain('Haid terakhir: pasien lupa');
        expect(data.catatan).toContain('2023 · Keguguran');
        expect(data.riwayat_kista).toBe(false);
    });
});

describe('recordVisit', () => {
    function setup({ existing = null, proposal, pregnancies = [], external } = {}) {
        let stored = null;
        const calls = [];
        const deps = {
            db: { query: jest.fn(async () => [existing ? [existing] : []]) },
            preAnamnesa: { proposalForRecord: jest.fn(async () => proposal) },
            medicalRecords: {
                saveInternalSections: jest.fn(async ({ sections: [s], actor }) => {
                    calls.push(actor.name);
                    stored = s.update ? s.update({ ...stored }) : s.data;
                })
            },
            episodes: {
                usgDating: jest.fn(async () => null), addExternal: external || jest.fn(async () => ({})),
                resolveFromVisit: jest.fn(async () => ({ action: 'start' })), list: jest.fn(async () => pregnancies)
            },
            now: () => NOW
        };
        return { deps, calls, stored: () => stored, run: (over = {}) => createPreAnamnesaRecorder(deps)
            .recordVisit({ appointmentId: 7, mrId: 'DRD1', patientId: 'P1', visitCategory: 'obstetri', ...over }) };
    }
    const rows = [{ outcome: 'abortus', year: 2020, kuretase: 'ya' }, { outcome: 'lahir_hidup', year: 2023, term: 'aterm', delivery_method: 'sesar' }];
    const withHistory = () => proposalOf('obstetri', ['kontrol_rutin'], { hpht: '2026-07-17', gravida: 3, kehamilan_sebelumnya: rows });

    test('saves once as the system, adds the pregnancies, resolves, then fills G/P/A from them', async () => {
        const t = setup({ proposal: withHistory(), pregnancies: [
            { status: 'ongoing' }, { status: 'ended', outcome: 'abortus', year: 2020 }, { status: 'ended', outcome: 'lahir_hidup', year: 2023, babies: [] }
        ] });
        expect(await t.run()).toBe('saved');
        expect(new Set(t.calls)).toEqual(new Set([RECORDER_NAME]));
        expect(t.deps.medicalRecords.saveInternalSections.mock.calls[0][0].sections[0].createOnly).toBe(true);
        expect(t.deps.episodes.addExternal).toHaveBeenCalledTimes(2);
        expect(t.deps.episodes.addExternal.mock.calls[1][1]).toMatchObject({ year: 2023, delivery_method: 'SC (Caesar)', delivery_indication: expect.any(String) });
        expect(t.stored()).toMatchObject({ gravida: '3', para: '1', abortus: '1', anak_hidup: '1' });
        expect(t.stored().riwayat_persalinan).toHaveLength(2);
    });

    test('a pregnancy that cannot be added stays readable and the answered gravida is kept', async () => {
        const t = setup({ proposal: withHistory(), pregnancies: [{ status: 'ongoing' }], external: jest.fn(async () => { throw new Error('Tahun tidak valid'); }) });
        expect(await t.run()).toBe('saved');
        expect(t.stored().gravida).toBe('3');
        expect(t.stored().riwayat_kehamilan_saat_ini).toContain('2023');
    });

    test('never touches an existing anamnesa; no form means nothing is written', async () => {
        const staff = setup({ existing: { id: 1, doctor_name: 'dr. Dibya' }, proposal: withHistory() });
        expect(await staff.run()).toBe('exists');
        expect(await staff.run({ rebuild: true })).toBe('exists');
        const again = setup({ existing: { id: 1, doctor_name: RECORDER_NAME }, proposal: withHistory() });
        expect(await again.run()).toBe('exists');
        const none = setup({ proposal: null });
        expect(await none.run()).toBe('none');
        [staff, again, none].forEach(t => expect(t.deps.medicalRecords.saveInternalSections).not.toHaveBeenCalled());
    });

    test('a category change rewrites only a system anamnesa and adds no pregnancy again', async () => {
        const t = setup({ existing: { id: 1, doctor_name: RECORDER_NAME }, proposal: withHistory() });
        expect(await t.run({ rebuild: true })).toBe('rebuilt');
        expect(t.deps.episodes.addExternal).not.toHaveBeenCalled();
    });

    test('a failure never throws; a lost race is "exists"', async () => {
        const t = setup({ proposal: withHistory() });
        t.deps.medicalRecords.saveInternalSections.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SECTION_EXISTS' }));
        expect(await t.run()).toBe('exists');
        t.deps.medicalRecords.saveInternalSections.mockRejectedValueOnce(new Error('db down'));
        expect(await t.run()).toBe('failed');
        expect(t.deps.episodes.resolveFromVisit).not.toHaveBeenCalled();
    });

    test('gyn visits never touch pregnancies', async () => {
        const t = setup({ proposal: proposalOf('gyn_special', ['lainnya'], { lainnya_detail: 'Nyeri' }) });
        expect(await t.run({ visitCategory: 'gyn_special' })).toBe('saved');
        expect(t.deps.episodes.resolveFromVisit).not.toHaveBeenCalled();
    });
});

describe('staff page', () => {
    test('the panel is gone and the system note uses the recorder name', () => {
        ['obstetri/anamnesa-obstetri', 'gyn_repro/anamnesa-gyn_repro', 'gyn_special/anamnesa-gyn_special']
            .forEach(f => expect(read(`public/scripts/sunday-clinic/components/${f}.js`)).not.toMatch(/answers-?panel/i));
        expect(read('public/scripts/sunday-clinic/utils/helpers.js')).toContain(`=== '${RECORDER_NAME}'`);
    });
});

describe('complaint pasca_salin', () => {
    const dating = { hpht: '2026-03-17', hpl: '2026-12-22' };
    const known = { is_returning: true, has_pregnancy_rows: true, ongoing_hpht: '2026-03-17', values: {}, origins: {} };

    test('HPHT, HPL and usia kehamilan stay empty, the anamnesa carries the flag', () => {
        const data = buildAnamnesa({
            proposal: proposalOf('obstetri', ['pasca_salin', 'kontrol_rutin'], { keluhan_pasca_salin: 'Nyeri luka', hpht: '2026-03-17' }, { known }),
            visitCategory: 'obstetri', dating, now: NOW
        });
        expect(data).toMatchObject({ hpht: '', hpl: '', usia_kehamilan: '', pasca_salin: true });
        expect(data.riwayat_kehamilan_saat_ini).toContain('Kontrol setelah melahirkan, keluhan: Nyeri luka');
        expect(data.riwayat_kehamilan_saat_ini).not.toContain('Haid terakhir');
    });

    test('any other form is unchanged', () => {
        const data = buildAnamnesa({ proposal: proposalOf('obstetri', ['kontrol_rutin'], {}, { known }), visitCategory: 'obstetri', dating, now: NOW });
        expect([data.hpht, data.hpl, data.usia_kehamilan]).toEqual(['2026-03-17', '2026-12-22', '38 minggu 4 hari']);
        expect(data).not.toHaveProperty('pasca_salin');
    });
});
