const fs = require('fs');
const path = require('path');

// Patient portal "Monitoring kehamilan" detail cards (public/scripts/pregnancy-tracker-details.js).
const root = path.resolve(__dirname, '../../../../');
const SRC = fs.readFileSync(path.join(root, 'public/scripts/pregnancy-tracker-details.js'), 'utf8').replace(/^export /gm, '');
const EXPORTS = '{ APPROVED_STATIC_CONTENT, YOGA_VIDEOS, TIMELINE, DANGER_SIGNS, loadTrackerDetails, savePreWeight, renderDetailCards, bindPreWeightForm }';

function load(flip) {
    const src = flip ? SRC.replace('APPROVED_STATIC_CONTENT = false', 'APPROVED_STATIC_CONTENT = true') : SRC;
    return new Function(`${src}; return ${EXPORTS};`)();
}

const linkAttrs = href => ` data-href="${href}"`;
const usg2 = { date: '2026-12-01', trimester_key: 'second', heart_rate: '150', count: '1', crl: null, efw_g: 610, efw_text: '610 gram', presentation: 'Kepala di bawah', afi: '12' };
const base = (extra = {}) => ({
    trimester: 2, ga_days: 130, pre_pregnancy_weight_kg: null, latest_usg: usg2,
    growth: [], next_booking: null, visits: [], vitals: [], usg_done: { first: true, screening: false, third: false },
    ...extra
});

describe('renderDetailCards', () => {
    test('T1 shows the fixed chart text and no TBJ tile', () => {
        const { renderDetailCards } = load();
        const html = renderDetailCards(base({ trimester: 1, ga_days: 56, latest_usg: { ...usg2, trimester_key: 'first', heart_rate: '160', count: '1', crl: '1.2 cm', efw_g: null, efw_text: null, presentation: null, afi: null } }), { linkAttrs });
        expect(html).toContain('Grafik berat janin mulai tampil di trimester 2');
        expect(html).not.toContain('TBJ');
        expect(html).toContain('Detak jantung');
        expect(html).toContain('Jumlah janin');
        expect(html).toContain('CRL');
        expect(html).toContain('160 x/menit');
        expect(html).toContain('1.2 cm');
    });
    test('units only on bare numbers', () => {
        const { renderDetailCards } = load();
        const html = renderDetailCards(base({ trimester: 1, ga_days: 56, latest_usg: { ...usg2, trimester_key: 'first', heart_rate: '150', count: null, crl: '12 mm', efw_g: null, efw_text: null, presentation: null, afi: null } }), { linkAttrs });
        expect(html).toContain('12 mm');
        expect(html).not.toContain('12 mm cm');
        const html2 = renderDetailCards(base({ trimester: 1, ga_days: 56, latest_usg: { ...usg2, trimester_key: 'first', heart_rate: '150', count: null, crl: '1.2', efw_g: null, efw_text: null, presentation: null, afi: null } }), { linkAttrs });
        expect(html2).toContain('1.2 cm');
    });
    test('T2 shows TBJ 610 g, presentation, AFI in cm', () => {
        const { renderDetailCards } = load();
        const html = renderDetailCards(base(), { linkAttrs });
        expect(html).toContain('610 g');
        expect(html).toContain('Kepala di bawah');
        expect(html).toContain('12 cm');
        expect(html).toContain('1 Des 2026');
    });
    test('no latest_usg means no USG card', () => {
        const { renderDetailCards } = load();
        const html = renderDetailCards(base({ latest_usg: null }), { linkAttrs });
        expect(html).not.toContain('Detak jantung');
        expect(html).not.toContain('Hasil USG');
    });
    test('chart: empty message and SVG polyline', () => {
        const { renderDetailCards } = load();
        expect(renderDetailCards(base(), { linkAttrs })).toContain('Belum ada data berat janin');
        const html = renderDetailCards(base({ growth: [{ date: '2026-11-01', ga_days: 120, efw_g: 300 }, { date: '2026-12-01', ga_days: 150, efw_g: 610 }] }), { linkAttrs });
        expect(html).toContain('<polyline');
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label');
    });
    test('booking card with and without a booking', () => {
        const { renderDetailCards } = load();
        const none = renderDetailCards(base(), { linkAttrs });
        expect(none).toContain('Belum ada jadwal kontrol');
        expect(none).toContain('/booking-appointment.html');
        const some = renderDetailCards(base({ next_booking: { date: '2026-12-20', time_label: '10:00', location_label: 'Klinik Privat', is_walk_in: false } }), { linkAttrs });
        expect(some).toContain('20 Des 2026');
        expect(some).toContain('10:00');
        expect(some).toContain('Klinik Privat');
        expect(some).toContain('/riwayat-kunjungan.html');
    });
    test('visits card: max 6, hidden when empty', () => {
        const { renderDetailCards } = load();
        expect(renderDetailCards(base(), { linkAttrs })).not.toContain('Semua kunjungan');
        const visits = Array.from({ length: 8 }, (_, i) => ({ mr_id: 'DRD' + (100 + i), date: '2026-11-0' + (i + 1), ga_label: '10 mgg', efw_g: null }));
        const html = renderDetailCards(base({ visits }), { linkAttrs });
        expect(html).toContain('DRD105');
        expect(html).not.toContain('DRD106');
        expect(html).toContain('Semua kunjungan');
    });
    test('weight card: form without pre weight, change with it', () => {
        const { renderDetailCards } = load();
        const vitals = [{ date: '2026-12-01', weight_kg: 60, bp: '110/70' }, { date: '2026-11-01', weight_kg: 58, bp: null }];
        const noPre = renderDetailCards(base({ vitals }), { linkAttrs });
        expect(noPre).toContain('data-pt-preweight');
        expect(noPre).toContain('Isi berat sebelum hamil');
        expect(noPre).toContain('type="text" inputmode="decimal"');
        expect(noPre).toContain('sejak kunjungan pertama kehamilan ini');
        expect(noPre).toContain('110/70');
        const withPre = renderDetailCards(base({ vitals, pre_pregnancy_weight_kg: 55 }), { linkAttrs });
        expect(withPre).toContain('+5 kg sejak sebelum hamil');
        expect(withPre).toContain('data-pt-preweight hidden');
        expect(withPre).toContain('Ubah');
    });
    test('pre-weight input is text with decimal keypad', () => {
        const html = load().renderDetailCards(base(), { linkAttrs });
        expect(html).toMatch(/<input[^>]*type="text"[^>]*inputmode="decimal"/);
        expect(html).not.toContain('type="number"');
    });
    test('USG tiles follow the USG own trimester, not the current one', () => {
        const html = load().renderDetailCards(base({ trimester: 2, latest_usg: { ...usg2, trimester_key: 'first', crl: '4 cm', count: '1', efw_g: null, efw_text: null } }), { linkAttrs });
        expect(html).toContain('CRL');
        expect(html).toContain('Jumlah janin');
        expect(html).not.toContain('TBJ');
    });
    test('sparklines need two points', () => {
        const { renderDetailCards } = load();
        const two = renderDetailCards(base({ vitals: [{ date: '2026-12-01', weight_kg: 60, bp: '120/80' }, { date: '2026-11-01', weight_kg: 58, bp: '110/70' }] }), { linkAttrs });
        expect((two.match(/class="pt-d-spark"/g) || []).length).toBe(2);
        expect(two).toContain('aria-hidden="true"><polyline');
        const one = renderDetailCards(base({ vitals: [{ date: '2026-12-01', weight_kg: 60, bp: '120/80' }] }), { linkAttrs });
        expect(one).not.toContain('pt-d-spark');
    });
    test('static content hidden by default, shown when approved', () => {
        const hidden = load().renderDetailCards(base(), { linkAttrs });
        expect(hidden).not.toContain('Tanda bahaya');
        expect(hidden).not.toContain('skrining');
        const on = load(true).renderDetailCards(base(), { linkAttrs });
        expect(on).toContain('21–26 minggu');
        expect(on).toContain('USG skrining kelainan kongenital');
        expect(on).toContain('Tanda bahaya');
        expect(on).not.toMatch(/18\s*(–|-)\s*2\d\s*minggu/);
    });
    test('yoga: none in T1, 1 in T2, 2 in T3', () => {
        const { renderDetailCards } = load();
        const count = h => (h.match(/img\.youtube\.com\/vi\//g) || []).length;
        expect(count(renderDetailCards(base({ trimester: 1 }), { linkAttrs }))).toBe(0);
        expect(count(renderDetailCards(base({ trimester: 2 }), { linkAttrs }))).toBe(1);
        const t3 = renderDetailCards(base({ trimester: 3 }), { linkAttrs });
        expect(count(t3)).toBe(2);
        expect(t3).toContain('t=33s');
        expect(t3).toContain('target="_blank"');
    });
    test('values are escaped', () => {
        const { renderDetailCards } = load();
        const html = renderDetailCards(base({ latest_usg: { ...usg2, presentation: '<img src=x onerror=1>' } }), { linkAttrs });
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('&lt;img');
    });
});

describe('network helpers', () => {
    afterEach(() => { delete global.fetch; });
    test('loadTrackerDetails returns data on success, null on 500 and on network error', async () => {
        const { loadTrackerDetails } = load();
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { trimester: 2 } }) });
        expect(await loadTrackerDetails({ token: 't' })).toEqual({ trimester: 2 });
        expect(global.fetch.mock.calls[0][0]).toContain('/api/patient/pregnancy-tracker/details?_t=');
        expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer t');
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
        expect(await loadTrackerDetails({ token: 't' })).toBeNull();
        global.fetch = jest.fn().mockRejectedValue(new Error('net'));
        expect(await loadTrackerDetails({ token: 't' })).toBeNull();
    });
    test('savePreWeight sends the raw string and maps results', async () => {
        const { savePreWeight } = load();
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { pre_pregnancy_weight_kg: 55.5 } }) });
        expect(await savePreWeight({ token: 't', weightKg: '55,5' })).toEqual({ ok: true, value: 55.5 });
        expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ weight_kg: '55,5' });
        expect(global.fetch.mock.calls[0][1].method).toBe('PUT');
        global.fetch = jest.fn().mockResolvedValue({ ok: false, json: async () => ({ success: false, message: 'Berat harus 30-200 kg' }) });
        expect(await savePreWeight({ token: 't', weightKg: '5' })).toEqual({ ok: false, message: 'Berat harus 30-200 kg' });
        global.fetch = jest.fn().mockRejectedValue(new Error('net'));
        expect((await savePreWeight({ token: 't', weightKg: '55' })).ok).toBe(false);
    });
});

describe('pregnancy-tracker.html wiring', () => {
    const page = fs.readFileSync(path.join(root, 'public/pregnancy-tracker.html'), 'utf8');
    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    test('versioned imports and css', () => {
        expect(page).toContain("from '/scripts/pregnancy-tracker-details.js?v=20261214ketuban1'");
        expect(page).toContain("from '/scripts/pregnancy-tracker-view.js?v=20261214ketuban1'");
        expect(page).toContain('/styles/pregnancy-tracker-view.css?v=20261229kronologi1');
    });
    test('container section follows tracker-content wrapper', () => {
        expect(page).toMatch(/id="tracker-content"[^>]*><\/div>\s*<section id="tracker-details" class="pt-view"><\/section>/);
    });
    test('details load only in the server branch', () => {
        const fnBody = page.slice(page.indexOf('async function loadPregnancyData'), page.indexOf('function renderEmpty'));
        const calls = fnBody.match(/loadTrackerDetailsCards\(\)/g) || [];
        expect(calls.length).toBe(1);
        expect(fnBody).toMatch(/loadTrackerUsg\(trackerData\);\s*if \(trackerData\.source === 'server'\) loadTrackerDetailsCards\(\);/);
        expect(page).toContain('Berat sebelum hamil tersimpan');
        expect(page).toContain('bindPreWeightForm(');
    });
    test('service worker cache version bumped', () => {
        expect(sw).toContain("const CACHE_VERSION = '20261229kronologi1'");
    });
});

describe('mountTrackerDetails (Beranda)', () => {
    const SRC2 = fs.readFileSync(path.join(root, 'public/scripts/pregnancy-tracker-details.js'), 'utf8').replace(/^export /gm, '');
    const loadWith = (fetchImpl) => new Function('fetch', `${SRC2}; return { mountTrackerDetails };`)(fetchImpl);

    test('renders the detail cards into the element', async () => {
        const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: base() }) }));
        const { mountTrackerDetails } = loadWith(fetchImpl);
        const el = { innerHTML: 'old', querySelector: () => null };
        await mountTrackerDetails(el, { token: 't', linkAttrs });
        expect(el.innerHTML).toContain('pt-d-wrap');
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer t');
    });

    test('clears the element when there are no details', async () => {
        const { mountTrackerDetails } = loadWith(jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: null }) })));
        const el = { innerHTML: 'old', querySelector: () => null };
        await mountTrackerDetails(el, { token: 't', linkAttrs });
        expect(el.innerHTML).toBe('');
    });

    test('Beranda mounts the detail cards below the tracker', () => {
        const shell = fs.readFileSync(path.join(root, 'public/scripts/patient-menu-shell.js'), 'utf8');
        expect(shell).toMatch(/import\('\/scripts\/pregnancy-tracker-details\.js\?v=[^']+'\)\.then\(m => m\.mountTrackerDetails\(section\.appendChild\(document\.createElement\('div'\)\), \{ token: getToken\(\), linkAttrs, toast: showToast \}\)\)\.catch\(\(\) => \{\}\);/);
    });
});

describe('two-column layout (pilihan A) and theme fonts', () => {
    const { renderDetailCards } = load();
    const kickers = html => [...html.matchAll(/<section class="([^"]+)"><div class="panel-kicker">([^<]+)</g)].map(m => [m[2], /\bpt-d-half\b/.test(m[1])]);
    const withAll = () => base({ next_booking: { date: '2026-12-20', time_label: '10:00', location_label: 'Klinik Privat', is_walk_in: false }, visits: [{ mr_id: 'DRD1', date: '2026-12-01', ga_days: 120, weight_kg: null, bp: null }] });

    test('pairs Kontrol + Riwayat and Berat + USG; chart and yoga span the full width', () => {
        const cards = kickers(renderDetailCards(withAll(), { linkAttrs }));
        expect(cards.map(c => c[0])).toEqual(['Kontrol Berikutnya', 'Riwayat Kunjungan', 'Berat Badan &amp; Tekanan Darah', 'Hasil USG Terakhir', 'Grafik Berat Janin', 'Yoga untuk Ibu Hamil'].filter(k => cards.some(c => c[0] === k)));
        const half = Object.fromEntries(cards);
        expect(half['Kontrol Berikutnya']).toBe(true);
        expect(half['Riwayat Kunjungan']).toBe(true);
        expect(half['Berat Badan &amp; Tekanan Darah']).toBe(true);
        expect(half['Hasil USG Terakhir']).toBe(true);
        expect(half['Yoga untuk Ibu Hamil']).toBe(false);
        Object.keys(half).filter(k => /Grafik/.test(k)).forEach(k => expect(half[k]).toBe(false));
    });

    test('a card without its partner takes the full width', () => {
        const half = Object.fromEntries(kickers(renderDetailCards(base({ latest_usg: null }), { linkAttrs })));
        expect(half['Berat Badan &amp; Tekanan Darah']).toBe(false);
    });

    test('grid CSS and theme font sizes', () => {
        const css = fs.readFileSync(path.join(root, 'public/styles/pregnancy-tracker-view.css'), 'utf8');
        expect(css).toContain('.pt-view .pt-d-wrap { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));');
        expect(css).toContain('.pt-view .pt-d-wrap > .pt-d-half { grid-column: auto; }');
        expect(css).toContain('.pt-view .pt-d-muted { margin: 8px 0 0; font-size: 12px; line-height: 1.5; color: var(--muted); }');
        expect(css).toContain('.pt-view .pt-d-tile-label { font-size: 10px;');
        const detail = css.slice(css.indexOf('/* Detail cards'));
        expect(detail).not.toMatch(/color: #5f5f5f|font-size: 1[3-5]px/);
        expect(detail.match(/font-size: 16px/g)).toHaveLength(1);
        expect(detail).toContain('font-size: 16px; color: var(--ink)'); // input stays 16px (iOS zoom)
    });
});
