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
});
