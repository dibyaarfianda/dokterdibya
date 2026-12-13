const fs = require('fs');
const path = require('path');

// Patient page "Siapkan kunjungan" (public/siapkan-kunjungan.html + scripts/siapkan-kunjungan.js).
// Spec 2026-12-12-patient-pre-anamnesa-design.md sections 5.2, 5.3, 5.4.
const root = path.resolve(__dirname, '../../../../');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const HTML = read('public/siapkan-kunjungan.html');
const JS = read('public/scripts/siapkan-kunjungan.js');
const CSS = read('public/styles/siapkan-kunjungan.css');

// The script is an export-free IIFE: run it with a stub window and no document, then read the helpers.
function load() {
    const win = {};
    new Function('window', 'document', JS)(win, undefined);
    return win.SiapkanKunjungan;
}

const q = (key, type, extra) => ({ key, label: key, type, ...extra });

describe('siapkan-kunjungan.html', () => {
    test('locks the viewport exactly like the other patient pages', () => {
        expect(HTML).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">');
    });
    test('uses no dr. Dibya logo', () => {
        expect(HTML).not.toMatch(/dibya/i);
        expect(JS).not.toMatch(/dibya[^\s]*\.(svg|png)/i);
    });
    test('loads its own script and styles on the tool shell, Jadwal nav active', () => {
        expect(HTML).toMatch(/<script src="\/scripts\/patient-tool-shell\.js\?v=[^"]+"><\/script>/);
        expect(HTML).toMatch(/<script src="\/scripts\/siapkan-kunjungan\.js\?v=[^"]+"><\/script>/);
        expect(HTML).toMatch(/<link rel="stylesheet" href="\/styles\/siapkan-kunjungan\.css\?v=[^"]+">/);
        expect(HTML).toContain('Siapkan kunjungan.');
        expect(HTML).toContain('data-tool-shell-active="jadwal"');
        expect(JS).toContain("activeNav: 'jadwal'");
    });
});

describe('siapkan-kunjungan.css', () => {
    test('has no vh units (Android WebView)', () => {
        expect(CSS).not.toMatch(/\d(\.\d+)?\s*[sdl]?vh\b/);
    });
});

describe('siapkan-kunjungan.js source rules', () => {
    test('no skip and no "Masih sama" screen', () => {
        expect(JS).not.toMatch(/Lewati/);
        expect(JS).not.toMatch(/Masih sama/);
    });
    test('has the cancel link and every state text', () => {
        expect(JS).toContain('Tidak jadi datang? Batalkan booking');
        expect(JS).toContain('Booking tidak aktif.');
        expect(JS).toContain('Jawaban Anda sudah dibaca klinik.');
        expect(JS).toContain('Fitur ini belum tersedia.');
        expect(JS).toContain('Terima kasih. Jawaban Anda sudah diterima klinik.');
        expect(JS).toContain('Belum tersimpan. Periksa koneksi Anda.');
        expect(JS).toContain('Saya mengerti');
        expect(JS).toContain('Ceritakan dengan kata-kata sendiri');
        expect(JS).toContain('Ubah jawaban');
    });
    test('uses the existing cancel endpoint and confirmation text', () => {
        expect(JS).toContain("'/api/sunday-appointments/' + ");
        expect(JS).toContain("'/cancel'");
        expect(JS).toContain('Batalkan janji temu?');
        expect(JS).toContain('Tidak dapat hadir sesuai jadwal');
        expect(JS).toContain('Ya, Batalkan');
        expect(JS).toContain('Alasan pembatalan minimal 10 karakter.');
    });
    test('story textarea limit, no-cache fetches, session token, 401 redirect', () => {
        expect(JS).toContain("maxlength', '10000'");
        expect(JS).toContain("'_t=' + Date.now()");
        expect(JS).toContain("'Cache-Control': 'no-cache'");
        expect(JS).toContain('session.getToken()');
        expect(JS).not.toMatch(/localStorage\.getItem/);
        expect(JS).toContain("'/patient-login.html?next=' + encodeURIComponent(");
    });
    test('never uses toISOString or new Date("YYYY-MM-DD")', () => {
        expect(JS).not.toMatch(/toISOString/);
        expect(JS).not.toMatch(/new Date\(\s*['"`]?\d{4}-/);
        expect(JS).not.toMatch(/new Date\(\s*(value|iso|str|dateStr)\s*\)/);
    });
    test('debounced save of 600 ms', () => {
        expect(JS).toMatch(/SAVE_DELAY_MS\s*=\s*600/);
    });
});

describe('helpers', () => {
    const data = {
        complaints: ['perdarahan'],
        answers: { sejak: '1_3_hari' },
        story: '',
        missing: ['hpht'],
        complaint_options: [{ code: 'perdarahan', label: 'Perdarahan / flek' }, { code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri' }],
        questions: [
            q('sejak', 'choice', { options: [{ value: '1_3_hari', label: '1 sampai 3 hari' }, { value: 'tidak_tahu', label: 'Tidak tahu' }] }),
            q('hpht', 'date_or_unknown', { unknown_label: 'Lupa' })
        ]
    };

    test('exposes the helpers on window.SiapkanKunjungan', () => {
        const api = load();
        expect(typeof api.stepsFor).toBe('function');
        expect(typeof api.nextStep).toBe('function');
        expect(typeof api.summaryLines).toBe('function');
        expect(typeof api.canSend).toBe('function');
    });

    test('stepsFor: complaint, the server questions in order, story, summary', () => {
        const { stepsFor } = load();
        expect(stepsFor(data)).toEqual(['complaint', 'sejak', 'hpht', 'story', 'summary']);
        expect(stepsFor({ ...data, questions: [] })).toEqual(['complaint', 'story', 'summary']);
    });

    test('nextStep: goes forward, skips questions already answered, stops at the summary', () => {
        const { nextStep } = load();
        const steps = ['complaint', 'sejak', 'hpht', 'story', 'summary'];
        expect(nextStep(steps, 0, {})).toBe(1);
        expect(nextStep(steps, 0, { sejak: 'hari_ini' })).toBe(2);
        expect(nextStep(steps, 1, { sejak: 'hari_ini', hpht: 'lupa' })).toBe(3);
        expect(nextStep(steps, 3, {})).toBe(4);
        expect(nextStep(steps, 4, {})).toBe(4);
    });

    test('canSend only when nothing is missing', () => {
        const { canSend } = load();
        expect(canSend(data)).toBe(false);
        expect(canSend({ ...data, missing: [] })).toBe(true);
        expect(canSend({ ...data, missing: undefined })).toBe(false);
    });

    test('summaryLines: complaint labels, answer labels, way-out labels, dates, escaped text', () => {
        const { summaryLines } = load();
        const lines = summaryLines({
            ...data,
            answers: { sejak: 'tidak_tahu', hpht: '2026-11-03' },
            story: 'Nyeri <b>hebat</b>'
        }).join('\n');
        expect(lines).toContain('Perdarahan / flek');
        expect(lines).toContain('Tidak tahu');
        expect(lines).toContain('03/11/2026');
        expect(lines).toContain('&lt;b&gt;hebat&lt;/b&gt;');
        expect(lines).not.toContain('<b>');
        const forgot = summaryLines({ ...data, answers: { hpht: 'lupa' } }).join('\n');
        expect(forgot).toContain('Lupa');
        expect(forgot).toContain('Belum dijawab');
    });

    test('summaryLines escapes a typed answer and a complaint label', () => {
        const { summaryLines } = load();
        const lines = summaryLines({
            complaints: ['lainnya'], answers: { lainnya_detail: '<b>x</b>' }, story: '', missing: [],
            complaint_options: [{ code: 'lainnya', label: '<b>Lainnya</b>' }],
            questions: [q('lainnya_detail', 'text', { empty_label: 'Tidak ada' })]
        }).join('\n');
        expect(lines).not.toContain('<b>');
        expect(lines).toContain('&lt;b&gt;x&lt;/b&gt;');
    });

    test('payloadOf always sends the full state (ruling R10)', () => {
        const { payloadOf } = load();
        expect(payloadOf({ complaints: ['a'], answers: { x: 1 }, story: 's', other: 1 })).toEqual({ complaints: ['a'], answers: { x: 1 }, story: 's' });
        expect(payloadOf({})).toEqual({ complaints: [], answers: {}, story: '' });
    });

    test('payloadOf leaves out a pregnancy list with an unfinished card', () => {
        const { payloadOf } = load();
        const body = payloadOf({
            complaints: ['kontrol_rutin'],
            answers: { gravida: 3, kehamilan_sebelumnya: [{ outcome: 'lahir_hidup', year: 2019 }, {}], keluarga: ['tidak_ada'] },
            story: ''
        });
        expect(body.answers).not.toHaveProperty('kehamilan_sebelumnya');
        expect(body.answers).toEqual({ gravida: 3, keluarga: ['tidak_ada'] });
        const half = payloadOf({ answers: { kehamilan_sebelumnya: [{ outcome: 'abortus' }, { year: 2020 }] } });
        expect(half.answers).not.toHaveProperty('kehamilan_sebelumnya');
    });

    test('payloadOf sends a pregnancy list when every card has an outcome', () => {
        const { payloadOf } = load();
        const rows = [{ outcome: 'lahir_hidup', year: 2019, babies: [{ weight_g: 3000 }] }, { outcome: 'abortus', kuretase: 'ya' }];
        expect(payloadOf({ answers: { kehamilan_sebelumnya: rows } }).answers.kehamilan_sebelumnya).toEqual(rows);
    });

    test('payloadOf sends the explicit way-out (empty list = "Tidak ingat detailnya")', () => {
        const { payloadOf } = load();
        expect(payloadOf({ answers: { kehamilan_sebelumnya: [] } }).answers).toEqual({ kehamilan_sebelumnya: [] });
    });

    test('rendering the pregnancy list never writes state', () => {
        const fn = JS.slice(JS.indexOf('function pregnancyRows('), JS.indexOf('function commitRows('));
        expect(fn).toContain('return rows;');
        expect(fn).not.toMatch(/state\.answers\[[^\]]+\]\s*=/);
        expect(fn).not.toMatch(/changed\(\)/);
    });

    test('loading view shows text and a failed send toasts only once', () => {
        expect(JS).toMatch(/case 'loading':\s*root\.appendChild\(el\('p', '[^']*', 'Memuat\.\.\.'\)\);/);
        // A failed save already toasted "Belum tersimpan…": send() returns before the submit call.
        expect(JS).toMatch(/await save\(\);\s*\} catch \(saveError\) \{[\s\S]*?return;\s*\}\s*try \{\s*var res = await api\('POST'/);
    });

    test('localDate uses local date components', () => {
        const { localDate } = load();
        expect(localDate(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    });

    test('isAnswered follows the answer vocabulary', () => {
        const { isAnswered } = load();
        expect(isAnswered(q('a', 'choice'), undefined)).toBe(false);
        expect(isAnswered(q('a', 'choice'), 'x')).toBe(true);
        expect(isAnswered(q('a', 'multi'), [])).toBe(false);
        expect(isAnswered(q('a', 'multi'), ['tidak_ada'])).toBe(true);
        expect(isAnswered(q('a', 'number'), 0)).toBe(true);
        expect(isAnswered(q('a', 'number'), 'tidak_tahu')).toBe(true);
        expect(isAnswered(q('a', 'text'), '  ')).toBe(false);
        expect(isAnswered(q('a', 'text'), '-')).toBe(true);
        expect(isAnswered(q('a', 'date_or_unknown'), 'lupa')).toBe(true);
        expect(isAnswered(q('a', 'date_or_unknown'), '2026-11-03', '2026-12-12')).toBe(true);
        expect(isAnswered(q('a', 'date_or_unknown'), '2026-12-13', '2026-12-12')).toBe(false);
        expect(isAnswered(q('a', 'pregnancy_list'), [])).toBe(true);
        expect(isAnswered(q('a', 'pregnancy_list'), [{ outcome: 'abortus' }, {}])).toBe(false);
    });
});

// The whole page on a small fake DOM: the birth report opened from the complaint step.
describe('complaint "Kontrol setelah melahirkan"', () => {
    class El {
        constructor(tag) {
            this.tag = tag; this.kids = []; this.listeners = {}; this.attrs = {}; this.style = {};
            this.className = ''; this.disabled = false; this._text = '';
            this.classList = { add() {}, remove() {}, toggle() {} };
        }
        appendChild(child) { this.kids.push(child); return child; }
        remove() {}
        set textContent(value) { this.kids = []; this._text = String(value); }
        get textContent() { return this._text + this.kids.map(k => k.textContent).join(''); }
        setAttribute(name, value) { this.attrs[name] = value; }
        getAttribute(name) { return this.attrs[name]; }
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
        querySelectorAll() { return []; }
        all() { return [this, ...this.kids.flatMap(k => k.all())]; }
    }
    const settle = () => new Promise(resolve => setImmediate(resolve));

    async function page({ prompt = true, ongoing = true, realTimers = false, server: over = {} } = {}) {
        const app = new El('div');
        const calls = [];
        const server = {
            complaints: [], answers: {}, story: '', status: 'draft', ongoing, available: true, active: true, locked: false, failPut: false, failGet: false, hangGet: false, ...over
        };
        const view = () => ({
            available: server.available, active: server.active, locked: server.locked, complete: false, status: server.status,
            booking: { id: 7, date: '2026-12-13', category: 'obstetri' }, progress: { done: 0, total: 1 }, danger_flags: [], missing: ['complaints'],
            complaints: server.complaints, answers: server.answers, story: server.story,
            complaint_options: [{ code: 'kontrol_rutin', label: 'Kontrol rutin' }, { code: 'pasca_salin', label: 'Kontrol setelah melahirkan' }],
            questions: server.complaints.includes('pasca_salin') ? [q('keluhan_pasca_salin', 'text', { label: 'Apa keluhan Anda sekarang?' })] : [q('hpht', 'date_or_unknown', { label: 'Haid terakhir' })],
            birth_report: server.ongoing && server.complaints.includes('pasca_salin') ? { hpht: '2026-03-17' } : null
        });
        const fetch = async (url, init) => {
            calls.push(init.method);
            if (init.method === 'PUT') {
                if (server.failPut) throw new Error('offline');
                Object.assign(server, JSON.parse(init.body));
            } else if (server.hangGet) return new Promise(() => {});
            else if (server.failGet) throw new Error('offline');
            return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify({ success: true, data: view() })) };
        };
        const opened = [];
        const win = {
            location: { search: '?booking=7', pathname: '/siapkan-kunjungan.html' }, setTimeout: () => 1, clearTimeout() {},
            PatientSession: { getToken: () => 'tok', clearAuth() {} }, PatientToolShell: { init() {} }
        };
        win.top = win; win.self = win;
        if (realTimers) win.setTimeout = (fn, ms) => setTimeout(fn, ms);
        if (prompt) win.PregnancyReportPrompt = { openFor: options => { calls.push('open'); opened.push(options); return prompt !== 'busy'; } };
        const document = {
            getElementById: id => (id === 'sk-app' ? app : app.all().find(n => n.id === id) || null), createElement: tag => new El(tag), body: new El('body')
        };
        new Function('window', 'document', 'fetch', JS)(win, document, fetch);
        await settle();
        const press = async text => {
            const b = app.all().find(n => n.tag === 'button' && n.textContent === text);
            if (!b) throw new Error('no button ' + text);
            if (!b.disabled) b.listeners.click.forEach(fn => fn());
            await settle(); await settle();
        };
        return { app, calls, opened, server, press, text: () => app.textContent };
    }
    const COMPLAINT = 'Kontrol setelah melahirkan';
    const NEXT_QUESTION = 'Apa keluhan Anda sekarang?';

    test('the prompt script is loaded before the page script, with the same version', () => {
        expect(HTML).toMatch(/<script src="\/scripts\/pregnancy-report-prompt\.js\?v=([^"]+)"><\/script>\s*<script src="\/scripts\/siapkan-kunjungan\.js\?v=\1"><\/script>/);
    });

    test('"Lanjut" saves the draft, then opens the report; a result re-reads the form, keeps the answers and goes on', async () => {
        const p = await page();
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        expect(p.calls).toEqual(['GET', 'PUT', 'open']);
        expect(p.opened[0]).toMatchObject({ hpht: '2026-03-17', answer: 'lahir_sehat' });
        expect(p.text()).not.toContain(NEXT_QUESTION);
        p.server.ongoing = false;
        p.opened[0].onDone('closed');
        await settle(); await settle();
        expect(p.calls).toEqual(['GET', 'PUT', 'open', 'GET']);
        expect(p.text()).toContain(NEXT_QUESTION);
        expect(p.server.complaints).toEqual(['pasca_salin']);
    });

    test('"Nanti saja" also re-reads the form and goes on; the report is opened once per page view', async () => {
        const p = await page();
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        p.opened[0].onLater();
        await settle(); await settle();
        expect(p.calls.slice(-1)).toEqual(['GET']);
        expect(p.text()).toContain(NEXT_QUESTION);
        await p.press('Kembali');
        await p.press('Lanjut');
        expect(p.opened).toHaveLength(1);
        expect(p.text()).toContain(NEXT_QUESTION);
    });

    test('"Lanjut" does nothing while the report is open', async () => {
        const p = await page();
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        await p.press('Lanjut');
        expect(p.opened).toHaveLength(1);
        expect(p.text()).not.toContain(NEXT_QUESTION);
    });

    test('an unreadable refresh keeps the last data and goes on', async () => {
        const p = await page();
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        p.server.failGet = true;
        p.opened[0].onDone('closed');
        await settle(); await settle();
        expect(p.text()).toContain(NEXT_QUESTION);
    });

    test('while re-reading "Lanjut" says "Memuat..."; a hanging request gives up after 8 seconds', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        try {
            const p = await page({ realTimers: true });
            await p.press(COMPLAINT);
            await p.press('Lanjut');
            p.server.hangGet = true;
            p.opened[0].onLater();
            await settle();
            const next = p.app.all().find(n => n.tag === 'button' && n.textContent === 'Memuat...');
            expect(next.disabled).toBe(true);
            jest.advanceTimersByTime(7999);
            await settle();
            expect(p.text()).not.toContain(NEXT_QUESTION);
            jest.advanceTimersByTime(1);
            await settle(); await settle();
            expect(p.text()).toContain(NEXT_QUESTION);
            expect(p.app.all().find(n => n.tag === 'button' && n.textContent === 'Lanjut')).toBeDefined();
            expect(p.text()).not.toContain('Memuat...');
        } finally {
            jest.useRealTimers();
        }
    });

    test('a form the clinic opened meanwhile becomes read-only', async () => {
        const p = await page();
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        p.server.locked = true;
        p.opened[0].onLater();
        await settle(); await settle();
        expect(p.text()).toContain('Jawaban Anda sudah dibaca klinik.');
    });

    test.each([
        ['no ongoing pregnancy', { ongoing: false }],
        ['no prompt script', { prompt: false }],
        ['a form already sent', { server: { status: 'submitted' } }]
    ])('%s: goes straight on', async (_name, options) => {
        const p = await page(options);
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        expect(p.opened).toHaveLength(0);
        expect(p.text()).toContain(NEXT_QUESTION);
    });

    test('a prompt that is already open, or a failed save, never holds the page', async () => {
        let p = await page({ prompt: 'busy' });
        await p.press(COMPLAINT);
        await p.press('Lanjut');
        expect(p.text()).toContain(NEXT_QUESTION);
        // The saved draft already has the complaint, so the last good data still offers a report.
        p = await page({ server: { complaints: ['pasca_salin'] } });
        await p.press('Kontrol rutin');
        p.server.failPut = true;
        await p.press('Lanjut');
        expect(p.opened).toHaveLength(0);
        expect(p.text()).not.toContain('Apa yang ingin Anda periksakan?');
    });
});
