'use strict';

// "konfirmasi_hadir" WhatsApp notice: every evening at 18:00 WIB each portal booking of tomorrow that
// still waits for attendance confirmation gets one short message. Sent one per second; a problem with
// one patient never stops the others and nothing here throws.


async function runKonfirmasiHadir({
    db,
    notifier,
    clinicStart,
    notDisabledSql,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    logger = require('../utils/logger')
} = {}) {
    const disabledSql = notDisabledSql || require('./appointmentScheduler').NOT_DISABLED_PRACTICE_DATE_SQL;
    const summary = { total: 0, sent: 0, skipped: 0, failed: 0 };
    let rows;
    try {
        [rows] = await db.query(
            `SELECT id, patient_id, DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date
               FROM sunday_appointments
              WHERE status = 'pending_confirmation'
                AND booking_source = 'portal'
                AND appointment_date = DATE_ADD(CURDATE(), INTERVAL 1 DAY)
                AND ${disabledSql}
              ORDER BY id`
        );
    } catch (error) {
        logger.warn(`[WhatsAppConfirmationNotice] query failed: ${error && error.message}`);
        return summary;
    }
    if (!rows || !rows.length) return summary;
    summary.total = rows.length;

    let jam;
    try {
        const { displayStart } = require('./ClinicStartTime');
        jam = 'pukul ' + displayStart(await clinicStart(rows[0].appointment_date));
    } catch (error) {
        logger.warn(`[WhatsAppConfirmationNotice] clinic start failed: ${error && error.message}`);
        summary.failed = rows.length;
        return summary;
    }

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        try {
            const result = await notifier.notify({
                patientId: row.patient_id,
                purpose: 'konfirmasi_hadir',
                refType: 'sunday_appointment',
                refId: row.id,
                values: { jam }
            });
            const status = result && result.status;
            if (status === 'sent') summary.sent++;
            else if (status === 'skipped') summary.skipped++;
            else summary.failed++;
        } catch (error) {
            summary.failed++;
            logger.warn(`[WhatsAppConfirmationNotice] booking ${row.id}: ${error && error.message}`);
        }
        if (i < rows.length - 1) {
            try { await sleep(1000); } catch (_e) { /* ignore */ }
        }
    }
    return summary;
}

module.exports = { runKonfirmasiHadir };
