const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const readRepoFile = (...segments) => {
    const filePath = path.join(repoRoot, ...segments);
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n') : '';
};

function extractElementById(html, id) {
    const match = html.match(new RegExp(`<([a-z][\\w-]*)\\b[^>]*\\bid=["']${id}["'][^>]*>`, 'i'));
    return match?.[0] || '';
}

describe('Sunday Clinic closing launcher from Klinik Privat', () => {
    const html = readRepoFile('staff', 'public', 'index-adminlte.html');
    const main = readRepoFile('staff', 'public', 'scripts', 'main.js');
    const closing = readRepoFile(
        'staff',
        'public',
        'scripts',
        'sunday-clinic',
        'components',
        'shared',
        'closing.js'
    );
    const actionRouter = readRepoFile('staff', 'public', 'scripts', 'shell', 'actions.js');

    const clinicPageStart = html.indexOf('id="klinik-private-page"');
    const clinicPageEnd = html.indexOf('id="antrian-online-page"', clinicPageStart);
    const clinicPage = clinicPageStart >= 0 && clinicPageEnd > clinicPageStart
        ? html.slice(clinicPageStart, clinicPageEnd)
        : '';

    test('places a visible Closing Klinik launcher directly on Klinik Privat', () => {
        expect(clinicPage).toContain('id="klinik-private-closing-btn"');
        expect(clinicPage).toContain('Closing Klinik');
        expect(clinicPage).not.toContain('Closing Hari Minggu');

        const launcher = extractElementById(clinicPage, 'klinik-private-closing-btn');
        // Every staff member may open the closing recap; only a doctor can close.
        expect(launcher).not.toMatch(/\bd-none\b/);
        expect(launcher).not.toMatch(/\bdokter-only\b/);
    });

    test('places the same all-staff Closing Klinik launcher on Weekend Clinic', () => {
        expect(clinicPage).toContain('id="weekend-clinic-closing-btn"');

        const launcher = extractElementById(clinicPage, 'weekend-clinic-closing-btn');
        expect(launcher).toMatch(/\bsunday-clinic-closing-launcher\b/);
        expect(launcher).not.toMatch(/\bd-none\b/);
        expect(launcher).not.toMatch(/\bdokter-only\b/);
        expect(launcher).toContain('data-shell-action="show-sunday-clinic-closing"');
    });

    test('keeps launchers visible to all staff and the doctor role id contract', () => {
        expect(main).toContain("import { ROLE_IDS, isSuperadminUser, isProtectedAccountUser } from './role-constants.js'");
        expect(main).toContain('const isSundayClinicClosingDoctor = isProtectedAccountUser(user);');
        expect(main).not.toContain("document.querySelectorAll('.sunday-clinic-closing-doctor-only')");
        expect(html).not.toContain('sunday-clinic-closing-doctor-only');

        const pageLauncher = extractElementById(clinicPage, 'klinik-private-closing-btn');
        expect(pageLauncher).toMatch(/\bsunday-clinic-closing-launcher\b/);
        expect(pageLauncher).not.toMatch(/\bd-none\b/);
        expect(pageLauncher).not.toMatch(/\bdokter-only\b/);
        expect(html).not.toContain('id="nav-sunday-clinic-closing"');
    });

    test('opens the closing flow without requiring a patient MR', () => {
        const launcher = extractElementById(clinicPage, 'klinik-private-closing-btn');
        expect(launcher).not.toMatch(/(?:data-mr\s*=|[?&]mr=)/i);
        expect(launcher).toContain('data-shell-action="show-sunday-clinic-closing"');
        expect(actionRouter).toContain("'show-sunday-clinic-closing': function()");
        expect(actionRouter).toContain("callGlobal('showSundayClinicClosingPage')");
        expect(main).toContain('function showSundayClinicClosingPage()');
        expect(main).toContain('showSundayClinicPage({ closingOnly: true })');
        expect(main).toContain('if (!normalizedMrId && !closingOnly)');
        expect(main).toContain('window.showSundayClinicClosingPage = showSundayClinicClosingPage;');
        expect(closing).toContain('export function openSundayClinicClosing()');
    });

    test('keeps closing only on Klinik Privat and omits dedicated Sunday Clinic sidebar items', () => {
        expect(html).toContain('id="nav-klinik-private"');
        expect(html).toContain('data-shell-action="show-klinik-private"');
        expect(html).not.toContain('id="nav-sunday-clinic-closing"');
        expect(html).not.toContain('id="nav-sunday-clinic"');
        expect(html).not.toContain('href="/staff/public/sunday-clinic.html"');
        expect(main).not.toContain("'nav-sunday-clinic-closing'");
    });
});
