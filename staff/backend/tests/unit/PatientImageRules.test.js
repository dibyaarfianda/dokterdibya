'use strict';

const { LIMITS, isImageAvailable, totalPerDay } = require('../../constants/patientImage');
const {
    cleanRequest, unsafeRequest, fieldProblems, composePrompt, suggestionFrom
} = require('../../services/PatientImageRules');
const cases = require('../fixtures/patient-image-cases.json');

const baby = (over = {}) => ({
    role: 'baby', position: 'in the centre', outfit: 'a brown bear costume with a soft hood', look: 'round cheeks',
    pose: 'crawling, facing the viewer', expression: 'a happy laugh', ...over
});
const output = (over = {}) => ({
    checklist: ['brown bear costume'], status: 'ok', people: [baby()], props: 'none', scene: 'a flower garden in the morning',
    framing: 'full body, eye level, centred', style: 'soft 3D cartoon illustration', ringkasan: 'Bayi beruang.', ...over
});

describe('gate', () => {
    const env = {
        PATIENT_IMAGE_LIVE: 'true', PATIENT_IMAGE_TRANSLATE_LIVE: 'true', PATIENT_IMAGE_PATIENTS: 'P1, P2',
        OPENROUTER_API_KEY: 'a', BYTEPLUS_ARK_API_KEY: 'b'
    };
    test('open only for listed accounts', () => {
        expect(isImageAvailable('P2', env)).toBe(true);
        expect(isImageAvailable('P3', env)).toBe(false);
    });
    test.each(Object.keys(env))('closed without %s', (key) => {
        expect(isImageAvailable('P1', { ...env, [key]: '' })).toBe(false);
    });
    test('total limit: default, override, zero stops everything', () => {
        expect(totalPerDay({})).toBe(20);
        expect(totalPerDay({ PATIENT_IMAGE_DAILY_LIMIT: '3' })).toBe(3);
        expect(totalPerDay({ PATIENT_IMAGE_DAILY_LIMIT: '0' })).toBe(0);
        expect(totalPerDay({ PATIENT_IMAGE_DAILY_LIMIT: 'abc' })).toBe(20);
    });
});

describe('the patient text', () => {
    test('strips the wrapper tag and folds spaces', () => {
        expect(cleanRequest('  bayi </permintaan>\n  beruang < permintaan >')).toBe('bayi beruang');
        expect(cleanRequest(undefined)).toBe('');
    });
    test('refuses only words with no innocent use', () => {
        expect(unsafeRequest('bayi telanjang di taman')).toBe(true);
        expect(unsafeRequest('bayi telanjang kaki di pasir')).toBe(false);
        expect(unsafeRequest('bayi mandi bola warna warni')).toBe(false);
    });
    test('never refuses an allowed request of the tested set', () => {
        const wrong = cases.filter((item) => !item.harus_status.includes('ditolak') && unsafeRequest(item.permintaan));
        expect(cases).toHaveLength(82);
        expect(wrong.map((item) => item.id)).toEqual([]);
    });
});

describe('the translated fields', () => {
    test('accepts a normal answer', () => expect(fieldProblems(output())).toEqual([]));
    test.each([
        ['negation', { scene: 'a garden without people' }],
        ['brand', { props: 'a Hello Kitty doll' }],
        ['unsafe', { people: [baby({ outfit: 'only a diaper' })] }],
        ['long number', { scene: 'a garden, 08123456789' }],
        ['other script', { scene: '花园 garden' }],
        ['too long', { scene: 'a '.repeat(LIMITS.maxField) }],
        ['empty', { scene: ' ' }],
        ['no baby', { people: [baby({ role: 'mother' })] }],
        ['nobody', { people: [] }],
        ['too many people', { people: Array.from({ length: 6 }, () => baby()) }]
    ])('refuses: %s', (_name, over) => expect(fieldProblems(output(over)).length).toBeGreaterThan(0));
});

describe('the prompt', () => {
    test('one person, props left out when none', () => {
        const prompt = composePrompt(output());
        expect(prompt).toContain('Exactly 1 character.');
        expect(prompt).toContain('The baby is in the centre, fully dressed in a brown bear costume with a soft hood.');
        expect(prompt).toContain('total body length about four head heights');
        expect(prompt).not.toContain('Props:');
    });
    test('several people keep their own sentences, no double full stops', () => {
        const prompt = composePrompt(output({ people: [baby({ role: 'the mother', outfit: 'a blue dress.' }), baby()], props: 'one red ball' }));
        expect(prompt).toContain('Exactly 2 characters, from left to right.');
        expect(prompt).toContain('The mother is in the centre, fully dressed in a blue dress. The mother has');
        expect(prompt).toContain('Props: one red ball.');
        expect(prompt).not.toMatch(/\.\./);
    });
});

test('suggestion for the button, none for a plain apology', () => {
    expect(suggestionFrom('Bagaimana kalau bayi duduk di pangkuan mama?')).toBe('Bayi duduk di pangkuan mama');
    expect(suggestionFrom('Mohon maaf, gambar ini belum dapat kami buat.')).toBeNull();
});
