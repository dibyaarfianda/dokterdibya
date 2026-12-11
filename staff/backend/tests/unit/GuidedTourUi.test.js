'use strict';

// Guided tours (coach marks) for the Klinik Privat bill flow, portal and staff panel
// (spec 2026-12-10-clinic-bill-portal-after-invoice, section 7).

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

const PORTAL_TOUR = ['public', 'scripts', 'guided-tour.js'];
const STAFF_TOUR = ['staff', 'public', 'scripts', 'shell', 'guided-tour.js'];

const PATIENT_STEPS = {
    1: 'Ini rincian tagihan Anda, sama dengan invoice dari kasir.',
    2: 'Yang perlu dibayar: jumlah setelah dipotong saldo.',
    3: 'Ketuk Bayar untuk memilih cara bayar.',
    4: 'Pilih satu: Virtual Account, QRIS, atau tunai di kasir.',
    5: 'Ketuk Salin nomor, lalu bayar dari m-banking. Dari bank lain pilih Realtime Online, bukan BI-FAST.',
    6: 'Scan kode ini, atau ketuk Unduh QRIS lalu pilih QRIS dari galeri di aplikasi bank Anda.',
    7: 'Di sini Anda melihat status, cara bayar, dan invoice setiap kunjungan.'
};

const STAFF_STEPS = [
    'Konfirmasi tagihan setelah dicek.',
    'Konfirmasi sudah mengirim tagihan ke HP pasien. Cetak invoice bila perlu; QR QRIS ikut tercetak.',
    'Minta pasien membuka portal dan memilih cara bayar.',
    'Di sini terlihat pilihan pasien: tunai, atau sedang membayar online.',
    'Kalau pasien memilih QRIS, QR tampil di sini. Cetak ulang invoice bila pasien ingin memfoto QR.',
    'Tombol ini mengikuti pilihan pasien. Tandai Lunas muncul bila pasien bayar tunai; VA dan QRIS lunas otomatis. Pasien berubah pikiran di kasir? Pakai "Pasien mengganti pembayaran".'
];

function coreOf(source) {
    const start = source.indexOf('// --- guided tour core');
    const end = source.indexOf('// --- end guided tour core ---');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end).split('\n').map(line => line.trim()).join('\n');
}

describe('guided tour modules', () => {
    test('portal copy is a plain script exposing window.GuidedTour', () => {
        const source = read(...PORTAL_TOUR);
        expect(source).not.toMatch(/^\s*(import|export)\s/m);
        expect(source).toContain('window.GuidedTour = Object.freeze(createGuidedTour(window))');
    });

    test('staff copy is an ES module exporting the same API and setting window.GuidedTour', () => {
        const source = read(...STAFF_TOUR);
        expect(source).toContain('export const { start, link, close, isOpen } = GuidedTour;');
        expect(source).toContain('export default GuidedTour;');
        expect(source).toContain('window.GuidedTour = GuidedTour;');
    });

    test('both copies share the same core', () => {
        expect(coreOf(read(...STAFF_TOUR))).toBe(coreOf(read(...PORTAL_TOUR)));
    });

    test.each([PORTAL_TOUR, STAFF_TOUR])('%j has the bubble, buttons, counter, link and stays above modals', (...segments) => {
        const source = read(...segments);
        expect(source).toContain('function start(tourId, steps, options)');
        expect(source).toContain('function link(container, tourId, steps)');
        ['Lewati', 'Lanjut', "' dari '", 'Lihat panduan', "'tour:' + tourId", "setAttribute('role', 'dialog')",
            "setAttribute('aria-live', 'polite')", "createElement('button')", "addEventListener('keydown', onKeydown, true)"]
            .forEach(text => expect(source).toContain(text));
        const zIndex = Number((source.match(/var Z_INDEX = (\d+);/) || [])[1]);
        expect(zIndex).toBeGreaterThan(10060); // portal bill modal 10050, its toast 10060, AdminLTE modals 1050
        expect(source).not.toMatch(/\d\s*vh\b/);
        expect(source).not.toMatch(/https?:\/\//); // no CDN, no external library
        // Portal pages animate every element with !important; the tour must move instantly.
        expect(source).toContain("node.style.setProperty('transition', 'none', 'important');");
        // Staff pages are CSS-zoomed (80%); positions are divided by the measured scale.
        expect(source).toContain('var scale = fixedScale();');
    });
});

// ---------------------------------------------------------------- behaviour with a tiny fake DOM

function fakeWindow({ storage } = {}) {
    const listeners = [];
    const win = {
        innerWidth: 400,
        innerHeight: 700,
        localStorage: storage || (() => {
            const data = {};
            return { getItem: key => (key in data ? data[key] : null), setItem: (key, value) => { data[key] = String(value); }, data };
        })(),
        getComputedStyle: node => ({ visibility: node.hiddenStyle ? 'hidden' : 'visible', display: 'block' }),
        requestAnimationFrame: () => 1,
        setTimeout: () => 1,
        addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture: Boolean(capture) }),
        removeEventListener: () => {},
        listeners
    };
    class El {
        constructor(tag) {
            this.tagName = tag.toUpperCase();
            this.children = [];
            this.parentNode = null;
            this.style = {};
            this.attributes = {};
            this.handlers = {};
            this.className = '';
            this.textContent = '';
            this.rect = null;
            this.offsetHeight = 100;
        }
        get isConnected() {
            let node = this;
            while (node.parentNode) node = node.parentNode;
            return node === doc.root;
        }
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
        removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; }
        setAttribute(name, value) { this.attributes[name] = String(value); }
        getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
        addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); }
        click() { (this.handlers.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); }
        focus() { doc.activeElement = this; }
        scrollIntoView() {}
        getBoundingClientRect() { return this.rect || { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }; }
        all() { return this.children.reduce((list, child) => list.concat(child, child.all()), []); }
        querySelector(selector) {
            const match = selector.match(/data-tour-link="([^"]*)"/);
            return this.all().find(node => match && node.getAttribute('data-tour-link') === match[1]) || null;
        }
    }
    const doc = {
        root: new El('html'),
        targets: {},
        activeElement: null,
        createElement: tag => new El(tag),
        getElementById(id) { return this.root.all().find(node => node.id === id) || null; },
        querySelectorAll(selector) { return (this.targets[selector] || []).filter(node => node.isConnected); },
        documentElement: { clientWidth: 400, clientHeight: 700 }
    };
    doc.head = doc.root.appendChild(new El('head'));
    doc.body = doc.root.appendChild(new El('body'));
    win.document = doc;
    win.target = (selector, { visible = true, hiddenStyle = false } = {}) => {
        const node = doc.body.appendChild(new El('button'));
        node.rect = visible ? { top: 100, left: 20, bottom: 140, right: 120, width: 100, height: 40 } : null;
        node.hiddenStyle = hiddenStyle;
        (doc.targets[selector] = doc.targets[selector] || []).push(node);
        return node;
    };
    win.keydown = key => {
        const event = { key, stopped: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; } };
        listeners.filter(l => l.type === 'keydown').forEach(l => l.fn(event));
        return event;
    };
    win.bubble = () => doc.body.children.find(node => node.className === 'gt-bubble') || null;
    return win;
}

function loadTour(win) {
    vm.runInNewContext(read(...PORTAL_TOUR), { window: win });
    return win.GuidedTour;
}

describe('guided tour behaviour', () => {
    const steps = [
        { selector: '[data-tour="a"]', text: 'Langkah A' },
        { selector: '[data-tour="b"]', text: 'Langkah B' },
        { selector: '[data-tour="c"]', text: 'Langkah C' }
    ];

    test('skips missing and hidden steps and counts only the visible ones', () => {
        const win = fakeWindow();
        win.target('[data-tour="a"]');
        win.target('[data-tour="b"]', { visible: false });
        win.target('[data-tour="c"]', { hiddenStyle: true });
        const tour = loadTour(win);
        expect(tour.start('bill-modal', steps)).toBe(true);
        const bubble = win.bubble();
        expect(bubble.getAttribute('role')).toBe('dialog');
        expect(bubble.getAttribute('aria-live')).toBe('polite');
        const text = bubble.all().find(node => node.className === 'gt-text');
        const count = bubble.all().find(node => node.className === 'gt-count');
        expect(text.textContent).toBe('Langkah A');
        expect(count.textContent).toBe('1 dari 1');
        const buttons = bubble.all().filter(node => node.tagName === 'BUTTON').map(node => node.textContent);
        expect(buttons).toEqual(['Lewati', 'Lanjut']);
    });

    test('a tour with no visible step does nothing and is not marked seen', () => {
        const win = fakeWindow();
        win.target('[data-tour="a"]', { visible: false });
        const tour = loadTour(win);
        expect(tour.start('bill-modal', steps)).toBe(false);
        expect(win.bubble()).toBeNull();
        expect(win.localStorage.getItem('tour:bill-modal')).toBeNull();
    });

    test('shows once per tour id; force replays it', () => {
        const win = fakeWindow();
        win.target('[data-tour="a"]');
        const tour = loadTour(win);
        expect(tour.start('riwayat', steps)).toBe(true);
        expect(win.localStorage.getItem('tour:riwayat')).toBe('1');
        tour.close();
        expect(win.bubble()).toBeNull();
        expect(tour.start('riwayat', steps)).toBe(false);
        expect(tour.start('riwayat', steps, { force: true })).toBe(true);
    });

    test('storage failure never throws and shows the tour again', () => {
        const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
        const win = fakeWindow({ storage: broken });
        win.target('[data-tour="a"]');
        const tour = loadTour(win);
        expect(tour.start('bill-va', steps)).toBe(true);
        tour.close();
        expect(tour.start('bill-va', steps)).toBe(true);
    });

    test('Lanjut moves on and closes after the last step; Escape closes only the tour', () => {
        const win = fakeWindow();
        win.target('[data-tour="a"]');
        win.target('[data-tour="b"]');
        const tour = loadTour(win);
        tour.start('bill-choice', steps);
        const next = () => win.bubble().all().find(node => node.textContent === 'Lanjut');
        next().click();
        expect(win.bubble().all().find(node => node.className === 'gt-count').textContent).toBe('2 dari 2');
        next().click();
        expect(tour.isOpen()).toBe(false);

        tour.start('bill-choice', steps, { force: true });
        const escape = win.keydown('Escape');
        expect(tour.isOpen()).toBe(false);
        expect(escape.stopped).toBe(true);
        // With no tour open, Escape is left to the page.
        expect(win.keydown('Escape').stopped).toBe(false);
        expect(win.listeners.find(l => l.type === 'keydown').capture).toBe(true);
    });

    test('"Lihat panduan" replays the tour with force and is added once per container', () => {
        const win = fakeWindow();
        win.target('[data-tour="a"]');
        const tour = loadTour(win);
        const container = win.document.body.appendChild(win.document.createElement('div'));
        tour.link(container, 'bill-qris', steps);
        const button = tour.link(container, 'bill-qris', () => steps);
        expect(container.children.filter(node => node.className === 'gt-link')).toHaveLength(1);
        expect(button.textContent).toBe('Lihat panduan');
        win.localStorage.setItem('tour:bill-qris', '1');
        button.click();
        expect(tour.isOpen()).toBe(true);
    });
});

// ---------------------------------------------------------------- hosts

describe('portal bill modal tours (clinic-bill-modal.js)', () => {
    const source = () => read('public', 'scripts', 'clinic-bill-modal.js');

    test('marks the items, the amount due, Bayar and the three choices', () => {
        const script = source();
        ['data-tour="bill-items"', 'data-tour="bill-due"', 'data-tour="bill-pay"', 'data-tour="bill-choices"']
            .forEach(attr => expect(script).toContain(attr));
    });

    test.each([1, 2, 3, 4])('has patient step %i verbatim', step => {
        expect(source()).toContain(PATIENT_STEPS[step]);
    });

    test('starts bill-modal and bill-choice and offers "Lihat panduan" on both screens', () => {
        const script = source();
        expect(script).toContain("'bill-modal'");
        expect(script).toContain("'bill-choice'");
        expect(script).toMatch(/GuidedTour\.link\(/);
        expect(script).toMatch(/GuidedTour\.start\(/);
        expect(script).toContain("'/scripts/guided-tour.js?v=20261211kunjungan1'");
    });

    test('one Escape closes only the top-most layer', () => {
        const script = source();
        expect(script).toContain("document.addEventListener('keydown', onKeydown, true)");
        expect(script).toMatch(/GuidedTour\.isOpen\(\)/);
        expect(script).toMatch(/event\.stopPropagation\(\)/);
        expect(script).toMatch(/isOpen:\s*isOpen\b/);
    });
});

describe('pay page tours (checkup-prepay.js)', () => {
    const source = () => read('public', 'scripts', 'checkup-prepay.js');

    test('marks Salin nomor, the steps, the QR and Unduh QRIS', () => {
        const script = source();
        expect(script).toMatch(/data-tour="bill-va"[^\n]*data-action="copy"|data-action="copy"[^\n]*data-tour="bill-va"/);
        expect(script).toContain('<ol class="pm-steps" data-tour="bill-va">');
        expect(script).toContain('id="pm-qr-holder" data-tour="bill-qris"');
        expect(script).toMatch(/data-action="download-qris" data-tour="bill-qris"/);
    });

    test.each([5, 6])('has patient step %i verbatim', step => {
        expect(source()).toContain(PATIENT_STEPS[step]);
    });

    test('starts bill-va / bill-qris for a bill payment only and adds "Lihat panduan"', () => {
        const script = source();
        expect(script).toContain("'bill-va'");
        expect(script).toContain("'bill-qris'");
        expect(script).toMatch(/order\.kind !== 'clinic_bill'/);
        expect(script).toMatch(/GuidedTour\.link\(/);
        expect(read('public', 'bayar-estimasi.html')).toContain('<script src="/scripts/guided-tour.js?v=20261211kunjungan1"></script>');
    });
});

describe('Riwayat Kunjungan tour', () => {
    const page = () => read('public', 'riwayat-kunjungan.html');

    test('marks a bill with Lihat Invoice and has step 7 verbatim', () => {
        const html = page();
        expect(html).toContain('data-tour="riwayat-bill"');
        expect(html).toContain(PATIENT_STEPS[7]);
        expect(html).toContain("'riwayat'");
        expect(html).toContain('<script src="/scripts/guided-tour.js?v=20261211kunjungan1"></script>');
        expect(html).toContain('id="riwayat-tour-link"');
    });

    test('does not start under an open bill modal or bill sheet', () => {
        expect(page()).toMatch(/ClinicBillModal\.isOpen\(\)/);
    });
});

describe('staff bill card tour (billing.js)', () => {
    const source = () => read('staff', 'public', 'scripts', 'sunday-clinic', 'components', 'shared', 'billing.js');

    test('marks Konfirmasi, Cetak Invoice, the status line, the QR and Tandai Lunas on the main card', () => {
        const script = source();
        ['data-tour="staff-bill-confirm"', 'data-tour="staff-bill-print"', 'staff-bill-not-chosen', 'staff-bill-status',
            'data-tour="staff-bill-qris"', 'data-tour="staff-bill-mark-paid"']
            .forEach(attr => expect(script).toContain(attr));
    });

    test.each(STAFF_STEPS.map((text, index) => [index + 1, text]))('has staff step %i verbatim', (step, text) => {
        expect(source()).toContain(text);
    });

    test('loads the staff tour module on demand and starts staff-bill', () => {
        const script = source();
        expect(script).toContain("import('../../../shell/guided-tour.js')");
        expect(script).toContain("'staff-bill'");
        expect(script).toMatch(/\.link\(/);
    });

    test('index-adminlte.html is not edited for the tour (byte budget)', () => {
        expect(read('staff', 'public', 'index-adminlte.html')).not.toContain('guided-tour');
    });
});
