'use strict';

const {
    db,
    logger,
    normalizeMrId,
    createPatientNotification,
    listActiveQueueReminderSettings,
    markQueueReminderTriggered,
    realtimeSync,
    getSessionSettings,
    getSessionLabel,
    getSlotTime,
    getGmt7DayWindow,
    summarizeMedifySyncStatus,
    QUEUE_CACHE_TTL_MS,
    queueTodayCache
} = require('./shared');
const { getSessionSettingsVersion, getSessionBreak, getCachedSessionSettings } = require('../booking-session-settings');
const { isWalkIn } = require('../WalkInBooking');
const { estimateCallTimes, isScreeningLikely } = require('../QueueCallEstimate');

/**
 * The cached payload stores slot_time already computed from booking_settings,
 * so it must also be dropped when those settings change.
 */
function isQueueTodayCacheFresh(todayStr) {
    return queueTodayCache.key === todayStr
        && queueTodayCache.expiresAt > Date.now()
        && !!queueTodayCache.payload
        && queueTodayCache.settingsVersion === getSessionSettingsVersion();
}

// ==================== CHECK EXISTING RECORD ====================


// ==================== PATIENT PORTAL - PUBLIC QUEUE ====================

/**
 * Mask a patient name for privacy: first letter + ***
 */
function maskPatientName(name) {
    if (!name) return 'Pasien';
    const trimmed = name.trim();
    return trimmed.charAt(0).toUpperCase() + '***';
}

/**
 * Name shown in the patient queue: the viewer's own rows show their full
 * booking name, every other row stays masked.
 */
function publicQueueName(apt, viewerPatientId) {
    const ownName = String(apt.patient_name || '').trim();
    const isOwn = viewerPatientId != null && apt.patient_id != null
        && String(apt.patient_id) === String(viewerPatientId);
    return isOwn && ownName ? ownName : maskPatientName(apt.patient_name);
}

/**
 * Compute a simplified queue status for patient-facing display.
 * Prefers the explicit queue_status column when available.
 */
function computeQueueStatus(apt) {
    // Use explicit 5-stage status if present
    if (apt.queue_status && apt.queue_status !== 'menunggu') return apt.queue_status;
    // Fallback to legacy 3-stage logic for old records without queue_status
    if (apt.status === 'completed') return 'selesai_periksa';
    if (apt.record_status === 'completed') return 'selesai_periksa';
    if (apt.mr_id) return 'anamnesa';
    return 'menunggu';
}

function isQueueClosedStatus(status) {
    return status === 'selesai_periksa' || status === 'lunas' || status === 'selesai';
}

/**
 * Patients ahead of each walk-in: every unfinished slotted patient of the day
 * plus the unfinished walk-ins with a lower id. Slotted patients never count
 * walk-ins. Returns a Map of appointment id -> patients ahead (walk-ins only).
 */
function walkInPatientsAhead(rows) {
    const open = (row) => !isQueueClosedStatus(computeQueueStatus(row));
    const slottedOpen = rows.filter((row) => !isWalkIn(row) && open(row)).length;
    const walkIns = rows.filter((row) => isWalkIn(row));
    const result = new Map();
    for (const row of walkIns) {
        const lowerOpen = walkIns.filter((other) => Number(other.id) < Number(row.id) && open(other)).length;
        result.set(row.id, slottedOpen + lowerOpen);
    }
    return result;
}

async function loadTodayQueueForReminderChecks() {
    const { dateStr: todayStr, startDateTime: todayStart, endDateTime: tomorrowStart } = getGmt7DayWindow();
    const [rows] = await db.query(
        `SELECT
            sa.patient_id,
            sa.appointment_date,
            sa.session,
            sa.slot_number,
            sa.booking_source,
            COALESCE(scr1.queue_status, scr2.queue_status) as queue_status
         FROM sunday_appointments sa
         LEFT JOIN sunday_clinic_records scr1
                        ON scr1.id = (
                                SELECT scrx.id
                                FROM sunday_clinic_records scrx
                                WHERE scrx.appointment_id = sa.id
                                ORDER BY scrx.created_at DESC, scrx.id DESC
                                LIMIT 1
                        )
         LEFT JOIN sunday_clinic_records scr2
                        ON scr2.id = (
                                SELECT scry.id
                                FROM sunday_clinic_records scry
                                WHERE scry.patient_id = sa.patient_id
                                  AND scry.appointment_id IS NULL
                                  AND scry.created_at >= ?
                                  AND scry.created_at < ?
                                ORDER BY scry.created_at DESC, scry.id DESC
                                LIMIT 1
                        )
         WHERE sa.appointment_date = ?
           AND sa.status IN ('pending_confirmation', 'confirmed', 'completed')
         ORDER BY sa.session IS NULL, sa.session ASC, sa.slot_number ASC, sa.id ASC`,
        [todayStart, tomorrowStart, todayStr]
    );

    // Walk-ins have no session or slot: they get no queue-near reminder and
    // must not form a "session 0" group.
    return {
        dateStr: todayStr,
        queue: rows.filter((row) => !isWalkIn(row)).map((row) => ({
            patient_id: row.patient_id,
            appointment_date: row.appointment_date,
            session: Number(row.session),
            slot_number: Number(row.slot_number),
            queue_status: row.queue_status || 'menunggu'
        }))
    };
}

const REMINDER_LEAD_MINUTES = 60;

/**
 * Sessions whose patients may be reminded now: from 60 minutes before the
 * session starts (WIB). A session without a configured start time is allowed.
 */
async function loadRemindableSessions(sessions) {
    const active = await getSessionSettings();
    const settings = getCachedSessionSettings() || active || [];
    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const nowMinute = wib.getUTCHours() * 60 + wib.getUTCMinutes();
    return new Set(sessions.filter((session) => {
        const setting = settings.find((item) => Number(item.session) === session);
        const [hour, minute] = String(setting?.startTime || '').split(':').map(Number);
        if (!Number.isFinite(hour) || !Number.isFinite(minute)) return true;
        return nowMinute >= hour * 60 + minute - REMINDER_LEAD_MINUTES;
    }));
}

async function processQueueReminderNotifications() {
    try {
        if (!createPatientNotification || !listActiveQueueReminderSettings || !markQueueReminderTriggered) {
            return;
        }

        // The reminder sends patients to the live queue, so it stays silent while that is closed.
        const [[flags]] = await db.query('SELECT is_queue_visible FROM clinic_queue_settings WHERE id = 1');
        if (!queueFlags(flags).is_queue_visible) {
            return;
        }

        const { dateStr, queue } = await loadTodayQueueForReminderChecks();
        if (!Array.isArray(queue) || queue.length === 0) {
            return;
        }
        const remindable = await loadRemindableSessions([...new Set(queue.map((item) => item.session))]);

        const patientIds = queue.map((item) => item.patient_id).filter(Boolean);
        const settingsRows = await listActiveQueueReminderSettings(patientIds);

        if (!settingsRows.length) {
            return;
        }

        for (const settings of settingsRows) {
            const patientQueueItem = queue.find((item) => item.patient_id === settings.patient_id);
            if (!patientQueueItem || !remindable.has(patientQueueItem.session)) {
                continue;
            }

            if (patientQueueItem.queue_status === 'diperiksa' || isQueueClosedStatus(patientQueueItem.queue_status)) {
                continue;
            }

            // Every unfinished patient of the day before her, earlier sessions included: the same
            // count as the Beranda panel (patient-queue-view.js homeProgress) and antrian.html.
            const aheadCount = queue.filter((item) => (
                (item.session < patientQueueItem.session
                    || (item.session === patientQueueItem.session && item.slot_number < patientQueueItem.slot_number))
                && !isQueueClosedStatus(item.queue_status)
            )).length;

            // 3 = DEFAULT_THRESHOLD_AHEAD in routes/patient-notifications.js (settings arrive normalized from there).
            if (aheadCount > Number(settings.threshold_ahead || 3)) {
                continue;
            }

            const signature = `${dateStr}|${patientQueueItem.session}|${patientQueueItem.slot_number}`;
            if (settings.last_notified_signature === signature) {
                continue;
            }

            const message = aheadCount <= 0
                ? `Nomor antrian Anda di sesi ${patientQueueItem.session} sudah hampir diperiksa. Silakan segera bersiap.`
                : `Tinggal ${aheadCount} pasien lagi sebelum nomor antrian Anda di sesi ${patientQueueItem.session}. Silakan bersiap.`;

            const notification = await createPatientNotification({
                patient_id: settings.patient_id,
                type: 'reminder',
                title: 'Antrian Anda Sudah Dekat',
                message,
                link: '/antrian.html',
                icon: 'fa fa-bell',
                icon_color: 'text-warning'
            });

            if (notification && notification.success) {
                await markQueueReminderTriggered(settings.patient_id, signature);
            }
        }
    } catch (error) {
        logger.warn('processQueueReminderNotifications failed', { error: error.message });
    }
}

/**
 * Update queue_status for a record, invalidate cache, and broadcast to clients.
 * Only upgrades status (will not downgrade).
 */
const QUEUE_STATUS_ORDER = ['menunggu', 'anamnesa', 'diperiksa', 'selesai_periksa', 'lunas'];
async function updateQueueStatus(mrId, newStatus) {
    if (!QUEUE_STATUS_ORDER.includes(newStatus)) return;
    try {
        const currentIdx = QUEUE_STATUS_ORDER.indexOf(newStatus);
        // Only upgrade
        await db.query(
            `UPDATE sunday_clinic_records
             SET queue_status = ?
             WHERE mr_id = ?
               AND FIELD(queue_status, ${QUEUE_STATUS_ORDER.map(() => '?').join(',')}) < ?`,
            [newStatus, mrId, ...QUEUE_STATUS_ORDER, currentIdx + 1]
        );
        // If diperiksa, also stamp exam start time
        if (newStatus === 'diperiksa') {
            await db.query(
                `UPDATE sunday_clinic_records
                 SET exam_started_at = COALESCE(exam_started_at, NOW())
                 WHERE mr_id = ?`,
                [mrId]
            );
        }
        // The finish time feeds the estimated call time of the patients still waiting.
        // Not stamped at payment: that would count the cashier wait as examination time.
        if (newStatus === 'selesai_periksa') {
            await db.query(
                `UPDATE sunday_clinic_records
                 SET exam_finished_at = COALESCE(exam_finished_at, NOW())
                 WHERE mr_id = ?
                   AND exam_started_at IS NOT NULL`,
                [mrId]
            );
        }
        // Invalidate queue cache
        queueTodayCache.expiresAt = 0;
        // Broadcast via socket.io
        const { dateStr: todayStr } = getGmt7DayWindow();
        if (realtimeSync && realtimeSync.broadcast) {
            realtimeSync.broadcast({
                type: 'queue:updated',
                date: todayStr,
                mrId,
                status: newStatus
            });
        }
        // Patients' queue pages reload at once on this signal. It carries no patient
        // data: every signed-in client fetches its own projection afterwards.
        if (realtimeSync && realtimeSync.broadcastToRoom) {
            realtimeSync.broadcastToRoom('authenticated', { type: 'queue:changed', date: todayStr });
        }
        processQueueReminderNotifications().catch((error) => {
            logger.warn('Queue reminder background process failed', {
                mrId,
                newStatus,
                error: error.message
            });
        });
        logger.info(`Queue status updated: ${mrId} -> ${newStatus}`);
    } catch (err) {
        logger.warn('updateQueueStatus failed', { mrId, newStatus, error: err.message });
    }
}

// ==================== QUEUE SETTINGS ====================

/**
 * GET /api/sunday-clinic/queue/settings
 * Returns is_queue_visible flag. No auth required (patients need this).
 */


async function getQueueToday(req, res, next) {
    try {
        const { dateStr: todayStr, startDateTime: todayStart, endDateTime: tomorrowStart } = getGmt7DayWindow();
        const forceRefresh = req.query.refresh === '1';

        if (!forceRefresh && isQueueTodayCacheFresh(todayStr)) {
            return res.json(queueTodayCache.payload);
        }

        // Join by appointment_id first, then fallback to patient_id + today's date
        // This handles cases where record was created without appointment_id link
        const [appointments] = await db.query(
            `SELECT
                sa.id,
                sa.patient_id,
                sa.patient_name,
                sa.patient_phone,
                sa.appointment_date,
                sa.session,
                sa.slot_number,
                sa.booking_source,
                sa.chief_complaint,
                sa.consultation_category,
                sa.status,
                COALESCE(scr1.mr_id, scr2.mr_id) as mr_id,
                COALESCE(scr1.mr_category, scr2.mr_category) as mr_category,
                     COALESCE(scr1.visit_location, scr2.visit_location) as visit_location,
                COALESCE(scr1.status, scr2.status) as record_status,
                COALESCE(scr1.queue_status, scr2.queue_status) as queue_status,
                COALESCE(scr1.exam_started_at, scr2.exam_started_at) as exam_started_at,
                COALESCE(scr1.exam_finished_at, scr2.exam_finished_at) as exam_finished_at,
                (SELECT IF(p.hpl IS NOT NULL, p.hpl - INTERVAL 280 DAY, p.hpht) FROM pregnancies p
                  WHERE p.patient_id = sa.patient_id AND p.status = 'ongoing'
                  ORDER BY p.sequence DESC, p.id DESC LIMIT 1) as pregnancy_hpht
             FROM sunday_appointments sa
             LEFT JOIN sunday_clinic_records scr1
                                ON scr1.id = (
                                        SELECT scrx.id
                                        FROM sunday_clinic_records scrx
                                        WHERE scrx.appointment_id = sa.id
                                        ORDER BY scrx.created_at DESC, scrx.id DESC
                                        LIMIT 1
                                )
             LEFT JOIN sunday_clinic_records scr2
                                ON scr2.id = (
                                        SELECT scry.id
                                        FROM sunday_clinic_records scry
                                        WHERE scry.patient_id = sa.patient_id
                                            AND scry.appointment_id IS NULL
                                            AND scry.created_at >= ?
                                            AND scry.created_at < ?
                                        ORDER BY scry.created_at DESC, scry.id DESC
                                        LIMIT 1
                                )
             WHERE sa.appointment_date = ?
               AND sa.status IN ('pending_confirmation', 'confirmed', 'completed')
             ORDER BY sa.session IS NULL, sa.session ASC, sa.slot_number ASC, sa.id ASC`,
                        [todayStart, tomorrowStart, todayStr]
        );

        const mrIds = appointments
            .map(apt => normalizeMrId(apt.mr_id))
            .filter(Boolean);

        const medifySyncByMrId = new Map();

        if (mrIds.length > 0) {
            try {
                const placeholders = mrIds.map(() => '?').join(',');
                const [syncRows] = await db.query(
                    `SELECT mr_id, status, updated_at
                     FROM sunday_clinic_medify_sync_jobs
                     WHERE mr_id IN (${placeholders})`,
                    mrIds
                );

                for (const row of syncRows) {
                    const normalizedMrId = normalizeMrId(row.mr_id);
                    if (!normalizedMrId) {
                        continue;
                    }

                    if (!medifySyncByMrId.has(normalizedMrId)) {
                        medifySyncByMrId.set(normalizedMrId, []);
                    }

                    medifySyncByMrId.get(normalizedMrId).push(row);
                }
            } catch (syncError) {
                if (syncError.code !== 'ER_NO_SUCH_TABLE') {
                    throw syncError;
                }

                logger.warn('Medify sync table not ready while loading queue', {
                    error: syncError.message
                });
            }
        }

        // Enrich with session labels and slot times from Pengaturan Booking
        const sessionSettings = await getSessionSettings();
        const aheadByWalkIn = walkInPatientsAhead(appointments);
        const enriched = appointments.map(apt => ({
            id: apt.id,
            patient_id: apt.patient_id,
            patient_name: apt.patient_name,
            patient_phone: apt.patient_phone,
            appointment_date: apt.appointment_date,
            session: apt.session,
            session_label: getSessionLabel(sessionSettings, apt.session),
            slot_number: apt.slot_number,
            slot_time: getSlotTime(sessionSettings, apt.session, apt.slot_number),
            is_walk_in: isWalkIn(apt),
            ...(isWalkIn(apt) ? { patients_ahead: (aheadByWalkIn.get(apt.id) ?? 0) } : {}),
            chief_complaint: apt.chief_complaint,
            consultation_category: apt.consultation_category,
            status: apt.status,
            mr_id: apt.mr_id || null,
            mr_category: apt.mr_category || null,
            visit_location: apt.visit_location || null,
            record_status: apt.record_status || null,
            queue_status: apt.queue_status || 'menunggu',
            exam_started_at: apt.exam_started_at || null,
            exam_finished_at: apt.exam_finished_at || null,
            pregnancy_hpht: apt.pregnancy_hpht || null,
            has_record: !!apt.mr_id,
            medify_sync: apt.visit_location === 'rsia_melinda' && apt.mr_id
                ? summarizeMedifySyncStatus(medifySyncByMrId.get(normalizeMrId(apt.mr_id)) || [])
                : null
        }));

        const payload = {
            success: true,
            date: todayStr,
            count: enriched.length,
            data: enriched
        };

        queueTodayCache.key = todayStr;
        queueTodayCache.expiresAt = Date.now() + QUEUE_CACHE_TTL_MS;
        queueTodayCache.payload = payload;
        queueTodayCache.settingsVersion = getSessionSettingsVersion();

        res.json(payload);

    } catch (error) {
        logger.error('Error fetching today queue:', error);
        next(error);
    }
}

function queueFlags(row) {
    return { is_queue_visible: Boolean(Number(row?.is_queue_visible)),
        doctor_arrived: Boolean(Number(row?.doctor_arrived)), is_on_break: Boolean(Number(row?.is_on_break)) };
}

async function getQueueSettings(req, res, next) {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        const [[row]] = await db.query('SELECT is_queue_visible, doctor_arrived, is_on_break, queue_label FROM clinic_queue_settings WHERE id = 1');
        const { dateStr } = getGmt7DayWindow();
        const day = new Date(dateStr + 'T00:00:00Z').getUTCDay();
        const settings = await getSessionSettings();
        const [bookedSessions] = await db.query("SELECT DISTINCT session FROM sunday_appointments WHERE appointment_date = ? AND session IS NOT NULL AND status IN ('pending_confirmation', 'confirmed', 'completed')", [dateStr]);
        const booked = new Set(bookedSessions.map(row => Number(row.session)));
        const breaks = (getCachedSessionSettings() || settings).filter(setting =>
            (setting.isActive && Number(setting.dayOfWeek) === day) || booked.has(Number(setting.session)))
            .map(setting => ({ session: setting.session, ...getSessionBreak(setting) }))
            .filter(rest => rest.startTime);
        res.json({ success: true, ...queueFlags(row), breaks,
            queue_label: row?.queue_label || 'Klinik Privat Dr. Dibya' });
    } catch (error) { logger.error('Error fetching queue settings:', error); next(error); }
}

async function putQueueSettings(req, res, next) {
    try {
        const fields = ['is_queue_visible', 'doctor_arrived', 'is_on_break'];
        const provided = fields.filter(key => Object.prototype.hasOwnProperty.call(req.body, key));
        if (provided.some(key => ![true, false, 0, 1].includes(req.body[key]))) {
            return res.status(400).json({ success: false, message: 'Status harus bernilai aktif atau nonaktif' });
        }
        // Update only supplied flags, so concurrent independent controls cannot overwrite each other.
        if (provided.length) {
            await db.query('UPDATE clinic_queue_settings SET ' + provided.map(key => key + ' = ?').join(', ') + ' WHERE id = 1',
                provided.map(key => req.body[key] ? 1 : 0));
        } else if (Object.keys(req.body).length === 0) {
            await db.query('UPDATE clinic_queue_settings SET is_queue_visible = 1 - is_queue_visible WHERE id = 1');
        } else {
            return res.status(400).json({ success: false, message: 'Pengaturan tidak dikenal' });
        }
        const [[row]] = await db.query('SELECT is_queue_visible, doctor_arrived, is_on_break FROM clinic_queue_settings WHERE id = 1');
        const flags = queueFlags(row);
        if (realtimeSync?.broadcast) realtimeSync.broadcast({ type: 'queue:settings_changed', ...flags });
        res.json({ success: true, ...flags });
    } catch (error) { logger.error('Error updating queue settings:', error); next(error); }
}

async function putRecordsByMrIdQueueStatus(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid' });
    }
    const { status } = req.body;
    if (!QUEUE_STATUS_ORDER.includes(status)) {
        return res.status(400).json({
            success: false,
            message: `Status tidak valid. Gunakan: ${QUEUE_STATUS_ORDER.join(', ')}`
        });
    }
    try {
        await updateQueueStatus(normalizedMrId, status);
        const [[row]] = await db.query(
            'SELECT queue_status, exam_started_at FROM sunday_clinic_records WHERE mr_id = ?',
            [normalizedMrId]
        );
        res.json({
            success: true,
            mr_id: normalizedMrId,
            queue_status: row?.queue_status || status,
            exam_started_at: row?.exam_started_at || null
        });
    } catch (error) {
        logger.error('Error updating queue status:', error);
        next(error);
    }
}

/**
 * Add estimated_call_time ("HH.MM" WIB or null) to each public row. The estimate
 * depends on the current time, so it is computed per request and never cached.
 * sourceRows and publicData are the same queue in the same order.
 */
function addCallEstimates(sourceRows, publicData, sessionSettings) {
    const now = new Date();
    const { estimates, basis } = estimateCallTimes({
        rows: sourceRows.map((row) => ({
            id: row.id,
            session: row.session,
            is_walk_in: isWalkIn(row),
            queue_status: computeQueueStatus(row),
            exam_started_at: row.exam_started_at || null,
            exam_finished_at: row.exam_finished_at || null,
            screening_likely: isScreeningLikely({
                pregnancyHpht: row.pregnancy_hpht, chiefComplaint: row.chief_complaint, now
            })
        })),
        sessionSettings,
        now
    });
    publicData.forEach((row, index) => {
        row.estimated_call_time = estimates.get(sourceRows[index].id) ?? null;
    });
    return basis;
}

async function getQueuePublic(req, res, next) {
    return getPatientQueue(req, res, next, false);
}

async function getQueuePreview(req, res, next) {
    return getPatientQueue(req, res, next, true);
}

// Staff preview shares the patient projection, but has its own staff-only route.
async function getPatientQueue(req, res, next, staffPreview) {
    try {
        const { dateStr: todayStr, startDateTime: todayStart, endDateTime: tomorrowStart } = getGmt7DayWindow();
        const patientId = req.user?.id;
        const viewerPatientId = staffPreview ? null : patientId;

        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        const [[activeBooking]] = staffPreview ? [[null]] : await db.query(
            `SELECT id, appointment_date, session, slot_number, status
             FROM sunday_appointments
             WHERE patient_id = ?
               AND appointment_date = ?
                    AND status IN ('pending', 'pending_confirmation', 'confirmed', 'completed')
             ORDER BY CASE status
                WHEN 'confirmed' THEN 1
                WHEN 'pending_confirmation' THEN 2
                     WHEN 'pending' THEN 3
                     WHEN 'completed' THEN 4
                ELSE 5
             END, session ASC, slot_number ASC
             LIMIT 1`,
            [patientId, todayStr]
        );

        if (!staffPreview && !activeBooking) {
            return res.status(403).json({
                success: false,
                code: 'QUEUE_ACCESS_DENIED',
                message: 'Live queue hanya dapat dilihat oleh pasien yang sudah mendaftar antrian hari ini.'
            });
        }

        // Reuse existing staff queue cache if available (same data, just masked)
        if (isQueueTodayCacheFresh(todayStr)) {
            const publicData = queueTodayCache.payload.data.map((apt, index) => ({
                queue_position: index + 1,
                session: apt.session,
                session_label: apt.session_label,
                slot_number: apt.slot_number,
                slot_time: apt.slot_time,
                masked_name: publicQueueName(apt, viewerPatientId),
                queue_status: computeQueueStatus(apt),
                appointment_date: todayStr,
                ...(apt.is_walk_in ? { is_walk_in: true, patients_ahead: apt.patients_ahead } : {})
            }));
            const cachedBasis = addCallEstimates(queueTodayCache.payload.data, publicData, await getSessionSettings());
            return res.json({ success: true, date: todayStr, count: publicData.length, my_booking: activeBooking, estimate_basis: cachedBasis, data: publicData });
        }

        // Fetch fresh data when cache is empty
        const [rows] = await db.query(
            `SELECT
                sa.id,
                sa.session,
                sa.slot_number,
                sa.booking_source,
                sa.patient_id,
                sa.patient_name,
                sa.chief_complaint,
                sa.status,
                COALESCE(scr1.mr_id, scr2.mr_id) as mr_id,
                COALESCE(scr1.status, scr2.status) as record_status,
                COALESCE(scr1.queue_status, scr2.queue_status) as queue_status,
                COALESCE(scr1.exam_started_at, scr2.exam_started_at) as exam_started_at,
                COALESCE(scr1.exam_finished_at, scr2.exam_finished_at) as exam_finished_at,
                (SELECT IF(p.hpl IS NOT NULL, p.hpl - INTERVAL 280 DAY, p.hpht) FROM pregnancies p
                  WHERE p.patient_id = sa.patient_id AND p.status = 'ongoing'
                  ORDER BY p.sequence DESC, p.id DESC LIMIT 1) as pregnancy_hpht
             FROM sunday_appointments sa
             LEFT JOIN sunday_clinic_records scr1
                ON scr1.id = (
                    SELECT scrx.id FROM sunday_clinic_records scrx
                    WHERE scrx.appointment_id = sa.id
                    ORDER BY scrx.created_at DESC, scrx.id DESC LIMIT 1
                )
             LEFT JOIN sunday_clinic_records scr2
                ON scr2.id = (
                    SELECT scry.id FROM sunday_clinic_records scry
                    WHERE scry.patient_id = sa.patient_id
                      AND scry.appointment_id IS NULL
                      AND scry.created_at >= ? AND scry.created_at < ?
                    ORDER BY scry.created_at DESC, scry.id DESC LIMIT 1
                )
             WHERE sa.appointment_date = ?
               AND sa.status IN ('pending', 'pending_confirmation', 'confirmed', 'completed')
             ORDER BY sa.session IS NULL, sa.session ASC, sa.slot_number ASC, sa.id ASC`,
            [todayStart, tomorrowStart, todayStr]
        );

        const sessionSettings = await getSessionSettings();
        const aheadByWalkIn = walkInPatientsAhead(rows);
        const publicData = rows.map((apt, index) => ({
            queue_position: index + 1,
            session: apt.session,
            session_label: getSessionLabel(sessionSettings, apt.session),
            slot_number: apt.slot_number,
            slot_time: getSlotTime(sessionSettings, apt.session, apt.slot_number),
            masked_name: publicQueueName(apt, viewerPatientId),
            queue_status: computeQueueStatus(apt),
            appointment_date: todayStr,
            ...(isWalkIn(apt) ? { is_walk_in: true, patients_ahead: (aheadByWalkIn.get(apt.id) ?? 0) } : {})
        }));

        const estimateBasis = addCallEstimates(rows, publicData, sessionSettings);
        res.json({ success: true, date: todayStr, count: publicData.length, my_booking: activeBooking, estimate_basis: estimateBasis, data: publicData });

    } catch (error) {
        logger.error('Error fetching public queue:', error);
        next(error);
    }
}

function setupSocketHandlers() {
    logger.info('Setting up Socket.io handlers for Sunday Clinic billing');
}

module.exports = {
    updateQueueStatus,
    processQueueReminderNotifications,
    getQueueToday,
    getQueueSettings,
    putQueueSettings,
    putRecordsByMrIdQueueStatus,
    getQueuePublic,
    getQueuePreview,
    setupSocketHandlers
};
