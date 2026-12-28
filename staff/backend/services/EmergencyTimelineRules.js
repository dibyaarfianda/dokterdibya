'use strict';

/**
 * Kartu Darurat, chronology: one row per Klinik Privat visit and a short paragraph "Kondisi saat ini".
 * Pure (no database, no clock, no network).
 *
 * Nothing the AI writes is ever printed. The record is cut into parts (a line or a sentence, whole, so a negation
 * or a condition stays with its words), the AI only answers with the numbers of the parts that matter, and
 * the card prints those parts in the doctor's own words under labels and dates set here.
 */

const crypto = require('crypto');
const { hphtOf, daysBetween, parseBp, pickUsg } = require('./PregnancyTrackerDetailsRules');
const { dateLabel, isOld } = require('./EmergencyCardRules');
const { usgEntry } = require('./PatientGynCardsRules');
const { FETAL_PRESENTATION, PLACENTA } = require('../constants/usgLabels');

/** Raise it when the prompt, the cutting or the choice rules change: every stored choice is then made again. */
const PROMPT_VERSION = 2;
const MAX_GA_DAYS = 45 * 7;
const MAX_PART = 300;
const MAX_VISIT_TEXT = 260;
const MAX_CONDITION_TEXT = 650;
const TRIMESTER_OBJECT = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };
const FLUID = { adequate: 'cukup', low: 'kurang' };
const NONE = /^(tidak|tdk)( ada)?\.?$/i;
const FACTS = [['complaint', 'Keluhan'], ['course', 'Riwayat kehamilan ini'], ['history', 'Riwayat penyakit'],
    ['usg', 'USG'], ['exam', 'Pemeriksaan ginekologi'], ['action', 'Tindakan'], ['therapy', 'Terapi'], ['plan', 'Rencana']];

// ---- Cutting the record into parts -------------------------------------------------------------

/** Words that change the meaning of what stands before or after them. */
const QUALIFIER = /\b(tidak|tdk|tak|tanpa|belum|blm|bukan|disangkal|menyangkal|negatif|neg|non|stop|hentikan|dihentikan|hindari|jangan|bila|jika|kalau|kalo|apabila|kecuali|suspek|susp|curiga|dd|riwayat|dulu|alergi)\b|\(-\)/i;
/** A line that belongs to its neighbour: a heading, an open list, a condition, or a qualifier standing alone. */
const OPEN_END = /(:|,|\b(dan|atau|dengan|bila|jika|kalau|apabila|tidak|tdk|tanpa|belum|hindari|jangan|stop|suspek|riwayat))$/i;
const OPEN_START = /^(dan|atau|bila|jika|kalau|kalo|apabila|kecuali|,)(?![\p{L}])/iu;
const ALONE = /^\W*(tidak ada|tidak|tdk ada|tdk|tidak tampak|disangkal|menyangkal|negatif|belum ada|belum|non reaktif|stop|\(-\))\W*$/i;

function lineList(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return [];
    return String(value).split(/\r?\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter((part) => part && !/^[-\s.]*$/.test(part));
}

function clean(value) {
    return lineList(value).join('; ') || null;
}

/** A very long part is cut between two items (a dose keeps its unit) and marked. When the lost end could turn its meaning, it is not printed at all. */
function fit(part) {
    if (part.length <= MAX_PART) return part;
    const room = part.slice(0, MAX_PART);
    const head = room.slice(0, Math.max(0, room.lastIndexOf('; '), room.lastIndexOf(', '), room.lastIndexOf('. ')));
    return head.length < 60 || QUALIFIER.test(part.slice(head.length)) ? '(catatan panjang, lihat resume medis)' : `${head}… (terpotong)`;
}

/** -> whole lines or sentences. Never cut at a comma: a negation or a condition may reach over it. */
function parts(value) {
    const lines = lineList(value);
    if (!lines.length) return [];
    // One line that leans on another one: the whole text stays together.
    if (lines.length > 1 && lines.some((line) => OPEN_END.test(line) || OPEN_START.test(line) || ALONE.test(line))) return [fit(lines.join('; '))];
    return lines.flatMap((line) => {
        const sentences = line.split(/(?<=[\p{L}\d/)%]{4})\.\s+(?=\p{Lu})/u);
        return sentences.some((x) => ALONE.test(x) || OPEN_START.test(x)) ? [line] : sentences;
    }).map((part) => fit(part.replace(/\.$/, '')));
}

function whole(value) {
    const text = clean(value);
    return text ? [fit(text)] : [];
}

// Advice about intercourse has no use in an emergency room and does not belong on a page others read.
// A complaint ("perdarahan setelah berhubungan") is a symptom and stays.
const INTIMATE = /suami\s*-?\s*istri|hubungan (intim|badan|seksual)|berhubungan|ejakul|\bcoitus\b|senggama/i;
const RESTRICTION = /\b(hindari|jangan|tidak|tdk|stop|hentikan|tanpa|belum|kurangi|boleh)\b/i;
function withoutIntimate(list) {
    return list.map((part) => {
        if (!INTIMATE.test(part)) return part;
        const kept = [];
        for (const piece of part.split(/\s*[;,]\s*/)) {
            if (!INTIMATE.test(piece)) kept.push(piece);
            // "Hindari berhubungan, angkat berat": what follows leans on the word that goes away.
            else if (RESTRICTION.test(piece)) break;
        }
        return kept.join(', ');
    }).filter(Boolean);
}

function gaText(days) {
    if (days === null || days < 0 || days > MAX_GA_DAYS) return null;
    const rest = days % 7;
    return `${Math.floor(days / 7)} minggu${rest ? ` ${rest} hari` : ''}`;
}

/** What the USG of a visit says, in the words of the form. -> list */
function usgParts(data, date) {
    if (!data || typeof data !== 'object') return [];
    const tab = data[TRIMESTER_OBJECT[data.current_trimester]];
    const filled = (key) => Boolean(clean(tab[key]));
    if (tab && typeof tab === 'object' && (pickUsg(data, date) || ['presentation', 'placenta', 'placenta_previa', 'efw'].some(filled))) {
        const found = [];
        const count = clean(tab.fetus_count) || clean(tab.embryo_count);
        if (count === 'single') found.push('janin tunggal');
        if (count === 'multiple') found.push('janin kembar');
        const presentation = clean(tab.presentation);
        if (presentation) found.push(`letak ${FETAL_PRESENTATION[presentation] || presentation}`);
        const placenta = clean(tab.placenta);
        if (placenta) found.push(`plasenta ${PLACENTA[placenta] || placenta}`);
        const previa = clean(tab.placenta_previa);
        // Staff also type the place of the placenta here ("Corpus"): that is not a previa.
        if (previa && !NONE.test(previa)) found.push(/^(ada|ya|\+|\(\+\))$/i.test(previa) ? 'plasenta previa' : `kolom plasenta previa: ${previa}`);
        if (FLUID[tab.amniotic_fluid]) found.push(`air ketuban ${FLUID[tab.amniotic_fluid]}`);
        const weight = clean(tab.efw);
        if (weight) found.push(`taksiran berat janin ${/[a-z]/i.test(weight) ? weight : `${weight} gram`}`);
        return found.map(fit);
    }
    const entry = usgEntry({ usg: data });
    if (!entry) return [];
    const lines = entry.lines.map((line) => {
        const none = /^tidak\b/i.test(line.value);
        return none ? `tidak ada ${line.label.toLowerCase()}` : `${line.label} ${line.value}`;
    });
    return [entry.kesan && `kesan ${clean(entry.kesan)}`, ...lines].filter(Boolean).map(fit);
}

const sameId = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b);

/** -> gestational age at a visit, from the pregnancy it belongs to, else from the anamnesa of an obstetric visit. */
function visitGa(visit, pregnancies) {
    const own = pregnancies.find((p) => sameId(p.id, visit.pregnancy_id));
    if (own && own.status !== 'ongoing' && !(own.ended_on && visit.date <= own.ended_on)) return null;
    let source = own ? { hpht: own.hpht, hpl: own.hpl } : null;
    if (!source && visit.mr_category === 'obstetri' && visit.anamnesa) {
        source = { hpht: clean(visit.anamnesa.hpht), hpl: clean(visit.anamnesa.hpl) };
    }
    const reference = source ? hphtOf(source) : null;
    if (!reference) return null;
    // Not linked, but a pregnancy ended between that HPHT and this visit: she was no longer pregnant.
    if (!own && pregnancies.some((p) => p.ended_on && p.ended_on >= reference && p.ended_on < visit.date)) return null;
    return gaText(daysBetween(reference, visit.date));
}

function typedList(value) {
    if (!Array.isArray(value)) return parts(value);
    return value.map((item) => clean(item && typeof item === 'object' ? (item.item_name || item.name) : item)).filter(Boolean).map(fit);
}

function firstFilled(...lists) {
    return lists.find((list) => list.length) || [];
}

/**
 * visits: newest first, [{ date, mr_category, pregnancy_id, anamnesa, exam, usg, diagnosis, planning, gyn, medicines }]
 * (record data objects or null; medicines is a list of texts). -> rows oldest first; row.parts = [{ id, key, text }].
 */
function buildVisits({ visits = [], pregnancies = [] } = {}) {
    // Reversed first: the sort is stable, so of two visits on one day the later one stays last.
    return visits.slice().reverse().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((visit, index) => {
        const anamnesa = visit.anamnesa || {};
        const planning = visit.planning || {};
        const exam = visit.exam || {};
        const diagnosis = visit.diagnosis || {};
        const main = clean(diagnosis.diagnosis_utama) || clean(diagnosis.diagnosis);
        const second = clean(diagnosis.diagnosis_sekunder);
        const facts = {
            complaint: parts(anamnesa.keluhan_utama),
            course: whole(anamnesa.riwayat_kehamilan_saat_ini),
            history: firstFilled(whole(anamnesa.detail_riwayat_penyakit), whole(anamnesa.riwayat_penyakit_dahulu)).filter((text) => !NONE.test(text)),
            usg: usgParts(visit.usg, visit.date),
            exam: visit.gyn ? whole(visit.gyn.content) : [],
            action: withoutIntimate(parts(planning.tindakan)),
            therapy: [...(visit.medicines || []).map(clean).filter(Boolean).map(fit),
                ...withoutIntimate(firstFilled(typedList(planning.terapi), typedList(planning.obat)))],
            plan: firstFilled(withoutIntimate(parts(planning.rencana)), withoutIntimate(parts(planning.instruksi)))
        };
        const id = `K${index + 1}`;
        return {
            id,
            date: visit.date,
            pregnancyId: visit.pregnancy_id === undefined ? null : visit.pregnancy_id,
            pregnancyOver: pregnancies.some((p) => sameId(p.id, visit.pregnancy_id) && p.status !== 'ongoing'),
            ga: visitGa(visit, pregnancies),
            bp: parseBp(clean(exam.tekanan_darah) || clean(exam.tensi)),
            diagnosis: [main, second].filter(Boolean).join('; ') || null,
            parts: FACTS.flatMap(([key]) => facts[key].map((text) => ({ key, text }))).map((part, i) => ({ id: `${id}.${i + 1}`, ...part }))
        };
    });
}

/** A rise or fall of the blood pressure is worked out here, never by the AI. Within one pregnancy (or none) and 9 months. */
function pressureTrend(rows) {
    const last = rows.filter((row) => row.bp).pop();
    if (!last) return null;
    const first = rows.find((row) => row.bp && daysBetween(row.date, last.date) <= 280
        && (sameId(row.pregnancyId, last.pregnancyId) || (!row.pregnancyId && !last.pregnancyId)));
    if (!first || first === last) return null;
    const [s1, d1] = first.bp.split('/').map(Number);
    const [s2, d2] = last.bp.split('/').map(Number);
    const word = s2 - s1 >= 20 || d2 - d1 >= 15 ? 'naik' : s1 - s2 >= 20 || d1 - d2 >= 15 ? 'turun' : null;
    return word ? `Tensi ${word} dari ${first.bp} pada ${dateLabel(first.date)} menjadi ${last.bp} pada ${dateLabel(last.date)}` : null;
}

// ---- What the AI receives ----------------------------------------------------------------------

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GONE = '[dihapus]';

/**
 * Takes identity out of free text. Too much may go (the card prints the original), too little may not.
 * identity: { names: [full names of the patient and her husband], values: [phone, address, NIK, birth date, e-mail as stored] }
 */
function scrub(text, { names = [], values = [] } = {}) {
    let out = String(text === null || text === undefined ? '' : text);
    values.map((value) => String(value || '').trim()).filter((value) => value.length >= 5).sort((a, b) => b.length - a.length)
        .forEach((value) => { out = out.replace(new RegExp(escapeRegex(value), 'gi'), GONE); });
    out = out.replace(/\S+@\S+/g, GONE)
        .replace(/\b(P\d{6,}|DRD\w*\d+)\b/gi, GONE)
        .replace(/\b(?:jl|jln|dusun|dsn|perum|perumahan|kelurahan|kecamatan)\b\.?\s*[^;,()\n]+/gi, GONE)
        .replace(/\b(?:[Dd]s|[Dd]esa|[Gg]g|[Gg]ang|[Kk]ec|[Kk]el)\b\.?\s+\p{Lu}[^;,()\n]*/gu, GONE)
        .replace(/\bjalan\s+\p{Lu}[^;,()\n]*/gu, GONE)
        .replace(/\brt\s*\.?\s*\d+(\s*\/?\s*rw\s*\.?\s*\d+)?/gi, GONE)
        // Phone, NIK and full dates in digits: eight digits or more, with any separators.
        .replace(/\(?\+?\d(?:[\s().-]*\d){7,}/g, GONE)
        .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-](?:19\d\d|200\d|201\d)\b/g, GONE)
        .replace(/\b\d{1,2}[\s-]+\p{L}{3,9}[\s-]+(?:19\d\d|200\d|201\d)\b/gu, GONE)
        // A title or a relative with a name behind it.
        .replace(/\b(Ny|ny|NY|Tn|tn|TN|Nn|nn|NN|Sdr|sdr|Sdri|sdri|Bpk|bpk|Pak|pak|Bu|bu|An|By)\b\.?\s+(?:\p{Lu}[\p{L}.']*\s?)+/gu, '$1 [nama] ')
        .replace(/\b(suami|istri|adik|kakak|anak|ibu|ayah|bapak)(\s+)\p{Lu}\p{Ll}[\p{L}']*(?:\s\p{Lu}\p{Ll}[\p{L}']*)*/gu, '$1 [nama]');
    const words = [...new Set(names.flatMap((name) => String(name || '').split(/[^\p{L}']+/u)).filter((part) => part.length >= 2))].sort((a, b) => b.length - a.length);
    for (const part of words) {
        // Two letters: only written as a name ("Al"), or it would eat ordinary short words.
        const pattern = part.length === 2 ? part[0].toUpperCase() + part[1].toLowerCase() : part;
        out = out.replace(new RegExp(`(?<![\\p{L}])${escapeRegex(pattern)}(?![\\p{L}])`, part.length === 2 ? 'gu' : 'giu'), '[nama]');
    }
    return out.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The only text the AI receives. */
function aiInput(rows, identity) {
    const label = Object.fromEntries(FACTS);
    return rows.map((row) => [
        `Kunjungan ${row.id}, ${dateLabel(row.date)}${[row.ga && `, usia kehamilan ${row.ga}`, row.bp && `, tensi ${row.bp}`].filter(Boolean).join('')}`,
        row.diagnosis && `Diagnosis: ${scrub(row.diagnosis, identity)}`,
        ...row.parts.map((part) => `[${part.id}] ${label[part.key]}: ${scrub(part.text, identity)}`)
    ].filter(Boolean).join('\n')).join('\n\n');
}

function factsHash(input, model) {
    return crypto.createHash('sha256').update(`${PROMPT_VERSION}|${model}|${input}`).digest('hex');
}

// ---- What the AI answered ----------------------------------------------------------------------

/** Printed whether the AI chose them or not. */
const ALARM = /perdarahan|pendarahan|kejang|ketuban (pecah|merembes)|previa|eklam|solusio|hellp|gerak(an)? janin (kurang|berkurang|menurun|tidak)|sesak|pingsan|syok|pandangan kabur|nyeri (ulu hati|perut hebat)|ektopik|\brujuk/i;

/**
 * output: { kunjungan: [part ids], kondisi: [part ids] } -> { visits: { K1: [ids] }, condition: [ids] | null, rejected: [{ part, reason }] }
 * Only ids that exist are kept, so whatever the AI answers, the card can only print the record.
 */
function checkOutput(output, rows) {
    const known = new Map(rows.flatMap((row) => row.parts.map((part) => [part.id, row.id])));
    const ids = (value) => [...new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === 'string' && known.has(id)))];
    const result = { visits: {}, condition: null, rejected: [] };
    const chosen = ids(output && output.kunjungan);
    rows.filter((row) => row.parts.length).forEach((row) => {
        const own = chosen.filter((id) => known.get(id) === row.id);
        if (own.length) result.visits[row.id] = own;
        else result.rejected.push({ part: row.id, reason: 'empty' });
    });
    const condition = ids(output && output.kondisi);
    if (condition.length) result.condition = condition;
    else if (known.size) result.rejected.push({ part: 'kondisi', reason: 'empty' });
    return result;
}

// ---- What the card prints ----------------------------------------------------------------------

/** The chosen parts of a visit, its danger signs, and all its medicines once one is chosen: half a list reads as the whole. */
function chosenParts(row, ids) {
    const therapy = row.parts.some((part) => part.key === 'therapy' && ids.includes(part.id));
    return row.parts.filter((part) => ids.includes(part.id) || ALARM.test(part.text) || (therapy && part.key === 'therapy'));
}

/** Parts of one visit under their labels: "Keluhan: a; b. Terapi: c". Whole parts only; danger signs and medicines come before the room is used up. */
function printParts(list, room) {
    const kept = new Set();
    let used = 0;
    const always = (part) => part.key === 'therapy' || ALARM.test(part.text);
    [...list.filter(always), ...list.filter((part) => !always(part))].forEach((part) => {
        if (kept.size && used + part.text.length > room && !always(part)) return;
        kept.add(part);
        used += part.text.length + 2;
    });
    return FACTS.map(([key, label]) => {
        const texts = list.filter((part) => part.key === key && kept.has(part)).map((part) => part.text);
        return texts.length ? `${label}: ${texts.join('; ')}` : null;
    }).filter(Boolean).join('. ');
}

/** ids: the AI's choice, or null for the system's own (everything that fits). */
function visitText(row, ids) {
    const list = ids ? chosenParts(row, ids)
        : row.parts.filter((part) => !['course', 'history', 'exam'].includes(part.key) || ALARM.test(part.text));
    return printParts(list, MAX_VISIT_TEXT) || null;
}

/** One line per visit, each with its date. The diagnosis of the last visit and the pressure trend are always there. */
function conditionText(rows, ids) {
    const last = rows[rows.length - 1];
    const lastParts = chosenParts(last, ids);
    const opening = `Kunjungan terakhir ${dateLabel(last.date)}${last.pregnancyOver ? ' (kehamilan yang sudah berakhir)' : ''}`;
    const sentences = [[last.diagnosis && `Diagnosis: ${last.diagnosis}`, printParts(lastParts, 400)].filter(Boolean).join('. ')].filter(Boolean).map((text) => `${opening}. ${text}`);
    const trend = pressureTrend(rows);
    if (trend) sentences.push(trend);
    let used = sentences.join('. ').length;
    const earlier = [];
    rows.slice(0, -1).reverse().forEach((row) => {
        const text = row.parts.some((part) => ids.includes(part.id)) ? printParts(chosenParts(row, ids), 200) : '';
        if (!text || used + text.length > MAX_CONDITION_TEXT) return;
        used += text.length;
        earlier.unshift(`${dateLabel(row.date)}${row.pregnancyOver && !last.pregnancyOver ? ' (kehamilan sebelumnya)' : ''}, ${text}`);
    });
    return sentences.length ? [...sentences, ...earlier].map((line) => `${line}.`).join('\n') : null;
}

/** `summary`: the stored choice for exactly these facts, or null. -> card.timeline, or null without a visit. */
function timelineView(rows, summary, today) {
    if (!rows.length) return null;
    const last = rows[rows.length - 1];
    const chosen = summary && summary.visits ? summary.visits : {};
    const condition = summary && summary.condition ? conditionText(rows, summary.condition) : null;
    return {
        condition: condition ? { text: condition, until: last.date, old: isOld(last.date, today) } : null,
        first_date: rows[0].date,
        last_date: last.date,
        ai: Object.keys(chosen).length > 0,
        visits: rows.map((row) => ({
            date: row.date,
            ga: row.ga,
            bp: row.bp,
            diagnosis: row.diagnosis,
            text: visitText(row, chosen[row.id] || null)
        }))
    };
}

module.exports = { PROMPT_VERSION, parts, buildVisits, pressureTrend, scrub, aiInput, factsHash, checkOutput, timelineView };
