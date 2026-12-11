const fs = require('fs');
const path = require('path');

// "Hasil Lab Terakhir" card of the pregnancy tracker (Beranda + pregnancy-tracker.html):
// newest published lab result of any date, hidden when there is none.
const root = path.resolve(__dirname, '../../../../');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const SRC = read('public/scripts/pregnancy-tracker-view.js').replace(/^export /gm, '');

function load(fetchImpl) {
    return new Function('fetch', `${SRC}; return { renderTrackerCards, loadLatestLab, fillLabCard };`)(fetchImpl);
}

const linkAttrs = (href) => `data-href="${href}"`;
const fakeRoot = () => {
    const card = { hidden: true, innerHTML: '' };
    return { card, root: { querySelector: (sel) => (sel === '[data-pt-lab]' ? card : null) } };
};
const doc = (extra = {}) => ({ id: 1, file_url: 'https://x/lab.pdf', title: 'Hasil Lab Darah', published_at: '2026-12-01T10:00:00', first_viewed_at: null, ...extra });

describe('Hasil Lab Terakhir card', () => {
    test('tracker cards include a hidden lab placeholder after the USG card', () => {
        const { renderTrackerCards } = load();
        const html = renderTrackerCards({ weeks: 20, days: 1 }, { linkAttrs });
        expect(html).toMatch(/data-pt-usg[^>]*>[\s\S]*data-pt-lab hidden/);
    });

    test('loadLatestLab returns the newest lab result of any date', async () => {
        const fetchImpl = jest.fn(async () => ({
            ok: true,
            json: async () => ({ success: true, documents: [
                doc({ id: 1, published_at: '2024-01-05T08:00:00' }),
                doc({ id: 2, published_at: '2026-11-30T08:00:00' }),
                doc({ id: 3, published_at: null, created_at: '2025-06-01T08:00:00' }),
                doc({ id: 4, file_url: '', published_at: '2026-12-10T08:00:00' })
            ] })
        }));
        const { loadLatestLab } = load(fetchImpl);
        const latest = await loadLatestLab({ token: 'tok' });
        expect(latest.id).toBe(2);
        expect(fetchImpl.mock.calls[0][0]).toMatch(/^\/api\/patient-documents\/my-documents\?type=lab_result&_t=\d+$/);
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
    });

    test('loadLatestLab returns null on no token, error, or empty list', async () => {
        expect(await load(jest.fn()).loadLatestLab({})).toBeNull();
        expect(await load(jest.fn(async () => { throw new Error('net'); })).loadLatestLab({ token: 't' })).toBeNull();
        expect(await load(jest.fn(async () => ({ ok: false }))).loadLatestLab({ token: 't' })).toBeNull();
        expect(await load(jest.fn(async () => ({ ok: true, json: async () => ({ success: true, documents: [] }) }))).loadLatestLab({ token: 't' })).toBeNull();
    });

    test('fillLabCard shows title, date, Baru badge and links to hasil-lab', () => {
        const { fillLabCard } = load();
        const { card, root: r } = fakeRoot();
        fillLabCard(r, doc({ title: '<b>Hb</b>' }), { linkAttrs });
        expect(card.hidden).toBe(false);
        expect(card.innerHTML).toContain('Hasil Lab Terakhir');
        expect(card.innerHTML).toContain('&lt;b&gt;Hb&lt;/b&gt;');
        expect(card.innerHTML).toContain('1 Des 2026');
        expect(card.innerHTML).toContain('Baru');
        expect(card.innerHTML).toContain('data-href="/hasil-lab.html"');
    });

    test('fillLabCard: no Baru once viewed, fallback title, hidden without a result', () => {
        const { fillLabCard } = load();
        const { card, root: r } = fakeRoot();
        fillLabCard(r, doc({ title: '', first_viewed_at: '2026-12-02T00:00:00' }), { linkAttrs });
        expect(card.innerHTML).not.toContain('Baru');
        expect(card.innerHTML).toContain('Hasil lab');
        fillLabCard(r, null, { linkAttrs });
        expect(card.hidden).toBe(true);
        expect(card.innerHTML).toBe('');
    });

    test('Beranda and tracker page both fill the lab card', () => {
        expect(read('public/scripts/patient-menu-shell.js')).toMatch(/fillLabCard\(section, await view\.loadLatestLab\(\{ token: getToken\(\) \}\), \{ linkAttrs \}\)/);
        expect(read('public/pregnancy-tracker.html')).toMatch(/fillLabCard\(document\.getElementById\('tracker-content'\), await loadLatestLab\(\{ token: getToken\(\) \}\)/);
    });
});
