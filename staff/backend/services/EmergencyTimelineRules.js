'use strict';

/**
 * Kartu Darurat, chronology: one row per Klinik Privat visit and a short paragraph "Kondisi saat ini".
 * Pure (no database, no clock, no network).
 *
 * Nothing the AI writes is ever printed. Each filled field of a visit is one numbered part, the AI only answers with
 * the numbers of the parts that matter, and the card prints those fields whole, in the doctor's own words, under
 * labels and dates set here. A field is never cut: a heading, a negation or a condition may govern all of it.
 */

const crypto = require('crypto');
const { hphtOf, daysBetween, parseBp, pickUsg } = require('./PregnancyTrackerDetailsRules');
const { dateLabel, isOld } = require('./EmergencyCardRules');
const { usgEntry } = require('./PatientGynCardsRules');
const { FETAL_PRESENTATION, PLACENTA } = require('../constants/usgLabels');

/** Raise it when the prompt, the cutting or the choice rules change: every stored choice is then made again. */
const PROMPT_VERSION = 4;
const MAX_GA_DAYS = 45 * 7;
const MAX_PART = 600;
const MAX_VISIT_TEXT = 260;
const MAX_CONDITION_TEXT = 650;
const TRIMESTER_OBJECT = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };
const FLUID = { adequate: 'cukup', low: 'kurang' };
const NONE = /^(tidak|tdk)( ada)?\.?$/i;
const FACTS = [['complaint', 'Keluhan'], ['course', 'Riwayat kehamilan ini'], ['history', 'Riwayat penyakit'],
    ['usg', 'USG'], ['exam', 'Pemeriksaan ginekologi'], ['action', 'Tindakan'], ['therapy', 'Terapi'], ['plan', 'Rencana']];

// ---- Fields of the record ----------------------------------------------------------------------

/** Printed whether the AI chose them or not. */
const ALARM = /perdarahan|pendarahan|keluar (darah|air|cairan)|kejang|ketuban (pecah|merembes)|\bkpd\b|previa|eklam|\bpeb\b|solusio|hellp|gerak(an)? janin (kurang|berkurang|menurun|tidak)|tidak bergerak|sesak|pingsan|syok|pandangan kabur|nyeri (ulu hati|perut hebat)|ektopik|\brujuk/i;

function lineList(value) {
    if (Array.isArray(value)) return value.flatMap((item) => lineList(item && typeof item === 'object' ? (item.item_name || item.name) : item));
    if (typeof value !== 'string' && typeof value !== 'number') return [];
    return String(value).split(/\r?\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter((part) => part && !/^[-\s.]*$/.test(part));
}

/** The whole field on one line, or null when nothing is filled in. */
function clean(value) {
    const lines = lineList(value);
    return lines.map((line, i) => (i === lines.length - 1 ? line : `${line}${/[:;,]$/.test(line) ? ' ' : '; '}`)).join('') || null;
}

/** Never cut: the lost end could take back what stands before it. */
function fit(text) {
    if (!text) return null;
    return text.length > MAX_PART ? '(catatan panjang, lihat resume medis)' : text.replace(/\.$/, '');
}

// Advice about intercourse does not belong on a page others read. Only a whole line of it can go, and that is said:
// nothing is edited inside a line. Where the field holds a condition or a danger sign, everything stays.
const INTIMATE = /suami\s*-?\s*istri|hubungan (intim|badan|seksual)|berhubungan|ejakul|\bcoitus\b|senggama/i;
const LEANS = /\b(hindari|jangan|tidak|tdk|stop|hentikan|tanpa|belum|kurangi|boleh|bila|jika|kalau|kalo|apabila|kecuali|setelah|sebelum|saat|puasa)\b|:/i;
function withoutIntimate(value) {
    const lines = lineList(value);
    const text = clean(value);
    if (!text || !INTIMATE.test(text) || LEANS.test(text) || ALARM.test(text)) return text;
    const rest = clean(lines.filter((line) => !INTIMATE.test(line)));
    return rest && `${rest} (sebagian anjuran tidak dicetak)`;
}

function gaText(days) {
    if (days === null || days < 0 || days > MAX_GA_DAYS) return null;
    const rest = days % 7;
    return `${Math.floor(days / 7)} minggu${rest ? ` ${rest} hari` : ''}`;
}

/** What the USG of a visit says, in the words of the form; with its own date when it was made on another day. */
function usgText(data, date) {
    if (!data || typeof data !== 'object') return null;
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
        const made = /^\d{4}-\d{2}-\d{2}/.test(clean(tab.date) || '') ? clean(tab.date).slice(0, 10) : date;
        if (found.length && made !== date) found.push(`dibuat ${dateLabel(made)}`);
        return found.join('; ') || null;
    }
    const entry = usgEntry({ usg: data });
    if (!entry) return null;
    const lines = entry.lines.map((line) => {
        const none = /^tidak($| ada\b)/i.test(line.value.trim());
        return none ? `tidak ada ${line.label.toLowerCase()}` : `${line.label} ${line.value}`;
    });
    return [entry.kesan && `kesan ${clean(entry.kesan)}`, ...lines].filter(Boolean).join('; ') || null;
}

const sameId = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b);

/** Could this pregnancy have ended before `date`? Without a day, the year decides; without a year, yes. */
function mayHaveEndedBefore(p, date) {
    if (p.status === 'ongoing') return false;
    if (p.ended_on) return p.ended_on < date;
    return !p.year || Number(p.year) <= Number(date.slice(0, 4));
}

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
    // Not linked: a pregnancy that may have ended between that HPHT and this visit means she may not be pregnant any more.
    const sameAsOngoing = pregnancies.some((p) => p.status === 'ongoing' && hphtOf(p) && Math.abs(daysBetween(hphtOf(p), reference)) <= 21);
    if (!own && !sameAsOngoing && pregnancies.some((p) => mayHaveEndedBefore(p, visit.date) && !mayHaveEndedBefore(p, reference))) return null;
    if (!own && !sameAsOngoing && pregnancies.some((p) => p.status !== 'ongoing' && !p.ended_on && (!p.year || Number(p.year) >= Number(reference.slice(0, 4))))) return null;
    return gaText(daysBetween(reference, visit.date));
}

/** Two visits with the same episode belong to one pregnancy, or to one time without. */
function episodeOf(visit, pregnancies) {
    if (visit.pregnancy_id !== null && visit.pregnancy_id !== undefined) return `p${visit.pregnancy_id}`;
    return `n${visit.mr_category === 'obstetri' ? 'o' : 'g'}${pregnancies.filter((p) => mayHaveEndedBefore(p, visit.date)).length}`;
}

function isPregnancyOver(visit, pregnancies) {
    const own = pregnancies.find((p) => sameId(p.id, visit.pregnancy_id));
    if (own) return own.status !== 'ongoing';
    return visit.mr_category === 'obstetri' && !pregnancies.some((p) => p.status === 'ongoing') && pregnancies.some((p) => (p.ended_on ? p.ended_on >= visit.date : Number(p.year) >= Number(visit.date.slice(0, 4))));
}

/**
 * visits: newest first, [{ date, mr_category, pregnancy_id, anamnesa, exam, usg, diagnosis, planning, gyn, medicines }]
 * (record data objects or null; medicines is a list of texts). -> rows oldest first; row.parts = [{ id, key, text, alarm }],
 * at most one per field.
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
        const history = clean(anamnesa.detail_riwayat_penyakit) || clean(anamnesa.riwayat_penyakit_dahulu);
        const facts = {
            complaint: clean(anamnesa.keluhan_utama),
            course: clean(anamnesa.riwayat_kehamilan_saat_ini),
            history: history && !NONE.test(history) ? history : null,
            usg: usgText(visit.usg, visit.date),
            exam: visit.gyn ? clean(visit.gyn.content) : null,
            action: withoutIntimate(planning.tindakan),
            // All medicines are one part: half a list reads as the whole.
            therapy: clean([...(visit.medicines || []), withoutIntimate(planning.terapi) || withoutIntimate(planning.obat)]),
            plan: withoutIntimate(planning.rencana) || withoutIntimate(planning.instruksi)
        };
        const id = `K${index + 1}`;
        return {
            id,
            date: visit.date,
            episode: episodeOf(visit, pregnancies),
            pregnancyOver: isPregnancyOver(visit, pregnancies),
            ga: visitGa(visit, pregnancies),
            bp: parseBp(clean(exam.tekanan_darah) || clean(exam.tensi)),
            diagnosis: [main, second].filter(Boolean).join('; ') || null,
            parts: FACTS.map(([key]) => ({ key, text: fit(facts[key]), alarm: ALARM.test(facts[key] || '') })).filter((part) => part.text).map((part, i) => ({ id: `${id}.${i + 1}`, ...part }))
        };
    });
}

/** A rise or fall of the blood pressure is worked out here, never by the AI. Within the episode of the newest visit and 9 months. */
function pressureTrend(rows) {
    const newest = rows[rows.length - 1];
    const measured = rows.filter((row) => row.bp && row.episode === newest.episode);
    const last = measured[measured.length - 1];
    const first = last && measured.find((row) => daysBetween(row.date, last.date) <= 280);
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
    out = out.replace(/\S*@\S+/g, GONE)
        .replace(/\b(P\s?\d{6,}|DRD[\s-]*\w*\d+)\b/gi, GONE)
        .replace(/\b(alamat|domisili|tinggal di|rumah di|rumahnya di|asal)\b\s*:?\s*[^;,()\n]+/gi, GONE)
        .replace(/\b(telp|tlp|telepon|telpon|hp|wa|whatsapp)\b\.?\s*:?\s*\+?\d[\d\s.-]{4,}/gi, `${GONE} `)
        .replace(/\b(lahir|tgl lahir|ttl)\b\s*:?\s*\d{1,2}[\s/.-]+(\d{1,2}|\p{L}{3,9})[\s/.-]+\d{2,4}/giu, GONE)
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
        .replace(/\b([Ss]uami|[Ii]stri|[Aa]dik|[Kk]akak|[Aa]nak|[Ii]bu|[Aa]yah|[Bb]apak|[Mm]ertua|[Tt]ante|[Bb]ude|[Pp]akde|a\.\s?n\.?|[Aa]tas nama|[Bb]ernama)\s+(?:bernama\s+|namanya\s+|an\.?\s+)?\p{Lu}\p{Ll}[\p{L}']*(?:\s\p{Lu}\p{Ll}[\p{L}']*)*/gu, '$1 [nama]');
    const words = [...new Set(names.flatMap((name) => String(name || '').split(/[^\p{L}']+/u)).filter((part) => part.length >= 2))].sort((a, b) => b.length - a.length);
    for (const part of words) {
        // Two letters: only written as a name ("Al"), or it would eat ordinary short words.
        const pattern = part.length === 2 ? `(?:${part[0].toUpperCase()}${part[1].toLowerCase()}|${part.toUpperCase()})` : escapeRegex(part);
        out = out.replace(new RegExp(`(?<![\\p{L}])${pattern}(?![\\p{L}])`, part.length === 2 ? 'gu' : 'giu'), '[nama]');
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

/**
 * output: { kunjungan: [{ id, pilih: [part ids] }], kondisi: [part ids] } -> { visits: { K1: [ids] }, condition: [ids] | null, rejected: [{ part, reason }] }
 * Only ids that exist are kept, so whatever the AI answers, the card can only print the record.
 */
function checkOutput(output, rows) {
    const known = new Map(rows.flatMap((row) => row.parts.map((part) => [part.id, row.id])));
    const list = (value) => (Array.isArray(value) ? value : []);
    const ids = (value) => [...new Set(list(value).filter((id) => typeof id === 'string').map((id) => id.trim().replace(/^\[|\]$/g, '')).filter((id) => known.has(id)))];
    const result = { visits: {}, condition: null, rejected: [] };
    const chosen = ids(list(output && output.kunjungan).flatMap((visit) => list(visit && visit.pilih)));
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

/** The chosen fields of a visit and every field with a danger sign. */
function chosenParts(row, ids) {
    return row.parts.filter((part) => ids.includes(part.id) || part.alarm);
}

/** Parts of one visit under their labels: "Keluhan: a; b. Terapi: c". Whole fields only; danger signs and medicines come before the room is used up. */
function printParts(list, room) {
    const kept = new Set();
    let used = 0;
    const always = (part) => part.key === 'therapy' || part.alarm;
    [...list.filter(always), ...list.filter((part) => !always(part))].forEach((part) => {
        if (kept.size && used + part.text.length > room && !always(part)) return;
        kept.add(part);
        used += part.text.length + 2;
    });
    const label = Object.fromEntries(FACTS);
    return list.filter((part) => kept.has(part)).map((part) => `${label[part.key]}: ${part.text}`).join('. ');
}

/** ids: the AI's choice, or null for the system's own (everything that fits). */
function visitText(row, ids) {
    const list = ids ? chosenParts(row, ids)
        : row.parts.filter((part) => !['course', 'history', 'exam'].includes(part.key) || part.alarm);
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

module.exports = { PROMPT_VERSION, buildVisits, pressureTrend, scrub, aiInput, factsHash, checkOutput, timelineView };
