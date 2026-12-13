'use strict';

/**
 * Patient pre-visit anamnesa: storage, rules around a booking, rollout gate (spec sections 5.3, 5.5,
 * 9.1, 9.3, 9.5, 10). Pure question logic lives in PreAnamnesaRules; known values in PreAnamnesaKnown.
 * PreAnamnesaRecorder saves a sent form into the visit's anamnesa.
 */

const logger = require('../utils/logger');
const rules = require('./PreAnamnesaRules');
const { loadKnown } = require('./PreAnamnesaKnown');
const { dayNumber } = require('./CurrentPregnancy');
const { MIN_DAYS_SINCE_HPHT } = require('./BirthSignals');
const { CATALOG_VERSION, CATEGORIES, DANGER_ADVISORY, POSTNATAL_COMPLAINT } = require('../constants/preAnamnesaCatalog');
const { formatDateLocal } = require('../utils/date');

const ACTIVE_STATUSES = ['confirmed', 'pending', 'pending_confirmation'];
const EMPTY_COMPLAINT = '-'; // what a booking without a typed complaint stores (chief_complaint is NOT NULL)
const COMPLAINT_TEXT_MAX = 2000;
const ACTIVE_SQL = ACTIVE_STATUSES.map(s => `'${s}'`).join(', ');

class PreAnamnesaError extends Error {
    constructor(code, status, message) {
        super(message || code);
        this.name = 'PreAnamnesaError';
        this.code = code;
        this.status = status;
    }
}

function parseJson(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch (e) { return fallback; }
}

/** 'YYYY-MM-DD' of a MySQL DATE (Date at WIB midnight, or a string); null when unreadable. */
function dayOf(value) {
    if (value instanceof Date) return formatDateLocal(value) || null;
    if (typeof value !== 'string') return null;
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
    return m ? m[1] : null;
}

function createPreAnamnesaService({ db, env = process.env, now = () => new Date() }) {
    const today = () => formatDateLocal(now());

    function pilotList() {
        return String(env.PRE_ANAMNESA_PATIENTS || '').split(',').map(id => id.trim()).filter(Boolean);
    }

    function gateOpen(patientId) {
        if (env.PRE_ANAMNESA_LIVE !== 'true') return { available: false, reason: 'not_open_yet' };
        const pilot = pilotList();
        if (pilot.length && !pilot.includes(String(patientId))) return { available: false, reason: 'pilot_only' };
        return { available: true };
    }

    async function availability(patientId) {
        return gateOpen(patientId);
    }

    async function loadBooking(patientId, appointmentId) {
        const [rows] = await db.query(
            `SELECT id, patient_id, appointment_date, consultation_category, chief_complaint, status, booking_source
               FROM sunday_appointments WHERE id = ?`,
            [appointmentId]
        );
        const row = rows && rows[0];
        if (!row || String(row.patient_id) !== String(patientId)) throw new PreAnamnesaError('NOT_FOUND', 404, 'Booking tidak ditemukan.');
        return row;
    }

    async function loadRow(appointmentId) {
        const [rows] = await db.query('SELECT * FROM patient_pre_anamnesa WHERE appointment_id = ? LIMIT 1', [appointmentId]);
        return rows && rows[0] ? rows[0] : null;
    }

    async function isLocked(appointmentId) {
        const [rows] = await db.query('SELECT id FROM sunday_clinic_records WHERE appointment_id = ? LIMIT 1', [appointmentId]);
        return Boolean(rows && rows.length);
    }

    const categoryOf = booking => (CATEGORIES.includes(booking.consultation_category) ? booking.consultation_category : 'obstetri');
    const isActive = booking => ACTIVE_STATUSES.includes(booking.status) && (dayOf(booking.appointment_date) || '') >= today();

    /** The complaint of a form as one line for the staff booking list: what was picked, else the story. */
    function complaintTextOf(row) {
        if (!row) return '';
        const category = CATEGORIES.includes(row.category) ? row.category : 'obstetri';
        const clean = rules.sanitize({
            category,
            input: { complaints: parseJson(row.complaints, []), answers: parseJson(row.answers, {}), story: row.story || '' }
        });
        const proposal = rules.buildProposal({ visitCategory: category, bookingCategory: category, ...clean, known: {} });
        const fields = (proposal.groups.find(g => g.code === 'keluhan') || { fields: [] }).fields;
        const main = fields.find(f => f.erm_key === 'keluhan_utama') || fields[0];
        return String((main && main.value) || clean.story || '').replace(/\s+/g, ' ').trim().slice(0, COMPLAINT_TEXT_MAX);
    }

    const isEmptyComplaint = text => ['', EMPTY_COMPLAINT].includes(String(text || '').trim());

    /**
     * Bookings made without a typed complaint take it from the sent form. A complaint the patient (or
     * staff) typed is never replaced; one that came from an earlier version of this form is.
     */
    async function syncBookingComplaint(booking, previousText, row) {
        const current = booking.chief_complaint || '';
        if (!isEmptyComplaint(current) && current !== previousText) return;
        const next = complaintTextOf(row) || EMPTY_COMPLAINT;
        if (next === current) return;
        try {
            await db.query(
                'UPDATE sunday_appointments SET chief_complaint = ? WHERE id = ? AND chief_complaint = ?',
                [next, booking.id, current]
            );
        } catch (error) {
            logger.warn('[PreAnamnesa] booking complaint not updated', { appointmentId: booking.id, message: error.message });
        }
    }

    function bookingBlock(booking, row) {
        const typed = !isEmptyComplaint(booking.chief_complaint) && booking.chief_complaint !== complaintTextOf(row);
        return {
            id: booking.id,
            date: dayOf(booking.appointment_date),
            category: categoryOf(booking),
            chief_complaint: typed ? booking.chief_complaint : null,
            is_walk_in: booking.booking_source === 'walk_in'
        };
    }

    /** She picked "Kontrol setelah melahirkan" while her pregnancy (20 weeks or more) is still open: ask about the birth. */
    function birthReport(complaints, known) {
        const hpht = known.ongoing_hpht;
        if (!hpht || !complaints.includes(POSTNATAL_COMPLAINT)) return null;
        return dayNumber(today()) - dayNumber(hpht) >= MIN_DAYS_SINCE_HPHT ? { hpht } : null;
    }

    function present({ booking, row, locked, known, gate }) {
        const category = categoryOf(booking);
        const complaints = parseJson(row && row.complaints, []);
        const answers = parseJson(row && row.answers, {});
        const story = (row && row.story) || '';
        const clean = rules.sanitize({ category, input: { complaints, answers, story } });
        const input = { category, complaints: clean.complaints, answers: clean.answers, story: clean.story, known };
        const built = rules.buildQuestions(input);
        const missing = rules.missing(input);
        return {
            available: gate.available,
            active: isActive(booking),
            locked,
            booking: bookingBlock(booking, row),
            status: row ? row.status : 'draft',
            complaints: clean.complaints,
            answers: clean.answers,
            story: clean.story,
            danger_flags: rules.dangerFlags(input),
            progress: rules.progress(input),
            missing,
            // A sent form edited afterwards keeps status 'submitted' (spec 5.5) but may have gaps again.
            complete: missing.length === 0,
            complaint_options: built.complaint_options,
            questions: built.questions,
            birth_report: birthReport(clean.complaints, known),
            danger_advisory: DANGER_ADVISORY
        };
    }

    async function load(patientId, appointmentId) {
        const booking = await loadBooking(patientId, appointmentId);
        const [row, locked, known] = await Promise.all([loadRow(appointmentId), isLocked(appointmentId), loadKnown(db, patientId)]);
        return { booking, row, locked, known, gate: gateOpen(patientId) };
    }

    /**
     * Gate closed: the ownership check still runs (404 for another patient's booking), but no answer,
     * known-value or clinic-record query. Every field the page and the Beranda read stays safe.
     */
    function closedShape(booking, gate) {
        return {
            available: false,
            reason: gate.reason,
            active: isActive(booking),
            locked: false,
            booking: bookingBlock(booking),
            status: 'draft',
            complaints: [],
            answers: {},
            story: '',
            danger_flags: [],
            progress: { done: 0, total: 0 },
            missing: [],
            complete: false,
            complaint_options: [],
            questions: [],
            birth_report: null,
            danger_advisory: DANGER_ADVISORY
        };
    }

    async function getForPatient(patientId, appointmentId) {
        const gate = gateOpen(patientId);
        if (!gate.available) return closedShape(await loadBooking(patientId, appointmentId), gate);
        return present(await load(patientId, appointmentId));
    }

    function assertWritable(ctx) {
        if (!ctx.gate.available) throw new PreAnamnesaError('NOT_AVAILABLE', 403, 'Fitur ini belum dibuka.');
        if (!isActive(ctx.booking)) throw new PreAnamnesaError('INACTIVE', 409, 'Booking tidak aktif.');
        if (ctx.locked) throw new PreAnamnesaError('LOCKED', 409, 'Jawaban Anda sudah dibaca klinik.');
    }

    async function save(patientId, appointmentId, input) {
        const ctx = await load(patientId, appointmentId);
        assertWritable(ctx);
        const category = categoryOf(ctx.booking);
        const clean = rules.sanitize({ category, input });
        // A last period date in the future is not an answer (WIB calendar day compare on ISO strings).
        if (typeof clean.answers.hpht === 'string' && clean.answers.hpht !== 'lupa' && clean.answers.hpht > today()) delete clean.answers.hpht;
        const calc = { category, complaints: clean.complaints, answers: clean.answers, story: clean.story, known: ctx.known };
        const done = rules.progress(calc);
        const previousText = complaintTextOf(ctx.row);
        await db.query(
            `INSERT INTO patient_pre_anamnesa (patient_id, appointment_id, category, complaints, answers, story, danger_flags, progress_done, progress_total, catalog_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE category = VALUES(category), complaints = VALUES(complaints), answers = VALUES(answers),
                 story = VALUES(story), danger_flags = VALUES(danger_flags), progress_done = VALUES(progress_done),
                 progress_total = VALUES(progress_total), catalog_version = VALUES(catalog_version)`,
            [patientId, appointmentId, category, JSON.stringify(clean.complaints), JSON.stringify(clean.answers), clean.story,
                JSON.stringify(rules.dangerFlags(calc)), done.done, done.total, CATALOG_VERSION]
        );
        if (ctx.row && ctx.row.status === 'submitted') {
            await syncBookingComplaint(ctx.booking, previousText, { category, ...clean });
        }
        return getForPatient(patientId, appointmentId);
    }

    async function submit(patientId, appointmentId) {
        const ctx = await load(patientId, appointmentId);
        assertWritable(ctx);
        const state = present(ctx);
        if (!ctx.row || state.missing.length) {
            const err = new PreAnamnesaError('INCOMPLETE', 400, 'Masih ada pertanyaan yang belum dijawab.');
            err.missing = ctx.row ? state.missing : (state.missing.length ? state.missing : ['complaints']);
            throw err;
        }
        await db.query(
            `UPDATE patient_pre_anamnesa SET status = 'submitted', submitted_at = COALESCE(submitted_at, NOW()) WHERE appointment_id = ?`,
            [appointmentId]
        );
        await syncBookingComplaint(ctx.booking, complaintTextOf(ctx.row), ctx.row);
        return getForPatient(patientId, appointmentId);
    }

    async function proposalForRecord({ appointmentId, visitCategory, mrId }) {
        const row = await loadRow(appointmentId);
        if (!row || row.status !== 'submitted') return null;
        const bookingCategory = CATEGORIES.includes(row.category) ? row.category : 'obstetri';
        const known = await loadKnown(db, row.patient_id, { excludeMrId: mrId });
        const complaints = parseJson(row.complaints, []);
        const answers = parseJson(row.answers, {});
        const story = row.story || '';
        const proposal = rules.buildProposal({
            visitCategory: CATEGORIES.includes(visitCategory) ? visitCategory : bookingCategory,
            bookingCategory,
            complaints,
            answers,
            story,
            known
        });
        // Measured against the booking category the patient answered for, with earlier visits only.
        const clean = rules.sanitize({ category: bookingCategory, input: { complaints, answers, story } });
        const complete = rules.missing({ category: bookingCategory, ...clean, known }).length === 0;
        return { ...proposal, complete, complaint_text: complaintTextOf(row), id: row.id, submitted_at: row.submitted_at, reviewed_at: row.reviewed_at || null };
    }

    async function flagsForAppointments(appointmentIds) {
        const map = new Map();
        const ids = [...new Set((appointmentIds || []).filter(id => id !== null && id !== undefined))];
        if (!ids.length) return map;
        const [rows] = await db.query(
            `SELECT appointment_id, danger_flags FROM patient_pre_anamnesa WHERE status = 'submitted' AND appointment_id IN (?)`,
            [ids]
        );
        (rows || []).forEach(r => {
            const flags = parseJson(r.danger_flags, []);
            map.set(Number(r.appointment_id), { submitted: true, danger: Array.isArray(flags) && flags.length > 0 });
        });
        return map;
    }

    async function reminderTargets() {
        if (env.PRE_ANAMNESA_LIVE !== 'true') return [];
        const [rows] = await db.query(
            `SELECT a.id AS appointment_id, a.patient_id
               FROM sunday_appointments a
              WHERE a.appointment_date = DATE_ADD(CURDATE(), INTERVAL 1 DAY)
                AND a.booking_source = 'portal'
                AND a.status IN (${ACTIVE_SQL})
                AND NOT EXISTS (SELECT 1 FROM patient_pre_anamnesa p
                                 WHERE p.appointment_id = a.id AND (p.status = 'submitted' OR p.reminder_sent_at IS NOT NULL))
              ORDER BY a.id`
        );
        const pilot = pilotList();
        return (rows || [])
            .filter(r => !pilot.length || pilot.includes(String(r.patient_id)))
            .map(r => ({ appointment_id: r.appointment_id, patient_id: r.patient_id }));
    }

    async function markReminded(appointmentId) {
        const [rows] = await db.query(
            `SELECT id, patient_id, appointment_date, consultation_category, chief_complaint, status, booking_source
               FROM sunday_appointments WHERE id = ?`,
            [appointmentId]
        );
        const booking = rows && rows[0];
        if (!booking) return false;
        await db.query(
            `INSERT INTO patient_pre_anamnesa (patient_id, appointment_id, category, status, reminder_sent_at)
             VALUES (?, ?, ?, 'draft', NOW())
             ON DUPLICATE KEY UPDATE reminder_sent_at = NOW()`,
            [booking.patient_id, appointmentId, categoryOf(booking)]
        );
        return true;
    }

    // The form becomes mandatory once attendance is confirmed. Locking earlier would hide the Beranda
    // confirmation popup, and an unconfirmed booking expires at 14:00.
    async function pendingFor(patientId) {
        if (!gateOpen(patientId).available) return null;
        const [rows] = await db.query(
            `SELECT a.id AS appointment_id FROM sunday_appointments a
              WHERE a.patient_id = ? AND a.booking_source = 'portal'
                AND a.status = 'confirmed' AND a.appointment_date >= ?
                AND NOT EXISTS (SELECT 1 FROM patient_pre_anamnesa p WHERE p.appointment_id = a.id AND p.status = 'submitted')
                AND NOT EXISTS (SELECT 1 FROM sunday_clinic_records r WHERE r.appointment_id = a.id)
              ORDER BY a.appointment_date ASC, a.id ASC LIMIT 1`,
            [patientId, today()]
        );
        return rows && rows[0] ? { appointment_id: rows[0].appointment_id } : null;
    }

    return {
        availability, getForPatient, save, submit, proposalForRecord,
        flagsForAppointments, reminderTargets, markReminded, pendingFor
    };
}

module.exports = { createPreAnamnesaService, PreAnamnesaError, ACTIVE_STATUSES };
