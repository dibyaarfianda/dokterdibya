'use strict';

/**
 * Pure rules of the patient pre-visit anamnesa (spec 2026-12-12-patient-pre-anamnesa-design.md,
 * sections 5.2, 6, 7, 8.2, 8.3). No database, no clock: every function takes plain values.
 *
 * Answer vocabulary (the `answers` object is flat, keyed by catalog question key):
 *   choice / yesno      option value ('ya' | 'tidak' for yesno)
 *   multi               array of option values (a way-out value 'tidak_ada' / 'tidak_tahu' stands alone)
 *   number              integer, or 'tidak_tahu'
 *   text                string up to 500 chars, 'lainnya_detail' up to STORY_MAX ('-' = "Tidak ada")
 *   date_or_unknown     'YYYY-MM-DD' or 'lupa'
 *   pregnancy_list      up to 15 rows, see sanitizeRow
 *
 * `known` (built by the service) has the shape
 *   { is_returning, has_pregnancy_rows, ongoing_hpht, values: { <baseline key>: value }, origins: { <key>: text } }
 *
 * Catalog objects are shared by reference: nothing in here mutates them.
 */

const {
    CATEGORIES, BASELINE, COMPLAINTS, STORY_MAX, POSTNATAL_COMPLAINT
} = require('../constants/preAnamnesaCatalog');

const TEXT_MAX = 500;
const HISTORY_MAX = 15;
const BABIES_MAX = 3;
const STORY_MIN_FOR_CERITA = 10;
const GYN = ['gyn_repro', 'gyn_special'];
const PREGNANCY_KEYS = new Set(['gravida', 'para', 'abortus', 'anak_hidup', 'kehamilan_sebelumnya']);
const EXCLUSIVE = new Set(['tidak_ada', 'tidak_tahu']);
const UNKNOWN_ANSWERS = new Set(['tidak_tahu', 'lupa']);

const KB_LABELS = {
    tidak_pernah: 'Tidak Pernah', pil: 'Pil', suntik_1bln: 'Suntik 1 Bulan', suntik_3bln: 'Suntik 3 Bulan',
    implant: 'Implant', iud: 'IUD', kondom: 'Kondom', steril: 'Sterilisasi'
};
const DELIVERY_LABELS = {
    normal: 'Spt B (Spontan)', sesar: 'SC (Caesar)', vakum: 'Vakum', forceps: 'Forceps'
};
const TERM_LABELS = { aterm: 'Cukup bulan', preterm: 'Kurang bulan' };

// Yes/no follow-ups that read badly as "<words> ya": the whole clause is replaced.
const YESNO_PHRASES = {
    nyeri_perut_ikut: ['disertai nyeri perut', 'tanpa nyeri perut'],
    setelah_hubungan: ['terjadi setelah berhubungan', 'tidak terjadi setelah berhubungan'],
    nyeri_saat_haid_saja: ['nyeri hanya saat haid', 'nyeri tidak hanya saat haid'],
    nyeri_benjolan: ['disertai nyeri', 'tanpa nyeri'],
    periksa_promil: ['pernah periksa promil', 'belum pernah periksa promil']
};

const GROUP_LABELS = {
    keluhan: 'Keluhan',
    haid: 'Haid',
    riwayat: 'Riwayat',
    kb_alergi: 'KB dan alergi',
    penyakit: 'Penyakit',
    data_lama: 'Data kunjungan sebelumnya'
};
const GROUP_ORDER = ['keluhan', 'haid', 'riwayat', 'kb_alergi', 'penyakit', 'data_lama'];

// ---------------------------------------------------------------------------------------------
// Catalog lookups
// ---------------------------------------------------------------------------------------------

function assertCategory(category) {
    if (!CATEGORIES.includes(category)) throw new Error(`Kategori tidak dikenal: ${category}`);
}

function baselineFor(category) {
    return BASELINE.filter(q => q.categories.includes(category));
}

/** Map of every question key the category knows (baseline + every complaint question). */
function definitionsFor(category) {
    const defs = new Map();
    COMPLAINTS[category].forEach(c => c.questions.forEach(q => { if (!defs.has(q.key)) defs.set(q.key, q); }));
    baselineFor(category).forEach(q => defs.set(q.key, q));
    return defs;
}

/** Question label for the category (`label_by_category` overrides `label`). */
function labelOf(q, category) {
    return q.label_by_category && q.label_by_category[category] ? q.label_by_category[category] : q.label;
}

function pickComplaints(category, complaints) {
    const wanted = new Set(Array.isArray(complaints) ? complaints : []);
    return COMPLAINTS[category].map(c => c.code).filter(code => wanted.has(code));
}

// ---------------------------------------------------------------------------------------------
// Value normalisation (shared by sanitize and by every reader of stored answers)
// ---------------------------------------------------------------------------------------------

function toInt(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
    if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Math.round(Number(v));
    return null;
}

function isIsoDate(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number);
    if (y < 1900) return false;
    const probe = new Date(Date.UTC(y, m - 1, d));
    return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function sanitizeRow(row) {
    if (!row || typeof row !== 'object') return null;
    if (!['lahir_hidup', 'abortus'].includes(row.outcome)) return null;
    const out = { outcome: row.outcome };
    const year = toInt(row.year);
    if (year !== null && year >= 1950 && year <= 2100) out.year = year;
    if (row.outcome === 'abortus') {
        if (['ya', 'tidak'].includes(row.kuretase)) out.kuretase = row.kuretase;
        return out;
    }
    if (['aterm', 'preterm'].includes(row.term)) out.term = row.term;
    if (DELIVERY_LABELS[row.delivery_method]) out.delivery_method = row.delivery_method;
    const babies = (Array.isArray(row.babies) ? row.babies : []).slice(0, BABIES_MAX).map(b => {
        if (!b || typeof b !== 'object') return null;
        const baby = {};
        const w = toInt(b.weight_g);
        if (w !== null) baby.weight_g = Math.min(6000, Math.max(500, w));
        if (['L', 'P'].includes(b.sex)) baby.sex = b.sex;
        return Object.keys(baby).length ? baby : null;
    }).filter(Boolean);
    if (babies.length) out.babies = babies;
    return out;
}

/** Returns the cleaned value, or undefined when the value is not a valid answer to `q`. */
function normalizeValue(q, v) {
    switch (q.type) {
    case 'choice':
    case 'yesno': {
        const hit = (q.options || []).find(o => o.value === v);
        return hit ? hit.value : undefined;
    }
    case 'multi': {
        if (!Array.isArray(v)) return undefined;
        const allowed = new Set((q.options || []).map(o => o.value));
        let list = [...new Set(v.filter(x => typeof x === 'string' && allowed.has(x)))];
        if (!list.length) return undefined;
        const exclusive = list.find(x => EXCLUSIVE.has(x));
        if (exclusive) list = [exclusive];
        return list;
    }
    case 'number': {
        if (v === 'tidak_tahu') return q.unknown_label ? v : undefined;
        const n = toInt(v);
        if (n === null) return undefined;
        const min = Number.isFinite(q.min) ? q.min : 0;
        const max = Number.isFinite(q.max) ? q.max : 20;
        return Math.min(max, Math.max(min, n));
    }
    case 'text': {
        if (typeof v !== 'string') return undefined;
        const t = v.trim().slice(0, q.key === 'lainnya_detail' ? STORY_MAX : TEXT_MAX);
        return t === '' ? undefined : t;
    }
    case 'date_or_unknown':
        if (v === 'lupa') return v;
        return isIsoDate(v) ? v : undefined;
    case 'pregnancy_list': {
        if (!Array.isArray(v)) return undefined;
        return v.slice(0, HISTORY_MAX).map(sanitizeRow).filter(Boolean);
    }
    default:
        return undefined;
    }
}

/** Valid, known answers only (stale keys and removed option values drop out here). */
function effectiveAnswers(category, answers) {
    const eff = {};
    if (!answers || typeof answers !== 'object') return eff;
    definitionsFor(category).forEach((q, key) => {
        if (!Object.prototype.hasOwnProperty.call(answers, key)) return;
        const v = normalizeValue(q, answers[key]);
        if (v !== undefined) eff[key] = v;
    });
    return eff;
}

function sanitize({ category, input }) {
    assertCategory(category);
    const src = input && typeof input === 'object' ? input : {};
    return {
        complaints: pickComplaints(category, src.complaints),
        answers: effectiveAnswers(category, src.answers),
        story: (typeof src.story === 'string' ? src.story : '').slice(0, STORY_MAX)
    };
}

// ---------------------------------------------------------------------------------------------
// Which questions are shown
// ---------------------------------------------------------------------------------------------

function askIfHolds(q, look, category) {
    let c = q.ask_if;
    if (!c) return true;
    if (c.by_category) {
        c = c.by_category[category];
        if (!c) return true;
    }
    if (c.any) return c.any.some(k => look(k) === c.equals);
    const v = look(c.key);
    if (Object.prototype.hasOwnProperty.call(c, 'equals')) return v === c.equals;
    if (Object.prototype.hasOwnProperty.call(c, 'includes')) return Array.isArray(v) && v.includes(c.includes);
    if (Object.prototype.hasOwnProperty.call(c, 'gt')) return typeof v === 'number' && v > c.gt;
    if (Object.prototype.hasOwnProperty.call(c, 'gte')) return typeof v === 'number' && v >= c.gte;
    return true;
}

/** `opts.ungated`: ignore `known` when choosing questions (used by buildProposal, ruling R9). */
function plan(category, complaintsIn, answersIn, knownIn, opts = {}) {
    assertCategory(category);
    const known = knownIn && typeof knownIn === 'object' ? knownIn : {};
    const knownValues = known.values && typeof known.values === 'object' ? known.values : {};
    const complaints = pickComplaints(category, complaintsIn);
    const eff = effectiveAnswers(category, answersIn);
    const defs = definitionsFor(category);

    const pickedQuestions = [];
    const seen = new Set();
    COMPLAINTS[category].filter(c => complaints.includes(c.code)).forEach(c => {
        c.questions.forEach(q => {
            if (seen.has(q.key)) return;
            seen.add(q.key);
            pickedQuestions.push(q);
        });
    });

    const gyn = GYN.includes(category);
    // R19: obstetri always needs the last period unless an ongoing pregnancy row already dates it.
    const obstetriHpht = category === 'obstetri' && !known.ongoing_hpht;
    // After delivery the last period says nothing about this visit, whatever else she picked.
    const postnatal = complaints.includes(POSTNATAL_COMPLAINT);
    const baselineQuestions = [];
    const shown = new Set();
    const look = key => {
        if (shown.has(key) && eff[key] !== undefined) return eff[key];
        if (opts.ungated) return undefined;
        if (knownValues[key] === undefined || knownValues[key] === null) return undefined;
        const def = defs.get(key);
        return def ? normalizeValue(def, knownValues[key]) : undefined;
    };

    baselineFor(category).forEach(q => {
        if (postnatal && q.key === 'hpht') return;
        if (opts.ungated) {
            // every question valid for the category; only ask_if (read from the patient's own answers) applies
        } else if (q.key === 'hpht') {
            if (!gyn && !obstetriHpht) return;
        } else if (known.is_returning) {
            return;
        } else {
            if (knownValues[q.key] !== undefined && knownValues[q.key] !== null && knownValues[q.key] !== '') return;
            if (PREGNANCY_KEYS.has(q.key) && known.has_pregnancy_rows) return;
        }
        if (!askIfHolds(q, look, category)) return;
        shown.add(q.key);
        baselineQuestions.push(q);
    });

    // A complaint follow-up that repeats a baseline question shown in this form is not asked. The proposal
    // (ungated) keeps every follow-up so a stored answer still reaches the sentence (ruling R9).
    const complaintQuestions = opts.ungated
        ? pickedQuestions
        : pickedQuestions.filter(q => !(q.skip_if_asked && shown.has(q.skip_if_asked)));

    return { complaints, eff, complaintQuestions, baselineQuestions, known, knownValues, postnatal };
}

function toQuestion(q, section, category) {
    const out = { key: q.key, label: labelOf(q, category), type: q.type, section };
    if (q.options) out.options = q.options.map(o => (o.danger ? { value: o.value, label: o.label, danger: true } : { value: o.value, label: o.label }));
    if (q.unknown_label) out.unknown_label = q.unknown_label;
    if (q.empty_label) out.empty_label = q.empty_label;
    if (Number.isFinite(q.min)) out.min = q.min;
    if (Number.isFinite(q.max)) out.max = q.max;
    if (section === 'baseline') out.group = q.group;
    return out;
}

/**
 * `answers` is optional and only needed for dependent baseline questions (ektopik_ke, kb_gagal_jenis,
 * penyakit_lain, keluarga_lain, hasil_skrining, kehamilan_sebelumnya): without it they are not listed.
 */
function buildQuestions({ category, complaints, known, answers }) {
    const p = plan(category, complaints, answers, known);
    return {
        complaint_options: COMPLAINTS[category].map(c => ({ code: c.code, label: c.label })),
        questions: [
            ...p.complaintQuestions.map(q => toQuestion(q, 'complaint', category)),
            ...p.baselineQuestions.map(q => toQuestion(q, 'baseline', category))
        ]
    };
}

function storyLength(story) {
    return (typeof story === 'string' ? story : '').trim().length;
}

function missing({ category, complaints, answers, story, known }) {
    const p = plan(category, complaints, answers, known);
    if (!p.complaints.length) return ['complaints'];
    const out = [...p.complaintQuestions, ...p.baselineQuestions]
        .filter(q => p.eff[q.key] === undefined).map(q => q.key);
    if (p.complaints.includes('cerita') && storyLength(story) < STORY_MIN_FOR_CERITA) out.push('story');
    return out;
}

function progress({ category, complaints, answers, story, known }) {
    const p = plan(category, complaints, answers, known);
    const shown = [...p.complaintQuestions, ...p.baselineQuestions];
    const cerita = p.complaints.includes('cerita');
    const total = 1 + shown.length + (cerita ? 1 : 0);
    const done = (p.complaints.length ? 1 : 0)
        + shown.filter(q => p.eff[q.key] !== undefined).length
        + (cerita && storyLength(story) >= STORY_MIN_FOR_CERITA ? 1 : 0);
    return { done, total };
}

function dangerFlags({ category, complaints, answers }) {
    const p = plan(category, complaints, answers, {});
    return p.complaintQuestions.filter(q => {
        const v = p.eff[q.key];
        if (v === undefined) return false;
        if (q.danger_any) return true;
        const values = Array.isArray(v) ? v : [v];
        return (q.options || []).some(o => o.danger && values.includes(o.value));
    }).map(q => q.key);
}

// ---------------------------------------------------------------------------------------------
// Proposal
// ---------------------------------------------------------------------------------------------

function fmtDate(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
}

function lowerFirst(s) {
    return s.length > 1 && s[0] !== s[0].toLowerCase() && s[1] === s[1].toLowerCase() ? s[0].toLowerCase() + s.slice(1) : s;
}

function optionLabel(q, value) {
    const o = (q.options || []).find(x => x.value === value);
    return o ? o.label : String(value);
}

/** Text of an answer inside a sentence, or null when it says nothing. */
function sentenceValue(q, v) {
    if (v === undefined) return null;
    if (q.type === 'yesno') return { text: v, yes: v === 'ya' };
    if (q.type === 'text') return v === '-' ? null : { text: v };
    if (q.type === 'number') return v === 'tidak_tahu' ? null : { text: String(v) };
    if (q.type === 'multi') {
        const list = v.filter(x => !EXCLUSIVE.has(x));
        return list.length ? { text: list.map(x => lowerFirst(optionLabel(q, x))).join(', ') } : null;
    }
    if (v === 'tidak_tahu') return null;
    return { text: lowerFirst(optionLabel(q, v)) };
}

/**
 * Fill a complaint sentence template. An unanswered placeholder drops its clause (the words up to the
 * previous comma); in the first clause only the words from the placeholder on are cut, so the complaint
 * name survives. `({key})` is dropped together with its brackets.
 */
function renderSentence(template, valueOf) {
    const withParens = template.replace(/\s*\(\{(\w+)\}\)/g, (_m, key) => {
        const v = valueOf(key);
        return v ? ` (${v.text})` : '';
    });
    const out = [];
    withParens.split(', ').forEach((clause, index) => {
        let text = clause;
        let dropped = false;
        const keys = [...clause.matchAll(/\{(\w+)\}/g)].map(m => m[1]);
        for (const key of keys) {
            const v = valueOf(key);
            if (!v) {
                dropped = true;
                if (index === 0) text = text.slice(0, text.indexOf(`{${key}}`)).replace(/\s+(sejak|di|dengan)\s*$/, '').trim();
                break;
            }
            if (YESNO_PHRASES[key]) {
                text = text.replace(new RegExp(`^[^(]*\\{${key}\\}`), YESNO_PHRASES[key][v.yes ? 0 : 1]);
            } else {
                text = text.replace(`{${key}}`, v.text);
            }
        }
        if (dropped && index !== 0) return;
        if (text) out.push(text);
    });
    return out.join(', ');
}

function mergeText(a, b) {
    if (a === '-') return b;
    if (b === '-') return a;
    return `${a}, ${b}`;
}

/** Convert one patient answer to `{ value, display }` for an ERM field, or null when nothing is proposed. */
function convert(q, target, raw) {
    if (UNKNOWN_ANSWERS.has(raw)) return null;
    switch (target.format) {
    case 'date':
        return { value: raw, display: fmtDate(raw) };
    case 'int':
        return { value: String(raw), display: String(raw) };
    case 'suffix_tahun':
        return { value: `${raw} tahun`, display: `${raw} tahun` };
    case 'suffix_hari':
        return { value: `${raw} hari`, display: `${raw} hari` };
    case 'ya_tidak_cap': {
        const yes = raw === 'ya';
        const value = target.key === 'riwayat_ektopik' ? (yes ? 'Pernah' : 'Tidak pernah') : (yes ? 'Ya' : 'Tidak');
        return { value, display: value };
    }
    case 'ya_tidak_lower':
        return { value: raw, display: raw === 'ya' ? 'Ya' : 'Tidak' };
    case 'kb_label':
        return KB_LABELS[raw] ? { value: KB_LABELS[raw], display: KB_LABELS[raw] } : null;
    case 'kb_code':
        return { value: raw, display: KB_LABELS[raw] || optionLabel(q, raw) };
    case 'bool':
        return { value: raw === 'ya', display: raw === 'ya' ? 'Ya' : 'Tidak' };
    case 'join_labels': {
        if (raw.includes('tidak_ada')) return { value: '-', display: 'Tidak ada' };
        if (raw.includes('tidak_tahu')) return null;
        const labels = raw.filter(x => x !== 'lainnya').map(x => optionLabel(q, x));
        return labels.length ? { value: labels.join(', '), display: labels.join(', ') } : null;
    }
    case 'text':
        if (q.type === 'text') return { value: raw, display: raw === '-' ? 'Tidak ada' : raw };
        return { value: raw, display: optionLabel(q, raw) };
    default:
        return null;
    }
}

function addField(list, field) {
    const existing = list.find(f => f.erm_key === field.erm_key);
    if (existing && typeof existing.value === 'string' && typeof field.value === 'string') {
        existing.value = mergeText(existing.value, field.value);
        existing.display = existing.value === '-' ? 'Tidak ada' : existing.value;
        return;
    }
    list.push(field);
}

function historyOf(rows) {
    return rows.map(r => {
        if (r.outcome === 'abortus') {
            const kuret = r.kuretase ? `kuret ${r.kuretase === 'ya' ? 'Ya' : 'Tidak'}` : null;
            return {
                outcome: 'abortus',
                year: r.year || null,
                term: null,
                delivery_method: null,
                kuretase: r.kuretase ? (r.kuretase === 'ya' ? 'Ya' : 'Tidak') : null,
                babies: [],
                display: [r.year, 'Keguguran', kuret].filter(Boolean).join(' · ')
            };
        }
        const babies = (r.babies || []).map(b => ({ alive: true, weight_g: b.weight_g || null, sex: b.sex || null }));
        const babyText = babies.map(b => [b.weight_g ? `${b.weight_g} g` : null, b.sex].filter(Boolean).join(' ')).filter(Boolean).join(', ');
        return {
            outcome: 'lahir_hidup',
            year: r.year || null,
            term: r.term || null,
            delivery_method: r.delivery_method ? DELIVERY_LABELS[r.delivery_method] : null,
            kuretase: null,
            babies,
            display: [r.year, r.term ? TERM_LABELS[r.term] : null, r.delivery_method ? DELIVERY_LABELS[r.delivery_method] : null, babyText]
                .filter(Boolean).join(' · ')
        };
    });
}

function humanize(key) {
    const s = key.replace(/_/g, ' ');
    return s[0].toUpperCase() + s.slice(1);
}

/** Staff-facing danger lines: { key, label, answer } where answer is the patient's own danger answer. */
function dangerDetails(p, keys) {
    return keys.map(key => {
        const q = p.complaintQuestions.find(x => x.key === key);
        const v = p.eff[key];
        let answer = '';
        if (q.danger_any) {
            const s = sentenceValue(q, v);
            answer = s ? s.text : optionLabel(q, Array.isArray(v) ? v[0] : v);
        } else {
            const values = Array.isArray(v) ? v : [v];
            answer = (q.options || []).filter(o => o.danger && values.includes(o.value)).map(o => o.label).join(', ');
        }
        return { key, label: q.label, answer };
    });
}

function buildProposal({ visitCategory, bookingCategory, complaints, answers, known, story }) {
    assertCategory(visitCategory);
    const booking = CATEGORIES.includes(bookingCategory) ? bookingCategory : visitCategory;
    const form = visitCategory === 'obstetri' ? 'obstetri' : 'gyn';
    const p = plan(booking, complaints, answers, known, { ungated: true });
    const { eff } = p;
    const extraText = [];
    const history = [];
    const lists = { keluhan: [], haid: [], riwayat: [], kb_alergi: [], penyakit: [], data_lama: [] };
    let hphtForgotten = false;
    let hphtDate = null;

    // --- baseline answers of this visit -----------------------------------------------------
    p.baselineQuestions.forEach(q => {
        const raw = eff[q.key];
        if (raw === undefined) return;
        if (q.type === 'pregnancy_list') {
            history.push(...historyOf(raw));
            return;
        }
        if (q.key === 'hpht') {
            if (raw === 'lupa') hphtForgotten = true;
            else hphtDate = raw;
        }
        const target = q.erm && q.erm[form];
        if (!target) {
            if (!UNKNOWN_ANSWERS.has(raw) && raw !== 'tidak_ada') {
                const shown = Array.isArray(raw) ? raw.map(x => optionLabel(q, x)).join(', ') : q.type === 'choice' || q.type === 'yesno' ? optionLabel(q, raw) : String(raw);
                extraText.push(`${labelOf(q, booking)}: ${shown}`);
            }
            return;
        }
        const conv = convert(q, target, raw);
        if (!conv) return;
        addField(lists[q.group], {
            erm_key: target.key, value: conv.value, display: conv.display, label: labelOf(q, booking), source: 'patient'
        });
    });

    // --- data from earlier visits ------------------------------------------------------------
    const origins = p.known.origins && typeof p.known.origins === 'object' ? p.known.origins : {};
    const ongoingWins = form === 'obstetri' && p.known.ongoing_hpht && isIsoDate(p.known.ongoing_hpht);
    Object.keys(p.knownValues).forEach(key => {
        if (key === 'hpht' && (ongoingWins || p.postnatal)) return;
        // Pregnancy totals come from the pregnancies table when it has rows, never from an old anamnesa.
        if (PREGNANCY_KEYS.has(key) && p.known.has_pregnancy_rows) return;
        const q = BASELINE.find(b => b.key === key);
        const target = q && q.erm && q.erm[form];
        if (!target || eff[key] !== undefined) return;
        const raw = normalizeValue(q, p.knownValues[key]);
        if (raw === undefined) return;
        const conv = convert(q, target, raw);
        if (!conv) return;
        const field = { erm_key: target.key, value: conv.value, display: conv.display, label: labelOf(q, booking), source: 'previous' };
        if (origins[key]) field.origin = origins[key];
        addField(lists.data_lama, field);
    });
    if (!p.postnatal && p.known.ongoing_hpht && isIsoDate(p.known.ongoing_hpht) && eff.hpht === undefined
        && !lists.data_lama.some(f => f.erm_key === 'hpht')) {
        lists.data_lama.push({
            erm_key: 'hpht', value: p.known.ongoing_hpht, display: fmtDate(p.known.ongoing_hpht),
            label: 'Hari pertama haid terakhir', source: 'previous', origin: 'data kehamilan'
        });
    }

    // --- complaints ---------------------------------------------------------------------------
    const picked = COMPLAINTS[booking].filter(c => p.complaints.includes(c.code) && c.code !== 'cerita');
    const shortParts = [];
    const sentences = { keluhan_utama: [], riwayat_kehamilan_saat_ini: [], catatan: [] };
    const placeable = { riwayat_kehamilan_saat_ini: form === 'obstetri', catatan: form === 'gyn', keluhan_utama: true };
    picked.forEach(c => {
        const questionOf = key => c.questions.find(q => q.key === key);
        const valueOf = key => {
            const q = questionOf(key);
            return q ? sentenceValue(q, eff[key]) : null;
        };
        const sentence = renderSentence(c.sentence, valueOf);
        if (sentence) {
            if (placeable[c.erm_target]) sentences[c.erm_target].push(sentence);
            else extraText.push(sentence);
        }
        if (c.erm_target !== 'keluhan_utama') {
            let label = c.label;
            if (c.code === 'lainnya') {
                const detail = valueOf('lainnya_detail');
                if (detail) label = detail.text;
            }
            const sejakKey = ['sejak', 'sejak_gerak'].find(k => questionOf(k));
            const sejak = sejakKey ? valueOf(sejakKey) : null;
            shortParts.push(sejak ? `${label} sejak ${sejak.text}` : label);
        }
    });
    const shortLine = shortParts.join(', ');
    // "Ceritakan dengan kata-kata sendiri" is the complaint itself (it replaces the booking complaint field).
    const fullStory = (typeof story === 'string' ? story : '').slice(0, STORY_MAX);
    const storyIsComplaint = p.complaints.includes('cerita') && fullStory.trim() !== '';
    const keluhanUtama = [
        [shortLine, ...sentences.keluhan_utama].filter(Boolean).join('. '),
        storyIsComplaint ? fullStory.trim() : ''
    ].filter(Boolean).join('\n');
    const keluhanFields = [
        ['keluhan_utama', 'Keluhan utama', keluhanUtama],
        ['riwayat_kehamilan_saat_ini', 'Riwayat kehamilan saat ini', sentences.riwayat_kehamilan_saat_ini.join('. ')],
        ['catatan', 'Catatan', sentences.catatan.join('. ')]
    ];
    keluhanFields.forEach(([erm_key, label, value]) => {
        if (value) lists.keluhan.push({ erm_key, value, display: value, label, source: 'patient' });
    });

    // --- groups --------------------------------------------------------------------------------
    const groups = [];
    GROUP_ORDER.forEach(code => {
        const fields = lists[code];
        const lupa = code === 'haid' && hphtForgotten;
        if (!fields.length && !lupa) return;
        let summary;
        if (code === 'haid') {
            const parts = [];
            if (hphtForgotten) parts.push('Haid terakhir: pasien lupa');
            else if (hphtDate) parts.push(`Haid terakhir ${fmtDate(hphtDate)}`);
            fields.filter(f => f.erm_key !== 'hpht').forEach(f => parts.push(`${shortKey(f)}: ${f.display}`));
            summary = parts.join(' · ');
        } else if (code === 'keluhan') {
            summary = [...new Set(fields.map(f => f.display))].join(' · ');
        } else {
            summary = fields.map(f => `${shortKey(f)}: ${f.display}`).join(' · ');
        }
        groups.push({ code, label: GROUP_LABELS[code], summary, fields });
    });

    return {
        groups,
        history,
        hpht_forgotten: hphtForgotten,
        extra_text: extraText,
        story: storyIsComplaint ? '' : fullStory, // already in keluhan_utama: not offered twice
        danger: dangerDetails(p, dangerFlags({ category: booking, complaints: p.complaints, answers: eff })),
        ...(p.postnatal ? { pasca_salin: true } : {})
    };
}

/** Short readable name of a proposed field for group summaries (its ERM key, humanised). */
function shortKey(field) {
    return humanize(field.erm_key);
}

module.exports = {
    sanitize,
    buildQuestions,
    missing,
    dangerFlags,
    progress,
    buildProposal
};
