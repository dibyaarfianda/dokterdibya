'use strict';

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');

const formSource = fs.readFileSync(
    path.join(__dirname, '../../../public/scripts/sunday-clinic/components/obstetri/usg-obstetri.js'),
    'utf8'
);
// The component is one import plus one exported object; its render methods only build HTML.
const form = new Function(
    'imageAttributes',
    'linkAttributes',
    formSource.replace(/^import .*$/m, '').replace('export default', 'return')
)(() => '', () => '');

const attribute = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const radios = (html, name) => (html.match(/<input type="radio"[^>]*>/g) || [])
    .filter((tag) => attribute(tag, 'name') === name);
const checkedValues = (html, name) => radios(html, name)
    .filter((tag) => /\schecked(\s|>)/.test(tag))
    .map((tag) => attribute(tag, 'value'));
const labelFor = (html, id) => (html.match(new RegExp(`<label[^>]*\\sfor="${id}"[^>]*>([^<]*)</label>`)) || [])[1];

const SINGLE_FETUS_TABS = [
    ['trimester 2', 'renderTrimester2', 'trimester_2', 't2_gender'],
    ['screening', 'renderScreening', 'screening', 'scr_gender'],
    ['trimester 3', 'renderTrimester3', 'trimester_3', 't3_gender']
];

describe('fetal sex on the obstetric USG form', () => {
    test.each(SINGLE_FETUS_TABS)('%s offers Laki-laki, Perempuan and Tidak tampak', (_tab, method, key, name) => {
        const html = form[method]({ [key]: {} });
        const options = radios(html, name);

        expect(options.map((tag) => attribute(tag, 'value'))).toEqual(['male', 'female', 'not_visible']);
        expect(options.map((tag) => labelFor(html, attribute(tag, 'id')))).toEqual(['Laki-laki', 'Perempuan', 'Tidak tampak']);
        expect(checkedValues(html, name)).toEqual([]);
    });

    test.each(SINGLE_FETUS_TABS)('%s shows a saved "Tidak tampak" as the chosen option', (_tab, method, key, name) => {
        expect(checkedValues(form[method]({ [key]: { gender: 'not_visible' } }), name)).toEqual(['not_visible']);
        expect(checkedValues(form[method]({ [key]: { gender: 'female' } }), name)).toEqual(['female']);
    });

    test('every radio id of the form is unique', () => {
        const html = SINGLE_FETUS_TABS.map(([, method, key]) => form[method]({ [key]: {} })).join('');
        const ids = (html.match(/<input type="radio"[^>]*>/g) || []).map((tag) => attribute(tag, 'id'));

        expect(new Set(ids).size).toBe(ids.length);
    });

    test('a twin fetus can be marked Tidak tampak', () => {
        const html = form.renderTwinFetusFields('t2', { fetuses: { a: { gender: 'not_visible' }, b: { gender: 'male' } } });
        const select = (key) => html.match(new RegExp(`<select[^>]*name="t2_${key}_gender"[^>]*>([\\s\\S]*?)</select>`))[1];
        const chosen = (key) => (select(key).match(/<option value="([^"]*)"\s+selected>([^<]*)</) || []).slice(1);

        expect(chosen('a')).toEqual(['not_visible', 'Tidak tampak']);
        expect(chosen('b')).toEqual(['male', 'Laki-laki']);
        expect(select('b')).toContain('<option value="not_visible" >Tidak tampak</option>');
    });
});

describe('fetal sex "Tidak tampak" in the resume medis', () => {
    test.each([
        ['trimester 2', 'second', 'trimester_2'],
        ['trimester 3', 'third', 'trimester_3'],
        ['screening', 'screening', 'screening']
    ])('%s prints the Indonesian label, never the stored code', (_tab, trimester, key) => {
        const resume = generateMedicalResume({}, {
            usg: { current_trimester: trimester, [key]: { date: '2026-12-13', gender: 'not_visible' } }
        });

        expect(resume).toContain('Jenis Kelamin: Tidak tampak\n');
        expect(resume).not.toContain('not_visible');
    });

    test('Laki-laki and Perempuan are printed as before', () => {
        const resume = (gender) => generateMedicalResume({}, {
            usg: { current_trimester: 'third', trimester_3: { gender } }
        });

        expect(resume('male')).toContain('Jenis Kelamin: Laki-laki\n');
        expect(resume('female')).toContain('Jenis Kelamin: Perempuan\n');
    });
});
