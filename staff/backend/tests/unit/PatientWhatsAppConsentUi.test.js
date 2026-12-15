const fs = require('fs');
const path = require('path');

// Patient portal WhatsApp consent UI (public/scripts/wa-consent.js): booking, profile, Beranda.
const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadModule() {
    const src = read('public/scripts/wa-consent.js').replace(/^export /gm, '');
    return new Function(`${src}; return { QUESTION, questionFor, loadConsent, saveConsent, mountBookingConsent, mountProfileConsent, mountHomeConsentPrompt };`)();
}

function makeEl(tag) {
    const node = {
        tag, children: [], attrs: {}, style: {}, textContent: '', checked: false, hidden: false,
        disabled: false, className: '', listeners: {}, removed: false,
        appendChild(child) { node.children.push(child); return child; },
        setAttribute(k, v) { node.attrs[k] = v; },
        addEventListener(type, fn) { node.listeners[type] = fn; },
        replaceChildren(...kids) { node.children = kids; },
        remove() { node.removed = true; },
        classList: { contains: () => false }
    };
    return node;
}

function fakeDoc(extra = {}) {
    const hosts = { ...extra };
    return {
        hosts,
        createElement: makeEl,
        getElementById: (id) => hosts[id] || null,
        querySelector: () => null
    };
}

function walk(node, out = []) {
    out.push(node);
    node.children.forEach((c) => walk(c, out));
    return out;
}

function reply(body, ok = true, status = 200) {
    return { ok, status, json: async () => body };
}

describe('QUESTION and request helpers', () => {
    const mod = loadModule();

    test('QUESTION is the approved text with the placeholder', () => {
        expect(mod.QUESTION).toBe('Kirim pengingat dan pengumuman klinik ke WhatsApp saya (<nomor tersamar>)? Pesan hanya pemberitahuan singkat, tanpa data medis.');
        expect(mod.questionFor('0812••••7890')).toBe('Kirim pengingat dan pengumuman klinik ke WhatsApp saya (0812••••7890)? Pesan hanya pemberitahuan singkat, tanpa data medis.');
    });

    test('loadConsent is null when fetch rejects or answers 403', async () => {
        expect(await mod.loadConsent({ token: 't', fetchImpl: async () => { throw new Error('net'); } })).toBeNull();
        expect(await mod.loadConsent({ token: 't', fetchImpl: async () => reply({ success: false }, false, 403) })).toBeNull();
    });

    test('loadConsent returns consent and masked number with a cache-busting GET', async () => {
        const calls = [];
        const result = await mod.loadConsent({ token: 'tok', fetchImpl: async (url, init) => { calls.push([url, init]); return reply({ success: true, consent: null, phone_masked: '0812••••7890' }); } });
        expect(result).toEqual({ consent: null, phone_masked: '0812••••7890' });
        expect(calls[0][0]).toMatch(/^\/api\/patient\/whatsapp-consent\?_t=\d+$/);
        expect(calls[0][1].headers.Authorization).toBe('Bearer tok');
        expect(calls[0][1].headers['Cache-Control']).toBe('no-cache');
    });

    test('loadConsent without a token or with a mock- token makes no request', async () => {
        const fetchImpl = jest.fn();
        expect(await mod.loadConsent({ token: '', fetchImpl })).toBeNull();
        expect(await mod.loadConsent({ token: 'mock-1', fetchImpl })).toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('saveConsent sends PUT with consent and source', async () => {
        const calls = [];
        const ok = await mod.saveConsent(true, 'booking', { token: 'tok', fetchImpl: async (url, init) => { calls.push([url, init]); return reply({ success: true, consent: true }); } });
        expect(ok).toBe(true);
        expect(calls[0][1].method).toBe('PUT');
        expect(JSON.parse(calls[0][1].body)).toEqual({ consent: true, source: 'booking' });
        expect(calls[0][1].headers['Content-Type']).toBe('application/json');
        expect(calls[0][0]).toMatch(/^\/api\/patient\/whatsapp-consent\?_t=\d+$/);
    });

    test('saveConsent is false on an error answer or a rejected fetch', async () => {
        expect(await mod.saveConsent(true, 'profile', { token: 't', fetchImpl: async () => reply({ success: false, code: 'NO_PHONE' }, false, 400) })).toBe(false);
        expect(await mod.saveConsent(true, 'profile', { token: 't', fetchImpl: async () => { throw new Error('x'); } })).toBe(false);
    });
});

describe('mountBookingConsent', () => {
    const mod = loadModule();

    test('host stays empty when consent is true or false', async () => {
        for (const consent of [true, false]) {
            const host = makeEl('div');
            const ctl = mod.mountBookingConsent(host, { doc: fakeDoc(), token: 't', fetchImpl: async () => reply({ success: true, consent, phone_masked: '0812••••7890' }) });
            await ctl.ready;
            expect(host.children).toHaveLength(0);
        }
    });

    test('host stays empty without a number or on error', async () => {
        const host = makeEl('div');
        await mod.mountBookingConsent(host, { doc: fakeDoc(), token: 't', fetchImpl: async () => reply({ success: true, consent: null, phone_masked: null }) }).ready;
        expect(host.children).toHaveLength(0);
        await mod.mountBookingConsent(host, { doc: fakeDoc(), token: 't', fetchImpl: async () => { throw new Error('x'); } }).ready;
        expect(host.children).toHaveLength(0);
    });

    test('unticked checkbox with the question; ticked saves true, unticked saves nothing', async () => {
        const calls = [];
        const fetchImpl = async (url, init) => {
            calls.push(init.method);
            return init.method === 'PUT' ? reply({ success: true }) : reply({ success: true, consent: null, phone_masked: '0812••••7890' });
        };
        const host = makeEl('div');
        const ctl = mod.mountBookingConsent(host, { doc: fakeDoc(), token: 't', fetchImpl });
        await ctl.ready;
        const nodes = walk(host);
        const box = nodes.find((n) => n.tag === 'input');
        expect(box.attrs.type).toBe('checkbox');
        expect(box.checked).toBe(false);
        expect(nodes.some((n) => n.textContent === mod.questionFor('0812••••7890'))).toBe(true);

        await ctl.submit();
        expect(calls).toEqual(['GET']);

        box.checked = true;
        await ctl.submit();
        expect(calls).toEqual(['GET', 'PUT']);
    });

    test('submit never throws when the save fails', async () => {
        const fetchImpl = async (url, init) => {
            if (init.method === 'PUT') throw new Error('down');
            return reply({ success: true, consent: null, phone_masked: '0812••••7890' });
        };
        const host = makeEl('div');
        const ctl = mod.mountBookingConsent(host, { doc: fakeDoc(), token: 't', fetchImpl });
        await ctl.ready;
        walk(host).find((n) => n.tag === 'input').checked = true;
        await expect(ctl.submit()).resolves.toBeUndefined();
    });
});

describe('mountProfileConsent', () => {
    const mod = loadModule();

    async function setup(getReply, putReply) {
        const toasts = [];
        const puts = [];
        const host = makeEl('div');
        const fetchImpl = async (url, init) => {
            if (init.method === 'PUT') { puts.push(JSON.parse(init.body)); return putReply(); }
            return getReply();
        };
        await mod.mountProfileConsent(host, { doc: fakeDoc(), token: 't', fetchImpl, toast: (m, t) => toasts.push([m, t]) });
        const box = walk(host).find((n) => n.tag === 'input');
        return { host, box, toasts, puts };
    }

    test('shows the current state, saves at once with source profile', async () => {
        const { box, toasts, puts } = await setup(() => reply({ success: true, consent: false, phone_masked: '0812••••7890' }), () => reply({ success: true, consent: true }));
        expect(box.checked).toBe(false);
        box.checked = true;
        await box.listeners.change();
        expect(puts).toEqual([{ consent: true, source: 'profile' }]);
        expect(toasts).toEqual([['Pengaturan WhatsApp disimpan', 'success']]);
        expect(box.checked).toBe(true);
    });

    test('failure reverts the switch and toasts', async () => {
        const { box, toasts } = await setup(() => reply({ success: true, consent: false, phone_masked: '0812••••7890' }), () => reply({ success: false, code: 'X' }, false, 500));
        box.checked = true;
        await box.listeners.change();
        expect(box.checked).toBe(false);
        expect(toasts).toEqual([['Gagal menyimpan. Coba lagi.', 'error']]);
    });

    test('NO_PHONE shows the profile hint and reverts', async () => {
        const { box, toasts } = await setup(() => reply({ success: true, consent: null, phone_masked: null }), () => reply({ success: false, code: 'NO_PHONE' }, false, 400));
        expect(box.checked).toBe(false);
        box.checked = true;
        await box.listeners.change();
        expect(box.checked).toBe(false);
        expect(toasts).toEqual([['Lengkapi nomor WhatsApp di profil terlebih dahulu.', 'error']]);
    });

    test('nothing is built when the consent cannot be loaded', async () => {
        const { host } = await setup(async () => { throw new Error('x'); }, () => reply({ success: true }));
        expect(host.children).toHaveLength(0);
    });
});

describe('mountHomeConsentPrompt', () => {
    const mod = loadModule();
    const nullReply = () => reply({ success: true, consent: null, phone_masked: '0812••••7890' });

    function homeDoc() {
        const host = makeEl('section');
        host.hidden = true;
        return { host, doc: fakeDoc({ 'home-wa-consent': host }) };
    }

    test('not mounted for a mock- token', async () => {
        const { host, doc } = homeDoc();
        const fetchImpl = jest.fn();
        await mod.mountHomeConsentPrompt({ doc, token: 'mock-123', fetchImpl });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(host.children).toHaveLength(0);
        expect(host.hidden).toBe(true);
    });

    test('not mounted when consent is already answered or no number', async () => {
        for (const body of [{ success: true, consent: true, phone_masked: '0812••••7890' }, { success: true, consent: false, phone_masked: '0812••••7890' }, { success: true, consent: null, phone_masked: null }]) {
            const { host, doc } = homeDoc();
            await mod.mountHomeConsentPrompt({ doc, token: 't', fetchImpl: async () => reply(body) });
            expect(host.children).toHaveLength(0);
            expect(host.hidden).toBe(true);
        }
    });

    test('not mounted while a pop up is open', async () => {
        const { host, doc } = homeDoc();
        doc.getElementById = (id) => (id === 'home-wa-consent' ? host : id === 'attendance-confirm-overlay' ? makeEl('div') : null);
        await mod.mountHomeConsentPrompt({ doc, token: 't', fetchImpl: async () => nullReply(), wait: async () => {}, attempts: 2 });
        expect(host.children).toHaveLength(0);
        expect(host.hidden).toBe(true);
    });

    test('shows Ya / Tidak; Tidak saves false with source prompt and removes the card', async () => {
        const { host, doc } = homeDoc();
        const puts = [];
        const fetchImpl = async (url, init) => {
            if (init.method === 'PUT') { puts.push(JSON.parse(init.body)); return reply({ success: true }); }
            return nullReply();
        };
        await mod.mountHomeConsentPrompt({ doc, token: 't', fetchImpl });
        expect(host.hidden).toBe(false);
        const nodes = walk(host);
        expect(nodes.some((n) => n.textContent === mod.questionFor('0812••••7890'))).toBe(true);
        const buttons = nodes.filter((n) => n.tag === 'button');
        expect(buttons.map((b) => b.textContent)).toEqual(['Ya', 'Tidak']);
        await buttons[1].listeners.click();
        expect(puts).toEqual([{ consent: false, source: 'prompt' }]);
        expect(host.children).toHaveLength(0);
        expect(host.hidden).toBe(true);
    });

    test('Ya saves true, and a failed save still removes the card', async () => {
        const { host, doc } = homeDoc();
        const puts = [];
        const fetchImpl = async (url, init) => {
            if (init.method === 'PUT') { puts.push(JSON.parse(init.body)); throw new Error('down'); }
            return nullReply();
        };
        await mod.mountHomeConsentPrompt({ doc, token: 't', fetchImpl });
        const yes = walk(host).find((n) => n.tag === 'button' && n.textContent === 'Ya');
        await yes.listeners.click();
        expect(puts).toEqual([{ consent: true, source: 'prompt' }]);
        expect(host.children).toHaveLength(0);
        expect(host.hidden).toBe(true);
    });
});

describe('page wiring (source checks)', () => {
    test('the shell does not know the module', () => {
        expect(read('public/scripts/patient-menu-shell.js')).not.toContain('wa-consent');
    });

    test.each(['public/patient-menu.html', 'public/booking-klinik.html', 'public/profil.html'])('%s imports the module and keeps the zoom lock', (file) => {
        const html = read(file);
        expect(html).toContain('/scripts/wa-consent.js');
        expect(html).toMatch(/<meta[^>]*viewport[^>]*user-scalable=no/);
    });

    test('the module sets no innerHTML and uses no vh unit', () => {
        const src = read('public/scripts/wa-consent.js');
        expect(src).not.toMatch(/innerHTML|insertAdjacentHTML/);
        expect(src).not.toMatch(/\d\s*vh\b/);
    });
});
