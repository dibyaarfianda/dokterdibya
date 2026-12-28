const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.join(__dirname, '../../../..');
const birthPath = path.join(repoRoot, 'public/scripts/birth-details-prompt.js');
const reportPath = path.join(repoRoot, 'public/scripts/pregnancy-report-prompt.js');

// Same fake DOM as PregnancyReportPromptUi.test.js: `children` has no forEach, innerHTML throws.
class FakeElement {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this._kids = [];
        this.parentNode = null;
        this.style = {};
        this.attributes = {};
        this.listeners = {};
        this.className = '';
        this.value = '';
        this.type = '';
        this.disabled = false;
        this.id = '';
        this._text = '';
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this._kids.push(child);
        return child;
    }
    removeChild(child) {
        this._kids = this._kids.filter(c => c !== child);
        child.parentNode = null;
        return child;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    get firstChild() { return this._kids[0] || null; }
    get children() {
        const collection = { length: this._kids.length, item: i => this._kids[i] || null };
        this._kids.forEach((c, i) => { collection[i] = c; });
        return Object.freeze(collection);
    }
    set textContent(value) {
        this._kids.forEach(c => { c.parentNode = null; });
        this._kids = [];
        this._text = String(value);
    }
    get textContent() { return this._text + this._kids.map(c => c.textContent).join(''); }
    set innerHTML(value) { throw new Error('innerHTML must not be used: ' + value); }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    dispatch(type, extra = {}) { (this.listeners[type] || []).forEach(fn => fn({ type, target: this, preventDefault() {}, ...extra })); }
    click() { if (!this.disabled) this.dispatch('click'); }
}

function walk(node, out = []) {
    out.push(node);
    node._kids.forEach(c => walk(c, out));
    return out;
}

const FULL = {
    success: true, ask: true, kind: 'complete', hpht: '2025-06-01', reason: null, pregnancy_id: 7,
    need: { outcome: true, ended_on: true, place: true, method: true },
    known: { ended_on: null, hpht: '2025-06-01' },
    label: 'Kehamilan dengan perkiraan lahir Maret 2026'
};
const KNOWN = {
    success: true, ask: true, kind: 'complete', hpht: '2025-06-01', reason: null, pregnancy_id: 9,
    need: { outcome: false, ended_on: false, place: true, method: false },
    known: { ended_on: '2026-03-05', hpht: '2025-06-01' },
    label: 'Kehamilan dengan perkiraan lahir Maret 2026'
};

function setup({ status = FULL, scripts = [birthPath, reportPath], today = new Date(2026, 11, 20, 10, 0, 0) } = {}) {
    const body = new FakeElement('body');
    body.style.overflow = 'auto';
    const head = new FakeElement('head');
    const docListeners = {};
    const fetch = jest.fn(async url => {
        if (String(url).startsWith('/api/patient/pregnancy-report/status')) {
            return { ok: true, status: 200, json: async () => status };
        }
        throw new Error('unexpected fetch ' + url);
    });
    const RealDate = Date;
    class FixedDate extends RealDate {
        constructor(...args) { if (args.length) super(...args); else super(today.getTime()); }
        static now() { return today.getTime(); }
    }
    const ctx = vm.createContext({
        document: {
            body,
            head,
            createElement: tag => new FakeElement(tag),
            getElementById: id => walk(body).concat(walk(head)).find(n => n.id === id) || null,
            addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); }
        },
        location: { reload: jest.fn() },
        PatientSession: { getToken: () => 'patient-token', isDemoMode: () => false },
        fetch,
        console,
        Date: FixedDate,
        Promise,
        setTimeout
    });
    ctx.window = ctx;
    scripts.forEach(p => vm.runInContext(fs.readFileSync(p, 'utf8'), ctx));
    const all = () => walk(body);
    const q = name => all().find(n => n.getAttribute('data-bdp') === name) || null;
    const text = () => body.textContent;
    const flush = () => new Promise(r => setImmediate(r));
    const respondPost = (statusCode, payload) => {
        fetch.mockImplementationOnce(async () => ({ ok: statusCode >= 200 && statusCode < 300, status: statusCode, json: async () => payload }));
    };
    const pressEscape = () => {
        (docListeners.keydown || []).forEach(fn => fn({ type: 'keydown', key: 'Escape', preventDefault() {} }));
        all().forEach(n => n.dispatch('keydown', { key: 'Escape' }));
    };
    return { ctx, body, head, fetch, q, all, text, flush, respondPost, pressEscape };
}

function buttonsText(env) {
    return env.all().filter(n => n.tagName === 'BUTTON').map(n => n.textContent);
}

function fillBirth(env) {
    env.q('answer-lahir').click();
    env.q('ended_on').value = '2026-03-05';
    env.q('place').value = 'RS X';
    env.q('delivery-normal').click();
}

test('unknown outcome: neutral title, label subtitle, three choices, no way out', () => {
    const env = setup();
    expect(env.ctx.BirthDetailsPrompt.open(FULL)).toBe(true);
    expect(env.text()).toContain('Lengkapi data persalinan');
    expect(env.text()).toContain('Kehamilan dengan perkiraan lahir Maret 2026. Jawaban Ibu membantu dokter menjaga catatan Ibu tetap terbaru.');
    expect(env.q('answer-lahir').textContent).toBe('Sudah melahirkan');
    expect(env.q('answer-keguguran').textContent).toBe('Keguguran');
    expect(env.q('answer-ektopik').textContent).toBe('Hamil di luar kandungan');
    for (const t of buttonsText(env)) expect(t).not.toMatch(/tutup|nanti|lewati|tidak sesuai/i);
    expect(env.body.style.overflow).toBe('hidden');
});

test('overlay click and Escape never close it; a second open is refused', () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    env.all().find(n => n.className === 'ppr-overlay').click();
    env.pressEscape();
    expect(env.q('card')).not.toBeNull();
    expect(env.ctx.BirthDetailsPrompt.open(FULL)).toBe(false);
    expect(env.all().filter(n => n.getAttribute('data-bdp') === 'card')).toHaveLength(1);
});

test('known outcome: section "Tempat dan cara persalinan", only the missing fields, never "melahirkan"', () => {
    const env = setup();
    expect(env.ctx.BirthDetailsPrompt.open(KNOWN)).toBe(true);
    expect(env.text()).toContain('Tempat dan cara persalinan');
    expect(env.q('answer-lahir')).toBeNull();
    expect(env.q('place')).not.toBeNull();
    expect(env.q('ended_on')).toBeNull();
    expect(env.q('delivery-normal')).toBeNull();
    expect(env.text()).not.toMatch(/melahirkan/i);
    expect(env.text()).toContain('Tempat bersalin (RS / klinik / bidan)');
    expect(env.q('place').getAttribute('maxlength')).toBe('120');
    for (const t of buttonsText(env)) expect(t).not.toMatch(/tutup|nanti|lewati/i);
});

test('known outcome with method missing shows the four method chips', () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open({ ...KNOWN, need: { outcome: false, ended_on: false, place: false, method: true } });
    expect(env.q('place')).toBeNull();
    expect(['normal', 'sc', 'vakum', 'forceps'].map(k => env.q('delivery-' + k).textContent))
        .toEqual(['Normal', 'SC', 'Vakum', 'Forceps']);
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Pilih cara persalinan.');
    env.q('delivery-vakum').click();
    env.q('next').click();
    expect(env.q('summary').textContent).toContain('Vakum');
});

test('full birth flow: checks, summary, "Ubah" keeps values, posts the exact body, thanks and reloads', async () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    env.q('answer-lahir').click();
    expect(env.q('ended_on').getAttribute('min')).toBe('2025-06-01');
    expect(env.q('ended_on').getAttribute('max')).toBe('2026-12-20');
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tanggal lahir wajib diisi.');
    env.q('ended_on').value = '2026-12-21';
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tanggal tidak boleh setelah hari ini.');
    env.q('ended_on').value = '2025-05-01';
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tanggal tidak boleh sebelum HPHT.');
    env.q('ended_on').value = '2026-03-05';
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tempat bersalin wajib diisi.');
    env.q('place').value = 'RS X';
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Pilih cara persalinan.');
    env.q('delivery-normal').click();
    expect(env.q('delivery-normal').getAttribute('aria-pressed')).toBe('true');
    expect(env.q('place').value).toBe('RS X');
    env.q('next').click();

    const summary = env.q('summary').textContent;
    expect(summary).toContain('Sudah melahirkan');
    expect(summary).toContain('5 Maret 2026');
    expect(summary).toContain('RS X');
    expect(summary).toContain('Normal');
    expect(env.all().some(n => n.tagName === 'INPUT')).toBe(false);
    env.q('edit').click();
    expect(env.q('place').value).toBe('RS X');
    env.q('next').click();

    env.respondPost(200, { success: true, message: 'Terima kasih, data sudah tersimpan.' });
    env.q('confirm').click();
    await env.flush();
    const [url, options] = env.fetch.mock.calls[0];
    expect(url).toMatch(/^\/api\/patient\/pregnancy-report\?_t=\d+$/);
    expect(options.method).toBe('POST');
    expect(options.headers.Authorization).toBe('Bearer patient-token');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(options.headers['Cache-Control']).toBe('no-cache');
    expect(JSON.parse(options.body)).toEqual({
        kind: 'complete', pregnancy_id: 7, answer: 'lahir', ended_on: '2026-03-05', place: 'RS X', delivery: 'normal'
    });
    expect(env.q('done').textContent).toContain('Terima kasih');
    env.q('close').click();
    expect(env.body.children).toHaveLength(0);
    expect(env.body.style.overflow).toBe('auto');
    expect(env.ctx.location.reload).toHaveBeenCalledTimes(1);
});

test('known outcome posts only the missing field, without answer or date', async () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(KNOWN);
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tempat bersalin wajib diisi.');
    env.q('place').value = '  Bidan Y  ';
    env.q('next').click();
    expect(env.q('summary').textContent).not.toMatch(/melahirkan/i);
    env.respondPost(200, { success: true });
    env.q('confirm').click();
    await env.flush();
    expect(JSON.parse(env.fetch.mock.calls[0][1].body)).toEqual({ kind: 'complete', pregnancy_id: 9, place: 'Bidan Y' });
});

test.each([['keguguran'], ['ektopik']])('loss %s: date required, place optional, no method, neutral thanks', async answer => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    env.q('answer-' + answer).click();
    expect(env.q('delivery-normal')).toBeNull();
    env.q('next').click();
    expect(env.q('error').textContent).toBe('Tanggal wajib diisi.');
    env.q('ended_on').value = '2025-08-10';
    env.q('next').click();
    env.respondPost(200, { success: true });
    env.q('confirm').click();
    await env.flush();
    expect(JSON.parse(env.fetch.mock.calls[0][1].body)).toEqual({ kind: 'complete', pregnancy_id: 7, answer, ended_on: '2025-08-10' });
    const after = env.text();
    for (const word of [/keguguran/i, /luar kandungan/i, /ektopik/i, /selamat/i, /buah hati/i]) expect(after).not.toMatch(word);
});

test('"Kembali" from the form returns to the choices (no exit from the prompt)', () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    env.q('answer-keguguran').click();
    env.q('back').click();
    expect(env.q('answer-lahir')).not.toBeNull();
});

test('400 shows the server message in the form and keeps the values', async () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    fillBirth(env);
    env.q('next').click();
    env.respondPost(400, { success: false, message: 'Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.' });
    env.q('confirm').click();
    await env.flush();
    expect(env.q('error').textContent).toBe('Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.');
    expect(env.q('ended_on').value).toBe('2026-03-05');
    expect(env.q('place').value).toBe('RS X');
    expect(env.ctx.location.reload).not.toHaveBeenCalled();
});

test('409 shows the message, then reloads on OK', async () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    fillBirth(env);
    env.q('next').click();
    env.respondPost(409, { success: false, message: 'Data kehamilan sudah berubah. Muat ulang halaman.' });
    env.q('confirm').click();
    await env.flush();
    expect(env.q('done').textContent).toBe('Data kehamilan sudah berubah. Muat ulang halaman.');
    expect(env.ctx.location.reload).not.toHaveBeenCalled();
    env.q('reload').click();
    expect(env.body.children).toHaveLength(0);
    expect(env.ctx.location.reload).toHaveBeenCalledTimes(1);
});

test('500 or network failure keeps the summary with a retry message', async () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    fillBirth(env);
    env.q('next').click();
    env.respondPost(500, { success: false, message: 'Gagal memproses data' });
    env.q('confirm').click();
    await env.flush();
    expect(env.q('error').textContent).toBe('Gagal menyimpan. Coba lagi.');
    expect(env.q('confirm').disabled).toBe(false);
    expect(env.ctx.location.reload).not.toHaveBeenCalled();
});

test('invalid status data opens nothing', () => {
    const env = setup();
    expect(env.ctx.BirthDetailsPrompt.open(null)).toBe(false);
    expect(env.ctx.BirthDetailsPrompt.open({ ...FULL, kind: 'ongoing' })).toBe(false);
    expect(env.ctx.BirthDetailsPrompt.open({ ...FULL, need: null })).toBe(false);
    expect(env.ctx.BirthDetailsPrompt.open({ ...FULL, pregnancy_id: null })).toBe(false);
    expect(env.body.children).toHaveLength(0);
});

test('shares the ppr style from PregnancyReportPrompt.ensureStyle and adds only its own small block', () => {
    const env = setup();
    env.ctx.BirthDetailsPrompt.open(FULL);
    const ids = walk(env.head).map(n => n.id).filter(Boolean);
    expect(ids).toContain('ppr-style');
    expect(ids).toContain('bdp-style');
    expect(walk(env.head).find(n => n.id === 'bdp-style').textContent).not.toMatch(/\.ppr-card\{/);
});

describe('PregnancyReportPrompt.check delegation', () => {
    test("kind 'complete' opens the birth details prompt", async () => {
        const env = setup({ status: FULL });
        expect(await env.ctx.PregnancyReportPrompt.check()).toBe(true);
        expect(env.q('answer-lahir')).not.toBeNull();
        expect(env.all().some(n => n.getAttribute('data-ppr') === 'answer-masih_hamil')).toBe(false);
        expect(await env.ctx.PregnancyReportPrompt.check()).toBe(false);
        expect(env.ctx.PregnancyReportPrompt.openFor({ answer: 'lahir_sehat' })).toBe(false);
        expect(env.all().filter(n => n.className.indexOf('ppr-card') !== -1)).toHaveLength(1);
    });

    test("kind 'ongoing' still opens the old form", async () => {
        const env = setup({ status: { success: true, ask: true, kind: 'ongoing', hpht: '2026-01-10', reason: 'hpl' } });
        expect(await env.ctx.PregnancyReportPrompt.check()).toBe(true);
        expect(env.all().some(n => n.getAttribute('data-ppr') === 'answer-masih_hamil')).toBe(true);
        expect(env.q('card')).toBeNull();
    });

    test("kind 'complete' without the new module opens nothing", async () => {
        const env = setup({ status: FULL, scripts: [reportPath] });
        expect(await env.ctx.PregnancyReportPrompt.check()).toBe(false);
        expect(env.body.children).toHaveLength(0);
    });
});

test('script has no vh and no innerHTML; both pages load it before the old prompt; sw precaches it', () => {
    const source = fs.readFileSync(birthPath, 'utf8');
    expect(source).not.toMatch(/\d\s*vh\b/);
    expect(source).not.toMatch(/innerHTML|insertAdjacentHTML/);
    for (const page of ['public/patient-menu.html', 'public/album-usg.html']) {
        const html = fs.readFileSync(path.join(repoRoot, page), 'utf8');
        const birthTag = '<script src="/scripts/birth-details-prompt.js?v=20261229kronologi1"></script>';
        const oldTag = '<script src="/scripts/pregnancy-report-prompt.js?v=20261229kronologi1"></script>';
        expect(html).toContain(birthTag);
        expect(html).toContain(oldTag);
        expect(html.indexOf(birthTag)).toBeLessThan(html.indexOf(oldTag));
    }
    const sw = fs.readFileSync(path.join(repoRoot, 'public/sw.js'), 'utf8');
    expect(sw).toContain("const CACHE_VERSION = '20261229kronologi1';");
    expect(sw).toContain("'/scripts/birth-details-prompt.js',");
});
