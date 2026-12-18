'use strict';

// Staff card "Skrining, KB & Vaksin HPV" in the Private Clinic anamnesa forms.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const C = require('../../constants/healthEvents');
const rules = require('../../services/PatientHealthEventRules');

const COMPONENTS = path.join(__dirname, '../../../public/scripts/sunday-clinic/components');
const read = (file) => fs.readFileSync(path.join(COMPONENTS, file), 'utf8');
const CARD_SOURCE = read('shared/health-events-card.js');

function load({ fetchImpl, swalResults = [], windowExtra = {} } = {}) {
    const elements = new Map();
    const node = (id) => {
        if (!elements.has(id)) elements.set(id, { id, value: '', innerHTML: '', dataset: {}, addEventListener() {} });
        return elements.get(id);
    };
    const ctx = vm.createContext({
        window: Object.assign({ hasAccountPermission: () => true, getAuthToken: () => 'fake', showToast: jest.fn() }, windowExtra),
        document: { getElementById: node, createElement: () => ({}), head: { appendChild() {} } },
        Swal: { fire: jest.fn(async () => swalResults.shift() || { isConfirmed: false }) },
        fetch: jest.fn(fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) }))),
        console, Date, encodeURIComponent, JSON, Number, String, Object, Array, Promise
    });
    const source = CARD_SOURCE
        .replace('export default HealthEventsCard;', 'globalThis.Card = HealthEventsCard;')
        .replace(/^export /gm, '');
    vm.runInContext(source, ctx);
    return { ctx, node, Card: ctx.Card };
}

const { Card } = load();
const staffScreening = {
    id: 1, kind: 'skrining_serviks', event_date: '2026-03-02', date_precision: 'day', source: 'staff', mr_id: 'DRD0101',
    detail: { method: 'pap', result: 'normal', note: 'Serviks tenang' }
};
const patientScreening = {
    id: 2, kind: 'skrining_serviks', event_date: '2024-05-01', date_precision: 'month', source: 'patient', place: 'Puskesmas Mojo',
    detail: { method: 'iva', result: 'tidak_tahu' }
};
const iud = { id: 3, kind: 'kb_pasang', event_date: '2025-01-10', source: 'staff', mr_id: 'DRD0090', detail: { device: 'iud_tembaga', life_years: 10 } };
const hpv = { id: 4, kind: 'hpv_dosis', event_date: '2025-06-01', source: 'staff', mr_id: 'DRD0095', detail: { dose_no: 1, planned_doses: 2 } };
const all = { events: [staffScreening, patientScreening, iud, hpv] };

describe('labels equal the backend constants', () => {
    test('method, result, device labels and device life', () => {
        expect(JSON.parse(JSON.stringify(Card.METHOD_LABELS))).toEqual(C.METHOD_LABELS);
        expect(JSON.parse(JSON.stringify(Card.RESULT_LABELS))).toEqual(C.RESULT_LABELS);
        expect(JSON.parse(JSON.stringify(Card.DEVICE_LABELS))).toEqual(C.DEVICE_LABELS);
        expect(JSON.parse(JSON.stringify(Card.DEVICE_LIFE_YEARS))).toEqual(C.DEVICE_LIFE_YEARS);
        expect(Object.keys(Card.KIND_LABELS).sort()).toEqual(C.KINDS.slice().sort());
    });

    test('planned HPV doses follow the backend rule', () => {
        for (const age of [null, undefined, NaN, 9, 13, 14, 14.5, 15, 26, 40]) {
            expect(Card.defaultPlannedDoses(age)).toBe(rules.defaultPlannedDoses(age));
        }
    });
});

describe('renderLists', () => {
    test('three lists with their titles', () => {
        const html = Card.renderLists({ events: [] }, {});
        expect(html).toContain('Skrining leher rahim');
        expect(html).toContain('KB (IUD/implan)');
        expect(html).toContain('Vaksin HPV');
        expect(html.match(/Belum ada catatan\./g)).toHaveLength(3);
    });

    test('source text and row words', () => {
        const html = Card.renderLists(all, {});
        expect(html).toContain('Klinik, DRD0101');
        expect(html).toContain('Menurut pasien, Puskesmas Mojo');
        expect(html).toContain('Pap smear: Normal');
        expect(html).toContain('IVA: Tidak tahu');
        expect(html).toContain('Mei 2024');
        expect(html).toContain('2 Maret 2026');
        expect(html).toContain('Pasang IUD tembaga (masa pakai 10 tahun)');
        expect(html).toContain('Dosis 1 dari 2');
        expect(html).toContain('Catatan staf: Serviks tenang');
        expect(Card.sourceText({ source: 'patient' })).toBe('Menurut pasien');
        expect(Card.whatText({ kind: 'kb_lepas', detail: { replaced: true } })).toBe('Lepas pasang IUD/implan');
        expect(Card.whatText({ kind: 'kb_kontrol', detail: {} })).toBe('Kontrol IUD/implan');
    });

    test('Konfirmasi on patient rows only when canConfirm', () => {
        expect(Card.renderLists(all, { canEdit: true, canConfirm: false })).not.toContain('Konfirmasi');
        const html = Card.renderLists(all, { canEdit: false, canConfirm: true });
        expect(html).toContain('data-he-action="confirm" data-he-id="2"');
        expect(html).not.toContain('data-he-action="confirm" data-he-id="1"');
    });

    test('staff rows: Hapus only when canConfirm, Ubah when canEdit; patient rows never', () => {
        const none = Card.renderLists(all, {});
        expect(none).not.toContain('Hapus');
        expect(none).not.toContain('Ubah');
        expect(none).not.toContain('+ Tambah');
        const edit = Card.renderLists(all, { canEdit: true });
        expect(edit).toContain('data-he-action="edit" data-he-id="1"');
        expect(edit).not.toContain('Hapus');
        expect(edit.match(/\+ Tambah/g)).toHaveLength(3);
        const confirm = Card.renderLists(all, { canConfirm: true });
        expect(confirm).toContain('data-he-action="void" data-he-id="1"');
        expect(confirm).not.toContain('data-he-action="void" data-he-id="2"');
        expect(confirm).not.toContain('data-he-action="edit" data-he-id="2"');
    });

    test('newest first and voided rows hidden', () => {
        const older = { ...staffScreening, id: 9, event_date: '2020-01-01', mr_id: 'DRD0001' };
        const voided = { ...staffScreening, id: 10, mr_id: 'DRD0999', voided_at: '2026-01-01' };
        const html = Card.renderLists({ events: [older, staffScreening, voided] }, {});
        expect(html.indexOf('DRD0101')).toBeLessThan(html.indexOf('DRD0001'));
        expect(html).not.toContain('DRD0999');
    });

    test('every value is escaped', () => {
        const evil = '<img src=x onerror=alert(1)>';
        const html = Card.renderLists({
            events: [
                { ...patientScreening, place: evil },
                { ...staffScreening, mr_id: evil, detail: { ...staffScreening.detail, note: evil } }
            ]
        }, { canEdit: true, canConfirm: true });
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        const sug = Card.renderSuggestions([{ mr_id: evil, date: '2026-01-02', item_name: evil, suggestion: {} }]);
        expect(sug).not.toContain('<img');
    });
});

describe('renderSuggestions', () => {
    test('Dari tagihan DRDxxxx <date>: <item name> with Catat and Abaikan', () => {
        const html = Card.renderSuggestions([
            { item_table: 'main', item_id: 5, mr_id: 'DRD1500', date: '2026-11-04', item_name: 'Pasang IUD', suggestion: { kind: 'kb_pasang' } }
        ]);
        expect(html).toContain('Dari tagihan DRD1500 4 November 2026: Pasang IUD');
        expect(html).toContain('data-he-action="catat" data-he-index="0"');
        expect(html).toContain('data-he-action="abaikan" data-he-index="0"');
        expect(Card.renderSuggestions([])).toBe('');
    });

    test('Catat prefills kind and date; Lepas Pasang opens as Lepas Pasang', () => {
        const lp = Card.optionsFromSuggestion({ date: '2026-11-04', suggestion: rules.billSuggestion('Lepas Pasang IUD') }, {});
        expect(lp.list).toBe('kb');
        expect(lp.values.action).toBe('lepas_pasang');
        expect(lp.values.event_date).toBe('2026-11-04');
        expect(lp.family).toBe('iud');
        const pap = Card.optionsFromSuggestion({ date: '2026-11-04', suggestion: rules.billSuggestion('Papsmear') }, {});
        expect(pap.list).toBe('skrining');
        expect(pap.values.method).toBe('pap');
        expect(pap.values.result).toBeUndefined();
        const vaksin = Card.optionsFromSuggestion({ date: '2026-11-04', suggestion: rules.billSuggestion('Injeksi Vaksin HPV') }, { plannedDoses: 2 });
        expect(vaksin.list).toBe('hpv');
        expect(vaksin.values.dose_no).toBeUndefined();
        expect(vaksin.values.planned_doses).toBe(2);
    });
});

describe('form values', () => {
    const today = '2026-12-19';

    test('Lepas Pasang creates two rows on the same date', () => {
        const out = Card.readValues('kb', { event_date: '2026-12-01', action: 'lepas_pasang', device: 'iud_hormonal_52' }, today);
        expect(JSON.parse(JSON.stringify(out.bodies))).toEqual([
            { kind: 'kb_lepas', event_date: '2026-12-01', detail: { replaced: true } },
            { kind: 'kb_pasang', event_date: '2026-12-01', detail: { device: 'iud_hormonal_52', life_years: 8 } }
        ]);
    });

    test('every body passes the backend staff validation', () => {
        const cases = [
            ['skrining', { event_date: '2026-12-01', method: 'kolposkopi', result: 'belum_keluar', note: ' x ' }],
            ['kb', { event_date: '2026-12-01', action: 'pasang', device: 'iud_hormonal_lain', life_years: '6' }],
            ['kb', { event_date: '2026-12-01', action: 'kontrol' }],
            ['kb', { event_date: '2026-12-01', action: 'lepas' }],
            ['hpv', { event_date: '2026-12-01', dose_no: '2', planned_doses: '3' }]
        ];
        for (const [list, values] of cases) {
            const out = Card.readValues(list, values, today);
            expect(out.error).toBeUndefined();
            for (const body of out.bodies) {
                expect(rules.validateEvent(JSON.parse(JSON.stringify(body)), { source: 'staff', today }).ok).toBe(true);
            }
        }
    });

    test('date is required and never later than today', () => {
        expect(Card.readValues('kb', { action: 'kontrol' }, today).error).toBe('Tanggal belum diisi.');
        expect(Card.readValues('kb', { event_date: '2026-12-20', action: 'kontrol' }, today).error).toBe('Tanggal tidak boleh di masa depan.');
        expect(Card.formHtml({ list: 'kb', values: {}, today })).toContain('max="2026-12-19"');
    });

    test('Konfirmasi of a "Tidak tahu" screening needs a result picked by staff', () => {
        const values = Card.valuesFromEvent(patientScreening);
        expect(values.result).toBe('');
        expect(values.method).toBe('iva');
        expect(Card.readValues('skrining', { ...values, event_date: '2024-05-14' }, today).error).toBe('Pilih hasil skrining.');
        expect(Card.formHtml({ list: 'skrining', values, today })).not.toContain('value="tidak_tahu"');
    });

    test('Konfirmasi of a month-only patient date leaves the day to staff', () => {
        const values = Card.valuesFromEvent(patientScreening);
        expect(values.event_date).toBe('');
        expect(values.date_hint).toBe('Menurut pasien: Mei 2024');
        expect(Card.formHtml({ list: 'skrining', values, today })).toContain('Menurut pasien: Mei 2024');
        expect(Card.readValues('skrining', { ...values, result: 'normal' }, today).error).toBe('Tanggal belum diisi.');
        expect(Card.valuesFromEvent(staffScreening).event_date).toBe('2026-03-02');
        expect(Card.valuesFromEvent(staffScreening).date_hint).toBeUndefined();
    });

    test('life years for iud_hormonal_lain, dose not above planned', () => {
        expect(Card.readValues('kb', { event_date: '2026-12-01', action: 'pasang', device: 'iud_hormonal_lain', life_years: '11' }, today).error)
            .toBe('Masa pakai harus 1-10 tahun.');
        expect(Card.readValues('hpv', { event_date: '2026-12-01', dose_no: '3', planned_doses: '2' }, today).error).toBeTruthy();
    });

    test('editing a Lepas Pasang row keeps replaced', () => {
        const row = { kind: 'kb_lepas', detail: { replaced: true } };
        const body = Card.readValues('kb', { ...Card.valuesFromEvent(row), event_date: '2026-12-01' }, today).bodies[0];
        expect(Card.keepReplaced(row, body).detail.replaced).toBe(true);
    });
});

describe('page wiring', () => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });
    const state = {
        currentMrId: 'DRD1800',
        recordData: { mrId: 'DRD1800', patientId: 'P2026510', created_at: '2026-12-01T03:00:00.000Z' },
        patientData: { id: 'P2026510' },
        appointmentData: { appointment_date: '2026-12-05' }
    };

    test('ids and visit date from the live state; the date is never later than today', () => {
        expect(Card.patientIdOf(state)).toBe('P2026510');
        expect(Card.mrIdOf(state)).toBe('DRD1800');
        expect(Card.visitDateOf(state)).toBe('2026-12-05');
        expect(Card.visitDateOf({ appointmentData: { appointment_date: '2999-01-01' } })).toBe(Card.localDay(new Date()));
    });

    test('planned doses: recorded plan first, else from age', () => {
        expect(Card.plannedDosesFor({ events: [hpv], age: 30 })).toBe(2);
        expect(Card.plannedDosesFor({ events: [], age: 12 })).toBe(2);
        expect(Card.plannedDosesFor({ events: [], age: null })).toBe(3);
    });

    test('mount reads events and suggestions; Lepas Pasang posts two rows with the visit mr_id', async () => {
        const { ctx, node, Card: card } = load({
            fetchImpl: async (url) => ok(url.includes('bill-suggestions') ? [] : { events: [], age: 30 }),
            swalResults: [{ isConfirmed: true, value: [
                { kind: 'kb_lepas', event_date: '2026-12-05', detail: { replaced: true } },
                { kind: 'kb_pasang', event_date: '2026-12-05', detail: { device: 'implan_1', life_years: 3 } }
            ] }]
        });
        await card.mount(state);
        const urls = ctx.fetch.mock.calls.map((c) => c[0]);
        expect(urls[0]).toContain('/api/health-events/patient/P2026510?');
        expect(urls[1]).toContain('/api/health-events/patient/P2026510/bill-suggestions?');
        expect(node('health-events-card').innerHTML).toContain('Skrining, KB &amp; Vaksin HPV');
        ctx.fetch.mockClear();
        await card.add('kb');
        const posts = ctx.fetch.mock.calls.filter((c) => c[1].method === 'POST');
        expect(posts).toHaveLength(2);
        expect(JSON.parse(posts[0][1].body)).toMatchObject({ mr_id: 'DRD1800', kind: 'kb_lepas' });
        expect(JSON.parse(posts[1][1].body)).toMatchObject({ mr_id: 'DRD1800', kind: 'kb_pasang' });
        expect(posts[0][0]).toContain('/api/health-events/patient/P2026510?');
    });

    test('confirm and void hit the dokter/bidan routes with patient_id', async () => {
        const { ctx, Card: card } = load({
            fetchImpl: async (url) => ok(url.includes('bill-suggestions') ? [] : { events: [staffScreening, patientScreening], age: 30 }),
            swalResults: [
                { isConfirmed: true, value: [{ kind: 'skrining_serviks', event_date: '2024-05-01', detail: { method: 'iva', result: 'normal' } }] },
                { isConfirmed: true, value: 'salah input' }
            ]
        });
        await card.mount(state);
        ctx.fetch.mockClear();
        await card.confirmRow(2);
        const confirm = ctx.fetch.mock.calls.find((c) => c[0].includes('/confirm'));
        expect(confirm[0]).toContain('/api/health-events/2/confirm?');
        expect(JSON.parse(confirm[1].body)).toMatchObject({ patient_id: 'P2026510', mr_id: 'DRD1800', detail: { result: 'normal' } });
        await card.voidRow(1);
        const del = ctx.fetch.mock.calls.find((c) => c[1].method === 'DELETE');
        expect(del[0]).toContain('/api/health-events/1?patient_id=P2026510&reason=salah%20input');
    });

    const suggestion = {
        item_table: 'main', item_id: 7, mr_id: 'DRD1500', date: '2026-11-04', item_name: 'Papsmear',
        suggestion: { kind: 'skrining_serviks', detail: { method: 'pap' } }
    };
    const papBody = [{ kind: 'skrining_serviks', event_date: '2026-11-04', detail: { method: 'pap', result: 'normal' } }];
    const clickOn = (dataset) => ({ target: { closest: () => ({ dataset }) } });

    test('Catat saves with the bill visit mr_id; + Tambah keeps the open visit', async () => {
        const { ctx, Card: card } = load({
            fetchImpl: async (url) => ok(url.includes('bill-suggestions') ? [suggestion] : { events: [], age: 30 }),
            swalResults: [{ isConfirmed: true, value: papBody }, { isConfirmed: true, value: papBody }]
        });
        await card.mount(state);
        ctx.fetch.mockClear();
        await card.onClick(clickOn({ heAction: 'catat', heIndex: '0' }));
        let posts = ctx.fetch.mock.calls.filter((c) => c[1].method === 'POST');
        expect(posts).toHaveLength(1);
        expect(JSON.parse(posts[0][1].body).mr_id).toBe('DRD1500');
        ctx.fetch.mockClear();
        await card.onClick(clickOn({ heAction: 'add', heList: 'skrining' }));
        posts = ctx.fetch.mock.calls.filter((c) => c[1].method === 'POST');
        expect(JSON.parse(posts[0][1].body).mr_id).toBe('DRD1800');
    });

    test('a second click while busy sends no second request; buttons are disabled meanwhile', async () => {
        let release;
        const pending = new Promise((resolve) => { release = resolve; });
        const { ctx, node, Card: card } = load({
            fetchImpl: async (url, init) => {
                if (init && init.method === 'POST') { await pending; return ok({ id: 1 }); }
                return ok(url.includes('bill-suggestions') ? [suggestion] : { events: [], age: 30 });
            },
            swalResults: [{ isConfirmed: true, value: papBody }, { isConfirmed: true, value: papBody }]
        });
        await card.mount(state);
        const buttons = [{ disabled: false }, { disabled: false }];
        node('health-events-card').querySelectorAll = () => buttons;
        ctx.fetch.mockClear();
        const first = card.onClick(clickOn({ heAction: 'catat', heIndex: '0' }));
        await new Promise((r) => setImmediate(r));
        expect(buttons.every((b) => b.disabled)).toBe(true);
        await card.onClick(clickOn({ heAction: 'catat', heIndex: '0' }));
        await card.onClick(clickOn({ heAction: 'abaikan', heIndex: '0' }));
        expect(ctx.Swal.fire).toHaveBeenCalledTimes(1);
        expect(ctx.fetch.mock.calls.filter((c) => c[1].method === 'POST')).toHaveLength(1);
        release();
        await first;
        expect(buttons.every((b) => !b.disabled)).toBe(true);
        expect(ctx.fetch.mock.calls.filter((c) => c[1].method === 'POST')).toHaveLength(1);
    });

    test('a failed request re-enables the buttons', async () => {
        const { ctx, node, Card: card } = load({
            fetchImpl: async (url, init) => (init && init.method === 'POST'
                ? { ok: false, status: 400, json: async () => ({ success: false, message: 'Pilihan tidak valid.' }) }
                : ok(url.includes('bill-suggestions') ? [] : { events: [], age: 30 })),
            swalResults: [{ isConfirmed: true, value: papBody }]
        });
        await card.mount(state);
        const buttons = [{ disabled: false }];
        node('health-events-card').querySelectorAll = () => buttons;
        await card.onClick(clickOn({ heAction: 'add', heList: 'skrining' }));
        expect(ctx.window.showToast).toHaveBeenCalledWith('error', 'Pilihan tidak valid.');
        expect(buttons[0].disabled).toBe(false);
        expect(card._busy).toBe(false);
    });

    test('Konfirmasi and Hapus hidden for a non dokter/bidan user', () => {
        const { Card: card } = load({
            windowExtra: { currentStaffUser: { role_id: 99 }, isPregnancyCloserUser: () => false }
        });
        const html = card.render({ events: [staffScreening, patientScreening], suggestions: [] });
        expect(html).not.toContain('Konfirmasi');
        expect(html).not.toContain('Hapus');
        expect(html).toContain('Ubah');
    });
});

describe('anamnesa forms', () => {
    const forms = ['gyn_repro/anamnesa-gyn_repro.js', 'gyn_special/anamnesa-gyn_special.js', 'obstetri/anamnesa-obstetri.js'];

    test.each(forms)('%s has the placeholder after Riwayat KB and imports the card', (file) => {
        const src = read(file);
        expect(src).toContain('<div id="health-events-card"></div>');
        expect(src.indexOf('<div id="health-events-card"></div>')).toBeGreaterThan(src.indexOf('<h4>Riwayat KB</h4>'));
        expect(src).toMatch(/import\('\.\.\/shared\/health-events-card\.js\?v=' \+/);
    });

    test.each(forms)('%s never adds health-event fields to the anamnesa save payload', (file) => {
        // The form only holds the placeholder and mounts the card; nothing else mentions health events.
        const lines = read(file).split(/\r?\n/).filter((line) => /health|\bhe-/i.test(line));
        const allowed = /<div id="health-events-card"><\/div>|import\('\.\.\/shared\/health-events-card\.js|Health events card failed|mountHealthEvents\(state\)|"Skrining, KB & Vaksin HPV"/;
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) expect(line).toMatch(allowed);
    });

    test('the card has no anamnesa input the form save could pick up', () => {
        expect(CARD_SOURCE).not.toContain('anamnesa-field');
        expect(CARD_SOURCE).not.toMatch(/id="anamnesa-/);
    });
});
