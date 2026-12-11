const fs = require('fs');
const path = require('path');

// Beranda card "Kunjungan terakhir" (public/scripts/patient-shell/home-visits.js).
const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadModule() {
    const src = read('public/scripts/patient-shell/home-visits.js').replace(/^export /gm, '');
    return new Function(`${src}; return { pickHomeVisit, homeVisitView, loadHomeVisits, formatVisitDate };`)();
}

function fakeDoc() {
    const classes = new Set();
    const els = {
        'home-visit-panel': { classList: {
            add: (...c) => c.forEach(x => classes.add(x)),
            remove: (...c) => c.forEach(x => classes.delete(x)),
            toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
            contains: c => classes.has(c)
        } },
        'home-visit-title': { textContent: '' },
        'home-visit-desc': { textContent: '' },
        'home-visit-action': { textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }
    };
    return { els, classes, doc: { getElementById: id => els[id] || null } };
}

const visit = (mr, date, extra = {}) => ({ mr_id: mr, visit_date: date, location_short: 'Klinik Privat', bill: null, unpaid_bill: null, ...extra });

describe('pickHomeVisit', () => {
    const { pickHomeVisit } = loadModule();
    test('empty or missing input gives null', () => {
        expect(pickHomeVisit([])).toBeNull();
        expect(pickHomeVisit(undefined)).toBeNull();
    });
    test('newest visit when nothing is unpaid', () => {
        expect(pickHomeVisit([visit('A', '2026-11-01T03:00:00Z'), visit('B', '2026-12-10T03:00:00Z')]).mr_id).toBe('B');
    });
    test('an older unpaid visit wins over a newer paid one', () => {
        const old = visit('A', '2026-11-01T03:00:00Z', { unpaid_bill: { mr_id: 'A', additional_billing_id: null } });
        expect(pickHomeVisit([visit('B', '2026-12-10T03:00:00Z'), old]).mr_id).toBe('A');
    });
});

describe('homeVisitView', () => {
    const { homeVisitView } = loadModule();
    test('paid visit: "Kunjungan terakhir" + Lihat to ?mr=', () => {
        const v = homeVisitView(visit('DRD1780', new Date(2026, 11, 10, 10)));
        expect(v.title).toBe('Kunjungan terakhir');
        expect(v.desc).toBe('10 Des 2026 · Klinik Privat');
        expect(v.action).toEqual({ label: 'Lihat', href: '/riwayat-kunjungan.html?mr=DRD1780' });
        expect(v.warning).toBe(false);
    });
    test('unpaid main bill: amount due and link that opens the bill modal', () => {
        const v = homeVisitView(visit('DRD1780', new Date(2026, 11, 10, 10), {
            bill: { amount_due_idr: 155000 }, unpaid_bill: { mr_id: 'DRD1780', additional_billing_id: null }
        }));
        expect(v.title).toBe('Tagihan belum dibayar');
        expect(v.desc).toBe('10 Des 2026 · Klinik Privat · Rp155.000');
        expect(v.action).toEqual({ label: 'Bayar', href: '/riwayat-kunjungan.html?tagihan=DRD1780' });
        expect(v.warning).toBe(true);
    });
    test('unpaid additional bill links with tambahan and shows no main-bill amount', () => {
        const v = homeVisitView(visit('DRD1780', new Date(2026, 11, 10, 10), {
            bill: { amount_due_idr: 0 }, unpaid_bill: { mr_id: 'DRD1780', additional_billing_id: 31 }
        }));
        expect(v.action.href).toBe('/riwayat-kunjungan.html?tagihan=DRD1780&tambahan=31');
        expect(v.desc).toBe('10 Des 2026 · Klinik Privat');
    });
});

describe('loadHomeVisits', () => {
    const { loadHomeVisits } = loadModule();
    test('fills and shows the card', async () => {
        const { els, classes, doc } = fakeDoc();
        const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [visit('DRD1', new Date(2026, 11, 1))] }) }));
        await expect(loadHomeVisits('tok', { fetchImpl, doc })).resolves.toBe(true);
        expect(fetchImpl.mock.calls[0][0]).toMatch(/^\/api\/patient\/visits\?_t=\d+$/);
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
        expect(classes.has('show')).toBe(true);
        expect(els['home-visit-action'].attrs.href).toBe('/riwayat-kunjungan.html?mr=DRD1');
    });
    test.each([
        ['no visits', async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })],
        ['server error', async () => ({ ok: false, json: async () => ({}) })],
        ['network error', async () => { throw new Error('offline'); }]
    ])('hidden on %s', async (_name, impl) => {
        const { classes, doc } = fakeDoc();
        classes.add('show');
        await expect(loadHomeVisits('tok', { fetchImpl: jest.fn(impl), doc })).resolves.toBe(false);
        expect(classes.has('show')).toBe(false);
    });
    test('no token: no request', async () => {
        const { doc } = fakeDoc();
        const fetchImpl = jest.fn();
        await loadHomeVisits('', { fetchImpl, doc });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

test('Beranda has the card and the shell loads it on start and on return', () => {
    const html = read('public/patient-menu.html');
    const shell = read('public/scripts/patient-menu-shell.js');
    for (const id of ['home-visit-panel', 'home-visit-title', 'home-visit-desc', 'home-visit-action']) {
        expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('href="/riwayat-kunjungan.html">Semua kunjungan');
    expect(shell).toMatch(/import \{ loadHomeVisits \} from '\.\/patient-shell\/home-visits\.js\?v=[^']+';/);
    expect(shell.match(/loadHomeVisitCard\(\);/g)).toHaveLength(2);
    expect(shell).toContain("querySelectorAll('#quick-status.show,#home-visit-panel.show')");
});

describe('Kunjungan terakhir while the pregnancy tracker is on the Beranda', () => {
    const fs2 = require('fs');
    const path2 = require('path');
    const base2 = path2.resolve(__dirname, '../../../../public');
    test('hidden for pregnant patients unless a bill is unpaid', () => {
        const html = fs2.readFileSync(path2.join(base2, 'patient-menu.html'), 'utf8');
        expect(html).toContain('body.pregnancy-home-rich #home-visit-panel.show:not(.warning) { display: none !important; }');
    });
    test('the first-screen gap ignores a hidden status panel', () => {
        const shell = fs2.readFileSync(path2.join(base2, 'scripts/patient-menu-shell.js'), 'utf8');
        expect(shell).toContain("[...document.querySelectorAll('#quick-status.show,#home-visit-panel.show')].filter(e => e.offsetParent).pop()");
    });
});
