'use strict';

/**
 * Kesehatan Saya stage 2: daily health reminders (screening, IUD/implant, HPV dose).
 * Off unless GYN_REMINDERS_LIVE === 'true' AND HEALTH_SCHEDULE_APPROVED. At most one reminder per
 * patient per run; a due date first seen in the past is recorded (sent_at NULL) and never reminded.
 * The reminder row is inserted BEFORE sending (unique key = no double send across processes).
 * Notification text never names a result or a staff note. Logs counts only.
 */

const rules = require('./PatientHealthEventRules');
const { HEALTH_SCHEDULE_APPROVED } = require('../constants/healthEvents');

const WINDOW_DAYS = 30;
const TITLE = 'Pengingat kesehatan';
const LINK = '/kesehatan-saya.html';

function pad(n) {
    return String(n).padStart(2, '0');
}

function localYmd(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(ymd, days) {
    const [y, m, d] = ymd.split('-').map(Number);
    return localYmd(new Date(y, m - 1, d + days));
}

function createHealthReminderJob({
    db,
    env = process.env,
    now = () => new Date(),
    cards,
    events,
    push,
    logger = console,
    approved = HEALTH_SCHEDULE_APPROVED
} = {}) {
    const cardService = () => cards || require('./PatientGynCards').getPatientGynCards();
    const pushService = () => push || require('./pushNotificationService');

    async function remindPatient(patientId, today, limit, totals) {
        const gyn = cardService();
        if (!gyn.availability(patientId).available) return;
        const result = await gyn.getCards(patientId);
        if (!result || !result.available) return; // pregnant or not available

        const items = rules.dueItems({ screening: result.screening, kb: result.kb, hpv: result.hpv })
            .slice()
            .sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0));
        if (!items.length) return;

        const [rows] = await db.query(
            `SELECT reminder_key, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date
               FROM patient_health_reminders WHERE patient_id = ?`,
            [patientId]
        );
        const known = new Set((rows || []).map((r) => `${r.reminder_key}|${r.due_date}`));
        let sentToday = false;

        for (const item of items) {
            if (known.has(`${item.key}|${item.due_date}`)) continue;
            if (item.due_date < today) {
                await db.query(
                    'INSERT IGNORE INTO patient_health_reminders (patient_id, reminder_key, due_date, sent_at) VALUES (?, ?, ?, NULL)',
                    [patientId, item.key, item.due_date]
                );
                totals.skipped_past += 1;
                continue;
            }
            if (item.due_date > limit) continue;
            if (sentToday) {
                totals.waiting += 1;
                continue;
            }
            const [claim] = await db.query(
                'INSERT IGNORE INTO patient_health_reminders (patient_id, reminder_key, due_date, sent_at) VALUES (?, ?, ?, NOW())',
                [patientId, item.key, item.due_date]
            );
            if (!claim || claim.affectedRows !== 1) continue; // another process took it
            sentToday = true;
            try {
                await db.query(
                    `INSERT INTO patient_notifications (patient_id, type, title, message, link, icon, icon_color)
                     VALUES (?, 'reminder', ?, ?, ?, 'fa fa-heartbeat', 'text-primary')`,
                    [patientId, TITLE, item.text, LINK]
                );
            } catch (error) {
                // Nothing reached the patient: free the claim so the next run retries.
                await db.query(
                    'DELETE FROM patient_health_reminders WHERE patient_id = ? AND reminder_key = ? AND due_date = ?',
                    [patientId, item.key, item.due_date]
                ).catch(() => {});
                sentToday = false;
                throw error;
            }
            totals.sent += 1;
            try {
                await pushService().sendToPatient(patientId, TITLE, item.text, { type: 'reminder', url: LINK });
            } catch (error) {
                logger.warn('[HealthReminders] push failed', { message: error.message });
            }
        }
    }

    async function run() {
        if (env.GYN_REMINDERS_LIVE !== 'true' || !approved) return { sent: 0, skipped: 'off' };
        const today = localYmd(now());
        const limit = addDays(today, WINDOW_DAYS);
        const totals = { patients: 0, sent: 0, skipped_past: 0, waiting: 0 };
        const [rows] = await db.query(
            'SELECT DISTINCT patient_id FROM patient_health_events WHERE voided_at IS NULL'
        );
        for (const row of rows || []) {
            totals.patients += 1;
            try {
                await remindPatient(row.patient_id, today, limit, totals);
            } catch (error) {
                logger.warn('[HealthReminders] patient failed', { message: error.message });
            }
        }
        logger.info('[HealthReminders] run', totals);
        return totals;
    }

    return { run };
}

let shared;
async function runHealthReminders() {
    if (!shared) {
        shared = createHealthReminderJob({ db: require('../db'), logger: require('../utils/logger') });
    }
    return shared.run();
}

module.exports = { createHealthReminderJob, runHealthReminders };
