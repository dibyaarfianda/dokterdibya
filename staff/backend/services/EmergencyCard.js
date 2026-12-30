'use strict';

/**
 * Kartu Darurat: loads what the clinic already recorded and builds the card (EmergencyCardRules).
 *
 * Reads only finalized or amended Klinik Privat visits; medical_records is always filtered by
 * patient_id as well as mr_id. Writes nothing. The gate is EMERGENCY_CARD_LIVE, with the optional
 * pilot list EMERGENCY_CARD_PATIENTS (comma-separated patient ids, empty = everyone).
 */

const { buildCard } = require('./EmergencyCardRules');
const { hphtOf } = require('./PregnancyTrackerDetailsRules');
const { schedulePatientLinkSql } = require('./SurgeryScheduleLink');
const { isCaesareanOperation } = require('../constants/caesareanOperation');
const { createEmergencyTimeline } = require('./EmergencyTimeline');
const { pickVisitTime } = require('./sunday-clinic/visitTime');

const RECORD_TYPES = ['anamnesa', 'usg', 'physical_exam', 'diagnosis', 'planning'];
const TIMELINE_RECORD_TYPES = [...RECORD_TYPES, 'pemeriksaan_ginekologi', 'pemeriksaan_obstetri'];
const SYSTEM_AUTHOR = /^sistem\b/i;

function pad(n) {
    return String(n).padStart(2, '0');
}

/** Local (WIB) calendar day of a Date or a 'YYYY-MM-DD…' string; null otherwise. */
function localYmd(value) {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value === null || value === undefined ? '' : value));
    return m ? m[1] : null;
}

function parseJson(value, fallback) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string') return fallback;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (_error) {
        return fallback;
    }
}

/** "Obat: Sulfa" line of the identity form's allergy text. */
function drugAllergyFromIdentity(raw) {
    if (typeof raw !== 'string') return null;
    for (const line of raw.split('\n')) {
        const m = /^\s*obat\s*:\s*(.+?)\s*$/i.exec(line);
        if (m && m[1] !== '-') return m[1].slice(0, 500);
    }
    return null;
}

function hasText(value) {
    return (typeof value === 'string' || typeof value === 'number') && String(value).trim() !== '';
}

/** The anamnesa form may nest its fields under `anamnesa`. */
function flat(data) {
    return { ...data, ...(data.anamnesa && typeof data.anamnesa === 'object' ? data.anamnesa : {}) };
}

/** One prescribed medicine: name and cara pakai. */
function prescriptionText(row) {
    const data = parseJson(row.item_data, {}) || {};
    const sig = hasText(data.caraPakai) ? data.caraPakai : (hasText(data.latinSig) ? data.latinSig : null);
    return sig ? `${String(row.item_name).trim()} (${String(sig).trim()})` : String(row.item_name).trim();
}

const CAESAREAN_METHOD = 'SC (Caesar)';
const CARRIED_ANAMNESA_FIELDS = ['alergi_obat', 'golongan_darah', 'blood_type', 'rhesus', 'rhesus_factor',
    'detail_riwayat_penyakit', 'riwayat_penyakit_dahulu'];

function createEmergencyCard({ db, env = process.env, now = () => new Date(), reviewAccounts, timeline } = {}) {
    const timelines = timeline || createEmergencyTimeline({ db, env, now });

    function pilotList() {
        return String(env.EMERGENCY_CARD_PATIENTS || '').split(',').map((id) => id.trim()).filter(Boolean);
    }

    function availability(patientId) {
        if (env.EMERGENCY_CARD_LIVE !== 'true') return { available: false, reason: 'not_open_yet' };
        const pilot = pilotList();
        if (pilot.length && !pilot.includes(String(patientId))) return { available: false, reason: 'not_in_pilot' };
        return { available: true };
    }

    /** Review (test) accounts read their card but cannot create a link. */
    async function canShare(patientId) {
        const accounts = reviewAccounts || require('./PatientReviewAccountService').getPatientReviewAccountService();
        return !(await accounts.isActiveReviewPatient(patientId));
    }

    /**
     * Operations from the surgery schedule: rows marked completed (dated today or earlier), and confirmed
     * rows whose date has passed (nobody closed them; the card prints those with a doubt mark).
     * A caesarean that the pregnancy history already holds (ended within 14 days of it) is not repeated.
     */
    async function loadOperations(patientId, today, pregnancies) {
        const [rows] = await db.query(
            `SELECT DATE_FORMAT(s.surgery_date, '%Y-%m-%d') AS surgery_date, s.status, s.operation_type_other,
                    ot.code AS op_code, ot.name AS op_name, ot.name_id AS op_name_id
               FROM surgery_schedules s
               LEFT JOIN surgery_operation_types ot ON ot.id = s.operation_type_id
              WHERE ((s.status = 'completed' AND s.surgery_date <= ?) OR (s.status = 'confirmed' AND s.surgery_date < ?))
                AND ${schedulePatientLinkSql('?')}
              ORDER BY s.surgery_date`,
            [today, today, patientId, patientId, patientId]
        );
        const knownCaesareans = (pregnancies || [])
            .filter((p) => p.status !== 'ongoing' && p.delivery_method === CAESAREAN_METHOD && p.ended_on)
            .map((p) => p.ended_on);
        const dayNumber = (ymd) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86400000);
        return (rows || [])
            .map((row) => ({ ...row, surgery_date: localYmd(row.surgery_date) }))
            .filter((row) => {
                if (!isCaesareanOperation([row.op_code, row.op_name, row.op_name_id, row.operation_type_other])) return true;
                return !knownCaesareans.some((ended) => Math.abs(dayNumber(ended) - dayNumber(row.surgery_date)) <= 14);
            })
            .map((row) => ({
                name: row.operation_type_other || row.op_name_id || row.op_name || row.op_code,
                date: row.surgery_date,
                done: row.status === 'completed'
            }));
    }

    /** Medicines of one visit: what was prescribed through billing (Input Terapi), then the typed therapy text. */
    async function loadMedicines(patientId, visitRow, planning) {
        const [rows] = await db.query(
            `SELECT bi.item_name, bi.item_data
               FROM sunday_clinic_billing_items bi
               JOIN sunday_clinic_billings b ON bi.billing_id = b.id
              WHERE b.mr_id = ? AND b.patient_id = ? AND bi.item_type = 'obat'
              ORDER BY bi.id`,
            [visitRow.mr_id, patientId]
        );
        const parts = (rows || []).filter((row) => hasText(row.item_name)).map(prescriptionText);
        let typed = planning ? (planning.data.terapi || planning.data.obat) : null;
        if (Array.isArray(typed)) {
            typed = typed.map((item) => (item && typeof item === 'object' ? (item.item_name || item.name || '') : item))
                .filter(hasText).map((item) => String(item).trim()).join(', ');
        }
        if (hasText(typed)) parts.push(String(typed).trim());
        return parts.length ? parts.join(', ') : null;
    }

    /** Blood group as the patient wrote it on the intake form. Never stops the card. */
    async function loadIntake(patientId) {
        try {
            const [rows] = await db.query(
                `SELECT payload, DATE_FORMAT(created_at, '%Y-%m-%d') AS received_on
                   FROM patient_intake_submissions
                  WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1`,
                [patientId]
            );
            const row = rows && rows[0];
            if (!row) return null;
            const payload = parseJson(row.payload, {}) || {};
            return { blood_type: payload.blood_type || null, rhesus: payload.rhesus || null, date: localYmd(row.received_on) };
        } catch (_) {
            return null;
        }
    }

    /** Medicines prescribed through billing, for every visit at once. -> Map mr_id -> list */
    async function loadPrescriptions(patientId, visits) {
        const [rows] = await db.query(
            `SELECT b.mr_id, bi.item_name, bi.item_data
               FROM sunday_clinic_billing_items bi
               JOIN sunday_clinic_billings b ON bi.billing_id = b.id
              WHERE b.mr_id IN (?) AND b.patient_id = ? AND bi.item_type = 'obat'
              ORDER BY bi.id`,
            [visits.map((v) => v.mr_id), patientId]
        );
        const byVisit = new Map();
        (rows || []).filter((row) => hasText(row.item_name)).forEach((row) => {
            byVisit.set(row.mr_id, [...(byVisit.get(row.mr_id) || []), prescriptionText(row)]);
        });
        return byVisit;
    }

    /** Only read so that it can be taken out of the text the AI gets. -> { names, values } */
    async function loadIdentity(patient) {
        const [[contacts], [forms], [identities]] = await Promise.all([
            db.query('SELECT phone, whatsapp, email FROM patients WHERE id = ?', [patient.id]),
            db.query('SELECT full_name, phone, nik, payload FROM patient_intake_submissions WHERE patient_id = ?', [patient.id]),
            db.query('SELECT nik FROM patient_identities WHERE patient_id = ?', [patient.id])
        ]);
        const names = [patient.full_name];
        const values = [];
        (contacts || []).forEach((row) => values.push(row.phone, row.whatsapp, row.email));
        (identities || []).forEach((row) => values.push(row.nik));
        (forms || []).forEach((row) => {
            const form = parseJson(row.payload, {}) || {};
            names.push(row.full_name, form.full_name, form.husband_name, form.patient_husband_name);
            values.push(row.phone, row.nik, form.phone, form.nik, form.address, form.patient_address, form.emergency_contact);
        });
        const born = localYmd(patient.birth_date);
        if (born) {
            const [y, m, d] = born.split('-');
            values.push(born, `${d}/${m}/${y}`, `${d}-${m}-${y}`, `${d}.${m}.${y}`, `${Number(d)}/${Number(m)}/${y}`, `${Number(d)}-${Number(m)}-${y}`);
        }
        return { names: names.filter(hasText), values: values.filter(hasText) };
    }

    async function loadTimelineFacts(patient, visits, record, pregnancies) {
        const data = (visit, type) => { const found = record(visit, type); return found ? found.data : null; };
        const [prescriptions, identity] = visits.length
            ? await Promise.all([loadPrescriptions(patient.id, visits), loadIdentity(patient)])
            : [new Map(), {}];
        return {
            pregnancies,
            identity,
            visits: visits.map((v) => {
                const anamnesa = data(v, 'anamnesa');
                return {
                    date: v.visit_date,
                    mr_category: v.mr_category,
                    pregnancy_id: v.pregnancy_id,
                    anamnesa: anamnesa ? flat(anamnesa) : null,
                    exam: data(v, 'physical_exam'),
                    usg: data(v, 'usg'),
                    diagnosis: data(v, 'diagnosis'),
                    planning: data(v, 'planning'),
                    gyn: data(v, 'pemeriksaan_ginekologi'),
                    medicines: prescriptions.get(v.mr_id) || []
                };
            })
        };
    }

    /** The chronology is an addition: whatever goes wrong with it, the card itself is still shown. */
    async function safely(task) {
        try {
            return await task();
        } catch (error) {
            require('../utils/logger').error('[EmergencyCard] chronology left out', { message: error.message });
            return null;
        }
    }

    /** -> Card, or null when the patient does not exist. */
    async function getCard(patientId) {
        const loaded = await load(patientId, true);
        return loaded ? loaded.card : null;
    }

    /** Makes the summary of the patient's visits if it is missing or outdated. For the save hook, the nightly run and the script. */
    async function refreshTimeline(patientId) {
        if (!availability(patientId).available || !timelines.isOpenFor(patientId)) return 'off';
        const loaded = await load(patientId, false);
        return loaded && loaded.facts ? timelines.refresh(patientId, loaded.facts) : 'empty';
    }

    /** -> { card, facts } | null. `facts` (and card.timeline) only while the chronology is open for the patient. */
    async function load(patientId, withView) {
        const withTimeline = timelines.isOpenFor(patientId);
        const today = localYmd(now());
        const [patientRows] = await db.query('SELECT id, full_name, birth_date, allergy FROM patients WHERE id = ? LIMIT 1', [patientId]);
        const patient = patientRows && patientRows[0];
        if (!patient) return null;

        const [pregnancyRows] = await db.query(
            `SELECT id, status, outcome, hpht, hpl, year, ended_on, delivery_method, delivery_indication, babies, sequence
               FROM pregnancies WHERE patient_id = ? ORDER BY sequence DESC, id DESC`,
            [patientId]
        );
        const pregnancies = (pregnancyRows || []).map((row) => ({
            ...row,
            hpht: localYmd(row.hpht),
            hpl: localYmd(row.hpl),
            ended_on: localYmd(row.ended_on),
            babies: parseJson(row.babies, [])
        }));
        const ongoing = pregnancies.find((p) => p.status === 'ongoing') || null;

        // With the chronology: what services/sunday-clinic/visitTime.js needs, because created_at is not always the visit day.
        const timing = `, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s') AS opened, DATE_FORMAT(COALESCE(finalized_at, NOW()), '%Y-%m-%d') AS saved_on,
                    (SELECT DATE_FORMAT(a.appointment_date, '%Y-%m-%d') FROM sunday_appointments a WHERE a.id = sunday_clinic_records.appointment_id) AS appointment_date`;
        const [visitRows] = await db.query(
            `SELECT mr_id, pregnancy_id, mr_category, DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date${withTimeline ? timing : ''}
               FROM sunday_clinic_records
              WHERE patient_id = ? AND status IN ('finalized','amended')
                AND COALESCE(visit_location, 'klinik_private') = 'klinik_private'
              ORDER BY created_at DESC, id DESC`,
            [patientId]
        );
        const newestFirst = (a, b) => (a.visit_date < b.visit_date ? 1 : a.visit_date > b.visit_date ? -1 : 0);
        const visits = (visitRows || []).slice().sort(newestFirst);

        const latest = new Map();
        if (visits.length) {
            const [recordRows] = await db.query(
                `SELECT mr_id, record_type, record_data, doctor_name, version, id FROM medical_records
                  WHERE mr_id IN (?) AND patient_id = ? AND record_type IN (?)
                  ORDER BY version DESC, id DESC`,
                [visits.map((v) => v.mr_id), patientId, withTimeline ? TIMELINE_RECORD_TYPES : RECORD_TYPES]
            );
            (recordRows || []).slice()
                .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0))
                .forEach((row) => {
                    const key = `${row.mr_id}|${row.record_type}`;
                    if (!latest.has(key)) latest.set(key, { data: parseJson(row.record_data, {}), doctor_name: row.doctor_name || null });
                });
        }
        if (withTimeline) {
            visits.filter((v) => v.opened).forEach((v) => {
                const times = Object.fromEntries(TIMELINE_RECORD_TYPES.map((type) => [type, ((latest.get(`${v.mr_id}|${type}`) || {}).data || {}).record_datetime]));
                v.visit_date = pickVisitTime({ created: v.opened, appointmentDate: v.appointment_date, location: 'klinik_private', times, savedOn: v.saved_on }).date;
            });
            visits.sort(newestFirst);
        }
        const record = (visitRow, type) => (visitRow ? latest.get(`${visitRow.mr_id}|${type}`) || null : null);
        /** Newest visit (of `list`) whose record of `type` passes `test` -> { data, date } | null. */
        const newest = (list, type, test) => {
            for (const v of list) {
                const found = record(v, type);
                if (found && test(found.data)) return { data: found.data, date: v.visit_date };
            }
            return null;
        };

        const newestVisit = visits[0] || null;
        let doctor = null;
        if (newestVisit) {
            for (const type of ['diagnosis', 'planning', 'physical_exam', 'usg', 'anamnesa']) {
                const found = record(newestVisit, type);
                if (found && found.doctor_name && !SYSTEM_AUTHOR.test(found.doctor_name)) { doctor = found.doctor_name; break; }
            }
        }

        const anamnesaFound = newest(visits, 'anamnesa', (data) => Object.keys(flat(data)).length > 0);
        let anamnesa = anamnesaFound ? { data: flat(anamnesaFound.data), date: anamnesaFound.date, fieldDates: {} } : null;
        // A field left blank (or '-') at the newest visit is taken from the newest earlier visit that has it:
        // an allergy the clinic wrote down once must not disappear because a later form skipped the box.
        if (anamnesa) {
            const written = (value) => hasText(value) && !/^[-\s.]*$/.test(String(value));
            for (const key of CARRIED_ANAMNESA_FIELDS) {
                if (written(anamnesa.data[key])) continue;
                const earlier = newest(visits, 'anamnesa', (data) => written(flat(data)[key]));
                if (earlier) {
                    anamnesa.data = { ...anamnesa.data, [key]: flat(earlier.data)[key] };
                    anamnesa.fieldDates[key] = earlier.date;
                }
            }
        }

        let scope = visits;
        if (ongoing) {
            const reference = hphtOf({ hpht: ongoing.hpht, hpl: ongoing.hpl });
            scope = visits.filter((v) => Number(v.pregnancy_id) === Number(ongoing.id)
                || ((v.pregnancy_id === null || v.pregnancy_id === undefined) && v.mr_category === 'obstetri'
                    && reference && v.visit_date >= reference));
        }
        const usg = ongoing ? newest(scope, 'usg', (data) => Boolean(data.current_trimester)) : null;
        const exam = newest(scope, 'physical_exam', (data) => hasText(data.tekanan_darah) || hasText(data.tensi) || hasText(data.berat_badan));

        const diagnosisFound = newest(visits, 'diagnosis', (data) => hasText(data.diagnosis_utama) || hasText(data.diagnosis));
        const diagnosis = diagnosisFound
            ? { text: hasText(diagnosisFound.data.diagnosis_utama) ? diagnosisFound.data.diagnosis_utama : diagnosisFound.data.diagnosis, date: diagnosisFound.date }
            : null;

        const therapyText = newestVisit ? await loadMedicines(patientId, newestVisit, record(newestVisit, 'planning')) : null;
        const therapy = therapyText ? { text: therapyText, date: newestVisit.visit_date } : null;

        const operations = await loadOperations(patientId, today, pregnancies);
        const intake = await loadIntake(patientId);

        const card = buildCard({
            patient: { id: patient.id, full_name: patient.full_name, birth_date: localYmd(patient.birth_date) },
            ongoing,
            pregnancies,
            visit: newestVisit ? { date: newestVisit.visit_date, doctor_name: doctor } : null,
            anamnesa,
            identityAllergy: drugAllergyFromIdentity(patient.allergy),
            usg,
            exam,
            diagnosis,
            therapy,
            operations,
            intake
        }, today);
        if (!withTimeline) return { card, facts: null };
        const facts = await safely(() => loadTimelineFacts(patient, visits, record, pregnancies));
        const timelineView = facts && withView ? await safely(() => timelines.view(patientId, facts, today)) : null;
        return { card: timelineView ? { ...card, timeline: timelineView } : card, facts };
    }

    return { availability, canShare, getCard, refreshTimeline };
}

let shared;
function getEmergencyCard() {
    if (!shared) shared = createEmergencyCard({ db: require('../db') });
    return shared;
}

module.exports = { createEmergencyCard, getEmergencyCard };
