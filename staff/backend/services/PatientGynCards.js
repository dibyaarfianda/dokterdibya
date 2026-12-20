'use strict';

/**
 * Kartu Kesehatan pasien tidak hamil (stage 1): reads what the clinic and the patient already recorded
 * and builds the three cards with PatientGynCardsRules. Writes nothing.
 *
 * Every query is filtered by the patient id; medical_records by patient_id as well as mr_id.
 * Gate: GYN_CARDS_LIVE === 'true'; pilot list GYN_CARDS_PATIENTS (comma-separated ids, empty = everyone).
 */

const rules = require('./PatientGynCardsRules');
const eventRules = require('./PatientHealthEventRules');
const { HEALTH_SCHEDULE_APPROVED } = require('../constants/healthEvents');
const { locationDisplay } = require('../constants/visitLocations');
const { schedulePatientLinkSql } = require('./SurgeryScheduleLink');

const GYN_CATEGORIES = ['gyn_repro', 'gyn_special'];
const RECORD_TYPES = ['planning', 'anamnesa', 'usg'];
const CLINIC_LOCATION = 'klinik_private';
// A record created within the first days after a birth or an operation belongs to that stay, not to a kontrol.
const EVENT_VISIT_MIN_DAYS = 3;

function pad(n) {
    return String(n).padStart(2, '0');
}

/** Local (WIB) calendar day of a Date. */
function localToday(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseData(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return null;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_) {
        return null;
    }
}

function createPatientGynCards({ db, env = process.env, now = () => new Date(), events } = {}) {
    const eventService = () => events || require('./PatientHealthEvents').getPatientHealthEvents();

    function pilotList() {
        return String(env.GYN_CARDS_PATIENTS || '').split(',').map((id) => id.trim()).filter(Boolean);
    }

    function availability(patientId) {
        if (env.GYN_CARDS_LIVE !== 'true') return { available: false, reason: 'not_open_yet' };
        const pilot = pilotList();
        if (pilot.length && !pilot.includes(String(patientId))) return { available: false, reason: 'not_in_pilot' };
        return { available: true };
    }

    /** Newest version of each (mr_id, record_type) -> Map('mr|type' -> data object). */
    async function loadRecords(patientId, mrIds) {
        const latest = new Map();
        if (!mrIds.length) return latest;
        const [rows] = await db.query(
            `SELECT mr_id, record_type, record_data, version, id FROM medical_records
              WHERE mr_id IN (?) AND patient_id = ? AND record_type IN (?)
              ORDER BY version DESC, id DESC`,
            [mrIds, patientId, RECORD_TYPES]
        );
        (rows || []).slice()
            .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0))
            .forEach((row) => {
                const key = `${row.mr_id}|${row.record_type}`;
                if (!latest.has(key)) latest.set(key, parseData(row.record_data));
            });
        return latest;
    }

    async function getCards(patientId) {
        const today = localToday(now());

        const [pregnancyRows] = await db.query(
            `SELECT status, outcome, DATE_FORMAT(ended_on, '%Y-%m-%d') AS ended_on FROM pregnancies WHERE patient_id = ?`,
            [patientId]
        );
        const pregnancies = pregnancyRows || [];
        if (pregnancies.some((p) => p.status === 'ongoing')) return { available: false };
        const ends = pregnancies
            .filter((p) => p.status === 'ended')
            .map((p) => rules.validYmd(p.ended_on))
            .filter(Boolean)
            .sort();
        const lastPregnancyEnd = ends.length ? ends[ends.length - 1] : null;

        const [patientRows] = await db.query(
            `SELECT DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date FROM patients WHERE id = ? LIMIT 1`,
            [patientId]
        );
        const age = rules.ageOn(patientRows && patientRows[0] ? patientRows[0].birth_date : null, today);

        const [visitRows] = await db.query(
            `SELECT mr_id, mr_category, COALESCE(visit_location, 'klinik_private') AS visit_location,
                    DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date
               FROM sunday_clinic_records
              WHERE patient_id = ? AND status IN ('finalized','amended')
              ORDER BY created_at DESC, id DESC`,
            [patientId]
        );
        const visits = visitRows || [];
        const kontrolVisit = visits.find((v) => v.visit_location === CLINIC_LOCATION) || null;
        const gynVisits = visits.filter((v) => GYN_CATEGORIES.includes(v.mr_category));

        const mrIds = Array.from(new Set([...(kontrolVisit ? [kontrolVisit.mr_id] : []), ...gynVisits.map((v) => v.mr_id)]));
        const records = await loadRecords(patientId, mrIds);
        const record = (visit, type) => (visit ? records.get(`${visit.mr_id}|${type}`) || null : null);

        // Kontrol berikutnya
        // After an ended pregnancy, a kontrol set at an obstetri visit on or before the end date is finished business.
        const afterEndedPregnancy = Boolean(kontrolVisit && kontrolVisit.mr_category === 'obstetri'
            && lastPregnancyEnd && kontrolVisit.visit_date <= lastPregnancyEnd);
        const planning = afterEndedPregnancy ? null : record(kontrolVisit, 'planning');
        let bookingDates = null;
        const loadBookings = async () => {
            if (bookingDates) return bookingDates;
            const [bookingRows] = await db.query(
                `SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date FROM sunday_appointments
                  WHERE patient_id = ? AND appointment_date >= ?
                    AND status IN ('confirmed','pending','pending_confirmation')`,
                [patientId, today]
            );
            bookingDates = (bookingRows || []).map((b) => b.appointment_date);
            return bookingDates;
        };
        let visitSince = false;
        const kontrolDate = planning ? rules.validYmd(planning.kontrol_date) : null;
        if (kontrolDate) {
            // A record created on the kontrol day or later: she came (a record is never created before the planned day by the visit that set it).
            const [sinceRows] = await db.query(
                `SELECT 1 AS found FROM sunday_clinic_records
                  WHERE patient_id = ? AND created_at >= ?
                    AND COALESCE(visit_location, 'klinik_private') = 'klinik_private' LIMIT 1`,
                [patientId, kontrolDate]
            );
            visitSince = Boolean(sinceRows && sinceRows.length);
        }
        let kontrol = rules.kontrolCard({ planning, bookingDates: kontrolDate ? await loadBookings() : [], visitSince, today });

        // Kontrol after a pregnancy ended or an operation (20 Dec 2026): the later event counts, the operation on a tie.
        const [surgeryRows] = await db.query(
            `SELECT DATE_FORMAT(MAX(s.surgery_date), '%Y-%m-%d') AS surgery_date FROM surgery_schedules s
              WHERE ${schedulePatientLinkSql('?')} AND s.status = 'completed' AND s.surgery_date <= ?`,
            [patientId, patientId, patientId, today]
        );
        const surgeryDate = rules.validYmd(surgeryRows && surgeryRows[0] ? surgeryRows[0].surgery_date : null);
        const endedRow = lastPregnancyEnd
            ? pregnancies.filter((p) => p.status === 'ended' && p.ended_on === lastPregnancyEnd)
                .sort((a) => (a.outcome === 'lahir_hidup' ? -1 : 1))[0]
            : null;
        let event = null;
        if (surgeryDate && (!lastPregnancyEnd || surgeryDate >= lastPregnancyEnd)) {
            event = { kind: 'pasca_operasi', date: surgeryDate };
        } else if (lastPregnancyEnd) {
            event = { kind: endedRow && endedRow.outcome === 'lahir_hidup' ? 'pasca_salin' : 'lanjutan', date: lastPregnancyEnd };
        }
        // A doctor-set date on or after the event stays; an older one is finished business.
        if (event && kontrol && kontrol.date < event.date) kontrol = null;
        if (event && !kontrol) {
            const [seenRows] = await db.query(
                'SELECT 1 AS seen FROM sunday_clinic_records WHERE patient_id = ? AND created_at >= ? LIMIT 1',
                [patientId, rules.addDaysYmd(event.date, EVENT_VISIT_MIN_DAYS)]
            );
            const seen = Boolean(seenRows && seenRows.length);
            const probe = rules.eventKontrolCard({ kind: event.kind, eventDate: event.date, bookingDates: [], visitSince: seen, today });
            if (probe) {
                kontrol = rules.eventKontrolCard({
                    kind: event.kind, eventDate: event.date, bookingDates: await loadBookings(), visitSince: seen, today
                });
            }
        }

        // Siklus haid
        const [cycleRows] = await db.query(
            `SELECT DATE_FORMAT(period_start_date, '%Y-%m-%d') AS period_start_date FROM fertility_cycles
              WHERE patient_id = ? ORDER BY period_start_date DESC`,
            [patientId]
        );
        const logged = (cycleRows || []).map((c) => c.period_start_date);
        // The newest gyn visit that HAS an anamnesa record is the clinic's cycle source (a visit with only a USG is skipped).
        const cycleVisit = gynVisits.find((v) => record(v, 'anamnesa')) || null;
        const anamnesaRaw = record(cycleVisit, 'anamnesa');
        const anamnesa = anamnesaRaw
            ? { ...anamnesaRaw, ...(anamnesaRaw.anamnesa && typeof anamnesaRaw.anamnesa === 'object' ? anamnesaRaw.anamnesa : {}) }
            : null;
        const clinic = anamnesa
            ? { hpht: anamnesa.hpht, siklus_mens: anamnesa.siklus_mens, metode_kb: anamnesa.metode_kb, record_date: cycleVisit.visit_date }
            : null;
        const cycle = rules.cycleCard({ age, logged, clinic, lastPregnancyEnd, today });

        // Hasil USG ginekologi
        const usg = rules.usgCard(gynVisits.map((v) => ({
            mr_id: v.mr_id,
            date: v.visit_date,
            location_label: locationDisplay(v.visit_location).shortName,
            usg: record(v, 'usg')
        })));

        // Stage 2: cervical screening, IUD/implant and HPV vaccine from the dated health events.
        const healthEvents = await eventService().listForPatient(patientId);
        const approved = HEALTH_SCHEDULE_APPROVED;
        const screening = eventRules.screeningCard(healthEvents, { age, today, approved }) || null;
        const kb = eventRules.kbCard(healthEvents, { metodeKb: anamnesa ? anamnesa.metode_kb : null, today, approved }) || null;
        const hpv = eventRules.hpvCard(healthEvents, { age, today, approved }) || null;

        return { available: true, age_group: rules.ageGroup(age), kontrol, cycle, usg, screening, kb, hpv };
    }

    return { availability, getCards };
}

let shared;
function getPatientGynCards() {
    if (!shared) shared = createPatientGynCards({ db: require('../db') });
    return shared;
}

module.exports = { createPatientGynCards, getPatientGynCards };
