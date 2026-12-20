'use strict';

/**
 * Daily push + bell asking patients to answer the pregnancy report question (spec
 * 2026-12-20-pregnancy-birth-details-prompt-design.md, "Push + bell").
 *
 * - Off unless PREGNANCY_REPORT_PUSH_LIVE === 'true' (one log line, no query).
 * - Who is pushed = exactly whom the portal pop up asks: PatientPregnancyReportService.status() must answer ask:true.
 *   Group 1 (ongoing pregnancies) first, then group 2 (ended pregnancies to complete, only while its own gate is open).
 * - Once per cycle: group 1 = its snooze date (or 'first'), group 2 = 'complete' (once per pregnancy).
 *   The pregnancy_report_pushes row is claimed (INSERT IGNORE, unique pregnancy_id + cycle_key) BEFORE sending,
 *   so two runs or two processes never send twice. A failed send is counted, never retried.
 * - At most MAX_PER_RUN claims per run. Text never names an outcome (bell message '', push body = the title).
 *   Logs hold counts, pregnancy ids and error codes; a failing status() check also logs the patientId.
 */

const { toDateString } = require('./PregnancyEnd');
const { isBirthDetailsOpen } = require('./PatientPregnancyReportService');
const { WINDOW_YEARS } = require('./PatientBirthDetailsRules');

const TITLE = 'Mohon lengkapi data persalinan Ibu';
const LINK = '/patient-menu.html';
const MAX_PER_RUN = 100;
const COMPLETE_CYCLE = 'complete';
const FIRST_CYCLE = 'first';

function createPregnancyReportPushJob({
    db,
    env = process.env,
    now = () => new Date(),
    report,
    push,
    logger = console
} = {}) {
    const reportService = () => report || require('./PatientPregnancyReportService')
        .createPatientPregnancyReportService({ db, now, env, logger });
    const pushService = () => push || require('./pushNotificationService');

    /** Newest ongoing row per patient (sequence, then id), in first-seen patient order. */
    function newestOngoingByPatient(rows) {
        const byPatient = new Map();
        for (const row of rows || []) {
            const key = String(row.patient_id);
            const current = byPatient.get(key);
            const newer = current
                && ((Number(row.sequence) - Number(current.sequence)) || (Number(row.id) - Number(current.id))) > 0;
            if (!current || newer) {
                byPatient.set(key, row);
            }
        }
        return byPatient;
    }

    async function sendOne(patientId, pregnancyId, cycleKey, totals) {
        const [claim] = await db.query(
            'INSERT IGNORE INTO pregnancy_report_pushes (pregnancy_id, patient_id, cycle_key) VALUES (?, ?, ?)',
            [pregnancyId, patientId, cycleKey]
        );
        if (!claim || claim.affectedRows !== 1) {
            totals.already += 1;
            return;
        }
        totals.claimed += 1;
        try {
            await db.query(
                `INSERT INTO patient_notifications (patient_id, type, title, message, link)
                 VALUES (?, 'system', ?, ?, ?)`,
                [patientId, TITLE, '', LINK]
            );
        } catch (error) {
            // Claim stays: a failed send is never retried.
            totals.failed += 1;
            logger.warn('[PregnancyReportPush] bell failed', { pregnancyId, code: error.code || error.name });
            return;
        }
        totals.sent += 1;
        try {
            const result = await pushService().sendToPatient(patientId, TITLE, TITLE, { type: 'system', url: LINK });
            if (result && result.success === false) totals.push_failed += 1;
        } catch (error) {
            totals.push_failed += 1;
            logger.warn('[PregnancyReportPush] push failed', { pregnancyId, code: error.code || error.name });
        }
        await db.query(
            'UPDATE pregnancy_report_pushes SET sent_at = NOW() WHERE pregnancy_id = ? AND cycle_key = ?',
            [pregnancyId, cycleKey]
        ).catch(error => logger.warn('[PregnancyReportPush] sent_at update failed', { pregnancyId, code: error.code || error.name }));
    }

    async function handlePatient(patientId, ongoingRow, totals) {
        let status;
        try {
            status = await reportService().status(patientId);
        } catch (error) {
            totals.errors += 1;
            logger.warn('[PregnancyReportPush] status failed', { patientId, code: error.code || error.name });
            return;
        }
        if (!status || status.ask !== true) {
            totals.not_asked += 1;
            return;
        }
        if (status.kind === 'complete' && status.pregnancy_id) {
            await sendOne(patientId, status.pregnancy_id, COMPLETE_CYCLE, totals);
            return;
        }
        if (status.kind === 'ongoing' && ongoingRow) {
            const cycle = toDateString(ongoingRow.report_snoozed_until) || FIRST_CYCLE;
            await sendOne(patientId, ongoingRow.id, cycle, totals);
            return;
        }
        totals.not_asked += 1;
    }

    async function run() {
        if (env.PREGNANCY_REPORT_PUSH_LIVE !== 'true') {
            logger.info('[PregnancyReportPush] off (PREGNANCY_REPORT_PUSH_LIVE is not true)');
            return { sent: 0, skipped: 'off' };
        }
        const totals = { patients: 0, claimed: 0, sent: 0, already: 0, not_asked: 0, failed: 0, push_failed: 0, errors: 0, skipped: 0 };
        const seen = new Set();
        const full = () => totals.claimed >= MAX_PER_RUN;

        // Group 1: ongoing pregnancies.
        const [ongoingRows] = await db.query(
            `SELECT id, patient_id, sequence, report_snoozed_until
               FROM pregnancies WHERE status = 'ongoing'
              ORDER BY patient_id, sequence, id`
        );
        const ongoing = newestOngoingByPatient(ongoingRows);
        for (const [patientId, row] of ongoing) {
            if (full()) break;
            seen.add(patientId);
            totals.patients += 1;
            await handlePatient(row.patient_id, row, totals);
        }

        // Group 2: ended pregnancies with missing birth details (coarse filter; status() decides exactly).
        if (!full() && env.BIRTH_DETAILS_PROMPT_LIVE === 'true') {
            const [endedRows] = await db.query(
                `SELECT DISTINCT patient_id
                   FROM pregnancies
                  WHERE status = 'ended' AND patient_birth_report_at IS NULL
                    AND (outcome = 'unknown'
                         OR (outcome IN ('lahir_hidup', 'lahir_mati')
                             AND (delivery_place IS NULL OR TRIM(delivery_place) = ''
                                  OR delivery_method IS NULL OR TRIM(delivery_method) = '')))
                    AND COALESCE(ended_on, hpl, DATE_ADD(hpht, INTERVAL 280 DAY))
                        >= DATE_SUB(CURDATE(), INTERVAL ${Number(WINDOW_YEARS)} YEAR) - INTERVAL 2 DAY
                  ORDER BY patient_id`
            );
            for (const row of endedRows || []) {
                if (full()) break;
                const patientId = String(row.patient_id);
                if (seen.has(patientId)) continue;
                seen.add(patientId);
                if (!isBirthDetailsOpen(row.patient_id, env)) {
                    totals.skipped += 1;
                    continue;
                }
                totals.patients += 1;
                await handlePatient(row.patient_id, null, totals);
            }
        }

        logger.info('[PregnancyReportPush] run', totals);
        return totals;
    }

    return { run };
}

let shared;
async function runPregnancyReportPush() {
    if (!shared) {
        shared = createPregnancyReportPushJob({ db: require('../db'), logger: require('../utils/logger') });
    }
    return shared.run();
}

module.exports = { createPregnancyReportPushJob, runPregnancyReportPush, TITLE, LINK, MAX_PER_RUN };
