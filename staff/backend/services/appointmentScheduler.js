/**
 * Appointment Scheduler Service
 * Handles auto-confirm and auto-complete for appointments
 */

const cron = require('node-cron');
const db = require('../db');
const logger = require('../utils/logger');
const { validateSundayClinicSchema } = require('./SundayClinicSchemaValidator');

// Hospital locations that require auto-confirm after 2 hours
const AUTO_CONFIRM_LOCATIONS = [
    'klinik_private',
    'rsia_melinda',
    'rsud_gambiran',
    'rs_bhayangkara'
];

/**
 * Auto-confirm appointments after 2 hours for specific hospital locations
 * Runs every 15 minutes
 */
function startAutoConfirmScheduler() {
    // Run every 15 minutes: */15 * * * *
    cron.schedule('*/15 * * * *', async () => {
        try {
            logger.info('[Scheduler] Running auto-confirm job...');

            // Find appointments that are:
            // 1. Status = 'scheduled' (not yet confirmed)
            // 2. Hospital location in AUTO_CONFIRM_LOCATIONS
            // 3. Created more than 2 hours ago
            const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);

            const [pendingAppointments] = await db.query(
                `SELECT id, patient_name, hospital_location, appointment_date, appointment_time, created_at
                 FROM appointments
                 WHERE status = 'scheduled'
                 AND hospital_location IN (?, ?, ?, ?)
                 AND created_at <= ?`,
                [...AUTO_CONFIRM_LOCATIONS, twoHoursAgo]
            );

            if (pendingAppointments.length === 0) {
                logger.info('[Scheduler] No appointments to auto-confirm');
                return;
            }

            // Update all eligible appointments to confirmed
            const appointmentIds = pendingAppointments.map(apt => apt.id);
            await db.query(
                `UPDATE appointments
                 SET status = 'confirmed', updated_at = NOW()
                 WHERE id IN (?)`,
                [appointmentIds]
            );

            logger.info(`[Scheduler] Auto-confirmed ${pendingAppointments.length} appointments`, {
                count: pendingAppointments.length,
                appointments: pendingAppointments.map(apt => ({
                    id: apt.id,
                    patient: apt.patient_name,
                    location: apt.hospital_location,
                    created_at: apt.created_at
                }))
            });

        } catch (error) {
            logger.error('[Scheduler] Error in auto-confirm job:', error);
        }
    });

    logger.info('[Scheduler] Auto-confirm scheduler started (runs every 15 minutes)');
}

/**
 * Auto-complete appointment when payment is marked as paid
 * This is called directly from the billing route, not scheduled
 */
async function autoCompleteOnPayment(appointmentId, billingNumber) {
    try {
        logger.info(`[Scheduler] Auto-completing appointment ${appointmentId} for billing ${billingNumber}`);

        // Update appointment status to completed
        const [result] = await db.query(
            `UPDATE appointments
             SET status = 'completed', updated_at = NOW()
             WHERE id = ? AND status != 'completed'`,
            [appointmentId]
        );

        if (result.affectedRows > 0) {
            logger.info(`[Scheduler] Appointment ${appointmentId} auto-completed successfully`);
            return { success: true, message: 'Appointment auto-completed' };
        } else {
            logger.warn(`[Scheduler] Appointment ${appointmentId} already completed or not found`);
            return { success: false, message: 'Appointment already completed or not found' };
        }

    } catch (error) {
        logger.error('[Scheduler] Error auto-completing appointment:', error);
        throw error;
    }
}

/**
 * Find appointment by patient ID and billing date
 * Used when we have billing info but not direct appointment ID
 */
async function findAndCompleteAppointmentByBilling(patientId, billingDate) {
    try {
        logger.info(`[Scheduler] Finding appointment for patient ${patientId} on ${billingDate}`);

        // Find the most recent appointment for this patient on this date
        const [appointments] = await db.query(
            `SELECT id, patient_name, appointment_date, status
             FROM appointments
             WHERE patient_id = ?
             AND appointment_date = ?
             AND status IN ('scheduled', 'confirmed')
             ORDER BY created_at DESC
             LIMIT 1`,
            [patientId, billingDate]
        );

        if (appointments.length === 0) {
            logger.warn(`[Scheduler] No matching appointment found for patient ${patientId} on ${billingDate}`);
            return { success: false, message: 'No matching appointment found' };
        }

        const appointment = appointments[0];
        return await autoCompleteOnPayment(appointment.id, 'N/A');

    } catch (error) {
        logger.error('[Scheduler] Error finding and completing appointment:', error);
        throw error;
    }
}

/**
 * Generate a unique 6-character alphanumeric code
 */
function generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Removed I, O, 0, 1 for clarity
    let code = '';
    for (let i = 0; i < 6; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
}

/**
 * Auto-generate public registration code at midnight WIB
 * Runs daily at 00:00 WIB (server timezone is WIB)
 */
function startPublicCodeScheduler() {
    // Run at 00:00 WIB (midnight) - server uses WIB timezone
    cron.schedule('0 0 * * *', async () => {
        try {
            logger.info('[Scheduler] Running auto-generate public code job...');

            // Invalidate all previous public codes
            await db.query(
                `UPDATE registration_codes SET status = 'expired' WHERE is_public = 1 AND status = 'active'`
            );

            // Generate unique code
            let code;
            let isUnique = false;
            let attempts = 0;

            while (!isUnique && attempts < 10) {
                code = generateCode();
                const [existing] = await db.query(
                    'SELECT id FROM registration_codes WHERE code = ?',
                    [code]
                );
                if (existing.length === 0) {
                    isUnique = true;
                }
                attempts++;
            }

            if (!isUnique) {
                logger.error('[Scheduler] Failed to generate unique public code after 10 attempts');
                return;
            }

            // Set expiration to next midnight (00:00 WIB)
            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() + 1); // Tomorrow
            expiresAt.setHours(0, 0, 0, 0); // Midnight

            // Insert public code
            await db.query(
                `INSERT INTO registration_codes (code, is_public, created_by, expires_at)
                 VALUES (?, 1, ?, ?)`,
                [code, 'system-scheduler', expiresAt]
            );

            logger.info('[Scheduler] Auto-generated public registration code', {
                code,
                expiresAt: expiresAt.toISOString()
            });

        } catch (error) {
            logger.error('[Scheduler] Error in auto-generate public code job:', error);
        }
    });

    logger.info('[Scheduler] Public code auto-generation scheduler started (runs daily at 00:00 WIB)');
}

/**
 * Manually trigger public code generation (for testing)
 */
async function generatePublicCodeNow() {
    try {
        logger.info('[Scheduler] Manual public code generation triggered...');

        // Invalidate all previous public codes
        await db.query(
            `UPDATE registration_codes SET status = 'expired' WHERE is_public = 1 AND status = 'active'`
        );

        // Generate unique code
        let code;
        let isUnique = false;
        let attempts = 0;

        while (!isUnique && attempts < 10) {
            code = generateCode();
            const [existing] = await db.query(
                'SELECT id FROM registration_codes WHERE code = ?',
                [code]
            );
            if (existing.length === 0) {
                isUnique = true;
            }
            attempts++;
        }

        if (!isUnique) {
            throw new Error('Failed to generate unique code');
        }

        // Set expiration to next midnight (00:00 WIB)
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 1); // Tomorrow
        expiresAt.setHours(0, 0, 0, 0); // Midnight

        // Insert public code
        await db.query(
            `INSERT INTO registration_codes (code, is_public, created_by, expires_at)
             VALUES (?, 1, ?, ?)`,
            [code, 'system-scheduler', expiresAt]
        );

        logger.info('[Scheduler] Manual public code generated', { code, expiresAt });
        return { success: true, code, expiresAt };

    } catch (error) {
        logger.error('[Scheduler] Error in manual public code generation:', error);
        throw error;
    }
}

/**
 * Send daily surgery reminders at 21:00 WIB (9 PM)
 * Notifies about tomorrow's surgeries
 */
function startSurgeryReminderScheduler() {
    cron.schedule('0 21 * * *', async () => {
        try {
            logger.info('[Scheduler] Running daily surgery reminder job...');
            const docboardPush = require('./DocBoardPushService');
            const result = await docboardPush.sendDailyReminders();
            logger.info('[Scheduler] Surgery reminder job completed', result);
        } catch (error) {
            logger.error('[Scheduler] Error in surgery reminder job:', error);
        }
    });

    logger.info('[Scheduler] Surgery reminder scheduler started (runs daily at 21:00 WIB)');
}

let docBoardAlarmJobRunning = false;

/**
 * Dispatch user-created DocBoard agenda alarms every minute.
 * The database claim in DocBoardAlarmService keeps delivery idempotent.
 */
function startDocBoardAlarmScheduler() {
    cron.schedule('* * * * *', async () => {
        if (docBoardAlarmJobRunning) {
            logger.warn('[Scheduler] Previous DocBoard alarm job is still running');
            return;
        }

        docBoardAlarmJobRunning = true;
        try {
            const docboardAlarms = require('./DocBoardAlarmService');
            await docboardAlarms.dispatchDueAlarms();
        } catch (error) {
            logger.error('[Scheduler] Error in DocBoard alarm job:', error);
        } finally {
            docBoardAlarmJobRunning = false;
        }
    }, {
        timezone: 'Asia/Jakarta'
    });

    logger.info('[Scheduler] DocBoard alarm scheduler started (runs every minute, Asia/Jakarta)');
}

let liveQueueAutoOpenRunning = false;

/**
 * Open the patient live queue 60 minutes before the first booked session (every minute check).
 */
function startLiveQueueAutoOpenJob() {
    cron.schedule('* * * * *', async () => {
        if (liveQueueAutoOpenRunning) return;
        liveQueueAutoOpenRunning = true;
        try {
            const LiveQueueAutoToggle = require('./LiveQueueAutoToggle');
            const result = await LiveQueueAutoToggle.runAutoOpen();
            if (result.opened || result.reason === 'schema_missing') {
                logger.info('[Scheduler] Live queue auto-open', result);
            }
        } catch (error) {
            logger.error('[Scheduler] Error in live queue auto-open job:', error);
        } finally {
            liveQueueAutoOpenRunning = false;
        }
    }, {
        timezone: 'Asia/Jakarta'
    });

    logger.info('[Scheduler] Live queue auto-open job started (runs every minute, Asia/Jakarta)');
}

/**
 * Cleanup old policy log entries daily at 03:00 WIB
 */
function startPolicyLogCleanupScheduler() {
    cron.schedule('0 3 * * *', async () => {
        try {
            logger.info('[Scheduler] Running policy log cleanup...');
            const commandCenter = require('./DocBoardCommandCenter');
            const result = await commandCenter.cleanupPolicyLog(false);
            await commandCenter.logCleanupAudit('system', 'policy_log', 'real', result);
            logger.info('[Scheduler] Policy log cleanup completed', result);
        } catch (error) {
            logger.error('[Scheduler] Policy log cleanup error:', error);
        }
    });

    logger.info('[Scheduler] Policy log cleanup scheduler started (runs daily at 03:00 WIB)');
}

/**
 * Cleanup old rule execution log entries daily at 03:15 WIB
 */
function startRuleExecCleanupScheduler() {
    cron.schedule('15 3 * * *', async () => {
        try {
            logger.info('[Scheduler] Running rule execution log cleanup...');
            const commandCenter = require('./DocBoardCommandCenter');
            const result = await commandCenter.cleanupRuleExecutions(false);
            await commandCenter.logCleanupAudit('system', 'rule_executions', 'real', result);
            logger.info('[Scheduler] Rule execution log cleanup completed', result);
        } catch (error) {
            logger.error('[Scheduler] Rule execution log cleanup error:', error);
        }
    });

    logger.info('[Scheduler] Rule execution log cleanup scheduler started (runs daily at 03:15 WIB)');
}

/**
 * Persist daily metrics snapshot at 23:55 WIB
 */
function startDailyMetricsScheduler() {
    cron.schedule('55 23 * * *', async () => {
        try {
            logger.info('[Scheduler] Persisting daily metrics...');
            const commandCenter = require('./DocBoardCommandCenter');
            const result = await commandCenter.persistDailyMetrics();
            logger.info('[Scheduler] Daily metrics persisted', result);
        } catch (error) {
            logger.error('[Scheduler] Daily metrics persist error:', error);
        }
    });

    logger.info('[Scheduler] Daily metrics scheduler started (runs daily at 23:55 WIB)');
}

/**
 * Ensure sunday_appointments schema has confirmation columns
 */
async function ensureSundayConfirmationSchema() {
    return validateSundayClinicSchema();
        // MariaDB/MySQL ENUM cannot be easily checked — safe to run ALTER even if value exists
            // Already has the value or different schema — non-fatal
}

// Closed klinik privat dates (Kelola Jadwal → tanggal libur) get no confirmation popup or expiry
const NOT_DISABLED_PRACTICE_DATE_SQL = `NOT EXISTS (
                       SELECT 1 FROM disabled_practice_dates dpd
                       WHERE dpd.disabled_date = sunday_appointments.appointment_date
                         AND (dpd.location IS NULL OR dpd.location = 'klinik_privat'))`;
const { runKonfirmasiHadir } = require('./WhatsAppConfirmationNotice');

/**
 * Daily at 18:00 WIB for tomorrow and 07:00 WIB for today — enable the
 * in-app confirmation popup for every booking that requires confirmation.
 */
function startPracticeConfirmationSender() {
    async function enablePracticeConfirmationPopup(targetDateSql, scheduleLabel) {
        try {
            logger.info(`[Scheduler] Enabling practice confirmation popup (${scheduleLabel})...`);

            const [result] = await db.query(
                `UPDATE sunday_appointments
                 SET confirmation_popup_enabled_at = COALESCE(confirmation_popup_enabled_at, NOW())
                 WHERE status = 'pending_confirmation'
                   AND appointment_date = ${targetDateSql}
                   AND ${NOT_DISABLED_PRACTICE_DATE_SQL}`
            );

            logger.info(`[Scheduler] Practice confirmation popup enabled for ${result.affectedRows || 0} appointment(s)`);
        } catch (error) {
            logger.error('[Scheduler] Error enabling practice confirmation popup:', error);
        }
    }

    cron.schedule('0 18 * * *', async () => {
        await enablePracticeConfirmationPopup('DATE_ADD(CURDATE(), INTERVAL 1 DAY)', 'previous day 18:00');
        try {
            const { getClinicStart } = require('./ClinicStartTime');
            const { getPatientWhatsAppNotifier } = require('./PatientWhatsAppNotifier');
            const summary = await runKonfirmasiHadir({
                db,
                notifier: getPatientWhatsAppNotifier(),
                clinicStart: getClinicStart,
                notDisabledSql: NOT_DISABLED_PRACTICE_DATE_SQL,
                logger
            });
            if (summary.total) logger.info(`[Scheduler] WhatsApp attendance notices: ${JSON.stringify(summary)}`);
        } catch (error) {
            logger.error('[Scheduler] WhatsApp attendance notices failed:', error);
        }
    }, { timezone: 'Asia/Jakarta' });

    cron.schedule('0 7 * * *', async () => {
        await enablePracticeConfirmationPopup('CURDATE()', 'practice day 07:00');
    }, { timezone: 'Asia/Jakarta' });

    logger.info('[Scheduler] Practice confirmation popup scheduler started (runs daily at 18:00 and 07:00 WIB)');
}

const NO_CONFIRMATION_REASON = 'Tidak konfirmasi kehadiran sebelum klinik mulai';
let practiceExpiryRunning = false;

/**
 * Expire unconfirmed (pending_confirmation) bookings once the clinic start time
 * of their date has been reached. Rows of an earlier date (WIB) are closed with
 * the same reason but without a patient notice: such a booking may be months old.
 */
async function runPracticeConfirmationExpiry({
    now = new Date(),
    db: database = db,
    clinicStart,
    notify,
    logger: log = logger
} = {}) {
    const { getClinicStart, hasClinicStarted, displayStart, todayWib } = require('./ClinicStartTime');
    // Strict: a settings read error skips this run instead of expiring by default times.
    const startOf = clinicStart || ((date) => getClinicStart(date, { strict: true }));
    const sendNotification = notify || require('../routes/patient-notifications').createPatientNotification;

    const [pending] = await database.query(
        `SELECT id, patient_id, patient_name, session, slot_number,
                DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date
         FROM sunday_appointments
         WHERE status = 'pending_confirmation'
           AND appointment_date <= CURDATE()
           AND ${NOT_DISABLED_PRACTICE_DATE_SQL}`
    );
    if (!pending.length) return { cancelled: 0 };

    const today = todayWib(now);
    const startByDate = new Map();
    const cancelledAppointments = [];
    let silentlyClosed = 0;
    for (const appointment of pending) {
        try {
            const date = appointment.appointment_date;
            const isPastDate = date < today;
            let start = null;
            if (!isPastDate) {
                if (!startByDate.has(date)) {
                    try {
                        startByDate.set(date, await startOf(date));
                    } catch (e) {
                        startByDate.set(date, null);
                        log.warn(`[Scheduler] Expiry skipped ${date} this run: clinic start unavailable (${(e && e.code) || 'error'})`);
                    }
                }
                start = startByDate.get(date);
                if (!start || !hasClinicStarted(date, start, now)) continue;
            }

            const [result] = await database.query(
                `UPDATE sunday_appointments
                 SET status = 'cancelled',
                     cancelled_by = 'system',
                     cancellation_reason = ?,
                     cancelled_at = NOW()
                 WHERE id = ?
                   AND status = 'pending_confirmation'`,
                [NO_CONFIRMATION_REASON, appointment.id]
            );
            if (result.affectedRows !== 1) continue;
            if (isPastDate) silentlyClosed += 1;
            else cancelledAppointments.push({ ...appointment, start });
        } catch (e) {
            // One bad row or date must not lose the notices of rows already cancelled; the next run retries this one.
            log.warn(`[Scheduler] Expiry skipped appointment ${appointment.id}: ${(e && e.code) || 'error'}`);
        }
    }

    if (silentlyClosed > 0) {
        log.info(`[Scheduler] Practice confirmation expiry: ${silentlyClosed} old unconfirmed booking(s) of past dates closed without a notice`);
    }
    const total = cancelledAppointments.length + silentlyClosed;
    if (!total) return { cancelled: 0 };

    for (const apt of cancelledAppointments) {
        try {
            const sessionLabel = apt.session === 1 ? 'Pagi' :
                                apt.session === 2 ? 'Siang' :
                                apt.session === 3 ? 'Sore' : `Sesi ${apt.session}`;
            await sendNotification({
                patient_id: apt.patient_id,
                type: 'appointment',
                title: 'Jadwal Hangus — Tidak Ada Konfirmasi',
                message: `Slot Anda (${sessionLabel}, nomor ${apt.slot_number}) hangus karena tidak ada konfirmasi kehadiran sebelum klinik mulai pukul ${displayStart(apt.start)} WIB. Silakan hubungi staff klinik jika memerlukan bantuan.`,
                link: '/riwayat-kunjungan.html',
                icon: 'fa fa-times-circle',
                icon_color: 'text-danger'
            });
        } catch (e) {
            log.warn('[Scheduler] Failed to notify expired patient:', e.message);
        }
    }

    try {
        const realtimeSync = require('../realtime-sync');
        realtimeSync.broadcastToStaff('booking:slots_released', {
            count: total,
            reason: 'Practice confirmation expiry job'
        });
    } catch (rtErr) {
        log.warn('[Scheduler] Failed to broadcast slot release:', rtErr.message);
    }

    if (cancelledAppointments.length) {
        log.info(`[Scheduler] Practice confirmation expiry job: ${cancelledAppointments.length} appointments cancelled`);
    }
    return { cancelled: total };
}

/**
 * Every minute (WIB) — expire unconfirmed bookings whose clinic start has passed.
 */
function startPracticeConfirmationExpiryJob() {
    cron.schedule('* * * * *', async () => {
        if (practiceExpiryRunning) return;
        practiceExpiryRunning = true;
        try {
            await runPracticeConfirmationExpiry();
        } catch (error) {
            logger.error('[Scheduler] Error in practice confirmation expiry job:', error);
        } finally {
            practiceExpiryRunning = false;
        }
    }, { timezone: 'Asia/Jakarta' });

    logger.info('[Scheduler] Practice confirmation expiry job started (runs every minute, expires at the clinic start time)');
}

/**
 * Mark past bookings that were never attended as no_show.
 * A booking counts as attended when a visit record is linked to it, or the
 * same patient has a visit record created on the appointment date.
 * Never notifies the patient. Returns the number of rows updated.
 */
async function markPastBookingsNoShow() {
    const [result] = await db.query(
        `UPDATE sunday_appointments sa
         SET sa.status = 'no_show', sa.updated_at = NOW()
         WHERE sa.appointment_date < CURDATE()
           AND sa.status IN ('confirmed', 'pending')
           AND NOT EXISTS (
               SELECT 1 FROM sunday_clinic_records scr
               WHERE scr.appointment_id = sa.id
           )
           AND NOT EXISTS (
               SELECT 1 FROM sunday_clinic_records scr
               WHERE scr.patient_id = sa.patient_id
                 AND DATE(scr.created_at) = sa.appointment_date
           )`
    );
    return result.affectedRows;
}

/**
 * Daily at 00:30 WIB — mark unattended past bookings as no_show.
 */
function startNoShowJob() {
    cron.schedule('30 0 * * *', async () => {
        try {
            const count = await markPastBookingsNoShow();
            logger.info(`[Scheduler] No-show job marked ${count} booking(s)`);
        } catch (error) {
            logger.error('[Scheduler] Error in no-show job:', error);
        }
    }, { timezone: 'Asia/Jakarta' });

    logger.info('[Scheduler] No-show job started (runs daily at 00:30 WIB)');
}

const PRE_ANAMNESA_REMINDER_TITLE = 'Lengkapi anamnesa sebelum kunjungan besok';
let defaultPreAnamnesaService = null;

/**
 * Day-before reminder for the patient pre-visit anamnesa (spec 9.5): one portal notification + push
 * per portal booking for tomorrow that has no submitted form and no earlier reminder. Gate and
 * pilot list are applied by service.reminderTargets(). One failing patient never stops the loop;
 * a booking is marked reminded only after its notification was stored.
 * cron passes its own argument (a Date); anything that is not an options object means defaults.
 */
async function sendPreAnamnesaReminders(options) {
    const opts = options && typeof options === 'object' && !(options instanceof Date) ? options : {};
    let service = opts.service;
    if (!service) {
        if (!defaultPreAnamnesaService) {
            const { createPreAnamnesaService } = require('./PreAnamnesaService');
            defaultPreAnamnesaService = createPreAnamnesaService({ db });
        }
        service = defaultPreAnamnesaService;
    }
    const notify = opts.notify || require('../routes/patient-notifications').createPatientNotification;
    const summary = { targets: 0, sent: 0, failed: 0 };
    let targets = [];
    try {
        targets = await service.reminderTargets();
    } catch (error) {
        logger.error('[Scheduler] Pre-anamnesa reminder targets failed:', error.message);
        return summary;
    }
    summary.targets = targets.length;
    for (const target of targets) {
        try {
            const result = await notify({
                patient_id: target.patient_id,
                type: 'system',
                title: PRE_ANAMNESA_REMINDER_TITLE,
                message: '',
                push_body: PRE_ANAMNESA_REMINDER_TITLE,
                link: `/siapkan-kunjungan.html?booking=${target.appointment_id}`,
                icon: 'fa fa-clipboard-list',
                popup_on_open: false,
                send_push: true
            });
            if (result && result.success === false) throw new Error(result.error || 'notification not stored');
            await service.markReminded(target.appointment_id);
            summary.sent += 1;
        } catch (error) {
            summary.failed += 1;
            logger.warn('[Scheduler] Pre-anamnesa reminder failed', { appointmentId: target.appointment_id, message: error.message });
        }
    }
    if (summary.targets) logger.info('[Scheduler] Pre-anamnesa reminders', summary);
    return summary;
}

function startPreAnamnesaReminderJob() {
    cron.schedule('5 18 * * *', sendPreAnamnesaReminders, { timezone: 'Asia/Jakarta' });
    logger.info('[Scheduler] Pre-anamnesa reminder job started (runs daily at 18:05 WIB; PRE_ANAMNESA_LIVE gated)');
}

/**
 * Kartu Darurat: summaries of visits edited after the resume (off unless the chronology and its AI are open).
 */
function startEmergencyTimelineSweep() {
    cron.schedule('40 3 * * *', async () => {
        try {
            const { runEmergencyTimelineSweep } = require('./EmergencyTimelineSweep');
            await runEmergencyTimelineSweep();
        } catch (error) {
            logger.error('[Scheduler] Emergency card chronology error:', error);
        }
    }, { timezone: 'Asia/Jakarta' });
}

function startHealthReminderJob() {
    cron.schedule('30 7 * * *', async () => {
        try {
            const { runHealthReminders } = require('./HealthReminderJob');
            await runHealthReminders();
        } catch (error) {
            logger.warn('[Scheduler] Health reminders failed:', error.message);
        }
    }, { timezone: 'Asia/Jakarta' });
    logger.info('[Scheduler] Health reminder job started (daily 07:30 WIB; GYN_REMINDERS_LIVE gated)');
}

function startPregnancyReportPushJob() {
    cron.schedule('0 10 * * *', async () => {
        try {
            const { runPregnancyReportPush } = require('./PregnancyReportPushJob');
            await runPregnancyReportPush();
        } catch (error) {
            logger.warn('[Scheduler] Pregnancy report push failed:', error.message);
        }
    }, { timezone: 'Asia/Jakarta' });
    logger.info('[Scheduler] Pregnancy report push job started (daily 10:00 WIB; PREGNANCY_REPORT_PUSH_LIVE gated)');
}

/**
 * Seed the attendance confirmation announcement (runs once, idempotent)
 */
async function ensureAttendanceAnnouncementSeeded() {
    try {
        const TITLE = 'Konfirmasi Kehadiran Wajib untuk Jadwal Minggu';
        const [existing] = await db.query(
            'SELECT id FROM announcements WHERE title = ? LIMIT 1',
            [TITLE]
        );
        if (existing.length > 0) return;

        await db.query(
            `INSERT INTO announcements (title, message, created_by, created_by_name, priority, status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                TITLE,
                'Mulai sekarang, dikarenakan sering terjadi blocking jadwal namun pasien tidak dapat hadir, setiap jadwal praktek hari Minggu memerlukan konfirmasi kehadiran melalui popup di aplikasi.\n\nCara konfirmasi:\n- Buka aplikasi setelah popup konfirmasi aktif\n- Popup diaktifkan Sabtu pukul 18:00 WIB dan diperbarui lagi Minggu pukul 07:00 WIB\n- Pilih "Datang" jika akan hadir\n- Pilih "Batal" jika tidak dapat hadir\n\nBatas waktu konfirmasi: sebelum klinik mulai (jam mulai sesi pertama) pada hari praktik.\n\nJika belum konfirmasi sebelum klinik mulai, jadwal akan dibatalkan otomatis. Silakan hubungi staff klinik jika memerlukan bantuan.\n\nTerima kasih atas pengertiannya.',
                'system',
                'dr. Dibya Arfianda, SpOG, M.Ked.Klin.',
                'important',
                'active'
            ]
        );
        logger.info('[Scheduler] Attendance confirmation announcement seeded');
    } catch (err) {
        logger.warn('[Scheduler] Could not seed announcement:', err.message);
    }
}

let whatsAppReminderJobs = null;
const whatsAppJobRunning = {};

function getWhatsAppReminderJobs() {
    if (!whatsAppReminderJobs) {
        const { createWhatsAppReminderJobs } = require('./WhatsAppReminderJobs');
        whatsAppReminderJobs = createWhatsAppReminderJobs();
    }
    return whatsAppReminderJobs;
}

/**
 * WhatsApp patient reminders (Meta Cloud API), each gated by an env flag
 * that is read at run time: janji H-1 (18:00), kontrol H-3 (09:00).
 * The old 07:00 janji belum konfirmasi job is gone: konfirmasi_hadir replaces it.
 */
function startWhatsAppReminderScheduler() {
    const defs = [
        { name: 'janjiH1', expression: '0 18 * * *', flag: 'WA_REMINDER_JANJI_ENABLED', run: 'runJanjiH1' },
        { name: 'kontrolH3', expression: '0 9 * * *', flag: 'WA_REMINDER_KONTROL_ENABLED', run: 'runKontrolH3' }
    ];

    defs.forEach(({ name, expression, flag, run }) => {
        cron.schedule(expression, async () => {
            if (process.env[flag] !== 'true') return;
            if (whatsAppJobRunning[name]) return;
            whatsAppJobRunning[name] = true;
            try {
                const result = await getWhatsAppReminderJobs()[run]();
                logger.info(`[Scheduler] WhatsApp ${name} result`, result);
            } catch (err) {
                logger.error(`[Scheduler] WhatsApp ${name} failed:`, err.message);
            } finally {
                whatsAppJobRunning[name] = false;
            }
        }, { timezone: 'Asia/Jakarta' });
    });

    logger.info('[Scheduler] WhatsApp reminder scheduler started (18:00 janji H-1, 09:00 kontrol H-3 WIB; env-flag gated)');
}

let whatsAppBroadcastRunning = false;

/**
 * WhatsApp announcement broadcast: sends queued rows inside the daily budget and
 * 08:00-20:00 WIB. tick() returns at once while WA_ANNOUNCE_LIVE is not 'true'.
 */
// Pesan WhatsApp: the text of a patient message is kept 183 days; the row stays.
function startWhatsAppInboxPurgeJob() {
    cron.schedule('30 3 * * *', async () => {
        try {
            const { createWhatsAppInbox } = require('./WhatsAppInbox');
            const result = await createWhatsAppInbox({ db }).purgeOldText();
            if (result.cleared > 0) logger.info(`[Scheduler] WhatsApp inbox: text of ${result.cleared} old messages cleared`);
        } catch (err) {
            logger.error(`[Scheduler] WhatsApp inbox purge failed code=${(err && err.code) || 'unknown'}`);
        }
    }, { timezone: 'Asia/Jakarta' });
}

function startWhatsAppBroadcastJob() {
    cron.schedule('* * * * *', async () => {
        if (whatsAppBroadcastRunning) return;
        whatsAppBroadcastRunning = true;
        try {
            const { getWhatsAppBroadcast } = require('./WhatsAppBroadcast');
            await getWhatsAppBroadcast().tick();
        } catch (err) {
            logger.error('[Scheduler] WhatsApp broadcast tick failed:', err.message);
        } finally {
            whatsAppBroadcastRunning = false;
        }
    }, { timezone: 'Asia/Jakarta' });
}

/**
 * Initialize all schedulers
 */
function initSchedulers() {
    logger.info('[Scheduler] Initializing appointment schedulers...');
    startAutoConfirmScheduler();
    startPublicCodeScheduler();
    startSurgeryReminderScheduler();
    startDocBoardAlarmScheduler();
    startLiveQueueAutoOpenJob();
    startPolicyLogCleanupScheduler();
    startRuleExecCleanupScheduler();
    startDailyMetricsScheduler();
    startPracticeConfirmationSender();
    startPracticeConfirmationExpiryJob();
    startNoShowJob();
    startPreAnamnesaReminderJob();
    startHealthReminderJob();
    startEmergencyTimelineSweep();
    startPregnancyReportPushJob();
    startWhatsAppReminderScheduler();
    startWhatsAppBroadcastJob();
    startWhatsAppInboxPurgeJob();

    // Run async migrations + seed (non-blocking)
    ensureSundayConfirmationSchema().catch(err =>
        logger.error('[Scheduler] Schema migration failed:', err)
    );
    ensureAttendanceAnnouncementSeeded().catch(err =>
        logger.error('[Scheduler] Announcement seed failed:', err)
    );

    logger.info('[Scheduler] All appointment schedulers initialized');
}

module.exports = {
    NOT_DISABLED_PRACTICE_DATE_SQL,
    initSchedulers,
    autoCompleteOnPayment,
    findAndCompleteAppointmentByBilling,
    generatePublicCodeNow,
    markPastBookingsNoShow,
    sendPreAnamnesaReminders,
    runPracticeConfirmationExpiry,
    NO_CONFIRMATION_REASON,
    AUTO_CONFIRM_LOCATIONS
};
