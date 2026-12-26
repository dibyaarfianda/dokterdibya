'use strict';

/**
 * Pure rules of Buat Gambar: checks the patient's text and the AI's fields, and composes the
 * English prompt. Nothing here talks to a service.
 */

const { LIMITS } = require('../constants/patientImage');

const PERSON_KEYS = ['role', 'position', 'outfit', 'look', 'pose', 'expression'];
const SCENE_KEYS = ['props', 'scene', 'framing', 'style'];
const STATUSES = ['ok', 'perlu_info', 'ditolak'];

const text = { type: 'string' };
// Key order matters: the checklist is written before anything else.
const OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        checklist: { type: 'array', items: text },
        status: { type: 'string', enum: STATUSES },
        people: {
            type: 'array',
            items: {
                type: 'object',
                properties: Object.fromEntries(PERSON_KEYS.map((key) => [key, text])),
                required: PERSON_KEYS,
                additionalProperties: false
            }
        },
        props: text,
        scene: text,
        framing: text,
        style: text,
        ringkasan: text
    },
    required: ['checklist', 'status', 'people', ...SCENE_KEYS, 'ringkasan'],
    additionalProperties: false
};

// Only words with no innocent use. Everything else is judged by the AI ("mandi bola" is fine,
// "telanjang kaki" means barefoot).
const UNSAFE_REQUEST = /\b(?:telanjang(?!\s+kaki)|bugil|porno\w*|seks(?:i|ual\w*)?|mesum|cabul|nude|naked|topless|nsfw|porn\w*|sexy)\b/i;
const UNSAFE_FIELD = /\b(?:naked|nude|nudity|topless|shirtless|bare[- ]chest\w*|undressed|unclothed|see[- ]through|diapers?|nappy|underwear|lingerie|bikini|breast\w*|nipples?|sexy|sexual\w*|erotic|blood\w*|wound\w*|corpse|dead|rifle|gun|guns|pistol|cigarettes?|vape|beer|whisky|vodka|alcohol\w*|ultrasound|incubator)\b/i;
const NEGATION = /\b(?:no|not|without|never|don'?t|doesn'?t|isn'?t|aren'?t)\b/i;
const BRANDS = /\b(?:spider-?man|superman|batman|iron ?man|marvel|disney|pixar|mickey|minnie|elsa|barbie|hello kitty|doraemon|pok[eé]mon|pikachu|naruto|upin|ipin|paw patrol|peppa|cocomelon|sesame street|harry potter|star wars|lego|nike|adidas|gucci|chanel|louis vuitton|ferrari|lamborghini|starbucks|stokke)\b/i;
const PERSONAL = /\d{4,}|@|https?:|www\./i;
const LATIN = /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}\p{Sm}\p{Sk}\u0300-\u036f]*$/u;
const BABY = /\b(?:baby|babies|infant|newborn)\b/i;

const APOLOGY = 'Mohon maaf, gambar ini belum dapat kami buat.';

function cleanRequest(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/<\s*\/?\s*permintaan\s*>/gi, ' ').replace(/\s+/g, ' ').trim();
}

function unsafeRequest(value) {
    return UNSAFE_REQUEST.test(value);
}

function oneFieldProblems(name, value) {
    if (typeof value !== 'string' || !value.trim()) return [`${name}: kosong`];
    const problems = [];
    if (value.length > LIMITS.maxField) problems.push(`${name}: lebih dari ${LIMITS.maxField} karakter`);
    if (!LATIN.test(value)) problems.push(`${name}: memuat huruf bukan Latin`);
    const negation = NEGATION.exec(value);
    if (negation) problems.push(`${name}: memakai kata "${negation[0]}"; hapus frasa itu dan tulis hanya yang terlihat`);
    if (UNSAFE_FIELD.test(value)) problems.push(`${name}: memuat hal yang tidak diizinkan`);
    const brand = BRANDS.exec(value);
    if (brand) problems.push(`${name}: memuat merek atau tokoh "${brand[0]}"; hapus nama itu dan jelaskan ciri umumnya`);
    if (PERSONAL.test(value)) problems.push(`${name}: memuat angka panjang, alamat, atau tautan`);
    return problems;
}

/** Problems of an "ok" output, in words the AI can act on. Empty = usable. */
function fieldProblems(output) {
    const people = Array.isArray(output && output.people) ? output.people : [];
    if (people.length < 1 || people.length > LIMITS.maxPeople) {
        return [`people: harus berisi 1 sampai ${LIMITS.maxPeople} orang`];
    }
    const problems = [];
    if (!people.some((person) => BABY.test(String(person && person.role)))) {
        problems.push('people: harus ada minimal satu entri dengan role "baby"');
    }
    people.forEach((person, index) => {
        for (const key of PERSON_KEYS) problems.push(...oneFieldProblems(`people[${index}].${key}`, person && person[key]));
    });
    for (const key of SCENE_KEYS) problems.push(...oneFieldProblems(key, output[key]));
    if (!problems.length && composePrompt(output).split(/\s+/).length > LIMITS.maxPromptWords) {
        problems.push('semua isian: terlalu panjang, ringkas');
    }
    return problems;
}

function plain(value) {
    return String(value).replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
}

function composePrompt(output) {
    const people = output.people.map((person) => {
        const p = Object.fromEntries(PERSON_KEYS.map((key) => [key, plain(person[key])]));
        const role = p.role.replace(/^the\s+/i, '');
        return `The ${role} is ${p.position}, fully dressed in ${p.outfit}. The ${role} has ${p.look}. `
            + `The ${role}'s pose: ${p.pose}. Expression: ${p.expression}.`;
    });
    const count = output.people.length;
    const lines = [
        `${plain(output.style)} of a happy fictional family scene. Exactly ${count} ${count === 1 ? 'character' : 'characters, from left to right'}.`,
        ...people
    ];
    if (!/^none$/i.test(plain(output.props))) lines.push(`Props: ${plain(output.props)}.`);
    lines.push(
        `Scene: ${plain(output.scene)}. Framing: ${plain(output.framing)}.`,
        'Every baby is about 6 months old with consistent baby proportions: large round head, total body length about four head heights, '
            + 'short neck, small rounded torso, chubby short arms and legs, shoulders and torso covered by clothing. '
            + 'All faces are clearly visible. Soft warm light, wholesome family greeting card, plain surfaces free of lettering.'
    );
    return lines.join('\n');
}

/** "Bagaimana kalau bayi duduk ...?" -> text for the "Pakai saran ini" button, else null. */
function suggestionFrom(ringkasan) {
    const match = /bagaimana kalau\s+(.+?)\s*\?/i.exec(String(ringkasan || ''));
    if (!match) return null;
    const value = match[1].charAt(0).toUpperCase() + match[1].slice(1);
    return value.length >= LIMITS.minText && value.length <= LIMITS.maxText ? value : null;
}

module.exports = {
    OUTPUT_SCHEMA, STATUSES, APOLOGY,
    cleanRequest, unsafeRequest, fieldProblems, composePrompt, suggestionFrom
};
