const fs = require('fs');
const path = require('path');
const { validationResult } = require('express-validator');
const { OBAT_UNITS, DEFAULT_OBAT_UNIT, isObatUnit } = require('../../constants/obatUnits');
const { validateObat, validateObatUpdate } = require('../../middleware/validation');

const repoRoot = path.resolve(__dirname, '../../../..');

function read(...parts) {
    return fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
}

async function errorsFor(chain, body) {
    const req = { body };
    for (const rule of chain.slice(0, -1)) {
        await rule.run(req);
    }
    return validationResult(req).array().map(err => err.path);
}

describe('sediaan obat', () => {
    test('the staff page uses the same list as the backend', () => {
        const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
        const match = script.match(/const OBAT_UNITS = \[([\s\S]*?)\];/);
        expect(match).not.toBeNull();
        const pageUnits = match[1].match(/'([^']+)'/g).map(v => v.slice(1, -1));
        expect(pageUnits).toEqual([...OBAT_UNITS]);
        expect(DEFAULT_OBAT_UNIT).toBe('unit');
        expect(isObatUnit('pcs')).toBe(false);
    });

    test('the form no longer forces pcs and asks for a sediaan', () => {
        const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
        const fragment = read('staff', 'public', 'fragments', 'pages', 'kelola-obat-page.html');
        expect(script).not.toMatch(/unit:\s*'pcs'/);
        expect(script).not.toContain("const unit = 'pcs'");
        expect(fragment).toContain('id="kelola-obat-unit"');
    });

    test('API refuses a sediaan outside the list and allows none', async () => {
        const base = { code: 'OB1', name: 'X', category: 'Obat-obatan', price: 1000 };
        expect(await errorsFor(validateObat, { ...base, unit: 'pcs' })).toContain('unit');
        expect(await errorsFor(validateObat, { ...base, unit: 'kapsul' })).toEqual([]);
        expect(await errorsFor(validateObat, { ...base })).toEqual([]);
        expect(await errorsFor(validateObatUpdate, { name: 'X', category: 'Alkes', price: 1, unit: 'box' })).toEqual([]);
        expect(await errorsFor(validateObatUpdate, { name: 'X', category: 'Alkes', price: 1, unit: 'Tablet' })).toContain('unit');
    });

    test('an update without unit keeps the stored one', () => {
        const route = read('staff', 'backend', 'routes', 'obat.js');
        expect(route).toContain('unit = COALESCE(?, unit)');
        const service = read('staff', 'backend', 'services', 'ObatService.js');
        expect(service).toContain('unit: unit || current.unit');
    });

    test('the migration only writes units from the list', () => {
        const sql = read('staff', 'backend', 'migrations', '20261217_obat_sediaan.sql');
        const written = [...sql.matchAll(/SET unit = '([^']+)'/g)].map(m => m[1]);
        expect(written.length).toBeGreaterThan(0);
        written.forEach(unit => expect(OBAT_UNITS).toContain(unit));
        expect(sql).toMatch(/WHERE id IN \(95\);/); // Diane-35 per box
    });
});
