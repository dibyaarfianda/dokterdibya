'use strict';

/**
 * Kartu Darurat: turns loaded record data into the card a midwife or doctor on duty reads.
 * Pure (no database, no clock): `today` is a 'YYYY-MM-DD' string in WIB.
 *
 * The card never claims more than the record: an empty allergy is "Belum tercatat", never "Tidak ada";
 * operations with nothing found are "Tidak ada yang tercatat di klinik". Words for USG values come
 * from the form labels (constants/usgLabels.js).
 */

const { computeObstetricTotals } = require('./PregnancyEpisodeRules');
const { hphtOf, daysBetween, parseBp, parseWeightKg, pickUsg } = require('./PregnancyTrackerDetailsRules');
const { FETAL_PRESENTATION, PLACENTA } = require('../constants/usgLabels');

const OLD_AFTER_DAYS = 183;
const MAX_GA_DAYS = 45 * 7;
const FULL_TERM_DAYS = 280;
const CYCLE_RECENT_DAYS = 45;
const LONG_TEXT = 300;
const CAESAREAN = 'SC (Caesar)';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const TRIMESTER_OBJECT = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };
const FLUID = { adequate: 'Cukup', low: 'Kurang' };
const NONE = /^(tidak|tdk)( ada)?\.?$/i;
const BLANK = /^-*$/;

function ymd(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value === null || value === undefined ? '' : value));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** '2026-12-12' -> '12 Des 2026'; null for anything that is not a date. */
function dateLabel(value) {
    const d = ymd(value);
    if (!d) return null;
    const [year, month, day] = d.split('-').map(Number);
    return MONTHS[month - 1] ? `${day} ${MONTHS[month - 1]} ${year}` : null;
}

/** Text of a stored value: strings and numbers only, trimmed; '' and dashes are null. */
function clean(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const s = String(value).trim();
    return BLANK.test(s) ? null : s;
}

function oneLine(value) {
    const s = clean(value);
    if (!s) return null;
    const joined = s.split(/\r?\n/).map((part) => part.trim()).filter(Boolean).join(', ');
    return joined.length > LONG_TEXT ? `${joined.slice(0, LONG_TEXT)}…` : joined;
}

function isOld(recordDate, today) {
    const from = ymd(recordDate);
    const to = ymd(today);
    if (!from || !to) return false;
    return daysBetween(from, to) > OLD_AFTER_DAYS;
}

function makeLine(key, label, value, extra = {}) {
    return { key, label, value, empty: false, source: null, old: false, wide: false, ...extra };
}

function allergyLine(raw, date, sourceName = 'Anamnesa') {
    const text = clean(raw);
    const when = dateLabel(date);
    const unknown = makeLine('drug_allergy', 'Alergi obat', 'Belum tercatat', { empty: true, source: 'Tanyakan langsung ke pasien' });
    if (!text) return unknown;
    if (NONE.test(text)) {
        return when ? makeLine('drug_allergy', 'Alergi obat', 'Tidak ada', { source: `Dicatat ${when}` }) : unknown;
    }
    return makeLine('drug_allergy', 'Alergi obat', text, { source: when ? `${sourceName} ${when}` : sourceName });
}

function ageYears(birthDate, today) {
    const born = ymd(birthDate);
    const now = ymd(today);
    if (!born || !now) return null;
    const [by, bm, bd] = born.split('-').map(Number);
    const [ty, tm, td] = now.split('-').map(Number);
    const age = ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
    return age >= 0 && age < 130 ? age : null;
}

function addDays(dateYmd, days) {
    const [y, m, d] = dateYmd.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d + days));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function pregnantHeadline(ongoing, pregnancies, today) {
    const hpl = ymd(ongoing.hpl);
    const hpht = ymd(ongoing.hpht);
    const reference = hphtOf({ hpht, hpl });
    const days = reference ? daysBetween(reference, today) : null;
    const valid = days !== null && days >= 0 && days <= MAX_GA_DAYS;
    const totals = computeObstetricTotals(pregnancies, { includeOngoing: true });
    const pairs = [];
    const due = hpl || (hpht ? addDays(hpht, FULL_TERM_DAYS) : null);
    if (due) pairs.push({ label: 'HPL', value: dateLabel(due) });
    pairs.push({ label: 'Gravida, para, abortus', value: `G${totals.gravida} P${totals.para} A${totals.abortus}` });
    if (!valid) return { state: 'Sedang hamil', big: null, old: false, pairs };
    const weeks = Math.floor(days / 7);
    const rest = days % 7;
    return {
        state: 'Sedang hamil, usia kehamilan hari ini',
        big: rest ? `${weeks} minggu ${rest} hari` : `${weeks} minggu`,
        old: false,
        pairs
    };
}

function notPregnantHeadline(input, today) {
    const pairs = [];
    const lastPeriod = input.anamnesa && input.anamnesa.data ? ymd(input.anamnesa.data.hpht) : null;
    if (lastPeriod) {
        const since = daysBetween(lastPeriod, today);
        if (since >= 0 && since <= CYCLE_RECENT_DAYS) {
            pairs.push({ label: 'Haid terakhir', value: dateLabel(lastPeriod) });
            pairs.push({ label: 'Hari siklus', value: `Hari ke-${since + 1}` });
        }
    }
    const text = input.diagnosis ? oneLine(input.diagnosis.text) : null;
    if (!text) return { state: 'Tidak ada kehamilan berjalan yang tercatat di klinik', big: null, old: false, pairs };
    return { state: 'Tidak ada kehamilan berjalan yang tercatat di klinik, diagnosis terakhir', big: text, old: isOld(input.diagnosis.date, today), pairs };
}

const BLOOD_GROUPS = ['A', 'B', 'AB', 'O'];

/** Rhesus as the card prints it; null for unknown. The forms save positive / negative. */
function rhesusText(value) {
    const text = String(value || '').trim().toLowerCase();
    if (!text || /^(unknown|tidak tahu|-)$/.test(text)) return null;
    if (/^(positive|positif|\+|rh\+)$/.test(text)) return 'positif';
    if (/^(negative|negatif|rh-)$/.test(text)) return 'negatif';
    return String(value).trim();
}

function operationsLine(pregnancies, operations) {
    const parts = [];
    const sources = [];
    const caesareans = (Array.isArray(pregnancies) ? pregnancies : [])
        .filter((p) => p && p.status !== 'ongoing' && p.delivery_method === CAESAREAN)
        .sort((a, b) => String(ymd(a.ended_on) || '').localeCompare(String(ymd(b.ended_on) || '')));
    if (caesareans.length) {
        const years = caesareans.map((p) => (ymd(p.ended_on) || '').slice(0, 4)).filter(Boolean);
        const indication = clean(caesareans[caesareans.length - 1].delivery_indication);
        const bits = [`SC ${caesareans.length} kali`];
        if (years.length) bits.push(years.join(' dan '));
        if (indication) bits.push(indication);
        parts.push(bits.join(', '));
        sources.push('Riwayat kehamilan');
    }
    // `done`: the schedule row is marked completed. A confirmed row whose date has passed was never
    // closed by anyone, so it is printed with a doubt mark instead of being stated as fact.
    const scheduled = (Array.isArray(operations) ? operations : [])
        .map((op) => ({ name: clean(op && op.name), date: ymd(op && op.date), done: Boolean(op && op.done) }))
        .filter((op) => op.name && op.date)
        .sort((a, b) => a.date.localeCompare(b.date));
    if (scheduled.length) {
        scheduled.forEach((op) => parts.push(`${op.name}, ${dateLabel(op.date)}${op.done ? '' : ' (belum ditandai selesai)'}`));
        const newest = dateLabel(scheduled[scheduled.length - 1].date);
        const text = scheduled.every((op) => op.done) ? `jadwal operasi, selesai ${newest}` : `menurut jadwal operasi ${newest}`;
        sources.push(sources.length ? text : text[0].toUpperCase() + text.slice(1));
    }
    if (!parts.length) return makeLine('operations', 'Riwayat operasi', 'Tidak ada yang tercatat di klinik', { empty: true });
    const source = sources.length === 2 ? `${sources[0]}. ${sources[1][0].toUpperCase()}${sources[1].slice(1)}` : sources[0];
    return makeLine('operations', 'Riwayat operasi', parts.join('; '), { source });
}

/** The saved tab of a USG record (the screening tab holds the trimester 2 fields). */
function usgTab(data) {
    if (!data || typeof data !== 'object') return null;
    const name = TRIMESTER_OBJECT[data.current_trimester];
    const tab = name ? data[name] : null;
    return tab && typeof tab === 'object' ? tab : null;
}

function fluidText(tab) {
    if (FLUID[tab.amniotic_fluid]) return FLUID[tab.amniotic_fluid];
    const afi = clean(tab.afi);
    return afi ? `AFI ${afi} cm` : null;
}

function buildCard(input, today) {
    const source = input || {};
    const patient = source.patient || {};
    const pregnancies = Array.isArray(source.pregnancies) ? source.pregnancies : [];
    const pregnant = Boolean(source.ongoing);
    const anamnesa = source.anamnesa && source.anamnesa.data && typeof source.anamnesa.data === 'object' ? source.anamnesa : null;
    // A field left blank at the newest visit may come from an earlier one: `fieldDates` says which.
    const fieldDate = (...keys) => {
        const dates = anamnesa && anamnesa.fieldDates && typeof anamnesa.fieldDates === 'object' ? anamnesa.fieldDates : {};
        const key = keys.find((k) => clean(anamnesa.data[k]) && dates[k]);
        return key ? dates[key] : anamnesa.date;
    };
    const anamnesaSourceOf = (...keys) => {
        const label = anamnesa ? dateLabel(fieldDate(...keys)) : null;
        return label ? `Anamnesa ${label}` : 'Anamnesa';
    };

    // Warnings: what changes the first decision.
    const warnings = [];
    const fromAnamnesa = anamnesa ? clean(anamnesa.data.alergi_obat) : null;
    warnings.push(fromAnamnesa
        ? allergyLine(fromAnamnesa, fieldDate('alergi_obat'))
        : clean(source.identityAllergy)
            ? makeLine('drug_allergy', 'Alergi obat', clean(source.identityAllergy), { source: 'Formulir identitas' })
            : allergyLine(null));
    warnings.push(operationsLine(pregnancies, source.operations));

    const fields = [];
    const tab = pregnant && source.usg ? usgTab(source.usg.data) : null;
    const usgDate = tab ? (ymd(tab.date) || ymd(source.usg.date)) : null;
    const usgSource = usgDate ? `USG ${dateLabel(usgDate)}` : 'USG';
    const usgOld = isOld(usgDate, today);
    if (tab) {
        const count = clean(tab.fetus_count) || clean(tab.embryo_count);
        if (count === 'multiple') {
            warnings.push(makeLine('twins', 'Jumlah janin', 'Kembar', { source: usgSource }));
        }
        const previa = clean(tab.placenta_previa);
        if (previa && !NONE.test(previa)) {
            warnings.push(makeLine('placenta_previa', 'Plasenta previa', previa, { source: usgSource }));
        }
        if (pickUsg(source.usg.data, usgDate)) {
            const usgLine = (key, label, value, extra = {}) => {
                if (value) fields.push(makeLine(key, label, value, { source: usgSource, old: usgOld, ...extra }));
            };
            usgLine('fetus_count', 'Jumlah janin', count === 'single' ? 'Tunggal' : null);
            const presentation = clean(tab.presentation);
            usgLine('presentation', 'Letak janin', presentation ? (FETAL_PRESENTATION[presentation] || presentation) : null);
            const placenta = clean(tab.placenta);
            usgLine('placenta', 'Plasenta', placenta ? (PLACENTA[placenta] || placenta) : null, { wide: true });
            usgLine('amniotic_fluid', 'Air ketuban', fluidText(tab));
        }
    }

    const exam = source.exam && source.exam.data && typeof source.exam.data === 'object' ? source.exam : null;
    const examDate = exam ? dateLabel(exam.date) : null;
    const bp = exam ? parseBp(clean(exam.data.tekanan_darah) || clean(exam.data.tensi)) : null;
    const weight = exam ? parseWeightKg(clean(exam.data.berat_badan)) : null;
    const pressureLine = bp
        ? makeLine('blood_pressure', 'Tensi terakhir', `${bp} mmHg`, { source: examDate, old: isOld(exam.date, today) })
        : null;
    const weightLine = weight !== null
        ? makeLine('weight', 'Berat terakhir', `${String(weight).replace('.', ',')} kg`, { source: examDate, old: isOld(exam.date, today) })
        : null;

    const group = anamnesa ? (clean(anamnesa.data.golongan_darah) || clean(anamnesa.data.blood_type)) : null;
    const rhesus = anamnesa ? rhesusText(clean(anamnesa.data.rhesus) || clean(anamnesa.data.rhesus_factor)) : null;
    // The intake form is filled in by the patient herself: say so, a blood group from memory is not a lab result.
    const intake = source.intake && typeof source.intake === 'object' ? source.intake : null;
    const intakeGroup = intake && BLOOD_GROUPS.includes(String(clean(intake.blood_type) || '').toUpperCase())
        ? String(clean(intake.blood_type)).toUpperCase() : null;
    const intakeRhesus = intakeGroup ? rhesusText(clean(intake.rhesus)) : null;
    const intakeDate = intake ? dateLabel(intake.date) : null;
    const groupLine = group
        ? makeLine('blood_group', 'Golongan darah', rhesus ? `${group}, rhesus ${rhesus}` : group,
            { source: anamnesaSourceOf('golongan_darah', 'blood_type') })
        : intakeGroup
            ? makeLine('blood_group', 'Golongan darah', intakeRhesus ? `${intakeGroup}, rhesus ${intakeRhesus}` : intakeGroup,
                { source: intakeDate ? `Menurut pasien, formulir identitas ${intakeDate}` : 'Menurut pasien, formulir identitas' })
            : makeLine('blood_group', 'Golongan darah', 'Belum tercatat', { empty: true });

    const medicines = source.therapy ? oneLine(source.therapy.text) : null;
    const therapyDate = source.therapy ? dateLabel(source.therapy.date) : null;
    const medicinesLine = medicines
        ? makeLine('medicines', 'Obat dari kunjungan terakhir', medicines, {
            source: therapyDate ? `Terapi ${therapyDate}` : 'Terapi', old: isOld(source.therapy.date, today), wide: true
        })
        : null;

    const history = anamnesa ? (oneLine(anamnesa.data.detail_riwayat_penyakit) || oneLine(anamnesa.data.riwayat_penyakit_dahulu)) : null;
    const historyLine = history && !NONE.test(history)
        ? makeLine('history', 'Riwayat penyakit', history, { source: anamnesaSourceOf('detail_riwayat_penyakit', 'riwayat_penyakit_dahulu'), wide: true })
        : null;

    const rest = pregnant
        ? [pressureLine, groupLine, weightLine, medicinesLine, historyLine]
        : [medicinesLine, groupLine, pressureLine, weightLine, historyLine];
    rest.filter(Boolean).forEach((entry) => fields.push(entry));

    const visitDate = source.visit ? ymd(source.visit.date) : null;
    return {
        patient: {
            id: patient.id === undefined || patient.id === null ? null : String(patient.id),
            name: clean(patient.full_name) || '',
            birth_date: ymd(patient.birth_date),
            age_years: ageYears(patient.birth_date, today)
        },
        headline: pregnant ? pregnantHeadline(source.ongoing, pregnancies, today) : notPregnantHeadline({ ...source, anamnesa }, today),
        warnings,
        fields,
        footer: visitDate ? { visit_date: visitDate, doctor: clean(source.visit.doctor_name) } : null
    };
}

module.exports = { buildCard, allergyLine, isOld, dateLabel, OLD_AFTER_DAYS };
