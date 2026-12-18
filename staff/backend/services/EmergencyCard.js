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

const RECORD_TYPES = ['anamnesa', 'usg', 'physical_exam', 'diagnosis', 'planning'];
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

function createEmergencyCard({ db, env = process.env, now = () => new Date(), reviewAccounts } = {}) {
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

    async function loadOperations(patientId, today) {
        const [rows] = await db.query(
            `SELECT DATE_FORMAT(s.surgery_date, '%Y-%m-%d') AS surgery_date, s.operation_type_other,
                    ot.code AS op_code, ot.name AS op_name, ot.name_id AS op_name_id
               FROM surgery_schedules s
               LEFT JOIN surgery_operation_types ot ON ot.id = s.operation_type_id
              WHERE s.status = 'confirmed' AND s.surgery_date < ?
                AND ${schedulePatientLinkSql('?')}
              ORDER BY s.surgery_date`,
            [today, patientId, patientId, patientId]
        );
        return (rows || [])
            .filter((row) => !isCaesareanOperation([row.op_code, row.op_name, row.op_name_id, row.operation_type_other]))
            .map((row) => ({ name: row.operation_type_other || row.op_name_id || row.op_name || row.op_code, date: localYmd(row.surgery_date) }));
    }

    /** -> Card, or null when the patient does not exist. */
    async function getCard(patientId) {
        const today = localYmd(now());
        const [patientRows] = await db.query('SELECT id, full_name, birth_date, allergy FROM patients WHERE id = ? LIMIT 1', [patientId]);
        const patient = patientRows && patientRows[0];
        if (!patient) return null;

        const [pregnancyRows] = await db.query(
            `SELECT id, status, outcome, hpht, hpl, ended_on, delivery_method, delivery_indication, babies, sequence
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

        const [visitRows] = await db.query(
            `SELECT mr_id, pregnancy_id, mr_category, DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date
               FROM sunday_clinic_records
              WHERE patient_id = ? AND status IN ('finalized','amended')
                AND COALESCE(visit_location, 'klinik_private') = 'klinik_private'
              ORDER BY created_at DESC, id DESC`,
            [patientId]
        );
        const visits = (visitRows || []).slice().sort((a, b) => (a.visit_date < b.visit_date ? 1 : a.visit_date > b.visit_date ? -1 : 0));

        const latest = new Map();
        if (visits.length) {
            const [recordRows] = await db.query(
                `SELECT mr_id, record_type, record_data, doctor_name, version, id FROM medical_records
                  WHERE mr_id IN (?) AND patient_id = ? AND record_type IN (?)
                  ORDER BY version DESC, id DESC`,
                [visits.map((v) => v.mr_id), patientId, RECORD_TYPES]
            );
            (recordRows || []).slice()
                .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0))
                .forEach((row) => {
                    const key = `${row.mr_id}|${row.record_type}`;
                    if (!latest.has(key)) latest.set(key, { data: parseJson(row.record_data, {}), doctor_name: row.doctor_name || null });
                });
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

        // The anamnesa form may nest its fields under `anamnesa`.
        const flat = (data) => ({ ...data, ...(data.anamnesa && typeof data.anamnesa === 'object' ? data.anamnesa : {}) });
        const anamnesaFound = newest(visits, 'anamnesa', (data) => Object.keys(flat(data)).length > 0);
        const anamnesa = anamnesaFound ? { data: flat(anamnesaFound.data), date: anamnesaFound.date } : null;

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

        const planning = record(newestVisit, 'planning');
        const therapyText = planning ? (hasText(planning.data.terapi) ? planning.data.terapi : planning.data.obat) : null;
        const therapy = hasText(therapyText) ? { text: therapyText, date: newestVisit.visit_date } : null;

        const operations = await loadOperations(patientId, today);

        return buildCard({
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
            operations
        }, today);
    }

    return { availability, canShare, getCard };
}

let shared;
function getEmergencyCard() {
    if (!shared) shared = createEmergencyCard({ db: require('../db') });
    return shared;
}

module.exports = { createEmergencyCard, getEmergencyCard };
