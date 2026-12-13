const fs = require('fs');
const path = require('path');
const { formatPatientName, validatePatientName, bindNameInput } = require('../../../../public/scripts/patient-name-rules.js');

const read = file => fs.readFileSync(path.join(__dirname, '../../../..', file), 'utf8');

describe('formal patient name', () => {
    test.each([
        ['DIBYA ARFIANDA', 'Dibya Arfianda'],
        ['feby kumalasari', 'Feby Kumalasari'],
        ['  fEBY   kumalaSARI ', 'Feby Kumalasari'],
        ['RR. RADEN AYU', 'RR. Raden Ayu'],
        ['dr. dibya', 'dr. Dibya'],
        ['dr.DIBYA', 'dr.Dibya'],
        ['siti aminah, S.Keb., M.Kes', 'Siti Aminah, S.Keb., M.Kes'],
        ['dr. dibya arfianda, Sp.OG', 'dr. Dibya Arfianda, Sp.OG'],
        ['SITI NURHALIZA.', 'Siti Nurhaliza.'],
        ['DIBYA.ARFIANDA', 'Dibya.Arfianda'],
        ['SITI-AMINAH', 'Siti-Aminah'],
        ["MA'RUF", "Ma'ruf"],
        ["o'neil", "O'Neil"],
        ['', ''],
        [null, '']
    ])('%s -> %s', (input, expected) => {
        expect(formatPatientName(input)).toBe(expected);
        expect(formatPatientName(expected)).toBe(expected);
    });

    test('validation returns the formal name', () => {
        expect(validatePatientName('DIBYA ARFIANDA')).toMatchObject({ valid: true, normalized: 'Dibya Arfianda' });
    });

    test('the input is corrected when the patient leaves it', () => {
        let handler;
        const input = { value: 'FEBY KUMALASARI', addEventListener: (type, fn) => { expect(type).toBe('change'); handler = fn; } };
        bindNameInput(input);
        handler();
        expect(input.value).toBe('Feby Kumalasari');
        expect(() => bindNameInput(null)).not.toThrow();
    });

    test('every page with a patient name field loads the rule', () => {
        for (const page of ['complete-profile', 'patient-intake', 'profil']) {
            expect(read(`public/${page}.html`)).toContain('/scripts/patient-name-rules.js?v=20261213nama1');
        }
    });
});
