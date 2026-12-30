/**
 * Patient Notifications Routes
 * Handles notification management for patients
 */

const express = require('express');
const router = express.Router();
const db = require('../db');
const { validateOperationalSchemaScope } = require('../services/OperationalSchemaValidator');
const { verifyPatientToken } = require('../middleware/auth');
const { mergeInfoFeed } = require('../services/PatientInfoFeed');

let queueReminderSchemaReady = false;

// The reminder comes when this many patients are left before her (user decision 30 Dec 2026, was 2).
const DEFAULT_THRESHOLD_AHEAD = 3;

function getDefaultQueueReminderSettings() {
    return {
        enabled: true,
        threshold_ahead: DEFAULT_THRESHOLD_AHEAD,
        background_push_enabled: true,
        last_notified_signature: null,
        last_notified_at: null
    };
}

async function ensureQueueReminderSchema() {
    return validateOperationalSchemaScope('patientNotifications');
}

async function getQueueReminderSettings(patientId) {
    await ensureQueueReminderSchema();

    const [rows] = await db.query(
        `SELECT patient_id, enabled, threshold_ahead, background_push_enabled,
                last_notified_signature, last_notified_at
         FROM patient_queue_reminder_settings
         WHERE patient_id = ?
         LIMIT 1`,
        [patientId]
    );

    const row = rows[0];
    if (!row) {
        const defaults = getDefaultQueueReminderSettings();
        await db.query(
            `INSERT IGNORE INTO patient_queue_reminder_settings
                (patient_id, enabled, threshold_ahead, background_push_enabled)
             VALUES (?, ?, ?, ?)`,
            [
                patientId,
                defaults.enabled ? 1 : 0,
                defaults.threshold_ahead,
                defaults.background_push_enabled ? 1 : 0
            ]
        );
        return defaults;
    }

    return {
        enabled: Boolean(row.enabled),
        threshold_ahead: Number(row.threshold_ahead) || DEFAULT_THRESHOLD_AHEAD,
        background_push_enabled: Boolean(row.background_push_enabled),
        last_notified_signature: row.last_notified_signature || null,
        last_notified_at: row.last_notified_at || null
    };
}

async function saveQueueReminderSettings(patientId, settings) {
    await ensureQueueReminderSchema();

    const enabled = settings.enabled ? 1 : 0;
    const thresholdAhead = Math.min(10, Math.max(1, Number(settings.threshold_ahead) || DEFAULT_THRESHOLD_AHEAD));
    const backgroundPushEnabled = settings.background_push_enabled ? 1 : 0;

    await db.query(
        `INSERT INTO patient_queue_reminder_settings
            (patient_id, enabled, threshold_ahead, background_push_enabled)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            enabled = VALUES(enabled),
            threshold_ahead = VALUES(threshold_ahead),
            background_push_enabled = VALUES(background_push_enabled),
            updated_at = CURRENT_TIMESTAMP`,
        [patientId, enabled, thresholdAhead, backgroundPushEnabled]
    );

    return getQueueReminderSettings(patientId);
}

/**
 * Reminder settings for the given patients. A patient without a saved row gets
 * the defaults (on, 3 patients ahead); only an explicit "off" excludes her.
 */
async function listActiveQueueReminderSettings(patientIds) {
    await ensureQueueReminderSchema();

    if (!Array.isArray(patientIds) || patientIds.length === 0) {
        return [];
    }

    const uniquePatientIds = Array.from(new Set(patientIds.filter(Boolean)));
    if (uniquePatientIds.length === 0) {
        return [];
    }

    const placeholders = uniquePatientIds.map(() => '?').join(',');
    const [rows] = await db.query(
        `SELECT patient_id, enabled, threshold_ahead, background_push_enabled,
                last_notified_signature, last_notified_at
         FROM patient_queue_reminder_settings
         WHERE patient_id IN (${placeholders})`,
        uniquePatientIds
    );

    const saved = new Set(rows.map((row) => String(row.patient_id)));
    const withoutRow = uniquePatientIds
        .filter((patientId) => !saved.has(String(patientId)))
        .map((patientId) => ({ patient_id: patientId, ...getDefaultQueueReminderSettings() }));

    const active = rows.filter((row) => Number(row.enabled) && Number(row.background_push_enabled));

    return active.concat(withoutRow).map((row) => ({
        patient_id: row.patient_id,
        enabled: Boolean(row.enabled),
        threshold_ahead: Number(row.threshold_ahead) || DEFAULT_THRESHOLD_AHEAD,
        background_push_enabled: Boolean(row.background_push_enabled),
        last_notified_signature: row.last_notified_signature || null,
        last_notified_at: row.last_notified_at || null
    }));
}

async function markQueueReminderTriggered(patientId, signature) {
    await ensureQueueReminderSchema();

    await db.query(
        `INSERT INTO patient_queue_reminder_settings
            (patient_id, last_notified_signature, last_notified_at)
         VALUES (?, ?, NOW())
         ON DUPLICATE KEY UPDATE
            last_notified_signature = VALUES(last_notified_signature),
            last_notified_at = VALUES(last_notified_at),
            updated_at = CURRENT_TIMESTAMP`,
        [patientId, signature]
    );
}

/**
 * GET /api/patient-notifications/queue-reminder-settings
 * Get persistent queue reminder settings for current patient.
 */
router.get('/queue-reminder-settings', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        const settings = await getQueueReminderSettings(patientId);
        res.json({ success: true, settings });
    } catch (error) {
        console.error('Error fetching queue reminder settings:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil pengaturan reminder antrian' });
    }
});

/**
 * PUT /api/patient-notifications/queue-reminder-settings
 * Save persistent queue reminder settings for current patient.
 */
router.put('/queue-reminder-settings', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const settings = await saveQueueReminderSettings(patientId, {
            enabled: req.body?.enabled,
            threshold_ahead: req.body?.threshold_ahead,
            background_push_enabled: req.body?.background_push_enabled
        });

        res.json({ success: true, settings });
    } catch (error) {
        console.error('Error saving queue reminder settings:', error);
        res.status(500).json({ success: false, message: 'Gagal menyimpan pengaturan reminder antrian' });
    }
});

/**
 * GET /api/patient-notifications
 * Get notifications for current patient
 */
router.get('/', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { limit = 20, offset = 0, unread_only = false } = req.query;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        let query = `
            SELECT * FROM patient_notifications
            WHERE patient_id = ?
        `;
        const params = [patientId];

        if (unread_only === 'true' || unread_only === true) {
            query += ' AND is_read = 0';
        }

        query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
        params.push(parseInt(limit), parseInt(offset));

        const [notifications] = await db.query(query, params);

        // Get unread count
        const [countResult] = await db.query(
            'SELECT COUNT(*) as count FROM patient_notifications WHERE patient_id = ? AND is_read = 0',
            [patientId]
        );

        res.json({
            success: true,
            notifications,
            unread_count: countResult[0].count
        });

    } catch (error) {
        console.error('Error fetching patient notifications:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil notifikasi' });
    }
});

const POPUP_MAX_AGE_DAYS = 7;
const BILL_POPUP_PREFIX = '/riwayat-kunjungan.html?tagihan=';

// True when a pop up links to a Klinik Privat bill of this patient that no longer waits for payment.
async function billPopupIsStale(link, patientId) {
    const text = String(link || '');
    if (text.indexOf(BILL_POPUP_PREFIX) !== 0) return false;
    const query = new URLSearchParams(text.slice(text.indexOf('?') + 1));
    const mrId = query.get('tagihan') || '';
    const additionalId = /^[0-9]{1,12}$/.test(query.get('tambahan') || '') ? query.get('tambahan') : '';
    const [bills] = additionalId
        ? await db.query(
            `SELECT status FROM sunday_clinic_additional_billings
             WHERE id = ? AND mr_id = ? AND patient_id = ? LIMIT 1`,
            [additionalId, mrId, patientId]
        )
        : await db.query(
            'SELECT status FROM sunday_clinic_billings WHERE mr_id = ? AND patient_id = ? LIMIT 1',
            [mrId, patientId]
        );
    const bill = bills && bills[0];
    return !bill || bill.status !== 'confirmed';
}

router.get('/popup-pending', verifyPatientToken, async (req, res) => {
    const patientId = req.patient?.patientId || req.patient?.id;
    if (!patientId) return res.status(401).json({ success: false, message: 'Patient not authenticated' });
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    try {
        // Pop ups older than POPUP_MAX_AGE_DAYS are never shown (they piled up while this route was
        // blocked by the patient route whitelist until 2026-12-10).
        const [rows] = await db.query(
            `SELECT id, title, message, link FROM patient_notifications
             WHERE patient_id = ? AND popup_on_open = 1 AND popup_dismissed_at IS NULL
               AND created_at >= NOW() - INTERVAL ${POPUP_MAX_AGE_DAYS} DAY
             ORDER BY created_at ASC, id ASC LIMIT 20`,
            [patientId]
        );
        let notification = null;
        for (const row of rows || []) {
            if (await billPopupIsStale(row.link, patientId)) {
                // A Klinik Privat bill that is paid, cancelled or gone: close its pop up for good.
                await db.query(
                    `UPDATE patient_notifications SET popup_dismissed_at = NOW()
                     WHERE id = ? AND patient_id = ? AND popup_dismissed_at IS NULL`,
                    [row.id, patientId]
                );
                continue;
            }
            notification = row;
            break;
        }
        res.json({ success: true, notification });
    } catch (error) {
        console.error('Error fetching patient popup:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil pop up pasien' });
    }
});

router.post('/:id/dismiss-popup', verifyPatientToken, async (req, res) => {
    const patientId = req.patient?.patientId || req.patient?.id;
    if (!patientId) return res.status(401).json({ success: false, message: 'Patient not authenticated' });
    try {
        const [result] = await db.query(
            `UPDATE patient_notifications SET popup_dismissed_at = NOW()
             WHERE id = ? AND patient_id = ? AND popup_on_open = 1 AND popup_dismissed_at IS NULL`,
            [req.params.id, patientId]
        );
        res.json({ success: true, dismissed: result.affectedRows > 0 });
    } catch (error) {
        console.error('Error dismissing patient popup:', error);
        res.status(500).json({ success: false, message: 'Gagal menutup pop up pasien' });
    }
});

/**
 * GET /api/patient-notifications/count
 * Get unread notification count for badge
 */
router.get('/count', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const [countResult] = await db.query(
            'SELECT COUNT(*) as count FROM patient_notifications WHERE patient_id = ? AND is_read = 0',
            [patientId]
        );

        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        res.json({
            success: true,
            count: countResult[0].count
        });

    } catch (error) {
        console.error('Error fetching patient notification count:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil jumlah notifikasi' });
    }
});

/**
 * GET /api/patient-notifications/with-announcements
 * Get notifications combined with active announcements
 */
router.get('/with-announcements', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { limit = 20 } = req.query;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        // Get patient notifications
        const [notifications] = await db.query(`
            SELECT 
                id,
                type,
                title,
                message,
                link,
                icon,
                icon_color,
                is_read,
                created_at,
                'notification' as source
            FROM patient_notifications
            WHERE patient_id = ?
            ORDER BY created_at DESC
            LIMIT ?
        `, [patientId, parseInt(limit)]);

        // Get active announcements
        const [announcements] = await db.query(`
            SELECT
                id,
                'announcement' as type,
                title,
                SUBSTRING(message, 1, 200) as message,
                message as full_message,
                NULL as link,
                CASE priority
                    WHEN 'urgent' THEN 'fa fa-exclamation-triangle'
                    WHEN 'important' THEN 'fa fa-exclamation-circle'
                    ELSE 'fa fa-bullhorn'
                END as icon,
                CASE priority
                    WHEN 'urgent' THEN 'text-danger'
                    WHEN 'important' THEN 'text-warning'
                    ELSE 'text-info'
                END as icon_color,
                0 as is_read,
                created_at,
                'announcement' as source
            FROM announcements
            WHERE status = 'active'
            ORDER BY
                CASE priority
                    WHEN 'urgent' THEN 1
                    WHEN 'important' THEN 2
                    ELSE 3
                END,
                created_at DESC
            LIMIT ?
        `, [parseInt(limit)]);

        // Combine and sort by date; an announcement already sent to this
        // patient as a notification is shown once (the notification copy).
        const combined = mergeInfoFeed(notifications, announcements, limit);

        // Get unread count
        const [countResult] = await db.query(
            'SELECT COUNT(*) as count FROM patient_notifications WHERE patient_id = ? AND is_read = 0',
            [patientId]
        );

        res.json({
            success: true,
            items: combined,
            unread_count: countResult[0].count
        });

    } catch (error) {
        console.error('Error fetching patient notifications with announcements:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data' });
    }
});

/**
 * POST /api/patient-notifications/:id/read
 * Mark a notification as read
 */
router.post('/:id/read', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        await db.query(
            'UPDATE patient_notifications SET is_read = 1, read_at = NOW() WHERE id = ? AND patient_id = ?',
            [id, patientId]
        );

        res.json({ success: true, message: 'Notifikasi ditandai sudah dibaca' });

    } catch (error) {
        console.error('Error marking patient notification as read:', error);
        res.status(500).json({ success: false, message: 'Gagal menandai notifikasi' });
    }
});

/**
 * POST /api/patient-notifications/mark-read-by-link
 * Mark notifications as read by matching link field
 * Used when patient opens a document page (album-usg, hasil-lab, dokumen-medis)
 */
router.post('/mark-read-by-link', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { link } = req.body;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        if (!link) {
            return res.status(400).json({ success: false, message: 'Link is required' });
        }

        const [result] = await db.query(
            'UPDATE patient_notifications SET is_read = 1, read_at = NOW() WHERE patient_id = ? AND link = ? AND is_read = 0',
            [patientId, link]
        );

        res.json({ success: true, marked: result.affectedRows });

    } catch (error) {
        console.error('Error marking notifications by link:', error);
        res.status(500).json({ success: false, message: 'Gagal menandai notifikasi' });
    }
});

/**
 * POST /api/patient-notifications/read-all
 * Mark all notifications as read
 */
router.post('/read-all', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        await db.query(
            'UPDATE patient_notifications SET is_read = 1, read_at = NOW() WHERE patient_id = ? AND is_read = 0',
            [patientId]
        );

        res.json({ success: true, message: 'Semua notifikasi ditandai sudah dibaca' });

    } catch (error) {
        console.error('Error marking all patient notifications as read:', error);
        res.status(500).json({ success: false, message: 'Gagal menandai semua notifikasi' });
    }
});

// Helper function to create patient notification (for use in other modules)
async function createPatientNotification({
    patient_id,
    type = 'system',
    title,
    message,
    link = null,
    icon = 'fa fa-bell',
    icon_color = 'text-primary',
    popup_on_open = false,
    send_push = true,
    // Optional push text when the stored message is empty or differs (defaults to message).
    push_body = null
}) {
    try {
        const [result] = popup_on_open
            ? await db.query(`
                INSERT INTO patient_notifications (patient_id, type, title, message, link, icon, icon_color, popup_on_open)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1)
            `, [patient_id, type, title, message, link, icon, icon_color])
            : await db.query(`
                INSERT INTO patient_notifications (patient_id, type, title, message, link, icon, icon_color)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `, [patient_id, type, title, message, link, icon, icon_color]);

        // Broadcast notification via Socket.IO for real-time updates (web)
        try {
            const realtimeSync = require('../realtime-sync');
            realtimeSync.broadcastPatientNotification({
                id: result.insertId,
                patient_id,
                type,
                title,
                message,
                link,
                icon,
                icon_color
            });
        } catch (broadcastError) {
            console.warn('Failed to broadcast Socket.IO notification:', broadcastError.message);
        }

        // Send push notification to all patient devices (Web Push + FCM)
        try {
            if (send_push) {
                const pushService = require('../services/pushNotificationService');
                pushService.sendToPatient(patient_id, title, push_body || message, {
                    notification_id: String(result.insertId),
                    type: type,
                    link: link || '',
                    url: link || '/patient-menu.html'
                }).then(function(delivery) {
                    if (!delivery.success || delivery.failed) console.warn('Push notification delivery incomplete:', { notification_id: result.insertId, sent: delivery.sent, failed: delivery.failed });
                }).catch(function(err) {
                    console.warn('Push notification send failed:', err.message);
                });
            }
        } catch (pushError) {
            console.warn('Failed to send push notification:', pushError.message);
        }

        return { success: true, id: result.insertId };
    } catch (error) {
        console.error('Error creating patient notification:', error);
        return { success: false, error: error.message };
    }
}

module.exports = router;
module.exports.createPatientNotification = createPatientNotification;
module.exports.getQueueReminderSettings = getQueueReminderSettings;
module.exports.saveQueueReminderSettings = saveQueueReminderSettings;
module.exports.listActiveQueueReminderSettings = listActiveQueueReminderSettings;
module.exports.markQueueReminderTriggered = markQueueReminderTriggered;
