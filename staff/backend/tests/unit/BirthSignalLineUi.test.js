'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const scripts = path.resolve(__dirname, '../../../public/scripts');
const read = file => fs.readFileSync(path.join(scripts, file), 'utf8').replace(/\r\n/g, '\n');
const DATA = {
    pregnancy_id: 7, hpht: '2026-03-08', hpl: '2026-12-13',
    signals: [
        { code: 'sc_passed', text: 'Rencana SC 1 Desember 2026 di RSIA Melinda sudah lewat.' },
        { code: 'past_hpl', text: 'HPL 13 Desember 2026 sudah lewat.' }
    ],
    prefill: { ended_on: '2026-12-01', delivery_method: 'SC (Caesar)', delivery_place: 'RSIA Melinda' }
};
const BIRTH = { ended_on: '2026-12-01', delivery_method: 'Spt B (Spontan)' };
const QUESTION = 'Kehamilan masih tercatat berjalan. Sudah lahir?';
const ok = data => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** The holder of one section render; its buttons come from the HTML painted into it. */
function makeHolder() {
    let html = '';
    let buttons = {};
    return {
        paints: 0,
        get innerHTML() { return html; },
        set innerHTML(value) {
            html = value;
            this.paints += 1;
            buttons = {};
            for (const [tag, action] of value.matchAll(/<button[^>]*data-birth-signal="(\w+)"[^>]*>/g)) {
                buttons[action] = {
                    dataset: { birthSignal: action }, disabled: / disabled/.test(tag),
                    addEventListener(name, fn) { this.click = fn; }
                };
            }
        },
        querySelectorAll: () => Object.values(buttons),
        button: action => buttons[action]
    };
}

function load({ role = 'dokter', user = { id: 1 } } = {}) {
    const dom = { holder: makeHolder(), card: null };
    const fetch = jest.fn(async () => ok(DATA));
    const BirthForm = {
        open: jest.fn(async ({ onSave }) => { await onSave(BIRTH); return BIRTH; }),
        submit: jest.fn(async () => ({ success: true })),
        stillPregnant: jest.fn(async () => undefined)
    };
    const window = {
        getAuthToken: () => 'tok',
        showToast: jest.fn(),
        currentStaffUser: user,
        isPregnancyCloserUser: () => role === 'dokter',
        ensureStaffFeature: jest.fn(async () => { window.BirthForm = BirthForm; })
    };
    const document = {
        getElementById: id => ({ 'birth-signal-line': dom.holder, 'pregnancy-history-card': dom.card }[id] || null)
    };
    const context = vm.createContext({ window, document, fetch, console, Date, encodeURIComponent });
    const source = read('sunday-clinic/components/shared/birth-signal-line.js').replace(/^export /gm, '');
    vm.runInContext(`${source}\nglobalThis.refresh = refreshBirthSignalLine;`, context);
    const opts = { patientId: 'P1', mrId: 'DRD9001', patientName: 'Ibu Melati', isCurrent: () => true };
    return { dom, fetch, window, BirthForm, opts, refresh: extra => context.refresh({ ...opts, ...extra }) };
}

describe('the question line', () => {
    test('shows the question and every reason, asked for this patient and visit', async () => {
        const ctx = load();
        await ctx.refresh();
        const html = ctx.dom.holder.innerHTML;
        expect(html).toContain(QUESTION);
        DATA.signals.forEach(signal => expect(html).toContain(signal.text));
        expect(html).toContain('#8a5300');
        const [url, options] = ctx.fetch.mock.calls[0];
        expect(url).toMatch(/^\/api\/pregnancies\/patient\/P1\/birth-signal\?mr_id=DRD9001&/);
        expect(options.headers.Authorization).toBe('Bearer tok');
    });

    test('escapes the texts', async () => {
        const ctx = load();
        ctx.fetch.mockResolvedValue(ok({ ...DATA, signals: [{ code: 'x', text: '<img src=x onerror=1>' }] }));
        await ctx.refresh();
        expect(ctx.dom.holder.innerHTML).not.toContain('<img');
        expect(ctx.dom.holder.innerHTML).toContain('&lt;img');
    });

    test.each([
        ['no signal', async () => ok(null)],
        ['a refused request', async () => ({ ok: false, status: 403, json: async () => ({ success: false, message: 'x' }) })],
        ['no connection', async () => { throw new Error('down'); }],
        ['an unreadable answer', async () => ({ ok: true, json: async () => { throw new Error('html'); } })]
    ])('%s leaves it empty', async (_, answer) => {
        const ctx = load();
        ctx.fetch.mockImplementation(answer);
        await expect(ctx.refresh()).resolves.toBeUndefined();
        expect(ctx.dom.holder.innerHTML).toBe('');
        expect(ctx.window.showToast).not.toHaveBeenCalled();
    });

    test('asks nothing without a patient or a visit', async () => {
        const ctx = load();
        await ctx.refresh({ patientId: null });
        await ctx.refresh({ mrId: null });
        expect(ctx.fetch).not.toHaveBeenCalled();
    });

    test('dokter/bidan get the two buttons, other staff the hint', async () => {
        const closer = load();
        await closer.refresh();
        expect(closer.dom.holder.innerHTML).toContain('Isi data kelahiran');
        expect(closer.dom.holder.innerHTML).toContain('Masih hamil');
        expect(closer.dom.holder.innerHTML).not.toContain('Beri tahu');

        const other = load({ role: 'admin' });
        await other.refresh();
        expect(other.dom.holder.innerHTML).toContain('Beri tahu dokter atau bidan.');
        expect(other.dom.holder.innerHTML).not.toContain('<button');

        const unknown = load({ role: 'admin', user: null });
        await unknown.refresh();
        expect(unknown.dom.holder.innerHTML).toContain('<button');
    });

    test('an answer for a visit that is no longer open is not shown', async () => {
        const ctx = load();
        let open = true;
        ctx.fetch.mockImplementation(async () => { open = false; return ok(DATA); });
        await ctx.refresh({ isCurrent: () => open });
        expect(ctx.dom.holder.innerHTML).toBe('');
    });

    test('a section switch paints the last answer at once; the same answer does not repaint', async () => {
        const ctx = load();
        await ctx.refresh();
        ctx.dom.holder = makeHolder();
        const running = ctx.refresh();
        expect(ctx.dom.holder.innerHTML).toContain(QUESTION);
        await running;
        expect(ctx.fetch).toHaveBeenCalledTimes(2);
        expect(ctx.dom.holder.paints).toBe(1);

        ctx.fetch.mockResolvedValue(ok(null));
        await ctx.refresh();
        expect(ctx.dom.holder.innerHTML).toBe('');
    });

    test('a burst of refreshes is one request, then one more for the newest state', async () => {
        const ctx = load();
        await Promise.all([ctx.refresh(), ctx.refresh(), ctx.refresh(), ctx.refresh()]);
        expect(ctx.fetch).toHaveBeenCalledTimes(2);
    });
});

describe('Isi data kelahiran', () => {
    test('loads the form on first use and passes hpht and prefill; a saved birth empties the line', async () => {
        const ctx = load();
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(ctx.window.ensureStaffFeature).toHaveBeenCalledWith('birthForm');
        expect(ctx.BirthForm.open.mock.calls[0][0]).toMatchObject({
            patientName: 'Ibu Melati', hpht: DATA.hpht, prefill: DATA.prefill
        });
        expect(ctx.BirthForm.submit).toHaveBeenCalledWith('P1', BIRTH);
        // The server may still answer from before the close: the line stays empty.
        expect(ctx.dom.holder.innerHTML).toBe('');
        expect(ctx.fetch).toHaveBeenCalledTimes(2);
    });

    test('re-mounts the history card when it is on screen', async () => {
        const ctx = load();
        const Card = ctx.window.PregnancyHistoryCard = {
            _state: { currentMrId: 'DRD9001' }, _opts: { category: 'obstetri' },
            mount: jest.fn(async () => ({})), clearTotals: jest.fn(), fetchData: jest.fn(), publishTotals: jest.fn()
        };
        ctx.dom.card = {};
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(Card.mount).toHaveBeenCalledWith(Card._state, Card._opts);
    });

    test('on another section the totals for the diagnosis are read again', async () => {
        const ctx = load();
        const Card = ctx.window.PregnancyHistoryCard = {
            mount: jest.fn(), clearTotals: jest.fn(), fetchData: jest.fn(async () => ({ totals: { para: 1 } })), publishTotals: jest.fn()
        };
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(Card.mount).not.toHaveBeenCalled();
        expect(Card.clearTotals).toHaveBeenCalled();
        expect(Card.publishTotals).toHaveBeenCalledWith('P1', { totals: { para: 1 } });
    });

    test('while the form is open both buttons wait, also after a section switch; leaving it gives them back', async () => {
        const ctx = load();
        let leave;
        ctx.BirthForm.open.mockImplementation(() => new Promise(resolve => { leave = () => resolve(null); }));
        await ctx.refresh();
        const click = ctx.dom.holder.button('fill').click();
        await flush();
        expect(ctx.dom.holder.button('fill').disabled).toBe(true);
        ctx.dom.holder = makeHolder();
        await ctx.refresh();
        expect(ctx.dom.holder.button('fill').disabled).toBe(true);
        expect(ctx.dom.holder.button('still').disabled).toBe(true);
        leave();
        await click;
        expect(ctx.dom.holder.button('fill').disabled).toBe(false);
        expect(ctx.BirthForm.submit).not.toHaveBeenCalled();
    });

    test('a save without a known result keeps the buttons disabled', async () => {
        const ctx = load();
        ctx.BirthForm.submit.mockRejectedValue(Object.assign(new Error('Koneksi terputus.'), { unknownResult: true }));
        ctx.BirthForm.open.mockImplementation(async ({ onSave }) => { await onSave(BIRTH).catch(() => {}); return null; });
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(ctx.dom.holder.button('fill').disabled).toBe(true);
        ctx.dom.holder = makeHolder();
        await ctx.refresh();
        expect(ctx.dom.holder.button('fill').disabled).toBe(true);
    });

    test('a refused save reaches the form, and the buttons come back', async () => {
        const ctx = load();
        ctx.BirthForm.submit.mockRejectedValue(new Error('Tanggal lahir tidak sesuai'));
        let shown;
        ctx.BirthForm.open.mockImplementation(async ({ onSave }) => { await onSave(BIRTH).catch(e => { shown = e.message; }); return null; });
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(shown).toBe('Tanggal lahir tidak sesuai');
        expect(ctx.dom.holder.button('fill').disabled).toBe(false);
    });

    test('a form that cannot load says so', async () => {
        const ctx = load();
        ctx.window.ensureStaffFeature = jest.fn(async () => { throw new Error('404'); });
        await ctx.refresh();
        await ctx.dom.holder.button('fill').click();
        expect(ctx.window.showToast).toHaveBeenCalledWith('error', 'Formulir gagal dimuat. Muat ulang halaman.');
        expect(ctx.dom.holder.button('fill').disabled).toBe(false);
    });
});

describe('Masih hamil', () => {
    test('hides the question', async () => {
        const ctx = load();
        await ctx.refresh();
        await ctx.dom.holder.button('still').click();
        expect(ctx.BirthForm.stillPregnant).toHaveBeenCalledWith('P1', 7);
        expect(ctx.dom.holder.innerHTML).toBe('');
    });

    test('a refusal shows the server message and gives the button back', async () => {
        const ctx = load();
        ctx.BirthForm.stillPregnant.mockRejectedValue(new Error('Data kehamilan sudah berubah. Muat ulang halaman.'));
        await ctx.refresh();
        await ctx.dom.holder.button('still').click();
        expect(ctx.window.showToast).toHaveBeenCalledWith('error', 'Data kehamilan sudah berubah. Muat ulang halaman.');
        expect(ctx.dom.holder.button('still').disabled).toBe(false);
    });
});

describe('the visit page', () => {
    const main = read('sunday-clinic/main.js');
    const method = name => {
        const start = main.search(new RegExp(`^    (async )?${name}\\(.*\\) \\{$`, 'm'));
        return main.slice(start, main.indexOf('\n    }\n', start));
    };

    test('render() places the line between the badge and the section and never waits for it', () => {
        const render = method('render');
        const badge = render.indexOf('this.renderCategoryBadge(activeSection)');
        const holder = render.indexOf('<div id="birth-signal-line"></div>');
        expect(badge).toBeGreaterThan(-1);
        expect(holder).toBeGreaterThan(badge);
        expect(render.indexOf('section-container')).toBeGreaterThan(holder);
        expect(render).toContain('this.refreshBirthSignal();');
        expect(render).not.toContain('await this.refreshBirthSignal');
    });

    test('the refresh follows the open visit and hears every section save', () => {
        const refreshBirthSignalLine = jest.fn(async () => undefined);
        const state = { recordData: { patientId: 'P1' }, patientData: { fullName: 'Ibu Melati' } };
        const body = method('refreshBirthSignal').replace(/^\s*refreshBirthSignal/, 'function refreshBirthSignal');
        const run = vm.runInNewContext(`(${body}\n})`, { refreshBirthSignalLine, stateManager: { getState: () => state } });
        const app = { currentMrId: 'DRD9001' };
        run.call(app);
        const opts = refreshBirthSignalLine.mock.calls[0][0];
        expect(opts).toMatchObject({ patientId: 'P1', mrId: 'DRD9001', patientName: 'Ibu Melati' });
        expect(opts.isCurrent()).toBe(true);
        app.currentMrId = 'DRD9002';
        expect(opts.isCurrent()).toBe(false);
        expect(method('constructor')).toMatch(/apiClient\.onSectionSaved = mrId => \{\s*if \(mrId === this\.currentMrId\) this\.refreshBirthSignal\(\);/);
    });

    test('the pregnancy step after an anamnesa save asks again', () => {
        const save = method('saveAnamnesa');
        const step = save.indexOf('PregnancyHistoryCard.runAfterSave(');
        const again = save.indexOf('this.refreshBirthSignal();', step);
        expect(again).toBeGreaterThan(step);
        expect(save.indexOf('autoGenerateAndPersistDiagnosis(', step)).toBeGreaterThan(again);
    });
});

describe('apiClient.onSectionSaved', () => {
    function client(answer) {
        const state = { medicalRecords: { byType: {} }, persistedMedicalRecords: { byType: {} }, dirtyRevision: 0 };
        const stateManager = {
            get: key => state[key], set: (key, value) => { state[key] = value; },
            replaceSectionData: () => {}, markClean: () => {}
        };
        const source = read('sunday-clinic/utils/api-client.js')
            .replace(/^import .*;$/gm, '').replace('export default new APIClient();', 'globalThis.client = new APIClient();');
        const context = vm.createContext({
            window: {}, stateManager, API_ENDPOINTS: {}, TOKEN_KEY: 'k', localStorage: {}, fetch: answer,
            console: { error: jest.fn(), warn: jest.fn() }
        });
        vm.runInContext(source, context);
        return context.client;
    }
    const saved = async () => ({
        ok: true, headers: { get: () => null },
        json: async () => ({ success: true, version: 1, data: { id: 3, record_data: { diagnosis_utama: 'post SC' } } })
    });

    test('tells the visit after a save, and a failing listener never breaks the save', async () => {
        const api = client(saved);
        await expect(api.saveSection('DRD9001', 'diagnosis', { diagnosis_utama: 'post SC' })).resolves.toMatchObject({ success: true });
        api.onSectionSaved = jest.fn(() => { throw new Error('line'); });
        await expect(api.saveSection('DRD9001', 'usg', { a: 1 })).resolves.toMatchObject({ success: true });
        expect(api.onSectionSaved).toHaveBeenCalledWith('DRD9001', 'usg');
    });

    test('is silent after a failed save', async () => {
        const api = client(async () => ({ ok: false, status: 409, statusText: 'x', json: async () => ({ message: 'x' }) }));
        api.onSectionSaved = jest.fn();
        await expect(api.saveSection('DRD9001', 'usg', { a: 1 })).rejects.toThrow('x');
        expect(api.onSectionSaved).not.toHaveBeenCalled();
    });
});

test('the birth form is a feature of its own, loaded with the release version', () => {
    expect(read('shell/feature-loader.js')).toContain("birthForm: () => loadScript('/staff/public/scripts/shared/birth-form.js'),");
});
