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
const PROMPT_VERSION = 5;
const MAX_GA_DAYS = 45 * 7;
const MAX_PART = 600;
const TOO_LONG = '(catatan panjang, lihat resume medis)';
const MAX_VISIT_TEXT = 260;
const MAX_CONDITION_TEXT = 750;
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
    return text.length > MAX_PART ? TOO_LONG : text.replace(/\.$/, '');
}

// Advice about intercourse does not belong on a page others read. Only a whole line of it can go, and that is said:
// nothing is edited inside a line. A line that holds a condition or a danger sign stays, and so does one that the line
// before or after it hangs on. "HB" is also haemoglobin and "suami istri 1x1" a dose: neither is enough by itself.
const INTIMATE = /\bhub(ungan)?\b\.?\s*(intim|badan|seks|suami)|\bhb\s+(suami|ejakul|rutin|terjadwal)|\b(rutin|dicoba)\s+hb\b|berhubungan|ejakul|\bcoitus\b|senggama/i;
const HAEMOGLOBIN = /\b(cek|periksa|pemeriksaan|hasil|lab|kontrol)\s+hb\b/i;
const LEANS = /\b(hindari|jangan|tidak|tdk|stop|hentikan|tanpa|belum|kurangi|boleh|bila|jika|kalau|kalo|apabila|kecuali|setelah|sebelum|saat|puasa)\b|:$/i;
const HANGS_ON_NEXT = /(\b(hindari|jangan|tidak|tdk|stop|tanpa|bila|jika|kalau|apabila|setelah|sebelum|saat|dan|atau|dengan)|,)$/i;
const HANGS_ON_PREVIOUS = /^[-\s]*(hanya|kecuali|asal|asalkan|selama|sampai|tapi|tetapi|namun|jangan|dan|atau|dengan|setelah|bila tidak|jika tidak|kalau tidak)\b/i;
function withoutIntimate(value) {
    const lines = lineList(value);
    const goes = (line, i) => INTIMATE.test(line) && !HAEMOGLOBIN.test(line) && !LEANS.test(line) && !ALARM.test(line)
        && !(i > 0 && HANGS_ON_NEXT.test(lines[i - 1])) && !(i < lines.length - 1 && HANGS_ON_PREVIOUS.test(lines[i + 1]));
    const rest = lines.filter((line, i) => !goes(line, i));
    if (rest.length === lines.length) return clean(value);
    return rest.length ? `${clean(rest)} (sebagian anjuran tidak dicetak)` : null;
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

/** -> first day (HPHT) of the pregnancy a visit falls in, from the pregnancy it is linked to, else from the anamnesa of an obstetric visit. */
function visitStart(visit, pregnancies) {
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
    return gaText(daysBetween(reference, visit.date)) ? reference : null;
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

// Signs stay: "albumin (+)" is no copy of "albumin (-)". Two fields too long to print are not known to be the same.
const plain = (text) => String(text || '').toLowerCase().replace(/[\s.,;:]+/g, '');
const sameText = (a, b) => a !== TOO_LONG && Boolean(plain(a)) && plain(a) === plain(b);

/**
 * The form copies the course of the pregnancy and the medical history to the next visit. A copy would put an old event
 * at a new date, so the course stays only where it was first written. The history still holds: also at the last visit.
 * row.standing: the first-written part behind a copy with a danger sign, so that the last visit still points to it.
 */
function withoutCopies(rows) {
    const done = [];
    rows.forEach((row, index) => {
        const standing = [];
        const original = (key, text, list) => list.flatMap((other) => other.parts).find((part) => part.key === key && sameText(part.text, text));
        const parts = row.parts.filter((part) => {
            if (part.key === 'history') return index === rows.length - 1 || !original('history', part.text, done);
            if (part.key !== 'course') return true;
            if (original('complaint', part.text, [row])) return false;
            const first = original('course', part.text, done.filter((other) => other.episode === row.episode));
            if (first && part.alarm) standing.push(first.id);
            return !first;
        });
        done.push({ ...row, standing, parts: parts.map((part, i) => ({ ...part, id: `${row.id}.${i + 1}` })) });
    });
    return done;
}

/**
 * visits: newest first, [{ date, mr_category, pregnancy_id, anamnesa, exam, usg, diagnosis, planning, gyn, medicines }]
 * (record data objects or null; medicines is a list of texts). -> rows oldest first; row.parts = [{ id, key, text, alarm }],
 * at most one per field.
 */
function buildVisits({ visits = [], pregnancies = [] } = {}) {
    // Reversed first: the sort is stable, so of two visits on one day the later one stays last.
    return withoutCopies(visits.slice().reverse().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((visit, index) => {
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
        const start = visitStart(visit, pregnancies);
        return {
            id,
            date: visit.date,
            episode: episodeOf(visit, pregnancies),
            pregnancyOver: isPregnancyOver(visit, pregnancies),
            start,
            ga: start && gaText(daysBetween(start, visit.date)),
            bp: parseBp(clean(exam.tekanan_darah) || clean(exam.tensi)),
            diagnosis: [main, second].filter(Boolean).join('; ') || null,
            parts: FACTS.map(([key]) => ({ key, text: fit(facts[key]), alarm: ALARM.test(facts[key] || '') })).filter((part) => part.text)
        };
    }));
}

const RECENT_DAYS = 280;
const pressure = (row) => row.bp.split('/').map(Number);
const onDate = (row) => `${row.bp} pada ${dateLabel(row.date)}`;

/** Measured visits of the last 9 months before the last measurement, that one included. */
function recentPressures(rows) {
    const measured = rows.filter((row) => row.bp);
    const last = measured[measured.length - 1];
    return measured.filter((row) => daysBetween(row.date, last.date) <= RECENT_DAYS);
}

/** A rise is worked out here, never by the AI: within the pregnancy (or time without) of the newest visit, and only to 130/85 or more. */
function pressureTrend(rows) {
    const newest = rows[rows.length - 1];
    const measured = recentPressures(rows).filter((row) => row.episode === newest.episode && !(newest.start && row.date < newest.start));
    const first = measured[0];
    const last = measured[measured.length - 1];
    if (!first || first === last) return null;
    const [s1, d1] = pressure(first);
    const [s2, d2] = pressure(last);
    if (s2 < 130 && d2 < 85) return null;
    return s2 - s1 >= 20 || d2 - d1 >= 15 ? `Tensi naik dari ${onDate(first)} menjadi ${onDate(last)}` : null;
}

/** The highest pressure before the last measurement, from 140/90 on. Two visits when one has the highest systolic and another the highest diastolic. */
function highestBefore(rows) {
    const high = recentPressures(rows).slice(0, -1).filter((row) => pressure(row)[0] >= 140 || pressure(row)[1] >= 90);
    if (!high.length) return null;
    const top = (main, other) => high.reduce((best, row) => {
        const difference = pressure(row)[main] - pressure(best)[main] || pressure(row)[other] - pressure(best)[other];
        return difference >= 0 ? row : best;
    });
    const systolic = top(0, 1);
    const diastolic = top(1, 0);
    return pressure(systolic)[1] === pressure(diastolic)[1] ? `Tensi tertinggi sebelumnya ${onDate(systolic)}`
        : `Tensi tertinggi sebelumnya ${onDate(systolic)} (sistolik) dan ${onDate(diastolic)} (diastolik)`;
}

// ---- What the AI receives ----------------------------------------------------------------------

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GONE = '[dihapus]';
/** "Tidak ada" typed as an address or as a husband's name would take these words out of every sentence. */
const PLACEHOLDER = /^(tidak|tdk|belum|blm)(\s+(ada|tahu|tau|diketahui|diisi|punya|menikah|nikah|bisa|jelas))*[\s.]*$|^[^\p{L}\p{N}]*$/iu;

/**
 * Takes identity out of free text. Too much may go (the card prints the original), too little may not.
 * identity: { names: [full names of the patient and her husband], values: [phone, address, NIK, birth date, e-mail as stored] }
 */
function scrub(text, { names = [], values = [] } = {}) {
    let out = String(text === null || text === undefined ? '' : text);
    values.map((value) => String(value || '').trim()).filter((value) => value.length >= 5 && !PLACEHOLDER.test(value)).sort((a, b) => b.length - a.length)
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
    const words = [...new Set(names.map((name) => String(name || '').trim()).filter((name) => !PLACEHOLDER.test(name)).flatMap((name) => name.split(/[^\p{L}']+/u)).filter((part) => part.length >= 2))].sort((a, b) => b.length - a.length);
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

const OVER = ' (kehamilan yang sudah berakhir)';

/** Which pregnancy an earlier visit belongs to, seen from the last one. The start date comes first: a visit can be linked to the wrong pregnancy. */
function pregnancyLabel(row, last) {
    if (last.start && row.date < last.start) return ` (sebelum kehamilan ${last.pregnancyOver ? 'itu' : 'sekarang'})`;
    return row.pregnancyOver && row.episode !== last.episode ? OVER : '';
}

/** One line per visit, each with its date. The pressure and the diagnosis of the last visit and the highest pressure are always there. */
function conditionText(rows, ids) {
    const last = rows[rows.length - 1];
    const facts = [last.diagnosis && `Diagnosis: ${last.diagnosis}`, printParts(chosenParts(last, ids), 400)].filter(Boolean);
    const opening = `Kunjungan terakhir ${dateLabel(last.date)}${last.pregnancyOver ? OVER : ''}${last.bp ? `, tensi ${last.bp}` : ''}`;
    const sentences = facts.length || last.bp ? [[opening, ...facts].join('. ')] : [];
    // Counted before the pressure lines: they may not push an earlier visit out.
    let used = sentences.join('').length;
    const standing = last.standing || [];
    const chosen = [...ids, ...standing];
    const measured = recentPressures(rows).pop();
    if (measured && !last.bp && daysBetween(measured.date, last.date) <= RECENT_DAYS) sentences.push(`Tensi terakhir ${onDate(measured)}`);
    const trend = pressureTrend(rows);
    const highest = highestBefore(rows);
    if (trend) sentences.push(trend);
    // Not twice: the rise may start at that very visit.
    if (highest && !(trend && trend.includes(` ${highest.replace('Tensi tertinggi sebelumnya ', '')} `))) sentences.push(highest);
    const earlier = [];
    rows.slice(0, -1).reverse().forEach((row) => {
        const text = row.parts.some((part) => chosen.includes(part.id)) ? printParts(chosenParts(row, chosen), 200) : '';
        if (!text || (used + text.length > MAX_CONDITION_TEXT && !row.parts.some((part) => standing.includes(part.id)))) return;
        used += text.length;
        earlier.unshift(`${dateLabel(row.date)}${pregnancyLabel(row, last)}, ${text}`);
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

module.exports = { PROMPT_VERSION, buildVisits, pressureTrend, highestBefore, scrub, aiInput, factsHash, checkOutput, timelineView };
