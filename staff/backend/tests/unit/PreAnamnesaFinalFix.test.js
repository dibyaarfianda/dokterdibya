'use strict';

// Final whole-branch review fixes of the patient pre-anamnesa (ruling R19, R20).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildQuestions, buildProposal, missing } = require('../../services/PreAnamnesaRules');
const { BASELINE } = require('../../constants/preAnamnesaCatalog');

const root = path.resolve(__dirname, '../../../../');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const keysOf = res => res.questions.map(q => q.key);
const field = (proposal, groupCode, ermKey) => {
    const g = proposal.groups.find(x => x.code === groupCode);
    return g && g.fields.find(f => f.erm_key === ermKey);
};
const base = { visitCategory: 'obstetri', bookingCategory: 'obstetri', complaints: [], answers: {}, known: {}, story: '' };

describe('R19: obstetri hpht without an ongoing pregnancy row', () => {
    test('a returning obstetri patient without ongoing_hpht is asked hpht (and nothing else from the baseline)', () => {
        const res = buildQuestions({ category: 'obstetri', complaints: ['kontrol_rutin'], known: { is_returning: true } });
        const baseline = res.questions.filter(q => q.section === 'baseline').map(q => q.key);
        expect(baseline).toEqual(['hpht']);
    });

    test('a returning obstetri patient with ongoing_hpht is not asked hpht', () => {
        const res = buildQuestions({ category: 'obstetri', complaints: ['kontrol_rutin'], known: { is_returning: true, ongoing_hpht: '2026-07-01' } });
        expect(keysOf(res)).not.toContain('hpht');
    });

    test('a new obstetri patient with an ongoing row is still not asked hpht; gyn unchanged', () => {
        expect(keysOf(buildQuestions({ category: 'obstetri', complaints: [], known: { ongoing_hpht: '2026-07-01' } }))).not.toContain('hpht');
        expect(keysOf(buildQuestions({ category: 'gyn_repro', complaints: [], known: { is_returning: true, ongoing_hpht: '2026-07-01' } }))).toContain('hpht');
    });

    test('hpht is missing until answered for that returning patient', () => {
        const input = { category: 'obstetri', complaints: ['kontrol_rutin'], answers: {}, story: '', known: { is_returning: true } };
        expect(missing(input)).toEqual(['hpht']);
        expect(missing({ ...input, answers: { hpht: '2026-09-02' } })).toEqual([]);
    });

    test('the proposal carries the answered hpht; with an ongoing row it uses the ongoing hpht', () => {
        const answered = buildProposal({ ...base, complaints: ['kontrol_rutin'], answers: { hpht: '2026-09-02' }, known: { is_returning: true } });
        expect(field(answered, 'haid', 'hpht')).toMatchObject({ value: '2026-09-02', source: 'patient' });
        const ongoing = buildProposal({ ...base, complaints: ['kontrol_rutin'], known: { is_returning: true, ongoing_hpht: '2026-07-01' } });
        expect(field(ongoing, 'haid', 'hpht')).toBeUndefined();
        expect(field(ongoing, 'data_lama', 'hpht')).toMatchObject({ value: '2026-07-01', origin: 'data kehamilan' });
    });
});

describe('T2: data_lama never proposes old pregnancy totals when pregnancy rows exist', () => {
    const values = { gravida: 3, para: 1, abortus: 1, anak_hidup: 1, alergi_obat: 'Penisilin' };
    test('has_pregnancy_rows: no gravida/para/abortus/anak_hidup in data_lama, other keys stay', () => {
        const p = buildProposal({ ...base, known: { is_returning: true, has_pregnancy_rows: true, values } });
        const keys = p.groups.find(g => g.code === 'data_lama').fields.map(f => f.erm_key);
        expect(keys).toEqual(['alergi_obat']);
    });
    test('without pregnancy rows the old totals are still proposed', () => {
        const p = buildProposal({ ...base, known: { is_returning: true, values } });
        const keys = p.groups.find(g => g.code === 'data_lama').fields.map(f => f.erm_key);
        expect(keys).toEqual(expect.arrayContaining(['gravida', 'para', 'abortus', 'anak_hidup', 'alergi_obat']));
    });
});

describe('gravida wording per category', () => {
    const label = cat => buildQuestions({ category: cat, complaints: [], known: {} }).questions.find(q => q.key === 'gravida').label;
    test('obstetri keeps "termasuk yang sekarang"; gyn asks how often she has been pregnant', () => {
        expect(label('obstetri')).toBe('Sudah berapa kali hamil (termasuk yang sekarang)?');
        expect(label('gyn_repro')).toBe('Berapa kali Anda pernah hamil?');
        expect(label('gyn_special')).toBe('Berapa kali Anda pernah hamil?');
    });
    test('the catalog carries label_by_category for gyn only', () => {
        const g = BASELINE.find(q => q.key === 'gravida');
        expect(g.label_by_category).toEqual({ gyn_repro: 'Berapa kali Anda pernah hamil?', gyn_special: 'Berapa kali Anda pernah hamil?' });
    });
    test('kehamilan_sebelumnya follows the wording: gyn gravida 1 asks, obstetri gravida 1 does not, 2 does', () => {
        const ask = (cat, gravida) => keysOf(buildQuestions({ category: cat, complaints: [], known: {}, answers: { gravida } })).includes('kehamilan_sebelumnya');
        expect(ask('gyn_repro', 1)).toBe(true);
        expect(ask('gyn_special', 1)).toBe(true);
        expect(ask('gyn_repro', 0)).toBe(false);
        expect(ask('obstetri', 1)).toBe(false);
        expect(ask('obstetri', 2)).toBe(true);
    });
    test('the proposal field label follows the category too', () => {
        const p = buildProposal({ ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', answers: { gravida: 2 } });
        expect(field(p, 'riwayat', 'gravida').label).toBe('Berapa kali Anda pernah hamil?');
    });
});

describe('gyn cycle near-duplicates', () => {
    test('gyn_repro haid_tidak_teratur: jarak_haid is skipped when siklus_hari is asked', () => {
        const keys = keysOf(buildQuestions({ category: 'gyn_repro', complaints: ['haid_tidak_teratur'], known: {} }));
        expect(keys).toContain('siklus_hari');
        expect(keys).not.toContain('jarak_haid');
    });
    test('returning gyn_repro (siklus_hari not asked): jarak_haid is asked', () => {
        const keys = keysOf(buildQuestions({ category: 'gyn_repro', complaints: ['haid_tidak_teratur'], known: { is_returning: true } }));
        expect(keys).toContain('jarak_haid');
        expect(keys).not.toContain('siklus_hari');
    });
    test('gyn_special menopause: haid_terakhir_menopause is skipped because hpht is asked', () => {
        const keys = keysOf(buildQuestions({ category: 'gyn_special', complaints: ['menopause'], known: { is_returning: true } }));
        expect(keys).toContain('hpht');
        expect(keys).not.toContain('haid_terakhir_menopause');
        expect(keys).toContain('keluhan_menopause');
        const special = keysOf(buildQuestions({ category: 'gyn_special', complaints: ['haid_tidak_teratur'], known: {} }));
        expect(special).not.toContain('jarak_haid');
    });
    test('missing never names the skipped follow-up', () => {
        const m = missing({ category: 'gyn_repro', complaints: ['haid_tidak_teratur'], answers: {}, story: '', known: {} });
        expect(m).not.toContain('jarak_haid');
        expect(m).toContain('siklus_hari');
    });
    test('proposal: new patient cycle goes to siklus_mens, sentence has no dangling jarak clause', () => {
        const p = buildProposal({
            ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro',
            complaints: ['haid_tidak_teratur'], answers: { sejak: 'lebih_seminggu', siklus_hari: 45 }
        });
        expect(field(p, 'haid', 'siklus_mens')).toMatchObject({ value: '45' });
        expect(field(p, 'keluhan', 'keluhan_utama').value).toBe('Haid tidak teratur sejak lebih dari seminggu');
    });
    test('proposal: returning patient jarak_haid answer still lands in the sentence', () => {
        const p = buildProposal({
            ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', known: { is_returning: true },
            complaints: ['haid_tidak_teratur'], answers: { sejak: 'lebih_seminggu', jarak_haid: '36_60', hpht: 'lupa' }
        });
        expect(field(p, 'keluhan', 'keluhan_utama').value).toBe('Haid tidak teratur sejak lebih dari seminggu, jarak antar haid 36 sampai 60 hari');
    });
    test('proposal: menopause hpht answer goes to the haid group', () => {
        const p = buildProposal({
            ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special',
            complaints: ['menopause'], answers: { hpht: '2026-01-10', keluhan_menopause: ['hot_flush'] }
        });
        expect(field(p, 'haid', 'hpht')).toMatchObject({ value: '2026-01-10' });
        expect(field(p, 'keluhan', 'keluhan_utama').value).toBe('Keluhan menopause, keluhan rasa panas mendadak');
    });
    test('proposal: pasca operasi becomes one sentence and flags wound infection signs', () => {
        const at = answers => buildProposal({
            ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special', complaints: ['pasca_operasi'], answers
        });
        expect(field(at({ jenis_operasi: 'miom_kista', waktu_operasi: '1_2_minggu', keluhan_operasi: ['demam', 'luka_nanah'] }),
            'keluhan', 'keluhan_utama').value)
            .toBe('Kontrol pasca operasi miom atau kista, operasi 1 sampai 2 minggu lalu, keluhan demam, luka bernanah atau terbuka');
        expect(field(at({ jenis_operasi: 'tidak_tahu', waktu_operasi: 'kurang_1_minggu', keluhan_operasi: ['tidak_ada'] }),
            'keluhan', 'keluhan_utama').value).toBe('Kontrol pasca operasi, operasi kurang dari 1 minggu lalu');
        const { dangerFlags } = require('../../services/PreAnamnesaRules');
        const danger = keluhan => dangerFlags({ category: 'gyn_special', complaints: ['pasca_operasi'], answers: { keluhan_operasi: [keluhan] } });
        ['demam', 'luka_nanah', 'nyeri_hebat', 'perdarahan_banyak'].forEach(k => expect(danger(k)).toEqual(['keluhan_operasi']));
        ['nyeri_ringan', 'luka_merah', 'tidak_ada'].forEach(k => expect(danger(k)).toEqual([]));
    });
});

describe('patient page (siapkan-kunjungan.js)', () => {
    const JS = read('public/scripts/siapkan-kunjungan.js');
    const load = () => { const win = {}; new Function('window', 'document', JS)(win, undefined); return win.SiapkanKunjungan; };
    const data = over => Object.assign({
        available: true, active: true, locked: false, status: 'submitted', complete: true,
        complaints: ['kontrol_rutin'], answers: {}, missing: [],
        questions: [{ key: 'hpht', label: 'HPHT', type: 'date_or_unknown' }, { key: 'alergi_obat', label: 'Alergi obat', type: 'text' }]
    }, over || {});

    test('a submitted complete form opens on the sent view', () => {
        expect(load().routeFor(data(), false)).toEqual({ view: 'submitted', step: null });
    });
    test('a submitted form without the flag (old server) also opens on the sent view', () => {
        const d = data();
        delete d.complete;
        expect(load().routeFor(d, false).view).toBe('submitted');
    });
    test('a submitted but incomplete form opens the wizard at the first missing question', () => {
        expect(load().routeFor(data({ complete: false, missing: ['alergi_obat'] }), false)).toEqual({ view: 'wizard', step: 'alergi_obat' });
        expect(load().routeFor(data({ complete: false, complaints: [], missing: ['complaints'] }), false)).toEqual({ view: 'wizard', step: 'complaint' });
    });
    test('editing goes to the summary; drafts resume as before', () => {
        expect(load().routeFor(data(), true)).toEqual({ view: 'wizard', step: 'summary' });
        expect(load().routeFor(data({ status: 'draft', missing: ['hpht'] }), false)).toEqual({ view: 'wizard', step: 'hpht' });
        expect(load().routeFor(data({ status: 'draft' }), false)).toEqual({ view: 'wizard', step: 'summary' });
        expect(load().routeFor(data({ available: false }), false).view).toBe('unavailable');
        expect(load().routeFor(data({ locked: true }), false).view).toBe('locked');
        expect(load().routeFor(data({ active: false }), false).view).toBe('inactive');
    });
    test('adopt uses routeFor and Kirim stays available for the incomplete sent form', () => {
        expect(JS).toMatch(/var route = routeFor\(data, state\.editing\);/);
    });
    test('summary: the cerita chip is not listed in the Keluhan row', () => {
        const lines = load().summaryLines({
            complaints: ['perdarahan', 'cerita'], answers: {}, story: 'Perut saya sakit sejak kemarin',
            complaint_options: [{ code: 'perdarahan', label: 'Perdarahan / flek' }, { code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri' }],
            questions: []
        });
        expect(lines[0]).toContain('Perdarahan / flek');
        expect(lines[0]).not.toContain('Ceritakan dengan kata-kata sendiri');
        expect(lines.join('')).toContain('Cerita Anda');
    });
    test('summary: only the cerita chip shows the story row, and Keluhan is not "Belum dipilih"', () => {
        const lines = load().summaryLines({
            complaints: ['cerita'], answers: {}, story: 'Perut saya sakit sejak kemarin',
            complaint_options: [{ code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri' }], questions: []
        });
        expect(lines[0]).not.toContain('Belum dipilih');
        expect(lines[0]).not.toContain('is-missing');
    });
});

describe('Beranda line (home-pre-anamnesa.js)', () => {
    const src = read('public/scripts/patient-shell/home-pre-anamnesa.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const { preAnamnesaLine } = new Function('pickHomeBooking', `${src}; return { preAnamnesaLine };`)(() => null);
    const base = { available: true, active: true, locked: false, booking: { id: 9 }, status: 'submitted', progress: { done: 5, total: 8 } };
    const href = '/siapkan-kunjungan.html?booking=9';
    test('submitted and incomplete: Lanjutkan with the progress', () => {
        expect(preAnamnesaLine({ ...base, complete: false })).toEqual({ text: 'Lanjutkan (5 dari 8)', href });
    });
    test('submitted and complete (or no flag): Anamnesa sudah diisi', () => {
        expect(preAnamnesaLine({ ...base, complete: true })).toEqual({ text: 'Anamnesa sudah diisi · Ubah', href });
        expect(preAnamnesaLine(base)).toEqual({ text: 'Anamnesa sudah diisi · Ubah', href });
    });
});

describe('booking-klinik.html step 3 (Minor 4)', () => {
    const HTML = read('public/booking-klinik.html');
    const start = HTML.indexOf('async function loadAiCategoryStatus()');
    const body = HTML.slice(start, HTML.indexOf('loadAiCategoryStatus();', start));
    test('ai:false switches to the cards so Lanjut never posts /classify', () => {
        expect(body).toMatch(/json\.ai === false && aiCategory\.mode === 'unknown'\) aiCategory\.mode = 'cards';/);
    });
    test('error or timeout keep today\'s behaviour (mode untouched)', () => {
        const catchBlock = body.slice(body.indexOf('catch (_error)'), body.indexOf('finally'));
        expect(catchBlock).not.toMatch(/aiCategory\.mode/);
        expect(body).toMatch(/if \(!response\.ok\) return;/);
    });
});

describe('anamnesa-obstetri.js mounts the answers panel independently (Minor 7)', () => {
    function loadObstetri(importImpl) {
        const source = read('staff/public/scripts/sunday-clinic/components/obstetri/anamnesa-obstetri.js')
            .replace('export default {', 'globalThis.Comp = {')
            .replace(/\bimport\(/g, '__import(');
        const ctx = vm.createContext({
            window: { STAFF_CACHE_VERSION: 't' },
            document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} },
            Swal: { fire: jest.fn() }, console: { error: jest.fn(), warn: jest.fn(), log() {} }, Date, AbortController, setTimeout,
            __import: importImpl
        });
        vm.runInContext(source, ctx);
        return ctx;
    }
    const panel = () => ({ mount: jest.fn() });

    test('card import fails: the panel still mounts, without a card', async () => {
        const p = panel();
        const ctx = loadObstetri(async spec => {
            if (spec.includes('pregnancy-history-card')) throw new Error('import failed');
            return { default: p };
        });
        await ctx.Comp.mountPregnancyHistory({ id: 1 });
        expect(p.mount).toHaveBeenCalledTimes(1);
        expect(p.mount.mock.calls[0][1]).toMatchObject({ category: 'obstetri', pregnancyCard: null });
    });
    test('card data request hangs: the panel mounts anyway, before the card finishes', async () => {
        const p = panel();
        const card = { mount: jest.fn(() => new Promise(() => {})) };
        const ctx = loadObstetri(async spec => ({ default: spec.includes('pregnancy-history-card') ? card : p }));
        ctx.Comp.mountPregnancyHistory({ id: 1 });
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(card.mount).toHaveBeenCalledTimes(1);
        expect(p.mount).toHaveBeenCalledTimes(1);
        expect(p.mount.mock.calls[0][1].pregnancyCard).toBe(card);
    });
    test('card mount throws: the panel is already mounted and the form survives', async () => {
        const p = panel();
        const card = { mount: jest.fn(async () => { throw new Error('mount failed'); }) };
        const ctx = loadObstetri(async spec => ({ default: spec.includes('pregnancy-history-card') ? card : p }));
        await expect(ctx.Comp.mountPregnancyHistory({ id: 1 })).resolves.toBeUndefined();
        expect(p.mount).toHaveBeenCalledTimes(1);
    });
    test('card mounted: the panel gets the card', async () => {
        const p = panel();
        const card = { mount: jest.fn(async () => ({})) };
        const ctx = loadObstetri(async spec => ({ default: spec.includes('pregnancy-history-card') ? card : p }));
        await ctx.Comp.mountPregnancyHistory({ id: 1 });
        expect(card.mount).toHaveBeenCalledTimes(1);
        expect(p.mount.mock.calls[0][1].pregnancyCard).toBe(card);
    });
    test('panel import fails: the card still mounts', async () => {
        const card = { mount: jest.fn(async () => ({})) };
        const ctx = loadObstetri(async spec => {
            if (spec.includes('patient-answers-panel')) throw new Error('panel failed');
            return { default: card };
        });
        await ctx.Comp.mountPregnancyHistory({ id: 1 });
        expect(card.mount).toHaveBeenCalledTimes(1);
    });
});
