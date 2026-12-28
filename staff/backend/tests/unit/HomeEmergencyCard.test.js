const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// Minimal fake DOM: getElementById, createElement and insertAdjacentElement are all the module uses.
function fakeDocument() {
    const byId = {};
    const make = (tag) => ({
        tagName: tag, id: '', className: '', innerHTML: '', next: null,
        insertAdjacentElement(where, node) { this.next = node; if (node.id) byId[node.id] = node; return node; },
        remove() { Object.keys(byId).forEach((id) => { if (byId[id] === this) delete byId[id]; }); }
    });
    const anchor = make('section');
    anchor.id = 'home-visit-section';
    byId[anchor.id] = anchor;
    return { anchor, byId, getElementById: (id) => byId[id] || null, createElement: make };
}

function fakeStorage() {
    const data = {};
    return {
        data,
        getItem: (key) => (key in data ? data[key] : null),
        setItem: (key, value) => { data[key] = String(value); },
        removeItem: (key) => { delete data[key]; }
    };
}

function loadModule() {
    const src = read('public/scripts/patient-shell/home-emergency-card.js').replace(/^export /gm, '');
    return new Function(`${src}; return { loadHomeEmergencyCard, EMERGENCY_CARD_FLAG };`)();
}

describe('Beranda line "Kartu darurat"', () => {
    const mod = loadModule();

    test('adds one link to the card page when the card is available', async () => {
        const doc = fakeDocument();
        const storage = fakeStorage();
        const fetchJson = jest.fn(async () => ({ success: true, available: true }));
        expect(await mod.loadHomeEmergencyCard(doc, fetchJson, storage)).toBe(true);
        expect(fetchJson).toHaveBeenCalledWith('/api/patient/emergency-card');
        const added = doc.anchor.next;
        expect(added.id).toBe('home-emergency-card-section');
        expect(added.innerHTML).toContain('href="/kartu-darurat.html"');
        expect(added.innerHTML).toContain('Kartu darurat');
        expect(storage.data[mod.EMERGENCY_CARD_FLAG]).toBe('1');
    });

    test('a second call adds no duplicate', async () => {
        const doc = fakeDocument();
        const fetchJson = jest.fn(async () => ({ success: true, available: true }));
        await mod.loadHomeEmergencyCard(doc, fetchJson, fakeStorage());
        const first = doc.anchor.next;
        await mod.loadHomeEmergencyCard(doc, fetchJson, fakeStorage());
        expect(doc.anchor.next).toBe(first);
        expect(Object.keys(doc.byId).filter((id) => id === 'home-emergency-card-section')).toHaveLength(1);
    });

    test.each([
        ['not available', async () => ({ success: true, available: false })],
        ['a failed answer', async () => ({ success: false })],
        ['an empty answer', async () => null],
        ['a rejected request', async () => { throw new Error('offline'); }]
    ])('adds nothing on %s and clears the flag', async (_name, answer) => {
        const doc = fakeDocument();
        const storage = fakeStorage();
        storage.setItem(mod.EMERGENCY_CARD_FLAG, '1');
        expect(await mod.loadHomeEmergencyCard(doc, jest.fn(answer), storage)).toBe(false);
        expect(doc.anchor.next).toBeNull();
        if (_name !== 'a rejected request') expect(storage.data[mod.EMERGENCY_CARD_FLAG]).toBeUndefined();
    });

    test('removes a line that is on screen when the card is no longer available', async () => {
        const doc = fakeDocument();
        await mod.loadHomeEmergencyCard(doc, async () => ({ success: true, available: true }), fakeStorage());
        await mod.loadHomeEmergencyCard(doc, async () => ({ success: true, available: false }), fakeStorage());
        expect(doc.getElementById('home-emergency-card-section')).toBeNull();
    });

    test('does nothing on a page without the visit section', async () => {
        const fetchJson = jest.fn();
        const doc = { getElementById: () => null };
        expect(await mod.loadHomeEmergencyCard(doc, fetchJson, fakeStorage())).toBe(false);
        expect(fetchJson).not.toHaveBeenCalled();
    });

    test('a storage that throws does not stop the line', async () => {
        const doc = fakeDocument();
        const storage = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
        expect(await mod.loadHomeEmergencyCard(doc, async () => ({ success: true, available: true }), storage)).toBe(true);
    });
});

describe('emergency card entry points', () => {
    test('the visit loader starts the line with one dynamic import, same version as the service worker', () => {
        const visits = read('public/scripts/patient-shell/home-visits.js');
        const version = /const CACHE_VERSION = '([^']+)'/.exec(read('public/sw.js'))[1];
        expect(version).toBe('20261229kronologi1');
        expect(visits).toContain(`import('./home-emergency-card.js?v=${version}')`);
        expect((visits.match(/home-emergency-card\.js/g) || []).length).toBe(1);
    });

    test('the card after the line keeps the normal card spacing, not the first-screen gap', () => {
        // The first-screen gap (up to 168px) would otherwise open right under "Kartu darurat".
        expect(read('public/patient-menu.html'))
            .toMatch(/#home-emergency-card-section ~ \.section \{ --home-action-gap: 18px; \}/);
    });

    test('the home shell itself is not touched (byte budget)', () => {
        expect(read('public/scripts/patient-menu-shell.js')).not.toMatch(/emergency|kartu-darurat/i);
    });

    test('the Dokumen sheet shows the item only when the flag says the card is available', () => {
        const sheetItem = (flag) => {
            const storage = fakeStorage();
            if (flag) storage.setItem('emergency_card_available', '1');
            const src = read('public/scripts/patient-shell/routes.js').replace(/^export /gm, '');
            const data = new Function('sessionStorage', `${src}; return PATIENT_MENU_DATA;`)(storage);
            return data.dokumen.items.find((item) => item[2] === '/kartu-darurat.html');
        };
        expect(sheetItem(false)).toBeUndefined();
        expect(sheetItem(true)[1]).toBe('Kartu Darurat');
        // The list is read at every opening: a flag set after the page loaded still shows the item.
        const storage = fakeStorage();
        const src = read('public/scripts/patient-shell/routes.js').replace(/^export /gm, '');
        const data = new Function('sessionStorage', `${src}; return PATIENT_MENU_DATA;`)(storage);
        expect(data.dokumen.items).toHaveLength(3);
        storage.setItem('emergency_card_available', '1');
        expect(data.dokumen.items).toHaveLength(4);
        const toolShell = read('public/scripts/patient-tool-shell.js');
        expect(toolShell).toMatch(/emergency_card_available/);
        expect(toolShell).toContain("'/kartu-darurat.html'");
    });

    test('the pre-visit form lock never takes the card page away', () => {
        const lock = read('public/scripts/patient-shell/pre-anamnesa-lock.js');
        const list = /const NEVER_LOCKED = \[([\s\S]*?)\];/.exec(lock)[1];
        expect(list).toContain("'/kartu-darurat'");
        // Both importers must name the same file version, or a page keeps the old list.
        const specifiers = [read('public/patient-menu.html'), read('public/scripts/patient-tool-shell.js')]
            .map((src) => /pre-anamnesa-lock\.js\?v=([A-Za-z0-9]+)/.exec(src)[1]);
        expect(specifiers).toEqual(['20261229kronologi1', '20261229kronologi1']);
    });

    test('the old patient version is gone from every page and script', () => {
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) return walk(full);
            return /\.(html|js|css|webmanifest)$/.test(entry.name) ? [full] : [];
        });
        const stale = walk(path.join(root, 'public')).filter((file) => fs.readFileSync(file, 'utf8').includes('20261218darurat1'));
        expect(stale.map((file) => path.relative(root, file))).toEqual([]);
    });
});
