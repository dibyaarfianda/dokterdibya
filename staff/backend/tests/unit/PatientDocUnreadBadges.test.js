const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// Minimal fake DOM: enough for doc-unread.js (getElementById, querySelectorAll('.sheet-item'),
// querySelector('.sheet-doc-count'), createElement/appendChild/remove).
function fakeEl(tag, attrs = {}) {
    const el = {
        tagName: tag, attrs: { ...attrs }, children: [], style: {}, textContent: '', className: '', parent: null,
        getAttribute(name) { return this.attrs[name] ?? null; },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        appendChild(child) { child.parent = this; this.children.push(child); return child; },
        remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
        querySelector(sel) { return this.children.find((c) => sel === '.' + c.className) || null; },
        querySelectorAll(sel) { return this.children.filter((c) => sel === '.' + c.className); }
    };
    return el;
}

function loadModule({ counts, ok = true }) {
    const navBadge = fakeEl('span');
    navBadge.style.display = 'none';
    const menu = fakeEl('div');
    ['/album-usg.html', '/hasil-lab.html', '/dokumen-medis.html', '/booking-klinik.html'].forEach((href) => {
        const a = fakeEl('a', { href });
        a.className = 'sheet-item';
        menu.appendChild(a);
    });
    const document = {
        getElementById: (id) => ({ 'doc-nav-badge': navBadge, 'sheet-menu': menu }[id] || null),
        createElement: (tag) => fakeEl(tag)
    };
    const window = {};
    const fetch = jest.fn(async () => ({ json: async () => (ok ? { success: true, counts } : { success: false }) }));
    const src = read('public/scripts/patient-shell/doc-unread.js').replace(/^export /gm, '');
    const mod = new Function('document', 'window', 'fetch', 'URL',
        `${src}; return { loadDocUnread, paintSheetCounts, docCountForHref, DOC_HREF_KEYS };`)(document, window, fetch, URL);
    return { mod, navBadge, menu, window, fetch };
}

const countOf = (item) => {
    const badge = item.children.find((c) => c.className === 'sheet-doc-count');
    return badge ? badge.textContent : null;
};

describe('doc-unread.js: Dokumen nav count + per-item sheet counts', () => {
    test('maps each Dokumen sheet item to its unread category', () => {
        const { mod } = loadModule({});
        const c = { usg: 2, lab: 0, resume_medis: 1, total: 3 };
        expect(mod.docCountForHref('/album-usg.html', c)).toBe(2);
        expect(mod.docCountForHref('/hasil-lab.html', c)).toBe(0);
        expect(mod.docCountForHref('/dokumen-medis.html?x=1', c)).toBe(1);
        expect(mod.docCountForHref('/booking-klinik.html', c)).toBe(0);
        expect(mod.docCountForHref('/album-usg.html', null)).toBe(0);
    });

    test('loading paints the nav total and the count on each sub-menu item that has new documents', async () => {
        const { mod, navBadge, menu, window, fetch } = loadModule({ counts: { usg: 0, lab: 0, resume_medis: 1, total: 1 } });
        await mod.loadDocUnread('tok');
        expect(fetch.mock.calls[0][0]).toMatch(/^\/api\/patient-documents\/unread-counts\?_t=\d+$/);
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
        expect(navBadge.style.display).toBe('grid');
        expect(navBadge.textContent).toBe('1');
        expect(menu.children.map(countOf)).toEqual([null, null, '1', null]);
        expect(typeof window.PatientDocUnread.paintSheetCounts).toBe('function');
    });

    test('repainting never stacks badges, and zero hides everything', async () => {
        const { mod, navBadge, menu } = loadModule({ counts: { usg: 120, lab: 3, resume_medis: 0, total: 123 } });
        await mod.loadDocUnread('tok');
        mod.paintSheetCounts(menu);
        mod.paintSheetCounts(menu);
        expect(menu.children[0].children.length).toBe(1);
        expect(menu.children.map(countOf)).toEqual(['99+', '3', null, null]);
        expect(navBadge.textContent).toBe('99+');

        const zero = loadModule({ counts: { usg: 0, lab: 0, resume_medis: 0, total: 0 } });
        await zero.mod.loadDocUnread('tok');
        expect(zero.navBadge.style.display).toBe('none');
        expect(zero.menu.children.map(countOf)).toEqual([null, null, null, null]);
    });

    test('failed request or no token shows no badge', async () => {
        const failed = loadModule({ ok: false });
        await failed.mod.loadDocUnread('tok');
        expect(failed.navBadge.style.display).toBe('none');
        const noToken = loadModule({ counts: { total: 5, usg: 5 } });
        expect(await noToken.mod.loadDocUnread('')).toBeNull();
        expect(noToken.fetch).not.toHaveBeenCalled();
    });
});

describe('every shell uses the same doc-unread module (one module instance per page)', () => {
    const specifier = (src) => (src.match(/doc-unread\.js\?v=([a-z0-9]+)/) || [])[1];

    test('home: sheet controller paints counts, menu shell loads through the module', () => {
        const sheet = read('public/scripts/patient-shell/sheet-controller.js');
        const shell = read('public/scripts/patient-menu-shell.js');
        expect(sheet).toMatch(/import \{ paintSheetCounts \} from '\.\/doc-unread\.js\?v=\w+';/);
        expect(sheet).toMatch(/\)\)\.join\(''\);\s*paintSheetCounts\(menu\);/);
        expect(shell).toMatch(/import \{ loadDocUnread \} from '\.\/patient-shell\/doc-unread\.js\?v=\w+';/);
        expect(shell).toContain('return loadDocUnread(getToken());');
        expect(shell).not.toContain("fetch('/api/patient-documents/unread-counts");
        expect(specifier(sheet)).toBe(specifier(shell));
    });

    test('other portal pages (tool shell) fill the Dokumen badge and the sheet counts', () => {
        const tool = read('public/scripts/patient-tool-shell.js');
        expect(tool).toMatch(/import\('\/scripts\/patient-shell\/doc-unread\.js\?v=\w+'\)/);
        expect(tool).toContain('loadDocUnreadCounts();');
        expect(tool).toContain('window.PatientDocUnread.paintSheetCounts(menu)');
        expect(specifier(tool)).toBe(specifier(read('public/scripts/patient-menu-shell.js')));
        expect(read('public/sw.js')).toContain("'/scripts/patient-shell/doc-unread.js'");
    });

    test('sisiwanita home defines the total it shows on the Dokumen badge', () => {
        const src = read('public/sisiwanita/index.html');
        const fn = src.slice(src.indexOf('async function loadUnreadDocCounts'), src.indexOf('// Backward compatibility alias'));
        expect(fn).toMatch(/const total = data\.success && data\.counts \? Number\(data\.counts\.total \|\| 0\) : 0;/);
        expect(fn.indexOf('const total')).toBeLessThan(fn.indexOf('if (total > 0'));
    });
});

describe('Pengaturan: Notifikasi row shows a red count only when there is something unread', () => {
    test.each([
        ['public/scripts/patient-menu-shell.js', 'settings-count'],
        ['public/scripts/patient-tool-shell.js', 'shell-settings-count']
    ])('%s hides the count when it is 0', (file, cls) => {
        const src = read(file);
        expect(src).toContain(`(count !== '0' ? '<em class="${cls}">' + escapeHtml(count) + '</em>' : '')`);
        expect(src).not.toContain(`'<em class="${cls}">' + escapeHtml(count) + '</em>' +`);
    });
});
