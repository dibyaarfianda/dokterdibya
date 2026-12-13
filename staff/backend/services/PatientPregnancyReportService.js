'use strict';

/**
 * Patient-reported end of pregnancy (portal) and reopening a wrong report (dokter/bidan).
 * Only ever updates an existing `pregnancies` row; never inserts one, never writes
 * birth_congratulations or pregnancy_outcomes. Dates are local 'YYYY-MM-DD' strings.
 *
 * Errors: PatientReportError (400/404/409). reopen's role check reuses assertCanClose from
 * PregnancyEpisodeService, whose PregnancyEpisodeError(403) propagates unchanged.
 */

const defaultLogger = require('../utils/logger');
const { datingOf, dayNumber } = require('./CurrentPregnancy');
const { toDateString } = require('./PregnancyEnd');
const { assertCanClose } = require('./PregnancyEpisodeService');
const { MIN_DAYS_SINCE_HPHT } = require('./BirthSignals');
const { createBirthSignalService } = require('./BirthSignalService');
const { ACTIVE_STATUSES } = require('./PreAnamnesaService');
const { POSTNATAL_COMPLAINT } = require('../constants/preAnamnesaCatalog');
const rules = require('./PatientPregnancyReportRules');

const { PatientReportError, isPastHpl, shouldAsk, snoozeUntil, normalizePatientReport } = rules;

const STALE_MESSAGE = 'Data kehamilan sudah berubah. Muat ulang halaman.';
const NOT_PATIENT_REPORT_MESSAGE = 'Hanya laporan pasien yang dapat dibuka kembali';
const NOT_NEWEST_MESSAGE = 'Hanya kehamilan terakhir yang dapat dibuka kembali';
const HAS_ONGOING_MESSAGE = 'Pasien sudah punya kehamilan berjalan';

const SELECT_ALL = 'SELECT * FROM pregnancies WHERE patient_id = ? ORDER BY sequence ASC, id ASC';

// Columns cleared when a patient report is reopened (status/flags are set explicitly below).
const REOPEN_NULL_COLUMNS = [
    'outcome', 'ended_on', 'ga_weeks_at_end', 'delivery_method', 'delivery_indication',
    'delivery_place', 'babies', 'term', 'kuretase', 'complications', 'complication_notes'
];

function actorId(actor) {
    if (!actor || typeof actor !== 'object') return null;
    const id = actor.id !== undefined ? actor.id : (actor.user_id !== undefined ? actor.user_id : actor.new_id);
    return id === undefined || id === null ? null : String(id).slice(0, 64);
}

function pad(n) {
    return String(n).padStart(2, '0');
}

/** Local calendar day of a Date (server runs in WIB); never toISOString. */
function localDateString(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function newestOngoing(rows) {
    const ongoing = rows.filter(r => r.status === 'ongoing');
    ongoing.sort((a, b) => (Number(b.sequence) - Number(a.sequence)) || (Number(b.id) - Number(a.id)));
    return ongoing[0] || null;
}

/** JSON column (parsed, text or null) -> array. */
function complaintList(value) {
    if (Array.isArray(value)) return value;
    try {
        const list = JSON.parse(value);
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
}

function createPatientPregnancyReportService({ db, now = () => new Date(), logger = defaultLogger }) {
    const today = () => localDateString(now());
    const signals = createBirthSignalService({ db, now });

    /** For status(): a failing SC check counts as "no", so the portal asks by the HPL rule alone. */
    async function scPassedOrFalse(row) {
        try {
            return await signals.scPassed(db, row);
        } catch (error) {
            logger.warn('[PatientPregnancyReport] SC check failed, using the HPL rule', { pregnancyId: row.id, code: error.code || error.name });
            return false;
        }
    }

    /** At 20 weeks or later, her pre-visit form (draft or sent) for an active booking says "after delivery". */
    async function hasPostnatalForm(conn, patientId, row, todayStr) {
        const dating = datingOf(row);
        if (!dating || dayNumber(todayStr) - dayNumber(dating.hpht) < MIN_DAYS_SINCE_HPHT) return false;
        const [forms] = await conn.query(
            `SELECT f.complaints, a.status AS appointment_status, a.appointment_date
               FROM patient_pre_anamnesa f
               JOIN sunday_appointments a ON a.id = f.appointment_id
              WHERE f.patient_id = ? AND a.patient_id = ?`,
            [patientId, patientId]
        );
        return (forms || []).some(f => ACTIVE_STATUSES.includes(f.appointment_status)
            && (toDateString(f.appointment_date) || '') >= todayStr
            && complaintList(f.complaints).includes(POSTNATAL_COMPLAINT));
    }

    /**
     * May she report now? Decided from stored data only, never from the request. A snooze only silences the
     * question; it never blocks her answer, so it is ignored here. A failing check throws (500, not the
     * "data changed" 409), so the page keeps what she typed.
     */
    async function canReport(conn, patientId, row, todayStr) {
        if (isPastHpl(row, todayStr)) return true;
        return await signals.scPassed(conn, { ...row, report_snoozed_until: null })
            || hasPostnatalForm(conn, patientId, row, todayStr);
    }

    async function withTransaction(work) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const result = await work(conn);
            await conn.commit();
            return result;
        } catch (err) {
            try { await conn.rollback(); } catch (e) { /* keep original error */ }
            throw err;
        } finally {
            conn.release();
        }
    }

    // Own read (no lock): loadCurrentPregnancies does not select report_snoozed_until.
    async function status(patientId) {
        const [rows] = await db.query(SELECT_ALL, [patientId]);
        const row = newestOngoing(rows || []);
        if (!row) return { ask: false, hpht: null, reason: null };
        const todayStr = today();
        let reason = null;
        if (isPastHpl(row, todayStr)) {
            if (shouldAsk(row, todayStr)) reason = 'hpl';
        } else if (await scPassedOrFalse(row)) {
            reason = 'sc';
        }
        const dating = datingOf(row);
        return { ask: reason !== null, hpht: dating ? dating.hpht : null, reason };
    }

    async function submit(patientId, body) {
        return withTransaction(async conn => {
            const [rows] = await conn.query(`${SELECT_ALL} FOR UPDATE`, [patientId]);
            const row = newestOngoing(rows || []);
            const todayStr = today();
            if (!row || !(await canReport(conn, patientId, row, todayStr))) throw new PatientReportError(409, STALE_MESSAGE);

            if (body && body.answer === 'masih_hamil') {
                await conn.query('UPDATE pregnancies SET report_snoozed_until = ? WHERE id = ?', [snoozeUntil(todayStr), row.id]);
                return { snoozed: true };
            }

            const { hpht } = datingOf(row);
            const { cols } = normalizePatientReport(body, { hpht, today: todayStr, patientId });
            const keys = Object.keys(cols);
            const [res] = await conn.query(
                `UPDATE pregnancies SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND status = 'ongoing'`,
                [...keys.map(k => cols[k]), row.id]
            );
            if (res && res.affectedRows === 0) throw new PatientReportError(409, STALE_MESSAGE);
            return { closed: true };
        });
    }

    async function reopen(patientId, pregnancyId, actor) {
        assertCanClose(actor);
        return withTransaction(async conn => {
            const [rows] = await conn.query(`${SELECT_ALL} FOR UPDATE`, [patientId]);
            const list = rows || [];
            const target = list.find(r => String(r.id) === String(pregnancyId));
            if (!target) throw new PatientReportError(404, 'Kehamilan tidak ditemukan');
            if (Number(target.ended_by_patient) !== 1 || target.status !== 'ended') {
                throw new PatientReportError(409, NOT_PATIENT_REPORT_MESSAGE);
            }
            if (list.some(r => r.status === 'ongoing')) throw new PatientReportError(409, HAS_ONGOING_MESSAGE);
            const newest = list[list.length - 1]; // SELECT_ALL orders sequence ASC, id ASC
            if (String(newest.id) !== String(target.id)) {
                throw new PatientReportError(409, NOT_NEWEST_MESSAGE);
            }

            await conn.query(
                `UPDATE pregnancies SET ${REOPEN_NULL_COLUMNS.map(c => `${c} = NULL`).join(', ')},
                        status = 'ongoing', ended_by_patient = 0, needs_review = 0, review_reason = NULL,
                        report_snoozed_until = ?, updated_by = ?
                  WHERE id = ? AND status = 'ended' AND ended_by_patient = 1`,
                [snoozeUntil(today()), actorId(actor), target.id]
            );
            return { pregnancy_id: target.id };
        });
    }

    return { status, submit, reopen };
}

module.exports = { createPatientPregnancyReportService };
