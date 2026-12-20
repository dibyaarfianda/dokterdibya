'use strict';

/**
 * Signs that a patient has probably delivered while her pregnancy is still 'ongoing': loads the data for
 * the pure rules in BirthSignals.js. Used by the visit page, the watch list and the patient report.
 * Nothing here closes a pregnancy. Visits are found by patient_id at every location, never through
 * pregnancy_id. Dates are local 'YYYY-MM-DD' strings (the server runs in WIB).
 */

const { computeBirthSignals, birthPrefill } = require('./BirthSignals');
const { datingOf, dayNumber, fromDayNumber } = require('./CurrentPregnancy');
const { loadCaesareanSchedules } = require('./SurgeryScheduleLink');
const { PregnancyEpisodeError, assertCanClose } = require('./PregnancyEpisodeService');
const { snoozeUntil } = require('./PatientPregnancyReportRules');
const { formatDateLocal } = require('../utils/date');

const WATCH_HPL_GRACE_DAYS = 14;
const WATCH_VISIT_DAYS = 60;
// The sign's own text says "Kunjungan ini", which only fits the visit page.
const WATCH_POSTNATAL_TEXT = 'Ada kunjungan yang tercatat setelah persalinan.';
const STALE_MESSAGE = 'Data kehamilan sudah berubah. Muat ulang halaman.';
const DIAGNOSIS_KEYS = ['diagnosis_utama', 'diagnosisUtama', 'diagnosis'];
const COMPLAINT_KEYS = ['keluhan_utama', 'keluhanUtama', 'chief_complaint'];
const VISIT_COLUMNS = "patient_id, mr_id, appointment_id, DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date";

function parseJson(value, fallback) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return fallback;
    try {
        return JSON.parse(value) || fallback;
    } catch (e) {
        return fallback;
    }
}

/** First filled text of a section: flat record_data, or nested under the section's own name. */
function sectionText(raw, section, keys) {
    const data = parseJson(raw, {});
    const nested = data[section] && typeof data[section] === 'object' ? data[section] : {};
    const source = { ...data, ...nested };
    return keys.map(k => source[k]).find(v => typeof v === 'string' && v.trim()) || '';
}

const visitKey = row => `${row.patient_id}|${row.mr_id}`;
const unique = list => [...new Set(list)];

function createBirthSignalService({ db, now = () => new Date() }) {
    const today = () => formatDateLocal(now());

    /** -> Map<patient id, { visits, forms }> in the shape computeBirthSignals reads. */
    async function loadEvidence(visitRows) {
        const byPatient = new Map();
        if (!visitRows.length) return byPatient;

        const [recordRows] = await db.query(
            `SELECT mr_id, patient_id, record_type, record_data FROM medical_records
              WHERE mr_id IN (?) AND patient_id IN (?) AND record_type IN ('anamnesa','diagnosis')
              ORDER BY version DESC, updated_at DESC, id DESC`,
            [unique(visitRows.map(v => v.mr_id)), unique(visitRows.map(v => v.patient_id))]
        );
        const latest = new Map();
        for (const row of recordRows || []) {
            const key = `${visitKey(row)}|${row.record_type}`;
            if (!latest.has(key)) latest.set(key, row.record_data);
        }

        const appointmentIds = unique(visitRows.map(v => v.appointment_id).filter(Boolean));
        const forms = new Map();
        if (appointmentIds.length) {
            const [formRows] = await db.query(
                `SELECT appointment_id, patient_id, complaints, answers FROM patient_pre_anamnesa
                  WHERE status = 'submitted' AND appointment_id IN (?)`,
                [appointmentIds]
            );
            for (const row of formRows || []) forms.set(`${row.patient_id}|${row.appointment_id}`, row);
        }

        for (const v of visitRows) {
            const patientId = String(v.patient_id);
            if (!byPatient.has(patientId)) byPatient.set(patientId, { visits: [], forms: [] });
            const evidence = byPatient.get(patientId);
            evidence.visits.push({
                date: v.visit_date,
                diagnosis: sectionText(latest.get(`${visitKey(v)}|diagnosis`), 'diagnosis', DIAGNOSIS_KEYS),
                complaint: sectionText(latest.get(`${visitKey(v)}|anamnesa`), 'anamnesa', COMPLAINT_KEYS)
            });
            const form = v.appointment_id ? forms.get(`${v.patient_id}|${v.appointment_id}`) : null;
            if (form) {
                evidence.forms.push({
                    date: v.visit_date,
                    complaints: parseJson(form.complaints, []),
                    answers: parseJson(form.answers, {})
                });
            }
        }
        return byPatient;
    }

    async function forVisit(patientId, mrId) {
        const [visitRows] = await db.query(
            `SELECT ${VISIT_COLUMNS} FROM sunday_clinic_records WHERE patient_id = ? ORDER BY created_at DESC, id DESC`,
            [patientId]
        );
        const visits = visitRows || [];
        // The staff page opens visits as "drd1834"; stored codes are "DRD1834".
        const sameVisit = v => String(v.mr_id || '').toUpperCase() === String(mrId || '').trim().toUpperCase();
        if (!visits.some(sameVisit)) {
            throw new PregnancyEpisodeError(404, 'Kunjungan tidak ditemukan untuk pasien ini');
        }
        if (!sameVisit(visits[0])) return null;

        const [pregnancyRows] = await db.query(
            `SELECT id, status, hpht, hpl, report_snoozed_until FROM pregnancies
              WHERE patient_id = ? AND status = 'ongoing' ORDER BY sequence DESC, id DESC LIMIT 1`,
            [patientId]
        );
        const pregnancy = pregnancyRows && pregnancyRows[0];
        const dating = datingOf(pregnancy);
        if (!dating) return null;

        const schedules = await loadCaesareanSchedules(db, [pregnancy.id]);
        const evidence = (await loadEvidence([visits[0]])).get(String(visits[0].patient_id));
        const input = { pregnancy, today: today(), schedules, ...evidence };
        const signals = computeBirthSignals(input);
        if (!signals.length) return null;
        return { pregnancy_id: pregnancy.id, ...dating, signals, prefill: birthPrefill(input) };
    }

    /** Five queries at most, whatever the number of ongoing pregnancies. */
    async function watchList() {
        const [rows] = await db.query(
            `SELECT p.id, p.patient_id, pt.full_name, p.status, p.hpht, p.hpl, p.report_snoozed_until
               FROM pregnancies p JOIN patients pt ON pt.id = p.patient_id
              WHERE p.status = 'ongoing'
              ORDER BY p.sequence DESC, p.id DESC`
        );
        const newest = new Map(); // a patient's newest ongoing pregnancy; rows are newest first
        for (const row of rows || []) {
            if (!newest.has(String(row.patient_id))) newest.set(String(row.patient_id), row);
        }
        if (!newest.size) return [];
        const pregnancies = [...newest.values()];
        const todayStr = today();

        const schedules = await loadCaesareanSchedules(db, pregnancies.map(p => p.id));
        const [visitRows] = await db.query(
            `SELECT ${VISIT_COLUMNS} FROM sunday_clinic_records WHERE patient_id IN (?) AND created_at >= ?`,
            [pregnancies.map(p => p.patient_id), fromDayNumber(dayNumber(todayStr) - WATCH_VISIT_DAYS)]
        );
        const evidence = await loadEvidence(visitRows || []);

        const out = [];
        for (const pregnancy of pregnancies) {
            const [first] = computeBirthSignals({
                pregnancy,
                today: todayStr,
                schedules: schedules.filter(s => s.pregnancy_id === pregnancy.id),
                ...evidence.get(String(pregnancy.patient_id)),
                hplGraceDays: WATCH_HPL_GRACE_DAYS
            });
            if (!first) continue;
            out.push({
                patient_id: pregnancy.patient_id,
                full_name: pregnancy.full_name,
                pregnancy_id: pregnancy.id,
                reason: first.code === 'postnatal_text' ? WATCH_POSTNATAL_TEXT : first.text,
                can_close: true
            });
        }
        return out;
    }

    /** The planned SC of this pregnancy has passed. Reads on `conn`; a snoozed pregnancy has no signs. */
    async function scPassed(conn, pregnancyRow) {
        if (!pregnancyRow) return false;
        const schedules = await loadCaesareanSchedules(conn, [pregnancyRow.id]);
        return computeBirthSignals({ pregnancy: pregnancyRow, today: today(), schedules })
            .some(s => s.code === 'sc_passed');
    }

    /** "Masih hamil" from dokter/bidan: hides every sign for 7 days. */
    async function markStillOngoing(patientId, pregnancyId, actor) {
        assertCanClose(actor);
        const until = snoozeUntil(today());
        const [result] = await db.query(
            `UPDATE pregnancies SET report_snoozed_until = ?, updated_by = ?
              WHERE id = ? AND patient_id = ? AND status = 'ongoing'`,
            [until, actor.id === undefined || actor.id === null ? null : String(actor.id).slice(0, 64), pregnancyId, patientId]
        );
        if (!result || result.affectedRows === 0) throw new PregnancyEpisodeError(409, STALE_MESSAGE);
        return { snoozed_until: until };
    }

    return { forVisit, watchList, scPassed, markStillOngoing };
}

module.exports = { createBirthSignalService };
