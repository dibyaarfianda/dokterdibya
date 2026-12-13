'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '../../../public/scripts/sunday-clinic/components/obstetri/anamnesa-obstetri.js');

function load(dating) {
    const elements = new Map();
    const make = id => {
        const el = { id, value: '', className: '', textContent: '', style: {}, parentNode: null, children: [],
            appendChild(child) { child.parentNode = el; el.children.push(child); elements.set(child.id, child); } };
        elements.set(id, el);
        return el;
    };
    const group = make('hpl-group');
    const hpht = make('anamnesa-hpht');
    const hpl = make('anamnesa-hpl');
    hpl.parentNode = group;
    make('anamnesa-usia-kehamilan-display');
    const fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: dating }) }));
    const ctx = vm.createContext({
        window: { getAuthToken: () => 'tok' },
        document: { addEventListener() {}, querySelectorAll: () => [], getElementById: id => elements.get(id) || null, createElement: () => ({ id: '', style: {}, parentNode: null }) },
        fetch, console, Date, encodeURIComponent
    });
    const source = fs.readFileSync(file, 'utf8').replace('export default {', 'globalThis.Anamnesa = {');
    vm.runInContext(source, ctx);
    return { Anamnesa: ctx.Anamnesa, elements, fetch, hpht, hpl };
}

const T1 = { pregnancy_id: 7, hpht: '2026-08-04', hpl: '2027-05-11', source: 'trimester_1', trimester: 'first', mr_id: 'DRD0100' };

describe('anamnesa obstetri: HPHT/HPL follow the USG', () => {
    test('a visit without a saved HPHT is filled from the USG, with its source', async () => {
        const { Anamnesa, elements, fetch, hpht, hpl } = load(T1);
        await Anamnesa.prefillFromUsg({ recordData: { patientId: 'P1', anamnesa: {} } });
        expect(fetch.mock.calls[0][0]).toMatch(/^\/api\/pregnancies\/patient\/P1\/usg-dating\?_t=\d+$/);
        expect(hpht.value).toBe('2026-08-04');
        expect(hpl.value).toBe('2027-05-11');
        expect(elements.get('anamnesa-usia-kehamilan-display').value).toMatch(/minggu/);
        expect(elements.get('anamnesa-hpl-usg-note').textContent).toBe('Mengikuti USG Trimester 1 (DRD0100).');
    });

    test('a saved HPHT is kept; a different USG dating is shown as a note', async () => {
        const { Anamnesa, elements, hpht } = load({ ...T1, source: 'current_trimester', trimester: 'second' });
        hpht.value = '2026-08-20';
        await Anamnesa.prefillFromUsg({ recordData: { patientId: 'P1', anamnesa: { hpht: '2026-08-20' } } });
        expect(hpht.value).toBe('2026-08-20');
        expect(elements.get('anamnesa-hpl-usg-note').textContent)
            .toBe('Kehamilan mengikuti USG Trimester 2 (DRD0100): HPHT 04-08-2026, HPL 11-05-2027.');
    });

    test('a postnatal visit (pasca_salin) asks nothing and stays empty', async () => {
        const { Anamnesa, elements, fetch, hpht, hpl } = load(T1);
        await Anamnesa.prefillFromUsg({ recordData: { patientId: 'P1', anamnesa: { hpht: '', pasca_salin: true } } });
        expect(fetch).not.toHaveBeenCalled();
        expect([hpht.value, hpl.value]).toEqual(['', '']);
        expect(elements.has('anamnesa-hpl-usg-note')).toBe(false);
    });

    test('a visit of another pregnancy, or no USG dating, changes nothing', async () => {
        let t = load(T1);
        await t.Anamnesa.prefillFromUsg({ recordData: { patientId: 'P1', pregnancy_id: 3, anamnesa: {} } });
        expect(t.hpht.value).toBe('');
        t = load(null);
        await t.Anamnesa.prefillFromUsg({ recordData: { patientId: 'P1', anamnesa: {} } });
        expect(t.hpht.value).toBe('');
        expect(t.elements.has('anamnesa-hpl-usg-note')).toBe(false);
    });
});
