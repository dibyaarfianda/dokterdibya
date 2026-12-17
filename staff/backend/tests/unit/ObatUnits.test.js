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
        const base = { code: 'OB1', name: 'X', category: 'Obat', price: 1000 };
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

describe('tabel kelola obat: sediaan, diskon, HNA+PPN', () => {
    const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
    const pick = name => script.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0];
    const hnaPlusPpn = new Function(`${pick('parseDiscountPercent')}${pick('hnaPlusPpn')}return hnaPlusPpn;`)();

    test('HNA+PPN = harga bersih / (1 - diskon %)', () => {
        expect(hnaPlusPpn(4163, '30%')).toBe(5947);
        expect(hnaPlusPpn(671, '1,5%')).toBe(681);
        expect(hnaPlusPpn(92740, '33%')).toBe(138418);
        expect(hnaPlusPpn(3480, null)).toBe(3480);
        expect(hnaPlusPpn(0, '5%')).toBeNull();
        expect(hnaPlusPpn(5000, 'Rp 5.000')).toBeNull();
        expect(hnaPlusPpn(5000, '100%')).toBeNull();
    });

    test('both tables show Sediaan, Diskon and HNA+PPN columns', () => {
        const fragment = read('staff', 'public', 'fragments', 'pages', 'kelola-obat-page.html');
        expect(fragment.match(/>Sediaan <i class=\"fas fa-sort/g)).toHaveLength(2);
        expect(fragment.match(/>Diskon <i class=\"fas fa-sort/g)).toHaveLength(2);
        expect(fragment.match(/>HNA\+PPN <i class=\"fas fa-sort/g)).toHaveLength(2);
        expect(script.match(/rupiahCell\(hnaPlusPpn\(item\.default_cost_price, item\.discount\)\)/g)).toHaveLength(2);
    });
});

describe('kategori obat: hanya Obat dan Alkes', () => {
    const { OBAT_CATEGORIES } = require('../../constants/obatUnits');

    test('API accepts only Obat and Alkes', async () => {
        expect([...OBAT_CATEGORIES]).toEqual(['Obat', 'Alkes']);
        const base = { code: 'OB1', name: 'X', price: 1000 };
        expect(await errorsFor(validateObat, { ...base, category: 'Obat' })).toEqual([]);
        expect(await errorsFor(validateObat, { ...base, category: 'Alkes' })).toEqual([]);
        expect(await errorsFor(validateObat, { ...base, category: 'Obat-obatan' })).toContain('category');
        expect(await errorsFor(validateObatUpdate, { name: 'X', price: 1, category: 'Ampul & Vial' })).toContain('category');
    });

    test('pages, billing and price list use the new names only', () => {
        const fragment = read('staff', 'public', 'fragments', 'pages', 'kelola-obat-page.html');
        const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
        const billing = read('staff', 'public', 'scripts', 'billing-obat.js');
        const pdf = read('staff', 'backend', 'utils', 'pdf-generator.js');
        for (const text of [fragment, script, billing]) {
            expect(text).not.toMatch(/Obat-obatan|Ampul & Vial/);
        }
        expect(fragment.match(/<option value="Obat">Obat<\/option>/g)).toHaveLength(2);
        expect(billing).toContain("'Obat': 'drugs'");
        expect(pdf).toContain("['Obat', 'Alkes', 'LAINNYA']");
        const sql = read('staff', 'backend', 'migrations', '20261217_obat_kategori.sql');
        expect(sql).toContain("SET category = 'Obat' WHERE category IN ('Obat-obatan', 'Ampul & Vial')");
    });
});

describe('sort tabel kelola obat', () => {
    const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
    const pick = name => script.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0];
    const sortObatItems = new Function(`const TEXT_SORT_KEYS = new Set(['name', 'category', 'supplier', 'unit']);
        ${pick('parseDiscountPercent')}${pick('hnaPlusPpn')}${pick('sortValue')}${pick('sortObatItems')}return sortObatItems;`)();
    const items = [
        { name: 'vosea', price: '1000', stock: 75, discount: null, default_cost_price: 393, supplier_name: 'PT B' },
        { name: 'Amoxsan', price: '5000', stock: 0, discount: '5%', default_cost_price: 3480, supplier_name: null },
        { name: 'Cetirgi', price: '6000', stock: 10, discount: '30%', default_cost_price: 0, supplier_name: 'PT A' }
    ];
    const names = list => list.map(i => i.name);

    test('text sorts ignore case, numbers sort by value, both directions', () => {
        expect(names(sortObatItems(items, 'name', 'asc'))).toEqual(['Amoxsan', 'Cetirgi', 'vosea']);
        expect(names(sortObatItems(items, 'price', 'desc'))).toEqual(['Cetirgi', 'Amoxsan', 'vosea']);
        expect(names(sortObatItems(items, 'stock', 'asc'))).toEqual(['Amoxsan', 'Cetirgi', 'vosea']);
        expect(sortObatItems(items, null, 'asc')).toBe(items);
    });

    test('empty values stay at the bottom in both directions', () => {
        expect(names(sortObatItems(items, 'discount', 'asc'))).toEqual(['Amoxsan', 'Cetirgi', 'vosea']);
        expect(names(sortObatItems(items, 'discount', 'desc'))).toEqual(['Cetirgi', 'Amoxsan', 'vosea']);
        expect(names(sortObatItems(items, 'hna', 'desc'))).toEqual(['Amoxsan', 'vosea', 'Cetirgi']);
        expect(names(sortObatItems(items, 'supplier', 'desc'))).toEqual(['vosea', 'Cetirgi', 'Amoxsan']);
    });

    test('every sortable header has a known key in both tables', () => {
        const fragment = read('staff', 'public', 'fragments', 'pages', 'kelola-obat-page.html');
        const keys = [...fragment.matchAll(/data-sort="([a-z]+)"/g)].map(m => m[1]);
        expect(keys).toHaveLength(20);
        for (const key of keys) expect(script).toContain(`case '${key}':`);
        expect(script).toContain('bindSortHeaders();');
    });
});

describe('kolom HET dan urutan harga', () => {
    const script = read('staff', 'public', 'scripts', 'kelola-obat.js');
    const fragment = read('staff', 'public', 'fragments', 'pages', 'kelola-obat-page.html');

    test('both tables show HNA+PPN, Diskon, Harga Beli, Harga Jual, HET in that order', () => {
        const order = ['hna', 'discount', 'cost', 'price', 'het'];
        const heads = [...fragment.matchAll(/<thead[\s\S]*?<\/thead>/g)].map(m => m[0]);
        expect(heads).toHaveLength(2);
        for (const head of heads) {
            const keys = [...head.matchAll(/data-sort="([a-z]+)"/g)].map(m => m[1]);
            expect(keys.filter(k => order.includes(k))).toEqual(order);
        }
        const rows = [...script.matchAll(/rupiahCell\(hnaPlusPpn[\s\S]*?rupiahCell\(sortValue\(item, 'het'\)\)/g)];
        expect(rows).toHaveLength(2);
        for (const row of rows) {
            const text = row[0];
            expect(text.indexOf('item.discount ||')).toBeLessThan(text.indexOf("sortValue(item, 'cost')"));
            expect(text.indexOf("sortValue(item, 'cost')")).toBeLessThan(text.indexOf('item.price'));
        }
        expect(fragment).toContain('id="kelola-obat-het"');
    });

    test('API accepts an empty or positive HET and refuses text', async () => {
        const base = { code: 'OB1', name: 'X', category: 'Obat', price: 1000 };
        expect(await errorsFor(validateObat, { ...base, het: 12500 })).toEqual([]);
        expect(await errorsFor(validateObat, { ...base, het: null })).toEqual([]);
        expect(await errorsFor(validateObat, { ...base, het: '' })).toEqual([]);
        expect(await errorsFor(validateObatUpdate, { name: 'X', category: 'Obat', price: 1, het: 'mahal' })).toContain('het');
        expect(await errorsFor(validateObatUpdate, { name: 'X', category: 'Obat', price: 1, het: -1 })).toContain('het');
    });

    test('an update without het keeps the stored one; the migration adds the column once', () => {
        const route = read('staff', 'backend', 'routes', 'obat.js');
        expect(route).toContain('het = CASE WHEN ? THEN ? ELSE het END');
        const sql = read('staff', 'backend', 'migrations', '20261217_obat_het.sql');
        expect(sql).toContain("COLUMN_NAME = 'het'");
        expect(sql).toContain('ADD COLUMN het DECIMAL(12,2) NULL');
    });
});
