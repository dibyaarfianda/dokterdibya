const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// Fake DOM with a real order: insertAdjacentElement('afterend') puts the node right after the anchor.
function fakeDocument({ withEmergency = false } = {}) {
    const order = [];
    const make = (tag) => ({
        tagName: tag, id: '', className: '', innerHTML: '',
        insertAdjacentElement(where, node) {
            const at = order.indexOf(this);
            order.splice(at + 1, 0, node);
            return node;
        },
        remove() { const at = order.indexOf(this); if (at >= 0) order.splice(at, 1); }
    });
    const visit = make('section'); visit.id = 'home-visit-section'; order.push(visit);
    let emergency = null;
    if (withEmergency) { emergency = make('section'); emergency.id = 'home-emergency-card-section'; order.push(emergency); }
    return {
        order, visit, emergency,
        ids: () => order.map((n) => n.id),
        getElementById: (id) => order.find((n) => n.id === id) || null,
        createElement: make
    };
}

function loadModule() {
    const src = read('public/scripts/patient-shell/home-gyn-cards.js')
        .replace(/^import .*$/gm, '')
        .replace(/^export /gm, '');
    return new Function(`${src}; return { loadHomeGynCards };`)();
}

const lines = [
    { id: 'kontrol', title: 'Kontrol berikutnya', desc: 'Sabtu, 9 Januari 2027 · 3 hari lagi', action: { label: 'Booking', href: '/booking-klinik.html' } },
    { id: 'cycle', title: 'Siklus haid', desc: 'Hari ke-5', action: { label: 'Lihat', href: '/kesehatan-saya.html' } },
    { id: 'usg', title: 'Hasil USG terakhir', desc: '9 Januari 2027 · DRD0101', action: { label: 'Lihat', href: '/kesehatan-saya.html' } }
];
const available = async () => ({ success: true, available: true });

describe('Beranda section "Kesehatan saya"', () => {
    const mod = loadModule();

    test('inserts one section with a panel per line after the visit section', async () => {
        const doc = fakeDocument();
        const fetchJson = jest.fn(available);
        expect(await mod.loadHomeGynCards(doc, fetchJson, () => lines)).toBe(true);
        expect(fetchJson).toHaveBeenCalledWith('/api/patient/gyn-cards');
        expect(doc.ids()).toEqual(['home-visit-section', 'home-gyn-cards-section']);
        const section = doc.getElementById('home-gyn-cards-section');
        expect(section.tagName).toBe('section');
        expect(section.className).toBe('section');
        expect(section.innerHTML).toContain('Kesehatan saya');
        expect((section.innerHTML.match(/class="status-panel show"/g) || [])).toHaveLength(3);
        expect(section.innerHTML).toContain('href="/booking-klinik.html"');
        expect(section.innerHTML).toContain('Hari ke-5');
        expect(section.innerHTML).not.toMatch(/<p[ >]/);
    });

    test('goes after the emergency-card line when it exists', async () => {
        const doc = fakeDocument({ withEmergency: true });
        await mod.loadHomeGynCards(doc, available, () => lines);
        expect(doc.ids()).toEqual(['home-visit-section', 'home-emergency-card-section', 'home-gyn-cards-section']);
    });

    test('re-anchors behind an emergency line that arrives later', async () => {
        const doc = fakeDocument();
        await mod.loadHomeGynCards(doc, available, () => lines);
        const emergency = doc.createElement('section');
        emergency.id = 'home-emergency-card-section';
        doc.visit.insertAdjacentElement('afterend', emergency);
        expect(doc.ids()).toEqual(['home-visit-section', 'home-emergency-card-section', 'home-gyn-cards-section']);
        await mod.loadHomeGynCards(doc, available, () => lines);
        expect(doc.ids()).toEqual(['home-visit-section', 'home-emergency-card-section', 'home-gyn-cards-section']);
    });

    test('a second call does not duplicate the section', async () => {
        const doc = fakeDocument();
        await mod.loadHomeGynCards(doc, available, () => lines);
        await mod.loadHomeGynCards(doc, available, () => lines);
        expect(doc.ids().filter((id) => id === 'home-gyn-cards-section')).toHaveLength(1);
    });

    test('escapes every server value', async () => {
        const doc = fakeDocument();
        const evil = [{ id: 'x', title: '<b>t</b>', desc: '"><img src=x onerror=1>', action: { label: 'L"', href: '/a?b="c"' } }];
        await mod.loadHomeGynCards(doc, available, () => evil);
        const html = doc.getElementById('home-gyn-cards-section').innerHTML;
        expect(html).not.toContain('<img');
        expect(html).not.toContain('<b>');
        expect(html).toContain('&lt;b&gt;t&lt;/b&gt;');
    });

    test.each([
        ['not available', async () => ({ success: true, available: false }), () => lines],
        ['a failed answer', async () => ({ success: false }), () => lines],
        ['an empty answer', async () => null, () => lines],
        ['no lines', available, () => []],
        ['a rejected request', async () => { throw new Error('offline'); }, () => lines]
    ])('adds nothing on %s', async (_name, answer, view) => {
        const doc = fakeDocument();
        expect(await mod.loadHomeGynCards(doc, jest.fn(answer), view)).toBe(false);
        expect(doc.ids()).toEqual(['home-visit-section']);
    });

    test('removes a section that is on screen when the answer becomes unavailable', async () => {
        const doc = fakeDocument();
        await mod.loadHomeGynCards(doc, available, () => lines);
        expect(await mod.loadHomeGynCards(doc, async () => ({ success: true, available: false }), () => lines)).toBe(false);
        expect(doc.getElementById('home-gyn-cards-section')).toBeNull();
    });

    test('a failing view never throws', async () => {
        const doc = fakeDocument();
        expect(await mod.loadHomeGynCards(doc, available, () => { throw new Error('x'); })).toBe(false);
    });

    test('does nothing on a page without the visit section', async () => {
        const fetchJson = jest.fn();
        expect(await mod.loadHomeGynCards({ getElementById: () => null }, fetchJson, () => lines)).toBe(false);
        expect(fetchJson).not.toHaveBeenCalled();
    });
});

describe('Kesehatan saya entry point', () => {
    test('the visit loader starts it with one dynamic import, same version as the service worker', () => {
        const visits = read('public/scripts/patient-shell/home-visits.js');
        const version = /const CACHE_VERSION = '([^']+)'/.exec(read('public/sw.js'))[1];
        expect(version).toBe('20261219sehat1');
        expect(visits).toContain(`import('./home-gyn-cards.js?v=${version}')`);
        expect((visits.match(/home-gyn-cards\.js/g) || []).length).toBe(1);
        const module = read('public/scripts/patient-shell/home-gyn-cards.js');
        expect(module).toContain(`../gyn-cards-view.js?v=${version}`);
    });

    test('the home shell only changes the home-visits version, and stays under its byte budget', () => {
        const shell = read('public/scripts/patient-menu-shell.js');
        expect(shell).toContain("import { loadHomeVisits } from './patient-shell/home-visits.js?v=20261219sehat1';");
        expect(shell).not.toMatch(/gyn-cards|kesehatan-saya|Kesehatan saya/);
        expect(Buffer.byteLength(shell.replace(/\r\n/g, '\n'))).toBeLessThan(176000);
    });
});
