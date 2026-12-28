const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const VERSION = '20261229kronologi1';

describe('kesehatan-saya.html', () => {
    const html = read('public/kesehatan-saya.html');
    const script = read('public/scripts/kesehatan-saya.js');

    test('viewport is locked and no dr. Dibya logo is used', () => {
        expect(html).toMatch(/<meta name="viewport"[^>]*maximum-scale=1\.0[^>]*user-scalable=no/);
        expect(html).not.toMatch(/dibya[a-z]*logo|dibyablack|dibyawhite/i);
    });

    test('title and hero', () => {
        expect(html).toContain('<title>Kesehatan Saya - SISIwanita</title>');
        expect(html).toContain('Kesehatan saya.');
    });

    test('loads the view, the page script and the styles with the version', () => {
        expect(html).toContain(`/scripts/kesehatan-saya.js?v=${VERSION}`);
        expect(html).toContain(`/styles/gyn-cards.css?v=${VERSION}`);
        expect(html).toContain(`/scripts/patient-tool-shell.js?v=${VERSION}`);
        expect(script).toContain(`from './gyn-cards-view.js?v=${VERSION}'`);
    });

    test('same view specifier as the Beranda section', () => {
        const home = read('public/scripts/patient-shell/home-gyn-cards.js');
        const spec = (src) => /from '\.\.?\/(?:\.\.\/)?gyn-cards-view\.js(\?v=[^']+)'/.exec(src)[1];
        expect(spec(script)).toBe(spec(home));
    });

    test('is not in NEVER_LOCKED', () => {
        const lock = read('public/scripts/patient-shell/pre-anamnesa-lock.js');
        const list = /const NEVER_LOCKED = \[([\s\S]*?)\];/.exec(lock)[1];
        expect(list).not.toContain('kesehatan-saya');
    });

    test('fetches the endpoint without cache and shows the four states', () => {
        expect(script).toContain('/api/patient/gyn-cards?_t=');
        expect(script).toContain("'Cache-Control': 'no-cache'");
        expect(script).toContain('Belum ada data kesehatan untuk ditampilkan.');
        expect(script).toContain('Belum ada data kesehatan untuk ditampilkan.');
        expect(script).toContain('Data belum dapat dimuat. Coba lagi.');
        expect(script).toContain('Pilih tanggal dulu.');
    });

    test('stage 2: imports the form module with the same version and redraws from a fresh GET after save/delete', () => {
        expect(script).toContain(`from './health-events-form.js?v=${VERSION}'`);
        expect(script).toMatch(/saveEvent\(input, \{ token: session\.getToken\(\)/);
        expect(script).toContain("deleteEvent(del.getAttribute('data-health-delete'), { token: session.getToken() })");
        expect((script.match(/if \(result\.ok\) await redraw\(\);/g) || []).length).toBe(2);
        // A saved entry closes its form before the redraw, so a failed redraw leaves no Simpan to press twice.
        expect(script).toMatch(/if \(!result\.ok\) \{ say\(result\.message\); return true; \}\s*\/\/[^\n]*\n\s*const slot = form\.closest\('\[data-health-form-slot\]'\);\s*if \(slot\) slot\.innerHTML = '<div class="gyn-text" data-health-saved>Tersimpan\.<\/div>';\s*await redraw\(\);/);
        expect(script).toMatch(/async function redraw\(\) \{\s*try \{\s*const data = await fetchCards\(\);/);
    });

    test('stage 2: buttons are disabled while a request runs and a second click is ignored', () => {
        expect(script).toContain("'[data-health-save], [data-health-delete], [data-health-edit], [data-health-add]'");
        expect(script).toContain('if (busy) return true;');
        expect(script).toMatch(/setBusy\(true\);[\s\S]*?finally \{\s*setBusy\(false\);/);
    });

    test('stage 2: the "Tambah riwayat" row opens the form in its own slot (data-health-card)', () => {
        expect(script).toContain("openForm(add.closest('[data-health-card]'), add.getAttribute('data-health-add'), null)");
        expect(script).toContain("card.querySelector('[data-health-form-slot]')");
    });

    test('service worker version is bumped', () => {
        expect(read('public/sw.js')).toContain(`'${VERSION}'`);
    });
});
