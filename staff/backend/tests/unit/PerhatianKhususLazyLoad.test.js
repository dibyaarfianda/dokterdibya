const fs = require('fs');
const path = require('path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '../../../..', ...parts), 'utf8');

describe('Perhatian Khusus loads its HPL panels without Kelola Pasien', () => {
    test('loadHplRiskPatients lives in the lazy patient-tools feature', () => {
        const patientTools = read('staff', 'public', 'scripts', 'legacy', 'patient-tools.js');
        expect(patientTools).toMatch(/window\.loadHplRiskPatients = async function/);
    });

    test('bootstrap installs a patientTools shim for loadHplRiskPatients', () => {
        const bootstrap = read('staff', 'public', 'scripts', 'shell', 'bootstrap.js');
        const start = bootstrap.indexOf("'showManagePatientsPage'");
        const end = bootstrap.indexOf("installLazyFeatureShim(globalName, 'patientTools')", start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        expect(bootstrap.slice(start, end)).toContain("'loadHplRiskPatients'");
    });

    test('both HPL tables show the last control date column', () => {
        const html = read('staff', 'public', 'index-adminlte.html');
        const page = html.slice(html.indexOf('id="perhatian-khusus-page"'));
        const headers = page.match(/<th>Tanggal Kontrol Terakhir<\/th>/g) || [];
        expect(headers.length).toBeGreaterThanOrEqual(2);
    });

    test('phone sits in the name column; there is no separate phone column', () => {
        const html = read('staff', 'public', 'index-adminlte.html');
        const start = html.indexOf('id="perhatian-khusus-page"');
        const page = html.slice(start, html.indexOf('Riwayat perlu dicek', start));
        expect(page).not.toContain('<th>No. Telp</th>');
        expect((page.match(/<th>Nama \/ No\. Telp<\/th>/g) || []).length).toBe(2);
        expect(page).not.toContain('colspan="5"');

        const patientTools = read('staff', 'public', 'scripts', 'legacy', 'patient-tools.js');
        const fnStart = patientTools.indexOf('function renderHplRiskRows');
        const fnEnd = patientTools.indexOf('function renderEarlierPregnanciesHtml', fnStart);
        expect(fnStart).toBeGreaterThan(-1);
        expect(fnEnd).toBeGreaterThan(fnStart);
        const fn = patientTools.slice(fnStart, fnEnd);
        expect(fn).not.toContain('<td>${phone}</td>');
        expect(fn).toMatch(/fa-phone-alt mr-1"><\/i>\$\{phone\}<\/div>\s*<\/td>/);
        expect(fn).not.toContain('colspan="5"');
    });
});
