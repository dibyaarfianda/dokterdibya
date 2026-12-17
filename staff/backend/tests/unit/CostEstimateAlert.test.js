const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
function loadModule() {
    const src = read('staff', 'public', 'scripts', 'shell', 'cost-estimate-alert.js')
        .replace("import { staffApiRequest } from '../staff-api.js';", 'const staffApiRequest = async () => ({});')
        .replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    return new Function('window', 'document', `${src}\nreturn { renderCostEstimateProblems };`)({}, {});
}

describe('staff warning: published cost estimate is not complete', () => {
    test('shows nothing while the published version is complete or unknown', () => {
        const { renderCostEstimateProblems } = loadModule();
        expect(renderCostEstimateProblems({ complete: true, problems: [] })).toBe('');
        expect(renderCostEstimateProblems(null)).toBe('');
        expect(renderCostEstimateProblems({})).toBe('');
    });
    test('lists every problem, escaped, with what to do', () => {
        const { renderCostEstimateProblems } = loadModule();
        const html = renderCostEstimateProblems({ complete: false, problems: [
            'Trimester 2: Obat 2 (Obat <X>, satuan master: kapsul): satuan resep berbeda.',
            'Tarif "Buku Kontrol Obstetri" tidak aktif atau belum ada harganya.'
        ] });
        expect(html).toContain('Pasien tidak mendapat total estimasi');
        expect(html).toContain('Obat &lt;X&gt;');
        expect(html).toContain('Tarif &quot;Buku Kontrol Obstetri&quot;');
        expect((html.match(/<li>/g) || []).length).toBe(2);
        expect(html).toContain('Terbitkan ke Portal');
        expect(html).not.toMatch(/\d(\.\d+)?rem/);
    });
    test('is wired from the shell, cached, refreshed by the page, never added to index-adminlte.html', () => {
        const src = read('staff', 'public', 'scripts', 'shell', 'cost-estimate-alert.js');
        expect(src).toContain("'/api/estimasi-biaya/published-status?_t='");
        expect(src).toContain("hasAccountPermission('cost_estimates.view')");
        expect(read('staff', 'public', 'scripts', 'shell', 'bootstrap.js')).toContain("import('./cost-estimate-alert.js')");
        expect(read('staff', 'public', 'sw.js')).toContain("'/staff/public/scripts/shell/cost-estimate-alert.js'");
        expect((read('staff', 'public', 'scripts', 'pages', 'estimasi-biaya-page.js').match(/window\.refreshCostEstimateAlert\?\.\(\)/g) || []).length).toBe(2);
        expect(read('staff', 'public', 'index-adminlte.html')).not.toContain('dashboard-cost-estimate-alert');
    });
});
