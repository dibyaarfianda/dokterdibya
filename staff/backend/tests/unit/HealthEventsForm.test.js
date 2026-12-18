const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const SRC = fs.readFileSync(path.join(root, 'public/scripts/health-events-form.js'), 'utf8').replace(/^export /gm, '');
const mod = new Function(`${SRC}; return { formHtml, readForm, saveEvent, deleteEvent, syncForm, groupOf };`)();

// Minimal form stand-in: named controls with value/checked, plus data-show-for elements.
function fakeForm(group, values = {}, showFor = []) {
    const controls = {};
    Object.keys(values).forEach((name) => {
        const v = values[name];
        controls[name] = typeof v === 'boolean' ? { checked: v, value: 'on' } : { value: v, checked: false };
    });
    const shown = showFor.map((key) => ({ hidden: false, getAttribute: () => key }));
    return {
        shown,
        getAttribute: (name) => (name === 'data-group' ? group : null),
        querySelector: (sel) => {
            const m = /^\[name="([^"]+)"\]$/.exec(sel);
            return m ? controls[m[1]] || null : null;
        },
        querySelectorAll: (sel) => (sel === '[data-show-for]' ? shown : [])
    };
}

const okResponse = (status = 201, body = { success: true }) => ({ ok: status < 400, status, json: async () => body });

describe('formHtml', () => {
    test('screening form: patient choices only, no kolposkopi, no belum keluar', () => {
        const html = mod.formHtml('skrining_serviks', { today: '2026-12-19' });
        expect(html).toContain('data-group="skrining_serviks"');
        expect(html).toContain('Pap smear');
        expect(html).toContain('Tes HPV DNA');
        expect(html).toContain('Tidak tahu');
        expect(html).not.toMatch(/kolposkopi/i);
        expect(html).not.toContain('belum_keluar');
        expect(html).toContain('max="2026-12-19"');
        expect(html).toContain('name="month_only"');
        expect(html).toContain('Simpan');
        expect(html).not.toContain('name="note"');
    });

    test('KB and HPV forms', () => {
        const kb = mod.formHtml('kb', { today: '2026-12-19' });
        expect(kb).toContain('data-group="kb"');
        expect(kb).toContain('IUD tembaga');
        expect(kb).toContain('Implan 2 batang');
        expect(kb).toContain('name="life_years"');
        expect(kb).toContain('name="replaced"');
        const hpv = mod.formHtml('hpv_dosis', { today: '2026-12-19', planned: 3 });
        expect(hpv).toContain('name="dose_no"');
        expect(hpv).toMatch(/<option value="3" selected>3 dosis/);
        expect(mod.formHtml('nonsense')).toBe('');
    });

    test('edit prefill escapes the place and keeps a month-only date as month', () => {
        const event = { id: 21, kind: 'skrining_serviks', date: '2026-03-01', date_precision: 'month', source: 'patient', place: '"><script>x</script>', method: 'iva', result: 'normal' };
        const html = mod.formHtml('skrining_serviks', { today: '2026-12-19', event });
        expect(html).toContain('data-event-id="21"');
        expect(html).not.toContain('<script>x');
        expect(html).toContain('&quot;&gt;&lt;script&gt;');
        expect(html).toMatch(/name="month_only" checked/);
        expect(html).toMatch(/<option value="03" selected>Maret/);
        expect(html).toMatch(/<option value="2026" selected>2026/);
        expect(html).toMatch(/<option value="iva" selected>IVA/);
    });
});

describe('formHtml prefill from the row', () => {
    test('life_years of an "IUD hormonal (lainnya)" row and planned_doses of an HPV row', () => {
        const kb = mod.formHtml('kb', { today: '2026-12-19', event: { id: 31, kind: 'kb_pasang', date: '2026-05-01', source: 'patient', device: 'iud_hormonal_lain', life_years: 6 } });
        expect(kb).toMatch(/name="life_years"[^>]*value="6"/);
        const copper = mod.formHtml('kb', { today: '2026-12-19', event: { id: 32, kind: 'kb_pasang', date: '2026-05-01', source: 'patient', device: 'iud_tembaga', life_years: 10 } });
        expect(copper).toMatch(/name="life_years"[^>]*value=""/);
        const hpv = mod.formHtml('hpv_dosis', { today: '2026-12-19', planned: 3, event: { id: 51, kind: 'hpv_dosis', date: '2026-05-01', source: 'patient', dose_no: 1, planned_doses: 2 } });
        expect(hpv).toMatch(/<option value="2" selected>2 dosis/);
        expect(hpv).not.toMatch(/<option value="3" selected>3 dosis/);
        const noRowPlan = mod.formHtml('hpv_dosis', { today: '2026-12-19', planned: 3, event: { id: 52, kind: 'hpv_dosis', date: '2026-05-01', source: 'patient', dose_no: 1 } });
        expect(noRowPlan).toMatch(/<option value="3" selected>3 dosis/);
    });
});

describe('readForm', () => {
    test('screening with a day date', () => {
        const input = mod.readForm(fakeForm('skrining_serviks', { event_date: '2026-03-12', method: 'pap', result: 'normal', place: ' Puskesmas ' }));
        expect(input).toEqual({ event_date: '2026-03-12', date_precision: 'day', kind: 'skrining_serviks', detail: { method: 'pap', result: 'normal' }, place: 'Puskesmas' });
    });

    test('month-only date is sent as event_month', () => {
        const input = mod.readForm(fakeForm('hpv_dosis', { month_only: true, event_month_m: '06', event_month_y: '2025', dose_no: '1', planned_doses: '2' }));
        expect(input.event_month).toBe('2025-06');
        expect(input.date_precision).toBe('month');
        expect(input.event_date).toBeUndefined();
        expect(input.detail).toEqual({ dose_no: 1, planned_doses: 2 });
    });

    test('KB actions', () => {
        expect(mod.readForm(fakeForm('kb', { kb_action: 'kb_pasang', event_date: '2026-07-05', device: 'iud_tembaga' })).detail).toEqual({ device: 'iud_tembaga' });
        expect(mod.readForm(fakeForm('kb', { kb_action: 'kb_pasang', event_date: '2026-07-05', device: 'iud_hormonal_lain', life_years: '5' })).detail).toEqual({ device: 'iud_hormonal_lain', life_years: 5 });
        expect(mod.readForm(fakeForm('kb', { kb_action: 'kb_pasang', event_date: '2026-07-05', device: 'iud_hormonal_lain', life_years: '' })).error).toBe('Isi masa pakai 1 sampai 10 tahun.');
        const lepas = mod.readForm(fakeForm('kb', { kb_action: 'kb_lepas', event_date: '2026-07-05', replaced: true }));
        expect(lepas.kind).toBe('kb_lepas');
        expect(lepas.detail).toEqual({ replaced: true });
        expect(mod.readForm(fakeForm('kb', { kb_action: 'kb_kontrol', event_date: '2026-07-05' })).detail).toEqual({});
    });

    test('missing fields give a message', () => {
        expect(mod.readForm(fakeForm('skrining_serviks', { method: 'pap', result: 'normal' })).error).toBe('Tanggal belum diisi.');
        expect(mod.readForm(fakeForm('skrining_serviks', { month_only: true, event_month_m: '03' })).error).toBe('Pilih bulan dan tahun.');
        expect(mod.readForm(fakeForm('skrining_serviks', { event_date: '2026-03-12', result: 'normal' })).error).toBe('Pilih jenis pemeriksaan.');
        expect(mod.readForm(fakeForm('hpv_dosis', { event_date: '2026-03-12', dose_no: '3', planned_doses: '2' })).error)
            .toBe('Dosis ke tidak boleh lebih dari jumlah dosis yang direncanakan.');
    });

    test('syncForm shows only the active fields', () => {
        const form = fakeForm('kb', { kb_action: 'kb_lepas', month_only: false }, ['day', 'month', 'kb_pasang', 'iud_hormonal_lain', 'kb_lepas']);
        mod.syncForm(form);
        const hidden = Object.fromEntries(form.shown.map((el) => [el.getAttribute(), el.hidden]));
        expect(hidden).toEqual({ day: false, month: true, kb_pasang: true, iud_hormonal_lain: true, kb_lepas: false });
    });
});

describe('saveEvent and deleteEvent', () => {
    const input = { kind: 'skrining_serviks', event_date: '2026-03-12', date_precision: 'day', detail: { method: 'pap', result: 'normal' }, place: '' };

    test('new entry posts to the patient route with the token', async () => {
        const fetchImpl = jest.fn(async () => okResponse(201));
        const result = await mod.saveEvent(input, { token: 'TOK', fetchImpl });
        expect(result).toEqual({ ok: true, message: 'Tersimpan.' });
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('/api/patient/health-events');
        expect(init.method).toBe('POST');
        expect(init.headers.Authorization).toBe('Bearer TOK');
        expect(JSON.parse(init.body)).toEqual(input);
    });

    test('edit uses PUT on the id', async () => {
        const fetchImpl = jest.fn(async () => okResponse(200));
        await mod.saveEvent(input, { token: 'TOK', fetchImpl, id: 21 });
        expect(fetchImpl.mock.calls[0][0]).toBe('/api/patient/health-events/21');
        expect(fetchImpl.mock.calls[0][1].method).toBe('PUT');
    });

    test('403 and 400 show the server message', async () => {
        const closed = jest.fn(async () => okResponse(403, { success: false, message: 'Kartu kesehatan belum dibuka untuk akun Anda.' }));
        expect(await mod.saveEvent(input, { token: 'TOK', fetchImpl: closed }))
            .toEqual({ ok: false, message: 'Kartu kesehatan belum dibuka untuk akun Anda.' });
        const bad = jest.fn(async () => okResponse(400, { success: false, message: 'Tanggal tidak boleh di masa depan.' }));
        expect((await mod.saveEvent(input, { token: 'TOK', fetchImpl: bad })).message).toBe('Tanggal tidak boleh di masa depan.');
    });

    test('no request without a token, with a form error, or on a network failure message', async () => {
        const fetchImpl = jest.fn();
        expect((await mod.saveEvent(input, { fetchImpl })).ok).toBe(false);
        expect(await mod.saveEvent({ error: 'Tanggal belum diisi.' }, { token: 'T', fetchImpl })).toEqual({ ok: false, message: 'Tanggal belum diisi.' });
        expect(fetchImpl).not.toHaveBeenCalled();
        const broken = jest.fn(async () => { throw new Error('offline'); });
        expect((await mod.saveEvent(input, { token: 'T', fetchImpl: broken })).message).toBe('Gagal menyimpan. Coba lagi.');
    });

    test('delete sends DELETE with the token', async () => {
        const fetchImpl = jest.fn(async () => okResponse(200));
        expect(await mod.deleteEvent(21, { token: 'TOK', fetchImpl })).toEqual({ ok: true, message: 'Dihapus.' });
        expect(fetchImpl.mock.calls[0][0]).toBe('/api/patient/health-events/21');
        expect(fetchImpl.mock.calls[0][1].method).toBe('DELETE');
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer TOK');
        const missing = jest.fn(async () => okResponse(404, { success: false, message: 'Catatan tidak ditemukan.' }));
        expect(await mod.deleteEvent(99, { token: 'TOK', fetchImpl: missing })).toEqual({ ok: false, message: 'Catatan tidak ditemukan.' });
    });
});
