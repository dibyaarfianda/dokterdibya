const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
const express = require('express');
const router = express.Router();
const db = require('../db');
const cache = require('../utils/cache');
const { verifyToken, requirePermission, requireSuperadminOrAccountPermission } = require('../middleware/auth');
const { createPatientNotification } = require('./patient-notifications');
const sundayAppointmentsRoutes = require('./sunday-appointments');
const { invalidateSessionSettingsCache, getSlotTimeFromBookingRow } = require('../services/booking-session-settings');
const { schedule } = require('../../public/scripts/booking-slot-utils');
const { isWalkIn, WALK_IN_LABEL } = require('../services/WalkInBooking');

const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

// A walk-in has no session or slot: its label ("Walk-in") stands in for both the
// time and the session name, so no text can say "Sesi null" or "pukul null".
function walkInLabel() {
    return WALK_IN_LABEL;
}

function normalizeDayOfWeek(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 6 ? parsed : 0;
}

function clearBookingSettingCaches() {
    cache.delPattern('booking-settings:');
    cache.del('dashboard-stats', 'short');
    // Shared by booking, Antrian Online, and the patient live queue. Bumping the
    // settings version here also invalidates the cached today-queue payload,
    // which stores slot_time already computed from these settings.
    invalidateSessionSettingsCache();
    if (typeof sundayAppointmentsRoutes.invalidateSessionSettingsCache === 'function') {
        sundayAppointmentsRoutes.invalidateSessionSettingsCache();
    }
}

function normalizeSchedule(body, previous = {}) {
    const value = {
        ...body,
        slot_duration: body.slot_duration ?? 15,
        max_slots: body.max_slots ?? 10,
        break_start_time: body.break_start_time === undefined ? previous.break_start_time ?? null : body.break_start_time,
        break_duration_minutes: body.break_duration_minutes === undefined ? previous.break_duration_minutes ?? null : body.break_duration_minutes
    };
    let result;
    try { result = schedule(value); }
    catch (error) { error.status = 400; throw error; }
    return {
        ...value,
        slot_duration: Number(value.slot_duration),
        max_slots: Number(value.max_slots),
        end_time: result.end_time,
        break_start_time: value.break_start_time ? value.break_start_time.substring(0, 5) : null,
        break_duration_minutes: value.break_start_time ? Number(value.break_duration_minutes) : null
    };
}

/**
 * GET /api/booking-settings
 * Get all booking session settings
 */
router.get('/', verifyToken, async (req, res) => {
    try {
        const cached = cache.get('booking-settings:staff', 'long');
        if (cached) return res.json(cached);

        const [settings] = await db.query(
            `SELECT id, session_number, session_name, COALESCE(day_of_week, 0) AS day_of_week, start_time, end_time,
                    slot_duration, max_slots, break_start_time, break_duration_minutes, is_active, created_at, updated_at
             FROM booking_settings
             ORDER BY session_number ASC`
        );

        // Format times for display
        const formatted = settings.map(s => ({
            ...s,
            day_of_week: normalizeDayOfWeek(s.day_of_week),
            day_name: DAY_NAMES[normalizeDayOfWeek(s.day_of_week)],
            start_time: s.start_time.substring(0, 5), // HH:MM
            end_time: s.end_time.substring(0, 5),
            break_start_time: s.break_start_time ? s.break_start_time.substring(0, 5) : null,
            label: `${s.start_time.substring(0, 5)} - ${s.end_time.substring(0, 5)} (${s.session_name})`
        }));

        const response = { success: true, settings: formatted };
        cache.set('booking-settings:staff', response, 'long');
        res.json(response);
    } catch (error) {
        console.error('Error fetching booking settings:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data pengaturan booking' });
    }
});

/**
 * GET /api/booking-settings/public
 * Get active booking settings for patient-facing booking page (no auth required)
 */
router.get('/public', async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    try {
        const cached = cache.get('booking-settings:public', 'long');
        if (cached) return res.json(cached);

        const [settings] = await db.query(
            `SELECT session_number, session_name, COALESCE(day_of_week, 0) AS day_of_week, start_time, end_time,
                    slot_duration, max_slots, break_start_time, break_duration_minutes
             FROM booking_settings
             WHERE is_active = 1
             ORDER BY session_number ASC`
        );

        // Format for booking page consumption
        const sessions = settings.map(s => ({
            session: s.session_number,
            name: s.session_name,
            dayOfWeek: normalizeDayOfWeek(s.day_of_week),
            dayName: DAY_NAMES[normalizeDayOfWeek(s.day_of_week)],
            startTime: s.start_time.substring(0, 5),
            endTime: s.end_time.substring(0, 5),
            label: `${s.start_time.substring(0, 5)} - ${s.end_time.substring(0, 5)} (${s.session_name})`,
            slotDuration: s.slot_duration,
            maxSlots: s.max_slots,
            breakStartTime: s.break_start_time ? s.break_start_time.substring(0, 5) : null,
            breakDurationMinutes: s.break_duration_minutes ?? null
        }));

        const response = { success: true, sessions };
        cache.set('booking-settings:public', response, 'long');
        res.json(response);
    } catch (error) {
        console.error('Error fetching public booking settings:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data sesi' });
    }
});

/**
 * PUT /api/booking-settings/:id
 * Update a booking session setting
 */
router.put('/:id', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    try {
        const { id } = req.params;
        const { session_name, day_of_week, start_time, end_time, slot_duration, max_slots, is_active } = req.body;

        // Validate required fields
        if (!session_name || !start_time || !end_time) {
            return res.status(400).json({ success: false, message: 'Nama sesi, waktu mulai, dan waktu selesai harus diisi' });
        }

        const normalizedDay = normalizeDayOfWeek(day_of_week);

        if (Number.parseInt(day_of_week, 10) !== normalizedDay) {
            return res.status(400).json({ success: false, message: 'Hari praktik tidak valid' });
        }

        // Validate time format (HH:MM)
        const timeRegex = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;
        if (!timeRegex.test(start_time) || !timeRegex.test(end_time)) {
            return res.status(400).json({ success: false, message: 'Format waktu tidak valid (gunakan HH:MM)' });
        }

        const [existing] = await db.query('SELECT id, break_start_time, break_duration_minutes FROM booking_settings WHERE id = ?', [id]);
        if (!existing.length) return res.status(404).json({ success: false, message: 'Sesi tidak ditemukan' });
        const normalized = normalizeSchedule(req.body, existing[0]);
        const duration = normalized.slot_duration;
        const slots = normalized.max_slots;

        // Update the setting
        await db.query(
            `UPDATE booking_settings
             SET session_name = ?, day_of_week = ?, start_time = ?, end_time = ?,
                 slot_duration = ?, max_slots = ?, is_active = ?, break_start_time = ?, break_duration_minutes = ?,
                 updated_at = NOW()
             WHERE id = ?`,
            [session_name, normalizedDay, start_time + ':00', normalized.end_time + ':00', duration, slots, is_active ? 1 : 0, normalized.break_start_time, normalized.break_duration_minutes, id]
        );

        clearBookingSettingCaches();
        res.json({ success: true, message: 'Pengaturan sesi berhasil diupdate' });
    } catch (error) {
        console.error('Error updating booking setting:', error);
        res.status(error.status || 500).json({ success: false, message: error.status === 400 ? error.message : 'Gagal mengupdate pengaturan' });
    }
});

/**
 * POST /api/booking-settings
 * Create a new booking session
 */
router.post('/', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    try {
        const { session_number, session_name, day_of_week, start_time, end_time, slot_duration, max_slots, is_active } = req.body;

        // Validate required fields
        if (!session_number || !session_name || day_of_week === undefined || !start_time || !end_time) {
            return res.status(400).json({ success: false, message: 'Semua field harus diisi' });
        }

        const normalizedDay = normalizeDayOfWeek(day_of_week);

        if (Number.parseInt(day_of_week, 10) !== normalizedDay) {
            return res.status(400).json({ success: false, message: 'Hari praktik tidak valid' });
        }

        // Check if session_number already exists
        const [existing] = await db.query('SELECT id FROM booking_settings WHERE session_number = ?', [session_number]);
        if (existing.length > 0) {
            return res.status(400).json({ success: false, message: 'Nomor sesi sudah ada' });
        }

        const normalized = normalizeSchedule(req.body);
        const duration = normalized.slot_duration;
        const slots = normalized.max_slots;

        await db.query(
            `INSERT INTO booking_settings (session_number, session_name, day_of_week, start_time, end_time, slot_duration, max_slots, is_active, break_start_time, break_duration_minutes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [session_number, session_name, normalizedDay, start_time + ':00', normalized.end_time + ':00', duration, slots, is_active ? 1 : 0, normalized.break_start_time, normalized.break_duration_minutes]
        );

        clearBookingSettingCaches();
        res.status(201).json({ success: true, message: 'Sesi baru berhasil ditambahkan' });
    } catch (error) {
        console.error('Error creating booking setting:', error);
        res.status(error.status || 500).json({ success: false, message: error.status === 400 ? error.message : 'Gagal membuat sesi baru' });
    }
});

/**
 * DELETE /api/booking-settings/:id
 * Delete a booking session
 */
router.delete('/:id', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    try {
        const { id } = req.params;

        // Check if there are existing appointments using this session
        const [session] = await db.query('SELECT session_number FROM booking_settings WHERE id = ?', [id]);
        if (session.length === 0) {
            return res.status(404).json({ success: false, message: 'Sesi tidak ditemukan' });
        }

        const [appointments] = await db.query(
            `SELECT COUNT(*) as count FROM sunday_appointments
             WHERE session = ? AND status NOT IN ('cancelled', 'completed')`,
            [session[0].session_number]
        );

        if (appointments[0].count > 0) {
            return res.status(400).json({
                success: false,
                message: `Tidak dapat menghapus sesi ini karena masih ada ${appointments[0].count} appointment aktif`
            });
        }

        await db.query('DELETE FROM booking_settings WHERE id = ?', [id]);

        clearBookingSettingCaches();
        res.json({ success: true, message: 'Sesi berhasil dihapus' });
    } catch (error) {
        console.error('Error deleting booking setting:', error);
        res.status(500).json({ success: false, message: 'Gagal menghapus sesi' });
    }
});

/**
 * GET /api/booking-settings/bookings
 * Get all upcoming bookings for management
 */
router.get('/bookings', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    try {
        const { date, session, status } = req.query;

        let query = `
            SELECT
                sa.id,
                sa.patient_id,
                sa.patient_name,
                sa.patient_phone,
                sa.appointment_date,
                sa.session,
                sa.slot_number,
                sa.chief_complaint,
                sa.consultation_category,
                sa.status,
                sa.booking_source,
                sa.created_at,
                bs.session_name,
                bs.start_time,
                bs.end_time,
                bs.slot_duration, bs.break_start_time, bs.break_duration_minutes
            FROM sunday_appointments sa
            LEFT JOIN booking_settings bs ON sa.session = bs.session_number
            WHERE sa.appointment_date >= CURDATE()
        `;

        const params = [];

        if (date) {
            query += ' AND sa.appointment_date = ?';
            params.push(date);
        }

        if (session) {
            query += ' AND sa.session = ?';
            params.push(session);
        }

        if (status && status !== 'all') {
            query += ' AND sa.status = ?';
            params.push(status);
        }

        query += ' ORDER BY sa.appointment_date ASC, (sa.session IS NULL) ASC, sa.session ASC, sa.slot_number ASC, sa.id ASC';

        const [bookings] = await db.query(query, params);

        // Calculate slot times
        const enrichedBookings = bookings.map(b => {
            if (isWalkIn(b)) {
                return { ...b, is_walk_in: true, slot_time: walkInLabel(), session_label: walkInLabel() };
            }
            const startTime = b.start_time ? b.start_time.substring(0, 5) : '09:00';
            const slotTime = getSlotTimeFromBookingRow(b);

            return {
                ...b,
                is_walk_in: false,
                slot_time: slotTime,
                session_label: b.session_name ? `${startTime} - ${b.end_time?.substring(0, 5)} (${b.session_name})` : `Sesi ${b.session}`
            };
        });

        res.json({ success: true, bookings: enrichedBookings });
    } catch (error) {
        console.error('Error fetching bookings:', error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data booking' });
    }
});

/**
 * POST /api/booking-settings/force-cancel/:id
 * Force cancel a booking with notification to patient
 */
router.post('/force-cancel/:id', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    try {
        const { id } = req.params;
        const { reason, notify_patient } = req.body;

        if (!reason) {
            return res.status(400).json({ success: false, message: 'Alasan pembatalan harus diisi' });
        }

        // Get booking details first
        const [bookings] = await db.query(
            `SELECT sa.*, p.email as patient_email, bs.session_name, bs.start_time, bs.slot_duration, bs.break_start_time, bs.break_duration_minutes
             FROM sunday_appointments sa
             LEFT JOIN patients p ON sa.patient_id = p.id
             LEFT JOIN booking_settings bs ON sa.session = bs.session_number
             WHERE sa.id = ?`,
            [id]
        );

        if (bookings.length === 0) {
            return res.status(404).json({ success: false, message: 'Booking tidak ditemukan' });
        }

        const booking = bookings[0];

        if (booking.status === 'cancelled') {
            return res.status(400).json({ success: false, message: 'Booking sudah dibatalkan sebelumnya' });
        }

        // Calculate slot time (a walk-in has none: its label stands in for time and session)
        const walkIn = isWalkIn(booking);
        const slotTime = walkIn ? walkInLabel() : getSlotTimeFromBookingRow(booking);
        const sessionText = walkIn ? walkInLabel() : (booking.session_name || 'Sesi ' + booking.session);

        // Update booking status
        await db.query(
            `UPDATE sunday_appointments
             SET status = 'cancelled',
                 cancelled_by = 'staff',
                 cancellation_reason = ?,
                 cancelled_at = NOW()
             WHERE id = ?`,
            [reason, id]
        );

        // Format date for notification
        const appointmentDate = new Date(booking.appointment_date);
        const formattedDate = DibyaDateTime.date(appointmentDate, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric'
        });

        let notificationSent = false;

        // Send notification to patient if requested
        if (notify_patient && booking.patient_phone) {
            try {
                // Send WhatsApp notification
                const message = `*PEMBATALAN JANJI TEMU*\n\nYth. ${booking.patient_name},\n\nDengan ini kami informasikan bahwa janji temu Anda telah dibatalkan oleh pihak klinik:\n\n📅 Tanggal: ${formattedDate}\n⏰ Waktu: ${slotTime}\n📍 Sesi: ${sessionText}\n\n📝 Alasan: ${reason}\n\nMohon maaf atas ketidaknyamanan ini. Silakan melakukan booking ulang melalui website kami.\n\nTerima kasih,\nKlinik dr. Dibya`;

                // Try to send via WhatsApp API (if configured)
                const waResponse = await fetch(`${process.env.WA_API_URL || 'http://localhost:3001'}/send-message`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        phone: booking.patient_phone,
                        message: message
                    })
                });

                if (waResponse.ok) {
                    notificationSent = true;
                }
            } catch (waError) {
                console.error('Failed to send WhatsApp notification:', waError);
            }

            // Also try email if available
            if (booking.patient_email) {
                try {
                    const emailService = require('../services/emailService');
                    await emailService.sendEmail({
                        to: booking.patient_email,
                        subject: 'Pembatalan Janji Temu - Klinik dr. Dibya',
                        html: `
                            <h2>Pembatalan Janji Temu</h2>
                            <p>Yth. ${booking.patient_name},</p>
                            <p>Dengan ini kami informasikan bahwa janji temu Anda telah dibatalkan oleh pihak klinik:</p>
                            <ul>
                                <li><strong>Tanggal:</strong> ${formattedDate}</li>
                                <li><strong>Waktu:</strong> ${slotTime}</li>
                                <li><strong>Sesi:</strong> ${sessionText}</li>
                            </ul>
                            <p><strong>Alasan pembatalan:</strong> ${reason}</p>
                            <p>Mohon maaf atas ketidaknyamanan ini. Silakan melakukan booking ulang melalui website kami.</p>
                            <p>Terima kasih,<br>Klinik dr. Dibya</p>
                        `
                    });
                    notificationSent = true;
                } catch (emailError) {
                    console.error('Failed to send email notification:', emailError);
                }
            }
        }

        // Create in-app notification for patient
        try {
            await createPatientNotification({
                patient_id: booking.patient_id,
                type: 'appointment',
                title: 'Janji Temu Dibatalkan',
                message: walkIn
                    ? `Janji temu walk-in Anda pada ${formattedDate} telah dibatalkan oleh klinik. Alasan: ${reason}`
                    : `Janji temu Anda pada ${formattedDate} pukul ${slotTime} telah dibatalkan oleh klinik. Alasan: ${reason}`,
                icon: 'fa fa-times-circle',
                icon_color: 'text-danger'
            });
        } catch (notifError) {
            console.error('Failed to create patient notification:', notifError);
        }

        res.json({
            success: true,
            message: `Booking berhasil dibatalkan${notificationSent ? ' dan notifikasi telah dikirim ke pasien' : ''}`,
            notification_sent: notificationSent
        });
    } catch (error) {
        console.error('Error force cancelling booking:', error);
        res.status(500).json({ success: false, message: 'Gagal membatalkan booking' });
    }
});

/**
 * POST /api/booking-settings/cancel-date
 * Close a klinik privat date: block new bookings, cancel every active booking
 * on that date, and notify each booked patient (popup on next open + push)
 */
router.post('/cancel-date', verifyToken, requireSuperadminOrAccountPermission('booking.manage'), async (req, res) => {
    const { date, reason } = req.body;
    const trimmedReason = String(reason || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
        return res.status(400).json({ success: false, message: 'Tanggal tidak valid' });
    }
    if (trimmedReason.length < 10) {
        return res.status(400).json({ success: false, message: 'Alasan pembatalan minimal 10 karakter' });
    }

    let connection;
    let bookings;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const createdBy = req.user.name || req.user.email || 'Staff';
        await connection.query(
            `INSERT IGNORE INTO disabled_practice_dates (disabled_date, location, reason, created_by)
             VALUES (?, 'klinik_privat', ?, ?)`,
            [date, trimmedReason, createdBy]
        );

        [bookings] = await connection.query(
            `SELECT sa.id, sa.patient_id, sa.appointment_date, sa.session,
                    bs.session_name, bs.start_time, bs.end_time, bs.slot_duration, bs.break_start_time, bs.break_duration_minutes,
                    sa.slot_number
             FROM sunday_appointments sa
             LEFT JOIN booking_settings bs ON sa.session = bs.session_number
             WHERE sa.appointment_date = ?
               AND sa.booking_source = 'portal'
               AND sa.status NOT IN ('cancelled', 'no_show', 'completed')
             FOR UPDATE`,
            [date]
        );

        if (bookings.length > 0) {
            await connection.query(
                `UPDATE sunday_appointments
                 SET status = 'cancelled',
                     cancelled_by = 'staff',
                     cancellation_reason = ?,
                     cancelled_at = NOW()
                 WHERE id IN (?)`,
                [trimmedReason, bookings.map(b => b.id)]
            );
        }

        await connection.commit();
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (e) { /* ignore rollback errors */ }
        }
        console.error('Error cancelling bookings for date:', error);
        return res.status(500).json({ success: false, message: 'Gagal membatalkan booking pada tanggal ini' });
    } finally {
        if (connection) connection.release();
    }

    const formattedDate = DibyaDateTime.date(new Date(`${date}T00:00:00`), {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });

    let notified = 0;
    let failed = 0;
    for (const booking of bookings) {
        if (!booking.patient_id) {
            failed++;
            continue;
        }
        const result = await createPatientNotification({
            patient_id: booking.patient_id,
            type: 'appointment',
            title: 'Jadwal Klinik Dibatalkan',
            message: `Mohon maaf, klinik tidak praktik pada ${formattedDate}, sehingga janji temu Anda pukul ${getSlotTimeFromBookingRow(booking)} dibatalkan. Alasan: ${trimmedReason}. Silakan pilih jadwal lain.`,
            link: '/booking-klinik.html',
            icon: 'fa fa-times-circle',
            icon_color: 'text-danger',
            popup_on_open: true,
            send_push: true
        });
        if (result && result.success) notified++;
        else failed++;
        try {
            require('../services/PatientWhatsAppNotifier').getPatientWhatsAppNotifier().notifySafely({
                patientId: booking.patient_id,
                purpose: 'jadwal_batal',
                refType: 'sunday_appointment',
                refId: booking.id,
                values: { tanggal: formattedDate }
            });
        } catch (_whatsappError) {
            // WhatsApp never affects the cancellation
        }
    }

    clearBookingSettingCaches();

    res.json({
        success: true,
        message: `Tanggal ditutup. ${bookings.length} booking dibatalkan, ${notified} pasien diberi tahu.`,
        cancelled: bookings.length,
        notified,
        failed
    });
});

module.exports = router;
