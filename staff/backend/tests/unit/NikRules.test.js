const { cleanNik, maskNik, ageOn, birthDateMatches, validateIdentity } = require('../../../../public/scripts/nik-rules.js');

const NIK = '3506014507900001'; // invented: woman born 5 July 1990
const ctx = { birthDate: '1990-07-05', today: '2026-12-30' };

test('cleanNik and maskNik', () => {
    expect(cleanNik(' 3506.0145 0790 0001 ')).toBe(NIK);
    expect(maskNik(NIK)).toBe('3506********0001');
    expect(maskNik('123')).toBeNull();
    expect(maskNik(null)).toBeNull();
});

test.each([
    ['2009-12-30', 17], ['2009-12-31', 16], ['1990-07-05', 36], ['2027-01-01', null], ['', null], [null, null], ['0000-00-00', null]
])('ageOn %s', (birth, age) => expect(ageOn(birth, '2026-12-30')).toBe(age));

test.each([
    [NIK, '1990-07-05', true],
    ['3506010507900001', '1990-07-05', true], // man
    ['3506016912050002', '2005-12-29', true], // 2000s
    [NIK, '1990-07-06', false], [NIK, '1990-08-05', false], [NIK, '1991-07-05', false],
    ['3506', '1990-07-05', null], [NIK, null, null]
])('birthDateMatches %s %s', (nik, birth, expected) => expect(birthDateMatches(nik, birth)).toBe(expected));

describe('validateIdentity', () => {
    test('own NIK with spaces is cleaned; a different birth date is not an error', () => {
        const result = validateIdentity({ nik: '3506 0145 0790 0001' }, { ...ctx, birthDate: '1980-01-01' });
        expect(result.valid).toBe(true);
        expect(result.value).toEqual({ nik: NIK, owner: 'self', no_nik_reason: null });
    });

    test.each([
        ['', /wajib diisi/], ['350601450790000', /16 angka/], ['35060145079000011', /16 angka/],
        ['350601450790000A', /16 angka/], ['1111111111111111', /tidak valid/], [undefined, /wajib diisi/]
    ])('refuses %s', (nik, message) => {
        const result = validateIdentity({ nik }, ctx);
        expect(result).toMatchObject({ valid: false, field: 'nik', value: null });
        expect(result.message).toMatch(message);
    });

    test('mother: under 17 only, and only with a known birth date', () => {
        const mother = birthDate => validateIdentity({ nik: NIK, owner: 'mother' }, { birthDate, today: '2026-12-30' }).valid;
        expect(mother('2009-12-31')).toBe(true);
        expect(mother('2009-12-30')).toBe(false);
        expect(mother(null)).toBe(false);
    });

    test('none needs a listed reason and drops a typed NIK', () => {
        expect(validateIdentity({ owner: 'none', nik: NIK, no_nik_reason: 'wna' }, ctx).value)
            .toEqual({ nik: null, owner: 'none', no_nik_reason: 'wna' });
        for (const reason of ['', 'malas', 'toString', undefined]) {
            expect(validateIdentity({ owner: 'none', no_nik_reason: reason }, ctx)).toMatchObject({ valid: false, field: 'no_nik_reason' });
        }
        expect(validateIdentity({ owner: 'father', nik: NIK }, ctx).valid).toBe(false);
    });
});
