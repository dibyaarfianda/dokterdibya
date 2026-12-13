'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const scripts = path.resolve(__dirname, '../../../public/scripts');
const SC = 'SC (Caesar)';
const SPONTAN = 'Spt B (Spontan)';

function localToday() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const unescape = text => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** A small popup built from the form's own HTML: every #id, its value, and the baby rows. */
function popupFrom(html) {
    const make = value => ({
        value, style: {}, textContent: '', listeners: {},
        addEventListener(name, fn) { this.listeners[name] = fn; },
        fire(name) { this.listeners[name]({ target: this }); }
    });
    const byId = {};
    for (const [tag, id] of html.matchAll(/<\w+[^>]*\bid="([^"]+)"[^>]*>/g)) {
        byId[id] = make(unescape((/\bvalue="([^"]*)"/.exec(tag) || [])[1] || ''));
    }
    const selected = /<option value="([^"]*)" selected>/.exec(html);
    byId['bf-method'].value = selected ? unescape(selected[1]) : '';
    const babies = [];
    const addBaby = (weight = '', sex = '') => {
        const parts = { '.bf-baby-weight': make(weight), '.bf-baby-sex': make(sex) };
        babies.push({ querySelector: sel => parts[sel] });
    };
    byId['bf-babies'].insertAdjacentHTML = () => addBaby();
    return {
        byId, babies, addBaby,
        querySelector: sel => byId[sel.slice(1)] || null,
        querySelectorAll: sel => (sel === '.bf-baby' ? babies : [])
    };
}

/** scenario(popup, api) plays the staff member: fills fields, presses Simpan (confirm) or leaves (cancel). */
function load(scenario) {
    const fetch = jest.fn();
    const shown = { messages: [], confirmButton: { disabled: false } };
    const Swal = {
        showValidationMessage: jest.fn(message => shown.messages.push(message)),
        getPopup: () => shown.popup,
        getConfirmButton: () => shown.confirmButton,
        isLoading: () => false,
        fire: jest.fn(async options => {
            shown.options = options;
            shown.popup = popupFrom(options.html);
            options.didOpen(shown.popup);
            return scenario(shown.popup, {
                confirm: async () => {
                    const value = await options.preConfirm();
                    return value === false ? null : { isConfirmed: true, value };
                },
                cancel: () => ({ isConfirmed: false })
            });
        })
    };
    const window = { getAuthToken: () => 'tok' };
    const context = vm.createContext({ window, document: {}, Swal, fetch, console, Date, setTimeout });
    vm.runInContext(fs.readFileSync(path.join(scripts, 'shared/birth-form.js'), 'utf8'), context);
    return { BirthForm: window.BirthForm, fetch, Swal, shown };
}

const plain = value => JSON.parse(JSON.stringify(value));
const fill = (popup, values) => Object.entries(values).forEach(([id, value]) => { popup.byId[`bf-${id}`].value = value; });
const tryThenCancel = values => async (popup, { confirm, cancel }) => {
    fill(popup, values);
    expect(await confirm()).toBeNull();
    return cancel();
};
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('BirthForm.open', () => {
    test('title, button, empty date with max today, fields in the agreed order', async () => {
        const { BirthForm, shown } = load((popup, { cancel }) => cancel());
        await expect(BirthForm.open({ patientName: 'Ibu Melati' })).resolves.toBeNull();
        expect(shown.options.title).toBe('Data kelahiran');
        expect(shown.options.confirmButtonText).toBe('Simpan');
        const { html } = shown.options;
        const date = /<input[^>]*id="bf-date"[^>]*>/.exec(html)[0];
        expect(date).toContain('type="date"');
        expect(date).toContain('value=""');
        expect(date).toContain(`max="${localToday()}"`);
        expect(shown.popup.byId['bf-method'].value).toBe('');
        const order = ['Tanggal lahir', 'Cara lahir', 'Indikasi', 'Tempat lahir (opsional)', 'Bayi (opsional)'].map(label => html.indexOf(label));
        expect(order.every(i => i > -1)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('prefill fills date, method and place, and shows the indication', async () => {
        const { BirthForm, shown } = load((popup, { cancel }) => cancel());
        await BirthForm.open({
            patientName: 'Ibu Melati',
            prefill: { ended_on: '2026-12-01', delivery_method: SC, delivery_place: 'RSIA "Melati"' }
        });
        expect(shown.popup.byId['bf-date'].value).toBe('2026-12-01');
        expect(shown.popup.byId['bf-method'].value).toBe(SC);
        expect(shown.popup.byId['bf-place'].value).toBe('RSIA "Melati"');
        expect(shown.popup.byId['bf-indication-block'].style.display).toBe('');
    });

    test('the indication follows the delivery method', async () => {
        const { BirthForm } = load((popup, { cancel }) => {
            const block = popup.byId['bf-indication-block'];
            const method = popup.byId['bf-method'];
            expect(block.style.display).toBe('none');
            method.value = 'Vakum'; method.fire('change');
            expect(block.style.display).toBe('');
            method.value = SPONTAN; method.fire('change');
            expect(block.style.display).toBe('none');
            return cancel();
        });
        await BirthForm.open({ patientName: 'Ibu Melati' });
        expect.assertions(3);
    });

    test('gestational age on the chosen date is a help line only', async () => {
        const { BirthForm } = load((popup, { cancel }) => {
            const help = popup.byId['bf-ga'];
            const date = popup.byId['bf-date'];
            expect(help.textContent).toBe('Usia kehamilan pada tanggal ini: 38 minggu 2 hari');
            date.value = '2026-02-01'; date.fire('change');
            expect(help.textContent).toBe('');
            date.value = '2026-03-10'; date.fire('change');
            expect(help.textContent).toBe('Usia kehamilan pada tanggal ini: 0 minggu 2 hari');
            date.value = ''; date.fire('change');
            expect(help.textContent).toBe('');
            return cancel();
        });
        await BirthForm.open({ patientName: 'Ibu Melati', hpht: '2026-03-08', prefill: { ended_on: '2026-12-01' } });
        expect.assertions(4);
    });

    test.each([
        ['Tanggal lahir wajib diisi', { method: SPONTAN }],
        ['Tanggal lahir tidak boleh di masa depan', { date: '2999-01-01', method: SPONTAN }],
        ['Cara lahir wajib diisi', { date: '2026-12-01' }],
        ['Indikasi wajib diisi untuk persalinan SC/Vakum/Forceps', { date: '2026-12-01', method: SC, indication: '  ' }]
    ])('refuses with "%s"', async (message, values) => {
        const { BirthForm, shown } = load(tryThenCancel(values));
        await expect(BirthForm.open({ patientName: 'Ibu Melati' })).resolves.toBeNull();
        expect(shown.messages).toEqual([message]);
    });

    test.each(['2,9', '3.1', '99', '7001'])('refuses the baby weight %s instead of dropping it', async weight => {
        const { BirthForm, shown } = load(async (popup, { confirm, cancel }) => {
            fill(popup, { date: '2026-12-01', method: SPONTAN });
            popup.addBaby(weight, 'L');
            expect(await confirm()).toBeNull();
            return cancel();
        });
        await BirthForm.open({ patientName: 'Ibu Melati' });
        expect(shown.messages).toEqual(['Berat bayi harus 100 sampai 7000 gram']);
    });

    test('returns the typed facts; empty baby rows are dropped', async () => {
        const { BirthForm } = load((popup, { confirm }) => {
            fill(popup, { date: '2026-12-01', method: SC, indication: ' letak sungsang ', place: ' RS Melati ' });
            popup.byId['bf-add-baby'].fire('click');
            popup.addBaby('2965', 'P');
            return confirm();
        });
        const birth = await BirthForm.open({ patientName: 'Ibu Melati' });
        expect(plain(birth)).toEqual({
            ended_on: '2026-12-01', delivery_method: SC, delivery_indication: 'letak sungsang',
            delivery_place: 'RS Melati', babies: [{ weight_g: 2965, sex: 'P', alive: true }]
        });
    });

    test('a spontaneous birth sends no indication and leaves out empty optional facts', async () => {
        const { BirthForm } = load((popup, { confirm }) => {
            fill(popup, { date: '2026-12-01', method: SPONTAN, indication: 'sisa ketikan' });
            return confirm();
        });
        expect(plain(await BirthForm.open({ patientName: 'Ibu Melati' })))
            .toEqual({ ended_on: '2026-12-01', delivery_method: SPONTAN });
    });

    test('at most ten baby rows', async () => {
        const { BirthForm, shown } = load((popup, { cancel }) => {
            for (let i = 0; i < 12; i++) popup.byId['bf-add-baby'].fire('click');
            return cancel();
        });
        await BirthForm.open({ patientName: 'Ibu Melati' });
        expect(shown.popup.babies).toHaveLength(10);
    });

    test('a hostile name and place are escaped', async () => {
        const { BirthForm, shown } = load((popup, { cancel }) => cancel());
        const evil = '<img src=x onerror=alert(1)>';
        await BirthForm.open({ patientName: evil, prefill: { delivery_place: `">${evil}` } });
        expect(shown.options.html).not.toContain('<img');
        expect(shown.options.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    test('onSave: a refused save keeps the form open with the escaped message; a later save closes it', async () => {
        const onSave = jest.fn()
            .mockRejectedValueOnce(new Error('Tanggal <b>salah</b>'))
            .mockResolvedValueOnce();
        const { BirthForm, shown } = load(async (popup, { confirm }) => {
            fill(popup, { date: '2026-12-01', method: SPONTAN });
            expect(await confirm()).toBeNull();
            expect(popup.byId['bf-date'].value).toBe('2026-12-01');
            return confirm();
        });
        const birth = await BirthForm.open({ patientName: 'Ibu Melati', onSave });
        expect(shown.messages).toEqual(['Tanggal &lt;b&gt;salah&lt;/b&gt;']);
        expect(onSave).toHaveBeenCalledTimes(2);
        expect(onSave).toHaveBeenLastCalledWith(birth);
        expect(shown.options.showLoaderOnConfirm).toBe(true);
    });
});

describe('BirthForm.open after a save without a known result', () => {
    const facts = { date: '2026-12-01', method: SPONTAN };
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));

    test.each([
        ['no connection', fetch => fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
        ['a gateway page', fetch => fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => { throw new Error('html'); } })]
    ])('%s: Simpan stays disabled and nothing is sent again', async (_, answer) => {
        const ctx = load(async (popup, { confirm, cancel }) => {
            fill(popup, facts);
            expect(await confirm()).toBeNull();
            ctx.shown.confirmButton.disabled = false; // SweetAlert2 re-enables its buttons after a refused preConfirm
            await settle();
            expect(ctx.shown.confirmButton.disabled).toBe(true);
            expect(await confirm()).toBeNull();
            return cancel();
        });
        answer(ctx.fetch);
        await expect(ctx.BirthForm.open({ patientName: 'Ibu Melati', onSave: b => ctx.BirthForm.submit('P1', b) })).resolves.toBeNull();
        expect(ctx.fetch).toHaveBeenCalledTimes(1);
        expect(ctx.shown.messages).toHaveLength(2);
        expect(ctx.shown.messages[1]).toBe(ctx.shown.messages[0]);
        expect(ctx.shown.messages[0]).toContain('Muat ulang halaman sebelum mencoba lagi.');
    });

    test('a server refusal leaves Simpan usable', async () => {
        const ctx = load(async (popup, { confirm }) => {
            fill(popup, facts);
            expect(await confirm()).toBeNull();
            await settle();
            expect(ctx.shown.confirmButton.disabled).toBe(false);
            return confirm();
        });
        ctx.fetch
            .mockResolvedValueOnce(reply(400, { success: false, message: 'Tanggal lahir tidak valid.' }))
            .mockResolvedValueOnce(reply(200, { success: true }));
        const birth = await ctx.BirthForm.open({ patientName: 'Ibu Melati', onSave: b => ctx.BirthForm.submit('P1', b) });
        expect(birth.ended_on).toBe('2026-12-01');
        expect(ctx.fetch).toHaveBeenCalledTimes(2);
    });
});

describe('BirthForm requests', () => {
    const birth = { ended_on: '2026-12-01', delivery_method: SPONTAN };

    test('submit posts the facts and returns the answer', async () => {
        const { BirthForm, fetch } = load();
        fetch.mockResolvedValueOnce(reply(200, { success: true, child_number: 2, message: 'ok' }));
        await expect(BirthForm.submit('P/1', birth)).resolves.toEqual({ success: true, child_number: 2, message: 'ok' });
        const [url, options] = fetch.mock.calls[0];
        expect(url).toBe('/api/patients/P%2F1/mark-delivered');
        expect(options.method).toBe('POST');
        expect(options.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer tok' });
        expect(JSON.parse(options.body)).toEqual(birth);
    });

    test('submit sends the pregnancy on screen when the caller knows it', async () => {
        const { BirthForm, fetch } = load();
        fetch.mockResolvedValue(reply(200, { success: true }));
        await BirthForm.submit('P1', birth, { pregnancyId: 7 });
        await BirthForm.submit('P1', birth, { pregnancyId: '' });
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...birth, pregnancy_id: 7 });
        expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(birth);
        expect(birth).not.toHaveProperty('pregnancy_id');
    });

    test('submit throws the server message, or a clear one when there is no answer', async () => {
        const { BirthForm, fetch } = load();
        fetch.mockResolvedValueOnce(reply(409, { success: false, message: 'Kehamilan sudah dilaporkan pasien. Muat ulang halaman.' }));
        await expect(BirthForm.submit('P1', birth)).rejects.toThrow('Kehamilan sudah dilaporkan pasien. Muat ulang halaman.');
        fetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new Error('html'); } });
        await expect(BirthForm.submit('P1', birth)).rejects.toThrow('Gagal menyimpan. Muat ulang halaman sebelum mencoba lagi.');
        fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await expect(BirthForm.submit('P1', birth)).rejects.toThrow('Koneksi terputus. Muat ulang halaman sebelum mencoba lagi.');
    });

    test('stillPregnant posts the pregnancy id', async () => {
        const { BirthForm, fetch } = load();
        fetch.mockResolvedValueOnce(reply(200, { success: true, data: { snoozed_until: '2026-12-20' } }));
        await expect(BirthForm.stillPregnant('P1', 7)).resolves.toBeUndefined();
        expect(fetch.mock.calls[0][0]).toBe('/api/pregnancies/patient/P1/still-ongoing');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ pregnancy_id: 7 });
        fetch.mockResolvedValueOnce(reply(409, { success: false, message: 'Data kehamilan sudah berubah. Muat ulang halaman.' }));
        await expect(BirthForm.stillPregnant('P1', 7)).rejects.toThrow('Data kehamilan sudah berubah. Muat ulang halaman.');
    });
});

test('the delivery methods are the ones the server accepts', async () => {
    const { DELIVERY_METHODS } = require('../../services/PregnancyEpisodeRules');
    const { BirthForm, shown } = load((popup, { cancel }) => cancel());
    await BirthForm.open({ patientName: 'Ibu Melati' });
    const select = /<select id="bf-method"[\s\S]*?<\/select>/.exec(shown.options.html)[0];
    const values = [...select.matchAll(/<option value="([^"]+)"/g)].map(m => unescape(m[1]));
    expect(values).toEqual([...DELIVERY_METHODS]);
});

describe('the patientTools feature', () => {
    /** Runs the real loader; a script whose address contains `broken` fails to load. */
    async function loadPatientTools(broken) {
        const requested = [];
        const window = { location: { href: 'https://example.test/', origin: 'https://example.test' }, STAFF_CACHE_VERSION: 'v1' };
        const document = {
            scripts: [],
            createElement: () => ({ dataset: {}, on: {}, addEventListener(name, fn) { this.on[name] = fn; } }),
            head: {
                appendChild(script) {
                    requested.push(new URL(script.src).pathname.split('/').pop());
                    setTimeout(() => script.on[broken && script.src.includes(broken) ? 'error' : 'load'](), 0);
                }
            }
        };
        const log = { error: jest.fn() };
        const source = fs.readFileSync(path.join(scripts, 'shell/feature-loader.js'), 'utf8')
            .replace('export function ensureFeature', 'function ensureFeature')
            .replace(/export \{[^}]*\};/, 'globalThis.ensureFeature = ensureFeature;');
        const context = vm.createContext({ window, document, URL, console: log });
        vm.runInContext(source, context);
        const error = await context.ensureFeature('patientTools').then(() => null, e => e);
        return { requested, error, log };
    }

    test('loads the form, then patient-tools.js', async () => {
        const { requested, error, log } = await loadPatientTools();
        expect(error).toBeNull();
        expect(requested).toEqual(['birth-form.js', 'patient-tools.js']);
        expect(log.error).not.toHaveBeenCalled();
    });

    test('still loads patient-tools.js when the form fails to load, and logs it', async () => {
        const { requested, error, log } = await loadPatientTools('birth-form.js');
        expect(error).toBeNull();
        expect(requested).toEqual(['birth-form.js', 'patient-tools.js']);
        expect(log.error).toHaveBeenCalledTimes(1);
    });

    test('a failed patient-tools.js is still an error', async () => {
        expect((await loadPatientTools('patient-tools.js')).error).not.toBeNull();
    });
});
