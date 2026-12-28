'use strict';

/**
 * Kartu Darurat, chronology: one row per Klinik Privat visit and a short paragraph "Kondisi saat ini".
 * Pure (no database, no clock, no network).
 *
 * The system prints date, gestational age, blood pressure and the diagnosis as the doctor wrote it.
 * The AI only writes one sentence per visit and the paragraph, and every AI text is checked here against
 * the record before it may be stored: each number and each word must come from the visit it speaks about,
 * with the same negation. What fails is dropped and the system text is printed instead.
 */

const crypto = require('crypto');
const { hphtOf, daysBetween, parseBp, pickUsg } = require('./PregnancyTrackerDetailsRules');
const { dateLabel, isOld } = require('./EmergencyCardRules');
const { computeObstetricTotals } = require('./PregnancyEpisodeRules');
const { usgEntry } = require('./PatientGynCardsRules');
const { FETAL_PRESENTATION, PLACENTA } = require('../constants/usgLabels');

/** Raise it when the prompt or the checks change: every stored summary is then made again. */
const PROMPT_VERSION = 1;
const MAX_GA_DAYS = 45 * 7;
const MAX_FIELD = 300;
const MAX_SYSTEM_PART = 110;
const MAX_VISIT_TEXT = 180;
const MAX_CONDITION_TEXT = 520;
const TRIMESTER_OBJECT = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };
const FLUID = { adequate: 'cukup', low: 'kurang' };
const DELIVERY = { lahir_hidup: 'lahir hidup', lahir_mati: 'lahir mati', abortus: 'abortus', ektopik: 'kehamilan ektopik' };
const NONE = /^(tidak|tdk)( ada)?\.?$/i;

function clean(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value).split(/\r?\n/).map((part) => part.trim()).filter((part) => part && !/^[-\s.]*$/.test(part)).join('; ');
    return text ? text.slice(0, MAX_FIELD) : null;
}

/** ">160/110" in words: the sign would be lost with the tags, and a limit without it reads as a finding. */
function comparisons(text) {
    return text ? text.replace(/>\s*=?\s*(?=\d)/g, 'lebih dari ').replace(/<\s*=?\s*(?=\d)/g, 'kurang dari ').replace(/\s+/g, ' ') : text;
}

// Advice about intercourse has no use in an emergency room and does not belong on a page others read.
const INTIMATE = /suami\s*-?\s*istri|hubungan (intim|badan|seksual)|berhubungan|ejakul|\bcoitus\b|senggama/i;
function planText(value) {
    const text = clean(value);
    return text ? text.split(/\s*[;,]\s*/).filter((part) => part && !INTIMATE.test(part)).join('; ') || null : null;
}

function gaText(days) {
    if (days === null || days < 0 || days > MAX_GA_DAYS) return null;
    const rest = days % 7;
    return `${Math.floor(days / 7)} minggu${rest ? ` ${rest} hari` : ''}`;
}

/** What the USG of a visit says, in the words of the form. */
function usgText(data, date) {
    if (!data || typeof data !== 'object') return null;
    const tab = data[TRIMESTER_OBJECT[data.current_trimester]];
    if (tab && typeof tab === 'object' && pickUsg(data, date)) {
        const parts = [];
        const count = clean(tab.fetus_count) || clean(tab.embryo_count);
        if (count === 'single') parts.push('janin tunggal');
        if (count === 'multiple') parts.push('janin kembar');
        const presentation = clean(tab.presentation);
        if (presentation) parts.push(`letak ${FETAL_PRESENTATION[presentation] || presentation}`);
        const placenta = clean(tab.placenta);
        if (placenta) parts.push(`plasenta ${PLACENTA[placenta] || placenta}`);
        const previa = clean(tab.placenta_previa);
        if (previa && !NONE.test(previa)) parts.push(`plasenta previa ${previa}`);
        if (FLUID[tab.amniotic_fluid]) parts.push(`air ketuban ${FLUID[tab.amniotic_fluid]}`);
        const weight = clean(tab.efw);
        if (weight) parts.push(`taksiran berat janin ${/[a-z]/i.test(weight) ? weight : `${weight} gram`}`);
        return parts.length ? parts.join(', ') : null;
    }
    const entry = usgEntry({ usg: data });
    if (!entry) return null;
    const lines = entry.lines.map((line) => {
        const none = /^tidak\b/i.test(line.value);
        return none ? `tidak ada ${line.label.toLowerCase()}` : `${line.label} ${line.value}`;
    });
    return clean([entry.kesan && `kesan ${entry.kesan}`, ...lines].filter(Boolean).join(', '));
}

/** -> gestational age at a visit, from the pregnancy it belongs to, else from the anamnesa of an obstetric visit. */
function visitGa(visit, pregnancies) {
    const own = pregnancies.find((p) => visit.pregnancy_id !== null && visit.pregnancy_id !== undefined && Number(p.id) === Number(visit.pregnancy_id));
    let source = own ? { hpht: own.hpht, hpl: own.hpl } : null;
    if (!source && visit.mr_category === 'obstetri' && visit.anamnesa) {
        source = { hpht: clean(visit.anamnesa.hpht), hpl: clean(visit.anamnesa.hpl) };
    }
    const reference = source ? hphtOf(source) : null;
    return reference ? gaText(daysBetween(reference, visit.date)) : null;
}

/**
 * visits: any order, [{ date, mr_category, pregnancy_id, anamnesa, exam, usg, diagnosis, planning, gyn, medicines }]
 * (record data objects or null; medicines is text). -> rows oldest first.
 */
function buildVisits({ visits = [], pregnancies = [] } = {}) {
    return visits.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((visit, index) => {
        const anamnesa = visit.anamnesa || {};
        const planning = visit.planning || {};
        const exam = visit.exam || {};
        const diagnosis = visit.diagnosis || {};
        const main = clean(diagnosis.diagnosis_utama) || clean(diagnosis.diagnosis);
        const second = clean(diagnosis.diagnosis_sekunder);
        const typed = clean(planning.terapi) || clean(planning.obat);
        const history = clean(anamnesa.detail_riwayat_penyakit) || clean(anamnesa.riwayat_penyakit_dahulu);
        const row = {
            id: `K${index + 1}`,
            date: visit.date,
            ga: visitGa(visit, pregnancies),
            bp: parseBp(clean(exam.tekanan_darah) || clean(exam.tensi)),
            diagnosis: [main, second].filter(Boolean).join('; ') || null,
            complaint: clean(anamnesa.keluhan_utama),
            course: clean(anamnesa.riwayat_kehamilan_saat_ini),
            history: history && !NONE.test(history) ? history : null,
            usg: usgText(visit.usg, visit.date),
            exam: visit.gyn ? clean(visit.gyn.content) : null,
            action: clean(planning.tindakan),
            therapy: [visit.medicines ? clean(visit.medicines) : null, typed].filter(Boolean).join(', ') || null,
            plan: planText(planning.rencana) || planText(planning.instruksi)
        };
        FACTS.forEach(([key]) => { row[key] = comparisons(row[key]); });
        return row;
    });
}

/** What holds for the patient and not for one visit. */
function buildContext({ pregnancies = [], ongoing = null, rows = [] } = {}) {
    const lines = [];
    if (ongoing) {
        const totals = computeObstetricTotals(pregnancies, { includeOngoing: true });
        lines.push(`Sedang hamil, G${totals.gravida} P${totals.para} A${totals.abortus}`);
    } else {
        lines.push('Tidak ada kehamilan berjalan yang tercatat');
    }
    pregnancies.filter((p) => p.status !== 'ongoing').slice()
        .sort((a, b) => String(a.ended_on || a.year || '').localeCompare(String(b.ended_on || b.year || '')))
        .forEach((p) => {
            const parts = [dateLabel(p.ended_on) || (p.year ? String(p.year) : null), DELIVERY[p.outcome],
                clean(p.delivery_method), clean(p.delivery_indication) && `indikasi ${clean(p.delivery_indication)}`].filter(Boolean);
            if (parts.length) lines.push(`Riwayat kehamilan: ${parts.join(', ')}`);
        });
    // Kept apart: its two readings may only be used in a sentence that names both dates.
    return { pregnant: Boolean(ongoing), lines, trend: pressureTrend(rows) };
}

/** A rise or fall of the blood pressure is worked out here, never by the AI. Same pregnancy or last 9 months only. */
function pressureTrend(rows) {
    const measured = rows.filter((row) => row.bp);
    const last = measured[measured.length - 1];
    if (!last) return null;
    const recent = measured.filter((row) => daysBetween(row.date, last.date) <= 280);
    const first = recent[0];
    if (first === last) return null;
    const [s1, d1] = first.bp.split('/').map(Number);
    const [s2, d2] = last.bp.split('/').map(Number);
    const word = s2 - s1 >= 20 || d2 - d1 >= 15 ? 'naik' : s1 - s2 >= 20 || d1 - d2 >= 15 ? 'turun' : null;
    return word ? `Tensi ${word} dari ${first.bp} pada ${dateLabel(first.date)} menjadi ${last.bp} pada ${dateLabel(last.date)}` : null;
}

const FACTS = [['complaint', 'Keluhan'], ['course', 'Riwayat kehamilan ini'], ['history', 'Riwayat penyakit'], ['diagnosis', 'Diagnosis'],
    ['usg', 'USG'], ['exam', 'Pemeriksaan ginekologi'], ['action', 'Tindakan'], ['therapy', 'Terapi'], ['plan', 'Rencana']];

/** Names, long numbers and e-mail addresses never leave the clinic. `names`: full names of the patient and her husband. */
function scrub(text, names = []) {
    let out = String(text === null || text === undefined ? '' : text).replace(/[<>]/g, ' ');
    out = out.replace(/\S+@\S+/g, '[dihapus]').replace(/\+?\d[\d\s-]{7,}\d/g, '[dihapus]').replace(/\b(P\d{6,}|DRD\w*\d+)\b/gi, '[dihapus]');
    const parts = [...new Set(names.flatMap((name) => String(name || '').split(/[^\p{L}']+/u)).filter((part) => part.length >= 3))]
        .sort((a, b) => b.length - a.length);
    for (const part of parts) {
        const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, 'giu'), '[nama]');
    }
    return out;
}

/** The only text the AI receives. */
function aiInput(rows, context, names = []) {
    const blocks = rows.map((row) => [
        `[${row.id}] ${dateLabel(row.date)}`,
        row.ga && `Usia kehamilan: ${row.ga}`,
        row.bp && `Tensi: ${row.bp}`,
        ...FACTS.map(([key, label]) => row[key] && `${label}: ${scrub(row[key], names)}`)
    ].filter(Boolean).join('\n'));
    const general = [...context.lines, context.trend].filter(Boolean);
    return [`Umum:\n${general.map((line) => scrub(line, names)).join('\n')}`, ...blocks].join('\n\n');
}

function factsHash(input, model) {
    return crypto.createHash('sha256').update(`${PROMPT_VERSION}|${model}|${input}`).digest('hex');
}

// ---- Checks on what the AI wrote -------------------------------------------------------------

const MONTH = '(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)';
const DATE = new RegExp(`\\b\\d{1,2} ${MONTH} \\d{4}\\b`, 'g');
const NUMBER = /\d+(?:[.,/]\d+)*/g;
// Words that carry no medical statement. A word that judges, advises, guesses, compares or counts is left out
// on purpose (normal, baik, stabil, membaik, perlu, sebaiknya, mungkin, pertama, kedua, karena, dilakukan, ...).
const NEUTRAL = new Set(('ada adalah antara atas atau bagian bahwa berikutnya berupa bersama catatan dalam dan ginekologi penyakit tanggal dari datang dengan diagnosis '
    + 'diagnosisnya didiagnosis mencatat diberi diberikan dicatat didapatkan direncanakan disertai ditemukan hari hasil ibu ini itu juga kali keluhan kontrol kunjungan mendapat '
    + 'mengeluh menjalani minggu bulan tahun obat oleh pada pasien pemeriksaan pengobatan periksa rekam medis rencana rencananya riwayat saat '
    + 'sampai serta setelah tanpa tidak belum tensi tekanan darah terakhir tercatat terapi tersebut terdapat tindakan ultrasonografi usg usia untuk yang mmhg '
    + 'sejak dirawat ditulis menyatakan mengatakan').split(' '));
const NEGATIONS = new Set(['tidak', 'tanpa', 'belum', 'bukan', 'tdk', 'menyangkal', 'disangkal', 'negatif', 'no']);

function stem(word) {
    let out = word.replace(/(nya|lah|kan|an)$/, (suffix, _g, offset) => (offset >= 4 ? '' : suffix));
    const cut = out.replace(/^(meng|meny|mem|men|me|di|ber|ter)/, '');
    if (cut.length >= 4) out = cut;
    return out;
}

/** Words of a text with their polarity: a negation reaches to the end of its clause. */
function claims(text) {
    const found = [];
    const clauses = String(text).toLowerCase().replace(DATE_LOWER, ' ').split(/[.,;:\n]+|\b(?:tetapi|namun|tapi|dan|dengan|disertai|serta)\b/);
    for (const clause of clauses) {
        let negated = false;
        const tokens = clause.match(/\(-\)|[\p{L}']+/gu) || [];
        tokens.forEach((token, i) => {
            if (token === '(-)') { if (found.length) found[found.length - 1].negated = true; return; }
            if (NEGATIONS.has(token)) { negated = true; return; }
            if (token.length < 3) return;
            found.push({ word: token, stem: stem(token), negated: negated || tokens[i + 1] === '(-)' });
        });
    }
    return found;
}
const DATE_LOWER = new RegExp(DATE.source, 'gi');

function numbersOf(text) {
    return (String(text).replace(DATE_LOWER, ' ').match(NUMBER) || []).map((n) => n.replace(/,/g, '.'));
}

function rowText(row, keys = FACTS.map(([key]) => key)) {
    return [keys.length === FACTS.length ? [row.ga && `usia kehamilan ${row.ga}`, row.bp].filter(Boolean).join('\n') : '',
        ...keys.map((key) => row[key])].filter(Boolean).join('\n');
}

/** A limit ("lebih dari 160/110") told without its comparison would read as a measured value. */
function lostComparison(text, source) {
    const limits = new Set([...source.matchAll(/(?:lebih|kurang) dari (\d+(?:[.,/]\d+)*)/gi)].map((m) => m[1]));
    const bare = new Set(source.replace(/(?:lebih|kurang) dari \d+(?:[.,/]\d+)*/gi, ' ').match(NUMBER) || []);
    const told = text.replace(/(?:lebih|kurang) dari \d+(?:[.,/]\d+)*/gi, ' ').match(NUMBER) || [];
    const lost = told.find((n) => limits.has(n) && !bare.has(n));
    return lost ? { reason: 'comparison', detail: lost } : null;
}

/** null when every number and word of `text` is in `source` with the same negation, else the reason. */
function mismatch(text, source) {
    if (/\bK\d+\b/.test(text)) return { reason: 'code' };
    const lost = lostComparison(text, source);
    if (lost) return lost;
    const numbers = new Set(numbersOf(source));
    const dates = new Set(source.match(DATE) || []);
    const badNumber = numbersOf(text).find((n) => !numbers.has(n));
    if (badNumber !== undefined) return { reason: 'number', detail: badNumber };
    const badDate = (text.match(DATE) || []).find((d) => !dates.has(d));
    if (badDate !== undefined) return { reason: 'date', detail: badDate };
    const known = new Map();
    claims(source).forEach((c) => known.set(c.stem, (known.get(c.stem) || new Set()).add(c.negated)));
    for (const claim of claims(text)) {
        if (NEUTRAL.has(claim.word)) continue;
        const polarity = known.get(claim.stem);
        if (!polarity) return { reason: 'word', detail: claim.word };
        if (!polarity.has(claim.negated)) return { reason: 'negation', detail: claim.word };
    }
    return null;
}

/** A thing that stands only in the plan must be told as a plan, never as done. */
function planAsDone(text, row) {
    if (!row.plan || /rencana|kontrol/i.test(text)) return null;
    const outside = new Set(claims(rowText(row, FACTS.map(([key]) => key).filter((key) => key !== 'plan'))).map((c) => c.stem));
    const inPlan = new Set(claims(row.plan).map((c) => c.stem));
    const found = claims(text).find((c) => !NEUTRAL.has(c.word) && inPlan.has(c.stem) && !outside.has(c.stem));
    return found ? { reason: 'plan', detail: found.word } : null;
}

function checkVisitText(value, row) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return { reason: 'empty' };
    if (text.length > MAX_VISIT_TEXT) return { reason: 'length' };
    return mismatch(text, `${rowText(row)}\n${dateLabel(row.date)}`) || planAsDone(text, row);
}

function sentencesOf(text) {
    return text.split(/(?<=[.!?])\s+(?=[\p{Lu}])/u).map((s) => s.trim()).filter(Boolean);
}

/**
 * Each sentence is checked against the visits it names by date; without a date, against the newest visit.
 * What holds for the patient (context) is always allowed.
 */
function checkCondition(value, rows, context) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || !rows.length) return { reason: 'empty' };
    if (text.length > MAX_CONDITION_TEXT) return { reason: 'length' };
    const last = rows[rows.length - 1];
    const general = context.lines.join('\n');
    for (const sentence of sentencesOf(text)) {
        const dates = sentence.match(DATE) || [];
        const named = rows.filter((row) => dates.includes(dateLabel(row.date)));
        const used = named.length ? named : [last];
        const wholeTrend = context.trend && context.trend.match(DATE).every((d) => dates.includes(d));
        const source = [general, wholeTrend ? context.trend : '', ...used.map((row) => `${rowText(row)}\n${dateLabel(row.date)}`)].join('\n');
        const wrong = mismatch(sentence, source);
        if (wrong) return wrong;
        for (const row of used) {
            const asDone = used.length === 1 ? planAsDone(sentence, row) : null;
            if (asDone) return asDone;
        }
        const since = /\bsejak\s+\S+/i.exec(sentence);
        if (since && !source.toLowerCase().includes(since[0].toLowerCase().replace(/[.,;:]$/, ''))) {
            // "since" is a claim about every earlier visit too.
            if (named.length !== 1) return { reason: 'since' };
            const before = new Set(rows.filter((row) => row.date < named[0].date).flatMap((row) => claims(rowText(row)).filter((c) => !c.negated).map((c) => c.stem)));
            const here = new Set(claims(general).map((c) => c.stem));
            const early = claims(sentence).find((c) => !NEUTRAL.has(c.word) && !here.has(c.stem) && before.has(c.stem));
            if (early) return { reason: 'since', detail: early.word };
        }
        if (!context.pregnant && !named.length && /\bhamil\b/i.test(sentence)
            && !/\b(riwayat|tidak ada kehamilan)\b/i.test(sentence)) return { reason: 'pregnancy' };
    }
    return null;
}

/**
 * output: { visits: [{ id, ringkasan }], kondisi }
 * -> { visits: { K1: text }, condition: text | null, rejected: [{ part, reason, detail }] }
 */
function checkOutput(output, rows, context) {
    const result = { visits: {}, condition: null, rejected: [] };
    const written = new Map();
    (output && Array.isArray(output.visits) ? output.visits : []).forEach((item) => {
        if (item && typeof item.id === 'string') written.set(item.id, written.has(item.id) ? null : item.ringkasan);
    });
    for (const row of rows) {
        const wrong = checkVisitText(written.get(row.id), row);
        if (wrong) result.rejected.push({ part: row.id, ...wrong });
        else result.visits[row.id] = written.get(row.id).trim();
    }
    const wrong = checkCondition(output && output.kondisi, rows, context);
    if (wrong) result.rejected.push({ part: 'kondisi', ...wrong });
    else result.condition = output.kondisi.trim();
    return result;
}

// ---- What the card prints ----------------------------------------------------------------------

function short(text) {
    if (!text) return null;
    if (text.length <= MAX_SYSTEM_PART) return text;
    return `${text.slice(0, MAX_SYSTEM_PART).replace(/\s+\S*$/, '')}…`;
}

/** The sentence of a visit without the AI: the record's own words, labelled. */
function systemText(row) {
    return [row.complaint && `Keluhan: ${short(row.complaint)}`, row.usg && `USG: ${short(row.usg)}`, row.action && `Tindakan: ${short(row.action)}`,
        row.therapy && `Terapi: ${short(row.therapy)}`, row.plan && `Rencana: ${short(row.plan)}`].filter(Boolean).join('. ') || null;
}

/** `summary`: the stored, checked summary of exactly these facts, or null. -> card.timeline, or null without a visit. */
function timelineView(rows, summary, today) {
    if (!rows.length) return null;
    const last = rows[rows.length - 1];
    const old = isOld(last.date, today);
    const texts = summary && summary.visits ? summary.visits : {};
    return {
        condition: summary && summary.condition ? { text: summary.condition, until: last.date, old } : null,
        first_date: rows[0].date,
        last_date: last.date,
        ai: Object.keys(texts).length > 0,
        visits: rows.map((row) => ({
            date: row.date,
            ga: row.ga,
            bp: row.bp,
            diagnosis: row.diagnosis,
            text: texts[row.id] || systemText(row)
        }))
    };
}

module.exports = { PROMPT_VERSION, buildVisits, buildContext, pressureTrend, scrub, aiInput, factsHash, checkOutput, timelineView, systemText };
