'use strict';

/**
 * Patient-portal pregnancy tracker details: latest USG, EFW growth, visits, vitals,
 * next booking and the patient's pre-pregnancy weight. Reads only; the single write is
 * the pre-pregnancy weight on the ongoing `pregnancies` row. Dates are 'YYYY-MM-DD' strings.
 */

const { toDateString } = require('./PregnancyEnd');
const rules = require('./PregnancyTrackerDetailsRules');
const { getSessionSettings, getSessionLabelFromSettings } = require('./booking-session-settings');

const WEIGHT_MESSAGE = 'Berat sebelum hamil harus 30–200 kg.';
const NO_PREGNANCY_MESSAGE = 'Data kehamilan belum tersedia.';
const USG_VALUE_KEYS = ['heart_rate', 'crl', 'efw_g', 'efw_text', 'presentation', 'afi'];

class PregnancyTrackerDetailsError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'PregnancyTrackerDetailsError';
        this.status = status;
        this.code = code;
    }
}

function pad(n) {
    return String(n).padStart(2, '0');
}

function localToday(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseData(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return null;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
        return null;
    }
}

function hasUsgValue(usg) {
    return Boolean(usg) && USG_VALUE_KEYS.some((k) => usg[k] !== null && usg[k] !== undefined);
}

function createPregnancyTrackerDetails({ db, now = () => new Date(), sessionSettings = getSessionSettings } = {}) {
    async function findOngoing(patientId) {
        const [rows] = await db.query(
            `SELECT id, hpht, hpl, pre_pregnancy_weight_kg FROM pregnancies
              WHERE patient_id = ? AND status = 'ongoing'
              ORDER BY sequence DESC, id DESC LIMIT 1`,
            [patientId]
        );
        const row = rows && rows[0];
        if (!row) return null;
        return {
            id: row.id,
            hpht: toDateString(row.hpht),
            hpl: toDateString(row.hpl),
            weight: row.pre_pregnancy_weight_kg === null || row.pre_pregnancy_weight_kg === undefined
                ? null : Number(row.pre_pregnancy_weight_kg)
        };
    }

    async function loadNextBooking(patientId, today) {
        try {
            const [sundayRows] = await db.query(
                `SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') AS date, status, session, booking_source
                   FROM sunday_appointments
                  WHERE patient_id = ? AND appointment_date >= ?
                    AND status IN ('confirmed','pending','pending_confirmation')`,
                [patientId, today]
            );
            const [hospitalRows] = await db.query(
                `SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') AS date, appointment_time, status, hospital_location
                   FROM appointments
                  WHERE patient_id = ? AND hospital_location IS NOT NULL AND appointment_date >= ?`,
                [patientId, today]
            );
            const settings = await sessionSettings();
            const sunday = (sundayRows || []).map((r) => {
                const walkIn = r.booking_source === 'walk_in' || r.session === null || r.session === undefined;
                return {
                    date: r.date,
                    appointment_date: r.date,
                    status: r.status,
                    is_walk_in: walkIn,
                    session_label: walkIn ? null : getSessionLabelFromSettings(settings, r.session)
                };
            });
            const hospital = (hospitalRows || []).map((r) => ({ ...r, appointment_date: r.date }));
            return rules.pickNextBooking(sunday, hospital, today);
        } catch (err) {
            console.warn('[PregnancyTrackerDetails] next booking unavailable:', err && err.message);
            return null;
        }
    }

    async function getDetails(patientId) {
        const pregnancy = await findOngoing(patientId);
        if (!pregnancy) return null;
        const hpht = rules.hphtOf({ hpht: pregnancy.hpht, hpl: pregnancy.hpl });
        const today = localToday(now());

        const gaDays = hpht ? rules.daysBetween(hpht, today) : null;
        const result = {
            trimester: gaDays === null ? null : rules.trimesterOf(Math.floor(gaDays / 7)),
            ga_days: gaDays,
            pre_pregnancy_weight_kg: pregnancy.weight,
            latest_usg: null,
            growth: [],
            next_booking: null,
            visits: [],
            vitals: [],
            usg_done: { first: false, screening: false, third: false }
        };

        const [visitRows] = await db.query(
            `SELECT mr_id, DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date
               FROM sunday_clinic_records
              WHERE patient_id = ? AND status IN ('finalized','amended')
                AND (pregnancy_id = ?
                     OR (patient_id = ? AND pregnancy_id IS NULL AND mr_category = 'obstetri'
                         AND DATE(created_at) >= ?))
              ORDER BY created_at DESC, id DESC`,
            [patientId, pregnancy.id, patientId, hpht]
        );
        const visits = (visitRows || []).slice().sort((a, b) => (a.visit_date < b.visit_date ? 1 : a.visit_date > b.visit_date ? -1 : 0));

        if (visits.length) {
            const mrIds = visits.map((v) => v.mr_id);
            const [recordRows] = await db.query(
                `SELECT mr_id, record_type, record_data, version, id FROM medical_records
                  WHERE mr_id IN (?) AND patient_id = ? AND record_type IN ('usg','physical_exam')
                  ORDER BY version DESC, id DESC`,
                [mrIds, patientId]
            );
            const latest = new Map();
            (recordRows || []).slice()
                .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0))
                .forEach((r) => {
                    const k = `${r.mr_id}|${r.record_type}`;
                    if (!latest.has(k)) latest.set(k, parseData(r.record_data));
                });

            visits.forEach((v) => {
                const visitGa = hpht ? rules.daysBetween(hpht, v.visit_date) : null;
                const usgData = latest.get(`${v.mr_id}|usg`);
                const usg = rules.pickUsg(usgData, v.visit_date);
                if (rules.screeningFilled(usgData)) result.usg_done.screening = true;
                const exam = latest.get(`${v.mr_id}|physical_exam`) || {};

                result.visits.push({ mr_id: v.mr_id, date: v.visit_date, ga_label: rules.gaLabel(visitGa), efw_g: usg ? usg.efw_g : null });

                if (usg) {
                    if (usg.trimester_key === 'first') result.usg_done.first = true;
                    if (usg.trimester_key === 'screening') result.usg_done.screening = true;
                    if (usg.trimester_key === 'third') result.usg_done.third = true;
                    if (!result.latest_usg && hasUsgValue(usg)) result.latest_usg = usg;
                    if (usg.efw_g !== null && usg.trimester_key !== 'first') {
                        result.growth.push({ date: v.visit_date, ga_days: visitGa, efw_g: usg.efw_g });
                    }
                }

                const weight = rules.parseWeightKg(exam.berat_badan);
                const bp = rules.parseBp(exam.tekanan_darah !== undefined && exam.tekanan_darah !== null && exam.tekanan_darah !== ''
                    ? exam.tekanan_darah : exam.tensi);
                if (weight !== null || bp !== null) result.vitals.push({ date: v.visit_date, weight_kg: weight, bp });
            });
            result.growth.reverse(); // visits are newest first; growth is oldest first
        }

        result.next_booking = await loadNextBooking(patientId, today);
        return result;
    }

    async function setPreWeight(patientId, rawWeight) {
        const kg = rules.parseWeightKg(rawWeight);
        if (kg === null) throw new PregnancyTrackerDetailsError(400, 'INVALID_WEIGHT', WEIGHT_MESSAGE);
        const pregnancy = await findOngoing(patientId);
        if (!pregnancy) throw new PregnancyTrackerDetailsError(404, 'NO_PREGNANCY', NO_PREGNANCY_MESSAGE);
        await db.query(
            `UPDATE pregnancies SET pre_pregnancy_weight_kg = ?, pre_pregnancy_weight_at = NOW()
              WHERE id = ? AND patient_id = ? AND status = 'ongoing'`,
            [kg, pregnancy.id, patientId]
        );
        return { pre_pregnancy_weight_kg: kg };
    }

    return { getDetails, setPreWeight };
}

let singleton = null;
function getPregnancyTrackerDetails() {
    if (!singleton) singleton = createPregnancyTrackerDetails({ db: require('../db') });
    return singleton;
}

module.exports = { createPregnancyTrackerDetails, getPregnancyTrackerDetails, PregnancyTrackerDetailsError };
