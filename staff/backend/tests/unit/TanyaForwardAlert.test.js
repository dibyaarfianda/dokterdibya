const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const src = read('staff', 'public', 'scripts', 'shell', 'tanya-forward-alert.js');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
function loadModule() {
    const body = src
        .replace("import { staffApiRequest } from '../staff-api.js';", 'const staffApiRequest = async () => ({});')
        .replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    return new Function('window', 'document', `${body}\nreturn { renderTanyaForwardProblems };`)({}, {});
}

describe('staff warning: Tanya Dokter did not reach the doctor WhatsApp', () => {
    const { renderTanyaForwardProblems } = loadModule();

    test('nothing while the switch is off, everything arrived, or the status is unknown', () => {
        expect(renderTanyaForwardProblems(null)).toBe('');
        expect(renderTanyaForwardProblems({ enabled: false, problems: [{ question_id: 'Q' }] })).toBe('');
        expect(renderTanyaForwardProblems({ enabled: true, config_problem: null, problems: [] })).toBe('');
    });

    test('lists the questions, escaped, and says what to do', () => {
        const html = renderTanyaForwardProblems({ enabled: true, config_problem: null, problems: [
            { question_id: 'QST1', patient_name: '<b>Siti</b>', at: '2026-12-19 10:00', reason: 'tidak terkirim' }
        ] });
        expect(html).toContain('1 pertanyaan belum sampai ke WhatsApp dokter. Jawab lewat halaman Tanya Dokter.');
        expect(html).toContain('&lt;b&gt;Siti&lt;/b&gt; (QST1)');
        expect(html).not.toContain('<b>Siti</b>');
    });

    test('a configuration problem shows even without questions; long lists are cut at 10', () => {
        expect(renderTanyaForwardProblems({ enabled: true, config_problem: 'Nomor WhatsApp dokter belum diisi.', problems: [] }))
            .toContain('Nomor WhatsApp dokter belum diisi.');
        const many = Array.from({ length: 13 }, (_, i) => ({ question_id: `Q${i}`, patient_name: 'P', at: '', reason: 'x' }));
        const html = renderTanyaForwardProblems({ enabled: true, problems: many });
        expect(html.match(/<li>/g)).toHaveLength(11);
        expect(html).toContain('dan 3 lainnya');
    });

    test('only for the doctor and the finance manager; px sizes; started by bootstrap', () => {
        expect(src).toContain('isProtectedAccountUser');
        expect(src).not.toMatch(/font-size:\s*[\d.]+rem/);
        expect(read('staff', 'public', 'scripts', 'shell', 'bootstrap.js'))
            .toContain("import('./tanya-forward-alert.js').then(module => module.initTanyaForwardAlert())");
    });
});
