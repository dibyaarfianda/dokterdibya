const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
const express = require('express');
const { formatDateLocal } = require('../utils/date');
const router = express.Router();
const db = require('../db');
const { createSundayClinicRecord } = require('../services/sundayClinicService');
const {
    acquireSundayClinicAccountingDateGuard
} = require('../services/SundayClinicClosingService');
const { getGMT7Date, getGMT7Timestamp } = require('../utils/idGenerator');
const { createPatientNotification } = require('./patient-notifications');
const realtimeSync = require('../realtime-sync');
const patientActivityLogger = require('../services/patientActivityLogger');
const activityLogger = require('../services/activityLogger');
const { isConsultationCategory } = require('../constants/consultationCategories');
const { verifyPatientToken, verifyStaffToken } = require('../middleware/auth');
const { createPreAnamnesaService } = require('../services/PreAnamnesaService');
const { getPreAnamnesaRecorder } = require('../services/PreAnamnesaRecorder');
const { startExamForDoctor } = require('../services/DoctorExamStart');
const { NIK_REQUIRED, getPatientIdentity } = require('../services/PatientIdentity');
const logger = require('../utils/logger');

let preAnamnesaService = null;
function getPreAnamnesaService() {
    if (!preAnamnesaService) preAnamnesaService = createPreAnamnesaService({ db });
    return preAnamnesaService;
}
const {
    createWalkInBooking, WalkInError, WALK_IN_LABEL, WALK_IN_SOURCE, PORTAL_SOURCE,
    WALK_IN_FORBIDDEN_STATUSES, isWalkIn, isValidDateString, INVALID_WALK_IN_DATE_MESSAGE
} = require('../services/WalkInBooking');
const {
    getSessionBreak,
    getDayName,
    getSessionSettings,
    getCachedSessionSettings,
    invalidateSessionSettingsCache,
    requiresAttendanceConfirmation,
    getSessionLabelFromSettings: getSessionLabelFromSettingsBase,
    getSlotTimeFromSettings,
    getSlotTimeFromBookingRow
} = require('../services/booking-session-settings');

const AUTO_NO_CONFIRMATION_REASON = 'Tidak konfirmasi kehadiran sebelum klinik mulai';
const AUTO_NO_CONFIRMATION_REASONS = [
    AUTO_NO_CONFIRMATION_REASON,
    'Tidak konfirmasi kehadiran sebelum jam 09.00 WIB',
    'Tidak konfirmasi kehadiran sebelum jam 14.00 WIB'
];
const bookingPolicy = require('../../../public/scripts/clinic-booking-policy');
const { clinicStartFromSettings, getClinicStart, displayStart } = require('../services/ClinicStartTime');
const { resolveBookingConfirmation } = require('../services/ClinicStartBookingRules');
const ACTIVE_BOOKING_STATUSES = ['pending', 'pending_confirmation', 'confirmed'];
const REACTIVATABLE_STATUSES = ['cancelled', 'no_show'];
const ACTIVE_BOOKING_CONFLICT_MESSAGE = 'Pasien sudah memiliki booking aktif pada tanggal tersebut.';

// A failure to read the NIK never costs a patient her booking.
async function nikMissing(patientId) {
    try {
        return await getPatientIdentity().bookingBlocked(patientId);
    } catch (error) {
        logger.error('[Booking] NIK check skipped', { code: error.code || error.name });
        return false;
    }
}

// Another live booking of the same patient on the same date (re-activating this row would duplicate it).
async function hasOtherActiveBooking(appointment) {
    const [others] = await db.query(
        `SELECT id FROM sunday_appointments
         WHERE patient_id = ? AND appointment_date = ? AND id <> ?
           AND status IN ('pending','pending_confirmation','confirmed','completed')
         LIMIT 1`,
        [appointment.patient_id, appointment.appointment_date, appointment.id]
    );
    return others.length > 0;
}
const PRIVATE_CLINIC_LOCATION = 'klinik_private';

async function requireOpenSundayClinicAccountingDate(req, res, next) {
    try {
        const guard = await acquireSundayClinicAccountingDateGuard(db, {
            appointmentId: req.params.id
        });
        let released = false;
        const releaseOnce = () => {
            if (released) return;
            released = true;
            Promise.resolve(guard.release()).catch(() => {});
        };
        res.once('finish', releaseOnce);
        res.once('close', releaseOnce);
        return next();
    } catch (error) {
        return next(error);
    }
}

// Helper function to get next available practice dates based on configured days
function getNextPracticeDates(availableDays, count = 8, cutoffHour = 21) {
    const practiceDates = [];
    const normalizedDays = Array.from(new Set(
        availableDays
            .map(day => Number.parseInt(day, 10))
            .filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
    ));

    if (!normalizedDays.length) {
        normalizedDays.push(0);
    }

    // Resolve Jakarta calendar components independently of the host timezone.
    const now = new Date();
    const [year, monthNumber, day] = formatDateLocal(now).split('-').map(Number);
    const month = monthNumber - 1;
    const currentHour = Number(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta', hour: '2-digit', hourCycle: 'h23'
    }).format(now));

    // Create date at midnight for today
    let current = new Date(Date.UTC(year, month, day));

    // Staff keeps today's clinic visible until 21:00; patient booking closes at 14:00.
    const isTodayPracticeDay = normalizedDays.includes(current.getUTCDay());
    const isBeforeCutoff = currentHour < cutoffHour;

    // Include today only while the caller's cutoff is still open.
    if (isTodayPracticeDay && isBeforeCutoff) {
        // Create UTC date for API response
        const todayUtc = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
        practiceDates.push(todayUtc);
    }

    // Continue from tomorrow
    current.setUTCDate(current.getUTCDate() + 1);

    while (practiceDates.length < count) {
        if (normalizedDays.includes(current.getUTCDay())) {
            const practiceDateUtc = new Date(Date.UTC(
                current.getUTCFullYear(),
                current.getUTCMonth(),
                current.getUTCDate(),
                0, 0, 0, 0
            ));
            practiceDates.push(practiceDateUtc);
        }
        current.setUTCDate(current.getUTCDate() + 1);
    }

    return practiceDates;
}

function isValidDateOnly(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
}

// A null session is a walk-in: the base returns 'Walk-in'. 'Unknown' only for a non-null unknown session.
function getSessionLabelFromSettings(settings, session) {
    return getSessionLabelFromSettingsBase(settings, session) || 'Unknown';
}

async function getConfiguredPracticeDays() {
    const settings = await getSessionSettings();
    const days = Array.from(new Set(settings.map(setting => setting.dayOfWeek))).sort((left, right) => left - right);
    return days.length ? days : [0];
}

// Helper function to get session time label (async version with fallback)
async function getSessionLabelAsync(session) {
    const settings = await getSessionSettings();
    return getSessionLabelFromSettings(settings, session);
}

// Sync version for backward compatibility (uses cache)
function getSessionLabel(session) {
    return getSessionLabelFromSettings(getCachedSessionSettings(), session);
}

// Helper function to calculate slot time (async version)
async function getSlotTimeAsync(session, slotNumber) {
    const settings = await getSessionSettings();
    return getSlotTimeFromSettings(settings, session, slotNumber);
}

// Sync version for backward compatibility
function getSlotTime(session, slotNumber) {
    return getSlotTimeFromSettings(getCachedSessionSettings(), session, slotNumber);
}

// Helper function to get category label
function getCategoryLabel(category) {
    const labels = {
        'obstetri': 'Kehamilan (Obstetri)',
        'gyn_repro': 'Program Hamil (Reproduksi)',
        'gyn_special': 'Ginekologi Umum'
    };
    return labels[category] || category || '-';
}

function normalizeAppointmentDate(value) {
    return formatDateLocal(value);
}

function formatAppointmentDateId(value, options = {}) {
    const dateOnly = normalizeAppointmentDate(value);
    if (!dateOnly) return '-';
    return DibyaDateTime.date(new Date(`${dateOnly}T12:00:00+07:00`), {
        timeZone: 'Asia/Jakarta',
        ...options
    });
}

function calculateAge(birthDate) {
    if (!(birthDate instanceof Date) || isNaN(birthDate.getTime())) {
        return null;
    }
    const today = getGMT7Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
        age--;
    }
    return age < 0 ? null : age;
}

/**
 * GET /api/sunday-appointments/available
 * Get available slots for a specific date
 */
router.get('/available', verifyPatientToken, async (req, res) => {
    try {
        const { date } = req.query;
        
        if (!date) {
            return res.status(400).json({ message: 'Tanggal harus diisi' });
        }
        
        // Parse date in UTC to avoid timezone issues
        const appointmentDate = new Date(date + 'T00:00:00Z');
        const dayOfWeek = appointmentDate.getUTCDay();
        const sessionSettings = await getSessionSettings();
        const availableSessions = sessionSettings.filter(setting => setting.dayOfWeek === dayOfWeek);
        
        console.log('Available slots request:', { date, dayOfWeek, dateObj: appointmentDate });
        
        if (availableSessions.length === 0) {
            return res.status(400).json({
                message: `Janji temu tidak tersedia di hari ${getDayName(dayOfWeek)}`,
                debug: { date, dayOfWeek, dateObj: appointmentDate.toISOString() }
            });
        }

        // Check if date is disabled (cuti/libur)
        const [disabledCheck] = await db.query(
            `SELECT reason FROM disabled_practice_dates
             WHERE disabled_date = ? AND (location IS NULL OR location = 'klinik_privat')`,
            [date]
        );
        if (disabledCheck.length > 0) {
            return res.status(400).json({
                message: `Maaf, tanggal ini tidak tersedia. ${disabledCheck[0].reason || 'Jadwal tidak tersedia'}`
            });
        }

        // Get booked slots for this date
        const [bookedSlots] = await db.query(
            `SELECT session, slot_number FROM sunday_appointments
             WHERE appointment_date = ? AND status NOT IN ('cancelled', 'no_show')`,
            [date]
        );

        // Build available slots structure from dynamic settings
        const sessions = availableSessions.map(setting => ({
            session: setting.session,
            label: setting.label,
            break: getSessionBreak(setting),
            slots: []
        }));

        // Populate slots for each session
        for (const sessionObj of sessions) {
            const setting = availableSessions.find(s => s.session === sessionObj.session);
            const maxSlots = setting ? setting.maxSlots : 10;

            for (let slot = 1; slot <= maxSlots; slot++) {
                const isBooked = bookedSlots.some(
                    b => b.session === sessionObj.session && b.slot_number === slot
                );
                const slotTime = await getSlotTimeAsync(sessionObj.session, slot);
                sessionObj.slots.push({
                    number: slot,
                    time: slotTime,
                    available: !isBooked
                });
            }
        }
        
        res.json({
            date,
            dayOfWeek: getDayName(dayOfWeek),
            sessions
        });
        
    } catch (error) {
        console.error('Error getting available slots:', error);
        res.status(500).json({ message: 'Terjadi kesalahan saat mengambil data slot' });
    }
});

/**
 * GET /api/sunday-appointments/practice-dates (STAFF ONLY)
 * Next non-holiday practice date for each active booking session.
 */
router.get('/practice-dates', verifyStaffToken, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
        const settings = await getSessionSettings({ strict: true });
        if (!settings.length) return res.json({ practices: [] });
        const candidates = getNextPracticeDates(settings.map(s => s.dayOfWeek), 366);
        const dateStrings = candidates.map(formatDateLocal);
        const [disabledDates] = await db.query(
            `SELECT disabled_date FROM disabled_practice_dates
             WHERE disabled_date IN (?) AND (location IS NULL OR location = 'klinik_privat')`,
            [dateStrings]
        );
        const [closedDates] = await db.query(
            `SELECT clinic_date FROM sunday_clinic_closings
             WHERE clinic_date IN (?)`,
            [dateStrings]
        );
        const disabled = new Set(disabledDates.map(d => typeof d.disabled_date === 'string'
            ? d.disabled_date.substring(0, 10) : formatDateLocal(d.disabled_date)));
        const closed = new Set(closedDates.map(d => typeof d.clinic_date === 'string'
            ? d.clinic_date.substring(0, 10) : formatDateLocal(d.clinic_date)));
        const practices = settings.map(setting => {
            const date = candidates.find(d => {
                const dateOnly = formatDateLocal(d);
                return d.getUTCDay() === setting.dayOfWeek
                    && !disabled.has(dateOnly)
                    && !closed.has(dateOnly);
            });
            return {
                session: setting.session, name: setting.name, dayOfWeek: setting.dayOfWeek,
                date: date ? formatDateLocal(date) : null,
                formatted: date ? DibyaDateTime.date(date, {
                    timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
                }) : null
            };
        }).sort((left, right) => (left.date || '9999-12-31').localeCompare(right.date || '9999-12-31'));
        res.json({ practices });
    } catch (error) {
        console.error('Error getting staff practice dates:', error);
        res.status(500).json({ message: 'Gagal memuat tanggal praktik' });
    }
});

// Preserve the patient-facing dates/sundays response contract.
router.get('/sundays', verifyPatientToken, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    try {
        const configuredDays = await getConfiguredPracticeDays();
        const practiceDates = getNextPracticeDates(configuredDays, 8, 14);
        const formattedSundays = practiceDates.map(date => ({
            date: formatDateLocal(date),
            formatted: DibyaDateTime.date(date, {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                timeZone: 'UTC'
            }),
            dayOfWeek: date.getUTCDay(),
            dayName: getDayName(date.getUTCDay())
        }));

        // Check for disabled dates (klinik_privat or all locations)
        const dateStrings = formattedSundays.map(s => s.date);
        const [disabledDates] = await db.query(
            `SELECT disabled_date, reason FROM disabled_practice_dates
             WHERE disabled_date IN (?) AND (location IS NULL OR location = 'klinik_privat')`,
            [dateStrings]
        );

        // Create a set of disabled date strings for fast lookup
        const disabledSet = new Set(disabledDates.map(d => {
            const dateObj = new Date(d.disabled_date);
            const y = dateObj.getFullYear();
            const m = String(dateObj.getMonth() + 1).padStart(2, '0');
            const day = String(dateObj.getDate()).padStart(2, '0');
            return `${y}-${m}-${day}`;
        }));

        // Filter out disabled dates
        const availableSundays = formattedSundays.filter(s => !disabledSet.has(s.date));

        console.log('Practice dates generated:', formattedSundays.length, 'Available:', availableSundays.length);
        res.json({ sundays: availableSundays, dates: availableSundays });
    } catch (error) {
        console.error('Error getting practice dates:', error);
        res.status(500).json({ message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/book
 * Book an appointment
 */
router.post('/book', verifyPatientToken, async (req, res) => {
    try {
        const { appointment_date, session, slot_number, consultation_category } = req.body;
        let { chief_complaint } = req.body;

        // The portal no longer asks the complaint at booking; the pre-visit form does (and fills it in).
        if (!chief_complaint) chief_complaint = '-';

        // Validation
        if (!appointment_date || !session || !slot_number) {
            return res.status(400).json({ message: 'Semua field harus diisi' });
        }

        const acknowledgement = bookingPolicy.acknowledgement(req.body, req.headers);
        if (acknowledgement.error) return res.status(400).json(acknowledgement.error);

        // Not 409: the booking page reads that as "slot already taken".
        if (await nikMissing(req.user.id)) {
            return res.status(400).json({ code: NIK_REQUIRED, message: 'Lengkapi NIK di sisiwanita.id sebelum booking.' });
        }

        // Get dynamic session settings for validation
        const sessionSettings = await getSessionSettings();
        const sessionSetting = sessionSettings.find(s => s.session === parseInt(session));
        const appointmentDate = new Date(appointment_date + 'T00:00:00Z');
        const appointmentDayOfWeek = appointmentDate.getUTCDay();

        const validSessions = sessionSettings
            .filter(s => s.dayOfWeek === appointmentDayOfWeek)
            .map(s => s.session);

        if (!sessionSetting || !validSessions.includes(parseInt(session))) {
            return res.status(400).json({ message: `Sesi tidak valid (pilihan: ${validSessions.join(', ')})` });
        }

        const maxSlots = sessionSetting ? sessionSetting.maxSlots : 10;
        if (slot_number < 1 || slot_number > maxSlots) {
            return res.status(400).json({ message: `Nomor slot harus antara 1-${maxSlots}` });
        }
        
        if (sessionSetting.dayOfWeek !== appointmentDayOfWeek) {
            return res.status(400).json({
                message: `Sesi ini hanya tersedia di hari ${sessionSetting.dayName}`
            });
        }

        // Every configured private-clinic session requires attendance
        // confirmation, regardless of its name or practice day.
        const requiresConfirmation = requiresAttendanceConfirmation(sessionSetting);
        const clinicStart = clinicStartFromSettings(sessionSettings, appointment_date);
        const { status: bookingStatus, enablePopupNow: enableConfirmationPopupNow } = resolveBookingConfirmation({
            requiresConfirmation,
            appointmentDate: appointment_date,
            clinicStart
        });

        // Check if date is disabled
        const [disabledCheck] = await db.query(
            `SELECT id, reason FROM disabled_practice_dates
             WHERE disabled_date = ? AND (location IS NULL OR location = 'klinik_privat')`,
            [appointment_date]
        );
        if (disabledCheck.length > 0) {
            const reason = disabledCheck[0].reason || 'Jadwal tidak tersedia';
            return res.status(400).json({
                message: `Maaf, tanggal ini tidak tersedia untuk booking. ${reason}`
            });
        }

        // Get patient info
        const [patients] = await db.query(
            'SELECT id, full_name, phone FROM patients WHERE id = ?',
            [req.user.id]
        );
        
        if (patients.length === 0) {
            return res.status(404).json({ message: 'Data pasien tidak ditemukan' });
        }
        
        const patient = patients[0];
        
        // Check if slot is already booked
        const [existingBooking] = await db.query(
            `SELECT id FROM sunday_appointments 
             WHERE appointment_date = ? AND session = ? AND slot_number = ? 
             AND status NOT IN ('cancelled', 'no_show')`,
            [appointment_date, session, slot_number]
        );
        
        if (existingBooking.length > 0) {
            return res.status(409).json({ message: 'Slot ini sudah dibooking oleh pasien lain' });
        }
        
        // Check if patient already has any upcoming appointment
        const [patientExisting] = await db.query(
            `SELECT id, appointment_date, session, slot_number FROM sunday_appointments 
             WHERE patient_id = ? 
             AND appointment_date >= CURDATE()
             AND booking_source = '${PORTAL_SOURCE}'
             AND status NOT IN ('cancelled', 'no_show', 'completed')`,
            [req.user.id]
        );
        
        if (patientExisting.length > 0) {
            const existingAppt = patientExisting[0];
            const existingDate = new Date(existingAppt.appointment_date);
            return res.status(409).json({ 
                message: `Anda sudah memiliki janji temu di Klinik Privat pada ${DibyaDateTime.date(existingDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} sesi ${getSessionLabelFromSettings(sessionSettings, existingAppt.session)}. Anda hanya dapat membooking 1 slot. Silakan batalkan janji temu yang ada jika ingin mengubah jadwal.`
            });
        }
        
        // A walk-in on the chosen date already covers that day for this patient.
        const [walkInOnDate] = await db.query(
            `SELECT id FROM sunday_appointments
             WHERE patient_id = ? AND appointment_date = ? AND booking_source = '${WALK_IN_SOURCE}'
             AND status NOT IN ('cancelled', 'no_show')
             LIMIT 1`,
            [req.user.id, appointment_date]
        );
        if (walkInOnDate.length > 0) {
            return res.status(409).json({ message: 'Anda sudah terdaftar walk-in di Klinik Privat pada tanggal tersebut.' });
        }

        // Validate consultation category
        const validCategories = ['obstetri', 'gyn_repro', 'gyn_special'];
        const category = validCategories.includes(consultation_category) ? consultation_category : 'obstetri';

        // Remove any cancelled/no_show entry for this slot to avoid UNIQUE constraint violation
        await db.query(
            `DELETE FROM sunday_appointments
             WHERE appointment_date = ? AND session = ? AND slot_number = ?
             AND status IN ('cancelled', 'no_show')`,
            [appointment_date, session, slot_number]
        );

        // Generate confirmation token
        const crypto = require('crypto');
        const confirmationToken = crypto.randomBytes(32).toString('hex');

        // Create appointment
        const [result] = await db.query(
            `INSERT INTO sunday_appointments
             (patient_id, patient_name, patient_phone, appointment_date, session, slot_number, chief_complaint, consultation_category, status, confirmation_token, confirmation_popup_enabled_at, booking_policy_acknowledged_at, booking_policy_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(?, NOW(), NULL), IF(?, NOW(), NULL), ?)`,
            [
                patient.id,
                patient.full_name,
                patient.phone,
                appointment_date,
                session,
                slot_number,
                chief_complaint,
                category,
                bookingStatus,
                confirmationToken,
                enableConfirmationPopupNow,
                acknowledgement.accepted,
                acknowledgement.version
            ]
        );

        // Broadcast new booking to all connected staff
        realtimeSync.broadcastNewBooking({
            id: result.insertId,
            patient_name: patient.full_name,
            appointment_date: appointment_date,
            session: session,
            session_label: getSessionLabelFromSettings(sessionSettings, session),
            slot_number: slot_number,
            status: bookingStatus
        });

        // Track booking activity (fire-and-forget)
        patientActivityLogger.logActivity(req.user.id, patientActivityLogger.EVENTS.BOOKING, { detail: 'Booking ' + appointment_date + ' Sesi ' + session }, req);

        const responseMessage = bookingStatus === 'pending_confirmation'
            ? `Booking berhasil! Konfirmasi kehadiran Anda sebelum klinik mulai pukul ${displayStart(clinicStart)} WIB pada hari praktik agar nama Anda muncul di antrian.`
            : 'Booking berhasil! Kehadiran Anda sudah tercatat.';

        res.status(201).json({
            message: responseMessage,
            appointmentId: result.insertId,
            status: bookingStatus,
            requiresConfirmation,
            details: {
                date: DibyaDateTime.date(appointmentDate, {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                }),
                session: getSessionLabelFromSettings(sessionSettings, session),
                time: getSlotTimeFromSettings(sessionSettings, session, slot_number),
                slot: slot_number
            }
        });
        
    } catch (error) {
        console.error('Error booking appointment:', error);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ message: 'Slot ini sudah dibooking oleh pasien lain' });
        }
        res.status(500).json({ message: 'Terjadi kesalahan saat membuat janji temu' });
    }
});

/**
 * GET /api/sunday-appointments/my-bookings
 * Get patient's bookings (used by patient portal)
 * Supports ?status=confirmed,pending filter
 */
router.get('/my-bookings', verifyPatientToken, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    try {
        let query = `SELECT id, appointment_date, session, slot_number, chief_complaint,
                            consultation_category, status, notes, created_at,
                            booking_policy_acknowledged_at, booking_policy_version, booking_source
                     FROM sunday_appointments
                     WHERE patient_id = ?`;
        const params = [req.user.id];

        // Optional status filter
        if (req.query.status) {
            const statuses = req.query.status.split(',').map(s => s.trim());
            query += ` AND status IN (${statuses.map(() => '?').join(',')})`;
            params.push(...statuses);
        }

        query += ` ORDER BY appointment_date DESC, session ASC, slot_number ASC`;

        const [bookings] = await db.query(query, params);
        const sessionSettings = await getSessionSettings();

        const formatted = bookings.map(b => {
            const appointmentDate = normalizeAppointmentDate(b.appointment_date);
            return {
                ...b,
                is_walk_in: isWalkIn(b),
                appointment_date: appointmentDate,
                slot_time: getSlotTimeFromSettings(sessionSettings, b.session, b.slot_number),
                sessionLabel: getSessionLabelFromSettings(sessionSettings, b.session),
                categoryLabel: getCategoryLabel(b.consultation_category),
                dateFormatted: formatAppointmentDateId(appointmentDate, {
                    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
                })
            };
        });

        res.json({ success: true, bookings: formatted });

    } catch (error) {
        console.error('Error getting patient bookings:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * GET /api/sunday-appointments/patient
 * Get patient's appointments
 */
router.get('/patient', verifyPatientToken, async (req, res) => {
    try {
        const [appointments] = await db.query(
            `SELECT id, appointment_date, session, slot_number, chief_complaint, consultation_category, status, notes,
                    cancellation_reason, cancelled_by, cancelled_at, created_at, booking_source
             FROM sunday_appointments
             WHERE patient_id = ?
             ORDER BY appointment_date DESC, session ASC, slot_number ASC`,
            [req.user.id]
        );
        const sessionSettings = await getSessionSettings();

        const formatted = appointments.map(apt => {
            const slotTime = getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number);
            const dateStr = normalizeAppointmentDate(apt.appointment_date);

            let startDateTime = null;
            let arrivalTime = null;
            let arrivalTimeFormatted = null;
            const walkIn = isWalkIn(apt);
            // A walk-in has no slot: it stays current for the whole day (WIB).
            let isPast = walkIn
                ? dateStr < formatDateLocal(new Date())
                : new Date(`${dateStr}T00:00:00+07:00`) < new Date();

            if (slotTime && /^\d{2}:\d{2}$/.test(slotTime)) {
                const start = new Date(`${dateStr}T${slotTime}:00+07:00`); // Create date in GMT+7
                if (!isNaN(start.getTime())) {
                    startDateTime = start.toISOString();
                    const arrival = new Date(start.getTime() - (15 * 60 * 1000));
                    arrivalTime = arrival.toISOString();
                    arrivalTimeFormatted = DibyaDateTime.time(arrival, { hour: '2-digit', minute: '2-digit' });
                    isPast = start < new Date();
                }
            }

                
            return {
                ...apt,
                is_walk_in: walkIn,
                appointment_date: dateStr,
                dateFormatted: formatAppointmentDateId(dateStr, {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                }),
                sessionLabel: getSessionLabelFromSettings(sessionSettings, apt.session),
                time: slotTime,
                startDateTime,
                arrivalTime,
                arrivalTimeFormatted,
                isPast,
                categoryLabel: getCategoryLabel(apt.consultation_category)
            };
        });

        res.json({ appointments: formatted });

    } catch (error) {
        console.error('Error getting patient appointments:', error);
        res.status(500).json({ message: 'Terjadi kesalahan' });
    }
});

/**
 * GET /api/sunday-appointments/my-pending-confirmation
 * Returns the next pending_confirmation appointment for the logged-in patient.
 */
router.get('/my-pending-confirmation', verifyPatientToken, async (req, res) => {
    try {

        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        const [rows] = await db.query(
            `SELECT id, DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date, session, slot_number, chief_complaint, consultation_category, status
             FROM sunday_appointments
             WHERE patient_id = ?
               AND status = 'pending_confirmation'
               AND appointment_date >= CURDATE()
               AND confirmation_popup_enabled_at IS NOT NULL
             ORDER BY appointment_date ASC, session ASC, slot_number ASC
             LIMIT 1`,
            [req.user.id]
        );

        if (rows.length === 0) {
            return res.json({ success: true, appointment: null });
        }

        const apt = rows[0];
        const sessionSettings = await getSessionSettings();
        res.json({
            success: true,
            appointment: {
                id: apt.id,
                appointment_date: apt.appointment_date,
                session_label: getSessionLabelFromSettings(sessionSettings, apt.session),
                slot_time: getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number),
                slot_number: apt.slot_number,
                chief_complaint: apt.chief_complaint,
                status: apt.status
            }
        });
    } catch (error) {
        console.error('Error getting pending confirmation:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/:id/trigger-confirmation-popup (STAFF ONLY)
 * Enable the patient portal attendance confirmation popup for one pending booking.
 */
router.post('/:id/trigger-confirmation-popup', verifyStaffToken, async (req, res) => {
    try {
        if (req.user && req.user.user_type === 'patient') {
            return res.status(403).json({ success: false, message: 'Akses hanya untuk staff' });
        }

        const { id } = req.params;

        const [rows] = await db.query(
            `SELECT id, patient_id, patient_name, appointment_date, session, slot_number, status, confirmation_popup_enabled_at
             FROM sunday_appointments
             WHERE id = ?
             LIMIT 1`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Appointment tidak ditemukan' });
        }

        const appointment = rows[0];
        if (appointment.status !== 'pending_confirmation') {
            return res.status(400).json({ success: false, message: 'Popup hanya bisa dikirim untuk booking yang masih menunggu konfirmasi' });
        }

        await db.query(
            `UPDATE sunday_appointments
             SET confirmation_popup_enabled_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [id]
        );

        try {
            const appointmentDate = new Date(appointment.appointment_date);
            const formattedDate = DibyaDateTime.date(appointmentDate, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric'
            });
            const sessionSettings = await getSessionSettings();

            await createPatientNotification({
                patient_id: appointment.patient_id,
                type: 'appointment',
                title: 'Konfirmasi Kehadiran',
                message: `Mohon konfirmasi kehadiran Anda untuk janji temu ${formattedDate}, ${getSessionLabelFromSettings(sessionSettings, appointment.session)} slot ${appointment.slot_number}.`,
                link: '/patient-menu-simple-trial.html',
                icon: 'fa fa-calendar-check',
                icon_color: 'text-warning'
            });
        } catch (notifError) {
            console.error('Failed to create confirmation popup notification:', notifError);
        }

        if (realtimeSync && realtimeSync.broadcast) {
            realtimeSync.broadcast({
                type: 'appointment:confirmation_popup_triggered',
                appointment_id: Number(id),
                patient_id: appointment.patient_id,
                patient_name: appointment.patient_name
            });
        }

        res.json({
            success: true,
            message: `Popup konfirmasi dikirim untuk ${appointment.patient_name}`,
            appointmentId: Number(id),
            patientId: appointment.patient_id
        });
    } catch (error) {
        console.error('Error triggering confirmation popup:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/walk-in (STAFF ONLY)
 * Create a confirmed walk-in booking (no session, no slot) for a patient who came without booking.
 */
router.post('/walk-in', verifyStaffToken, async (req, res) => {
    let guard = null;
    const releaseGuard = () => {
        if (!guard) return;
        const current = guard;
        guard = null;
        Promise.resolve(current.release()).catch(() => {});
    };
    try {
        if (req.user && req.user.user_type === 'patient') {
            return res.status(403).json({ success: false, message: 'Akses hanya untuk staff' });
        }

        const body = req.body || {};
        const patientId = body.patient_id === undefined || body.patient_id === null
            ? '' : String(body.patient_id).trim();
        if (!patientId) {
            return res.status(400).json({ success: false, message: 'patient_id wajib diisi' });
        }
        const today = formatDateLocal(new Date());
        const appointmentDate = body.appointment_date || today;
        if (!isValidDateString(appointmentDate)) {
            return res.status(400).json({ success: false, code: 'INVALID_DATE', message: INVALID_WALK_IN_DATE_MESSAGE });
        }

        // A closed accounting date throws an AppError with status 409 (answered in the catch below).
        guard = await acquireSundayClinicAccountingDateGuard(db, { clinicDate: appointmentDate });

        const appointment = await createWalkInBooking(db, {
            patientId,
            appointmentDate,
            category: body.consultation_category,
            chiefComplaint: body.chief_complaint,
            staffId: String(req.user.id),
            today
        });
        releaseGuard();

        try {
            realtimeSync.broadcastNewBooking({
                id: appointment.id,
                patient_name: appointment.patient_name,
                session: null,
                session_label: WALK_IN_LABEL,
                slot_number: null,
                status: 'confirmed',
                is_walk_in: true,
                _event: 'walk_in_created'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        return res.status(201).json({
            success: true,
            appointment: { ...appointment, is_walk_in: true, sessionLabel: WALK_IN_LABEL }
        });
    } catch (error) {
        releaseGuard();
        if (error instanceof WalkInError) {
            return res.status(error.status).json({ success: false, code: error.code, message: error.message });
        }
        if (error && error.statusCode && error.statusCode < 500) {
            return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
        }
        console.error('Error creating walk-in booking:', error);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/:id/manual-confirm (STAFF ONLY)
 * Confirm attendance when the patient has arrived but did not confirm in the portal.
 */
router.post('/:id/manual-confirm', verifyStaffToken, async (req, res) => {
    try {
        if (req.user && req.user.user_type === 'patient') {
            return res.status(403).json({ success: false, message: 'Akses hanya untuk staff' });
        }

        const { id } = req.params;
        const [rows] = await db.query(
            `SELECT id, patient_id, patient_name, appointment_date, session, slot_number, status,
                    cancellation_reason, cancelled_by
             FROM sunday_appointments
             WHERE id = ?
             LIMIT 1`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Appointment tidak ditemukan' });
        }

        const appointment = rows[0];
        const expiredByNoConfirmation = appointment.status === 'cancelled'
            && appointment.cancelled_by === 'system'
            && AUTO_NO_CONFIRMATION_REASONS.includes(appointment.cancellation_reason);
        if (!['pending', 'pending_confirmation'].includes(appointment.status) && !expiredByNoConfirmation) {
            return res.status(400).json({
                success: false,
                message: 'Hanya appointment yang belum dikonfirmasi yang dapat dikonfirmasi manual'
            });
        }

        if (REACTIVATABLE_STATUSES.includes(appointment.status) && await hasOtherActiveBooking(appointment)) {
            return res.status(409).json({ success: false, message: ACTIVE_BOOKING_CONFLICT_MESSAGE });
        }

        await db.query(
            `UPDATE sunday_appointments
             SET status = 'confirmed',
                 confirmed_at = NOW(),
                 cancellation_reason = NULL,
                 cancelled_by = NULL,
                 cancelled_at = NULL,
                 updated_at = NOW()
             WHERE id = ?`,
            [id]
        );

        try {
            const sessionSettings = await getSessionSettings();
            realtimeSync.broadcastNewBooking({
                id: Number(id),
                patient_name: appointment.patient_name,
                session: appointment.session,
                session_label: getSessionLabelFromSettings(sessionSettings, appointment.session),
                slot_number: appointment.slot_number,
                status: 'confirmed',
                _event: 'attendance_confirmed_by_staff'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        res.json({
            success: true,
            message: `Kehadiran ${appointment.patient_name} berhasil dikonfirmasi oleh staff`
        });
    } catch (error) {
        console.error('Error manually confirming attendance:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/:id/confirm-attendance
 * Confirm attendance via patient portal (authenticated)
 */
router.post('/:id/confirm-attendance', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await db.query(
            `SELECT id, patient_id, DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date_str, patient_name, session, slot_number, status
             FROM sunday_appointments
             WHERE id = ? AND patient_id = ? AND status = 'pending_confirmation'`,
            [id, req.user.id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Jadwal tidak ditemukan atau sudah dikonfirmasi' });
        }

        const clinicStart = await getClinicStart(rows[0].appointment_date_str);
        const [confirmationResult] = await db.query(
            `UPDATE sunday_appointments
             SET status = 'confirmed', confirmed_at = NOW(), updated_at = NOW()
             WHERE id = ? AND patient_id = ? AND status = 'pending_confirmation'
               AND (appointment_date > CURDATE()
                    OR (appointment_date = CURDATE() AND CURTIME() < ?))`,
            [id, req.user.id, `${clinicStart}:00`]
        );

        if (confirmationResult.affectedRows !== 1) {
            return res.status(409).json({
                success: false,
                message: 'Jadwal tidak dapat dikonfirmasi karena batas waktu telah lewat atau statusnya sudah berubah'
            });
        }

        // Broadcast to staff
        try {
            const sessionSettings = await getSessionSettings();
            realtimeSync.broadcastNewBooking({
                id: parseInt(id),
                patient_name: rows[0].patient_name,
                session: rows[0].session,
                session_label: getSessionLabelFromSettings(sessionSettings, rows[0].session),
                slot_number: rows[0].slot_number,
                status: 'confirmed',
                _event: 'attendance_confirmed'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        res.json({ success: true, message: 'Kehadiran dikonfirmasi! Nama Anda akan muncul di antrian.' });
    } catch (error) {
        console.error('Error confirming attendance:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/:id/cancel-attendance
 * Cancel attendance via patient portal (authenticated, no reason required)
 */
router.post('/:id/cancel-attendance', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await db.query(
            `SELECT id, patient_id, patient_name, session, slot_number, status
             FROM sunday_appointments
             WHERE id = ? AND patient_id = ? AND status = 'pending_confirmation'`,
            [id, req.user.id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Jadwal tidak ditemukan atau sudah diproses' });
        }

        await db.query(
            `UPDATE sunday_appointments
             SET status = 'cancelled',
                 cancelled_by = 'patient',
                 cancellation_reason = 'Tidak dapat hadir (konfirmasi hari-H)',
                 cancelled_at = NOW()
             WHERE id = ?`,
            [id]
        );

        // Broadcast slot released
        try {
            realtimeSync.broadcastCancellation({
                id: parseInt(id),
                patient_name: rows[0].patient_name,
                session: rows[0].session,
                slot_number: rows[0].slot_number,
                status: 'cancelled'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        res.json({ success: true, message: 'Jadwal dibatalkan.' });
    } catch (error) {
        console.error('Error cancelling attendance:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * GET /api/sunday-appointments/by-token/:token
 * Get appointment info by confirmation token (no auth — token IS the auth)
 */
router.get('/by-token/:token', async (req, res) => {
    try {
        const { token } = req.params;

        if (!token || token.length !== 64) {
            return res.status(400).json({ success: false, message: 'Token tidak valid' });
        }

        const [rows] = await db.query(
            `SELECT id, patient_name, appointment_date, session, slot_number, chief_complaint, status
             FROM sunday_appointments
             WHERE confirmation_token = ?`,
            [token]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Token tidak ditemukan' });
        }

        const apt = rows[0];
        const sessionSettings = await getSessionSettings();

        // Check if token is still usable
        if (apt.status !== 'pending_confirmation') {
            const statusLabel = apt.status === 'confirmed' ? 'sudah dikonfirmasi'
                : apt.status === 'cancelled' ? 'sudah dibatalkan'
                : apt.status;
            return res.json({
                success: true,
                appointment: {
                    id: apt.id,
                    patient_name: apt.patient_name,
                    appointment_date: normalizeAppointmentDate(apt.appointment_date),
                    session_label: getSessionLabelFromSettings(sessionSettings, apt.session),
                    slot_time: getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number),
                    chief_complaint: apt.chief_complaint,
                    status: apt.status
                },
                expired: true,
                expiredMessage: `Jadwal ini ${statusLabel}.`
            });
        }

        res.json({
            success: true,
            appointment: {
                id: apt.id,
                patient_name: apt.patient_name,
                appointment_date: normalizeAppointmentDate(apt.appointment_date),
                session_label: getSessionLabelFromSettings(sessionSettings, apt.session),
                slot_time: getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number),
                chief_complaint: apt.chief_complaint,
                status: apt.status
            },
            expired: false
        });
    } catch (error) {
        console.error('Error getting appointment by token:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/by-token/:token/confirm
 * Confirm attendance via WhatsApp link token (no auth)
 */
router.post('/by-token/:token/confirm', async (req, res) => {
    try {
        const { token } = req.params;

        const [rows] = await db.query(
            `SELECT id, patient_id, DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date_str, patient_name, session, slot_number, status
             FROM sunday_appointments
             WHERE confirmation_token = ? AND status = 'pending_confirmation'`,
            [token]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Token tidak valid atau sudah kedaluwarsa' });
        }

        const apt = rows[0];
        const sessionSettings = await getSessionSettings();

        const clinicStart = await getClinicStart(apt.appointment_date_str);
        const [confirmationResult] = await db.query(
            `UPDATE sunday_appointments
             SET status = 'confirmed', confirmed_at = NOW(), updated_at = NOW()
             WHERE id = ? AND status = 'pending_confirmation'
               AND (appointment_date > CURDATE()
                    OR (appointment_date = CURDATE() AND CURTIME() < ?))`,
            [apt.id, `${clinicStart}:00`]
        );

        if (confirmationResult.affectedRows !== 1) {
            return res.status(409).json({
                success: false,
                message: 'Jadwal tidak dapat dikonfirmasi karena batas waktu telah lewat atau statusnya sudah berubah'
            });
        }

        // Create in-app notification
        try {
            await createPatientNotification({
                patient_id: apt.patient_id,
                type: 'appointment',
                title: 'Kehadiran Dikonfirmasi',
                message: `Kehadiran Anda (${getSessionLabelFromSettings(sessionSettings, apt.session)}, slot ${apt.slot_number}) telah dikonfirmasi. Nama Anda akan muncul di antrian.`,
                link: '/riwayat-kunjungan.html',
                icon: 'fa fa-check-circle',
                icon_color: 'text-success'
            });
        } catch (notifErr) {
            console.error('Notification error:', notifErr.message);
        }

        // Broadcast to staff
        try {
            realtimeSync.broadcastNewBooking({
                id: apt.id,
                patient_name: apt.patient_name,
                session: apt.session,
                session_label: getSessionLabelFromSettings(sessionSettings, apt.session),
                slot_number: apt.slot_number,
                status: 'confirmed',
                _event: 'attendance_confirmed'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        res.json({ success: true, message: 'Kehadiran berhasil dikonfirmasi! Nama Anda akan muncul di antrian.' });
    } catch (error) {
        console.error('Error confirming by token:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/by-token/:token/cancel
 * Cancel attendance via WhatsApp link token (no auth)
 */
router.post('/by-token/:token/cancel', async (req, res) => {
    try {
        const { token } = req.params;

        const [rows] = await db.query(
            `SELECT id, patient_id, patient_name, session, slot_number, status
             FROM sunday_appointments
             WHERE confirmation_token = ? AND status = 'pending_confirmation'`,
            [token]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Token tidak valid atau sudah kedaluwarsa' });
        }

        const apt = rows[0];
        const sessionSettings = await getSessionSettings();

        await db.query(
            `UPDATE sunday_appointments
             SET status = 'cancelled',
                 cancelled_by = 'patient',
                 cancellation_reason = 'Tidak dapat hadir (konfirmasi via WhatsApp)',
                 cancelled_at = NOW()
             WHERE id = ?`,
            [apt.id]
        );

        // Create in-app notification
        try {
            await createPatientNotification({
                patient_id: apt.patient_id,
                type: 'appointment',
                title: 'Jadwal Dibatalkan',
                message: `Jadwal Anda (${getSessionLabelFromSettings(sessionSettings, apt.session)}, slot ${apt.slot_number}) telah dibatalkan.`,
                link: '/riwayat-kunjungan.html',
                icon: 'fa fa-times-circle',
                icon_color: 'text-danger'
            });
        } catch (notifErr) {
            console.error('Notification error:', notifErr.message);
        }

        // Broadcast slot released
        try {
            realtimeSync.broadcastCancellation({
                id: apt.id,
                patient_name: apt.patient_name,
                session: apt.session,
                slot_number: apt.slot_number,
                status: 'cancelled'
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        res.json({ success: true, message: 'Jadwal berhasil dibatalkan.' });
    } catch (error) {
        console.error('Error cancelling by token:', error);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    }
});

/**
 * PUT /api/sunday-appointments/:id/cancel
 * Cancel an appointment
 */
router.put('/:id/cancel', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        
        // Check if appointment exists and belongs to patient
        const [appointments] = await db.query(
            'SELECT * FROM sunday_appointments WHERE id = ? AND patient_id = ?',
            [id, req.user.id]
        );
        
        if (appointments.length === 0) {
            return res.status(404).json({ message: 'Janji temu tidak ditemukan' });
        }
        
        const appointment = appointments[0];

        if (isWalkIn(appointment)) {
            return res.status(403).json({ message: 'Booking walk-in hanya dapat dibatalkan oleh klinik.' });
        }
        
        const cancellationReason = typeof reason === 'string' ? reason.trim() : '';
        if (!cancellationReason || cancellationReason.length < 10) {
            return res.status(400).json({ message: 'Mohon berikan alasan pembatalan minimal 10 karakter' });
        }

        if (appointment.status === 'cancelled') {
            return res.status(400).json({ message: 'Janji temu sudah dibatalkan' });
        }
        
        if (appointment.status === 'completed') {
            return res.status(400).json({ message: 'Janji temu yang sudah selesai tidak dapat dibatalkan' });
        }

        const slotTime = await getSlotTimeAsync(appointment.session, appointment.slot_number);
        if (slotTime) {
            const appointmentStart = new Date(`${appointment.appointment_date}T${slotTime}:00`);
            if (!isNaN(appointmentStart.getTime()) && appointmentStart <= new Date()) {
                return res.status(400).json({ message: 'Janji temu yang sudah berjalan atau lewat tidak dapat dibatalkan' });
            }
        }
        
        // Update status to cancelled
        await db.query(
            `UPDATE sunday_appointments
             SET status = 'cancelled',
                 cancellation_reason = ?,
                 cancelled_by = 'patient',
                 cancelled_at = NOW(),
                 updated_at = NOW()
             WHERE id = ?`,
            [cancellationReason, id]
        );

        // Broadcast cancellation to staff
        realtimeSync.broadcastBookingCancel({
            id: id,
            patient_name: appointment.patient_name,
            appointment_date: appointment.appointment_date
        });

        res.json({ success: true, message: 'Janji temu berhasil dibatalkan', reason: cancellationReason });
        
    } catch (error) {
        console.error('Error cancelling appointment:', error);
        res.status(500).json({ message: 'Terjadi kesalahan' });
    }
});

/**
 * POST /api/sunday-appointments/:id/start-clinic-record
 * Ensure Sunday Clinic medical record exists for the appointment and return MR info
 */
router.post('/:id/start-clinic-record', verifyStaffToken, requireOpenSundayClinicAccountingDate, async (req, res) => {
    try {
        const { id } = req.params;
        const { category: requestCategory } = req.body || {};

        const [appointments] = await db.query(
            `SELECT a.*, a.consultation_category, p.id AS patient_db_id, p.full_name
             FROM sunday_appointments a
             LEFT JOIN patients p ON CAST(a.patient_id AS CHAR) = CAST(p.id AS CHAR)
             WHERE a.id = ?
             LIMIT 1`,
            [id]
        );

        if (appointments.length === 0) {
            return res.status(404).json({ message: 'Janji temu tidak ditemukan' });
        }

        const appointment = appointments[0];

        if (!appointment.patient_db_id) {
            return res.status(400).json({ message: 'Data pasien belum tersedia untuk janji temu ini' });
        }

        const userId = req.user && req.user.id ? req.user.id : null;

        // Fetch latest intake data for the patient to determine correct category
        let intakeData = null;
        try {
            const [intakeRows] = await db.query(
                `SELECT payload FROM patient_intake_submissions
                 WHERE patient_id = ? AND status = 'verified'
                 ORDER BY created_at DESC
                 LIMIT 1`,
                [appointment.patient_db_id]
            );

            if (intakeRows.length > 0 && intakeRows[0].payload) {
                intakeData = typeof intakeRows[0].payload === 'string'
                    ? JSON.parse(intakeRows[0].payload)
                    : intakeRows[0].payload;
            }
        } catch (intakeError) {
            console.error('Failed to fetch intake data, will use default category:', intakeError);
        }

        // Priority: 1) Staff selection from modal, 2) Appointment category, 3) Intake data
        const validCategories = ['obstetri', 'gyn_repro', 'gyn_special'];
        const finalCategory = validCategories.includes(requestCategory)
            ? requestCategory
            : (appointment.consultation_category || null);

        const { record, created } = await createSundayClinicRecord({
            appointmentId: appointment.id,
            patientId: appointment.patient_db_id,
            category: finalCategory,
            intakeData: intakeData,
            createdBy: userId
        });

        // A sent "Siapkan Kunjungan" form becomes the anamnesa right away; never blocks the visit.
        const anamnesaFromPatient = await getPreAnamnesaRecorder().recordVisit({
            appointmentId: appointment.id,
            mrId: record.mr_id,
            patientId: record.patient_id,
            visitCategory: record.mr_category
        });

        // Pressed by the doctor on the day of the visit: the examination starts here, without a second click.
        await startExamForDoctor({ user: req.user, appointment, record });

        res.json({
            success: true,
            created,
            anamnesaFromPatient,
            record: {
                id: record.id,
                mrId: record.mr_id,
                status: record.status,
                folderPath: record.folder_path,
                patientId: record.patient_id,
                appointmentId: record.appointment_id,
                createdAt: record.created_at,
                updatedAt: record.updated_at,
                lastActivityAt: record.last_activity_at,
                finalizedAt: record.finalized_at,
                finalizedBy: record.finalized_by
            }
        });

    } catch (error) {
        console.error('Error starting Sunday clinic record:', error);
        res.status(500).json({ message: 'Terjadi kesalahan saat memulai rekam medis Klinik Private' });
    }
});

/**
 * GET /api/sunday-appointments/list (STAFF ONLY)
 * Get all appointments with filters
 */
router.get('/list', verifyStaffToken, async (req, res) => {
    try {
        const { date, status, session, source, from } = req.query;
        
        let query = `
            SELECT a.*, p.full_name, p.phone, p.email, p.birth_date AS patient_birth_date
            FROM sunday_appointments a
            LEFT JOIN patients p ON CAST(a.patient_id AS CHAR) = CAST(p.id AS CHAR)
            WHERE 1=1
        `;
        const params = [];
        
        if (date) {
            query += ' AND a.appointment_date = ?';
            params.push(date);
        }
        
        const walkInOnly = source === WALK_IN_SOURCE;
        if (walkInOnly) {
            query += ' AND a.booking_source = ? AND a.appointment_date >= ?';
            params.push(WALK_IN_SOURCE, isValidDateOnly(from) ? from : formatDateLocal(new Date()));
        }
        
        if (status) {
            query += ' AND a.status = ?';
            params.push(status);
        } else {
            // Keep automatic no-confirmation expirations visible so staff can
            // restore attendance when the patient has actually arrived.
            query += ` AND (
                a.status != ? OR (
                    a.status = ?
                    AND a.cancelled_by = ?
                    AND a.cancellation_reason IN (${AUTO_NO_CONFIRMATION_REASONS.map(() => '?').join(', ')})
                )
            )`;
            params.push('cancelled', 'cancelled', 'system', ...AUTO_NO_CONFIRMATION_REASONS);
        }
        
        if (session) {
            query += ' AND a.session = ?';
            params.push(session);
        }
        
        query += walkInOnly
            ? ' ORDER BY a.appointment_date ASC, a.id ASC'
            : ' ORDER BY a.appointment_date DESC, a.session IS NULL, a.session ASC, a.slot_number ASC, a.id ASC';
        
        const [appointments] = await db.query(query, params);
        const sessionSettings = await getSessionSettings();

        // New patient = no Private Clinic visit record before the appointment date.
        // Visits at other hospitals do not count.
        const firstPrivateVisit = new Map();
        const patientIds = [...new Set(appointments
            .map(apt => apt.patient_id)
            .filter(id => id !== null && id !== undefined && id !== '')
            .map(String))];
        if (patientIds.length) {
            const [visitRows] = await db.query(
                `SELECT patient_id, DATE_FORMAT(MIN(created_at), '%Y-%m-%d') AS first_visit_date
                 FROM sunday_clinic_records
                 WHERE patient_id IN (?)
                   AND (visit_location = ? OR visit_location IS NULL)
                 GROUP BY patient_id`,
                [patientIds, PRIVATE_CLINIC_LOCATION]
            );
            visitRows.forEach(row => firstPrivateVisit.set(String(row.patient_id), row.first_visit_date));
        }

        // Patient pre-visit anamnesa flags (one batch call); a failure leaves both flags false.
        let preAnamnesaFlags = new Map();
        try {
            preAnamnesaFlags = await getPreAnamnesaService().flagsForAppointments(appointments.map(apt => apt.id)) || new Map();
        } catch (preError) {
            logger.error('Failed to load pre-anamnesa queue flags', { error: preError.message });
        }

        const formatted = appointments.map(apt => {
            const preFlags = preAnamnesaFlags.get(apt.id) || {};
            const firstVisitDate = firstPrivateVisit.get(String(apt.patient_id));
            const isNewPatient = Boolean(apt.patient_id)
                && (!firstVisitDate || firstVisitDate >= formatDateLocal(apt.appointment_date));
            const birthDateSource = apt.patient_birth_date ? new Date(apt.patient_birth_date) : null;
            const hasValidBirth = birthDateSource && !isNaN(birthDateSource.getTime());
            const patientAge = hasValidBirth ? calculateAge(birthDateSource) : null;
            const birthIso = hasValidBirth ? birthDateSource.toISOString() : null;

            return {
                ...apt,
                is_walk_in: isWalkIn(apt),
                is_new_patient: isNewPatient,
                pre_anamnesa_submitted: Boolean(preFlags.submitted),
                pre_anamnesa_danger: Boolean(preFlags.danger),
                patientAge,
                patientBirthDate: birthIso,
                dateFormatted: DibyaDateTime.date(new Date(apt.appointment_date), {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                }),
                sessionLabel: getSessionLabelFromSettings(sessionSettings, apt.session),
                time: getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number),
                categoryLabel: getCategoryLabel(apt.consultation_category)
            };
        });

        res.json({ appointments: formatted });
        
    } catch (error) {
        console.error('Error getting appointments list:', error);
        res.status(500).json({ message: 'Terjadi kesalahan' });
    }
});

/**
 * GET /api/sunday-appointments/patient-by-id (STAFF ONLY)
 * Get patient's appointments by patient ID (for staff use)
 */
router.get('/patient-by-id', verifyStaffToken, async (req, res) => {
    try {
        const { patientId } = req.query;
        
        if (!patientId) {
            return res.status(400).json({ 
                success: false, 
                message: 'Patient ID required' 
            });
        }
        
        const [appointments] = await db.query(
            `SELECT id, appointment_date, session, slot_number, chief_complaint, status, notes,
                    cancellation_reason, cancelled_by, cancelled_at, created_at
             FROM sunday_appointments
             WHERE patient_id = ?
             ORDER BY appointment_date DESC, session ASC, slot_number ASC`,
            [patientId]
        );
        
        const sessionSettings = await getSessionSettings();

        const formatted = appointments.map(apt => {
            const slotTime = getSlotTimeFromSettings(sessionSettings, apt.session, apt.slot_number);

            // Calculate isPast correctly with GMT+7 timezone
            let isPast = new Date(apt.appointment_date) < new Date();
            if (slotTime && /^\d{2}:\d{2}$/.test(slotTime)) {
                const aptDate = new Date(apt.appointment_date);
                const gmt7Offset = aptDate.getTime() + (7 * 60 * 60 * 1000);
                const dateStr = formatDateLocal(new Date(gmt7Offset));
                const start = new Date(`${dateStr}T${slotTime}:00+07:00`);
                if (!isNaN(start.getTime())) {
                    isPast = start < new Date();
                }
            }

            return {
                ...apt,
                dateFormatted: DibyaDateTime.date(new Date(apt.appointment_date), {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                }),
                sessionLabel: getSessionLabelFromSettings(sessionSettings, apt.session),
                time: slotTime,
                isPast
            };
        });
        
        res.json({ 
            success: true, 
            appointments: formatted 
        });
        
    } catch (error) {
        console.error('Error getting patient appointments by ID:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Terjadi kesalahan' 
        });
    }
});

/**
 * PUT /api/sunday-appointments/:id/status (STAFF ONLY)
 * Update appointment status
 */
/**
 * PATCH /api/sunday-appointments/:id/category
 * Staff change the booking category from the Klinik Privat list.
 * If a DRD already exists for this booking, its mr_category changes in the same transaction
 * (user decision 2026-12-12), so the list and the medical record stay equal.
 */
router.patch('/:id/category', verifyStaffToken, async (req, res) => {
    const category = req.body ? req.body.category : null;
    if (!isConsultationCategory(category)) {
        return res.status(400).json({ success: false, message: 'Kategori tidak valid' });
    }

    let conn;
    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        const [appointments] = await conn.query(
            'SELECT id, patient_id, patient_name, appointment_date, session, status, consultation_category FROM sunday_appointments WHERE id = ? FOR UPDATE',
            [req.params.id]
        );
        if (appointments.length === 0) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'Janji temu tidak ditemukan' });
        }
        const appointment = appointments[0];

        const [records] = await conn.query(
            'SELECT id, mr_id, mr_category, patient_id FROM sunday_clinic_records WHERE appointment_id = ? FOR UPDATE',
            [appointment.id]
        );

        await conn.query(
            'UPDATE sunday_appointments SET consultation_category = ?, updated_at = NOW() WHERE id = ?',
            [category, appointment.id]
        );
        const changedRecords = records.filter(record => record.mr_category !== category);
        for (const record of changedRecords) {
            await conn.query(
                'UPDATE sunday_clinic_records SET mr_category = ?, updated_at = NOW() WHERE id = ?',
                [category, record.id]
            );
        }

        await conn.commit();

        for (const record of changedRecords) {
            await getPreAnamnesaRecorder().recordVisit({
                appointmentId: appointment.id, mrId: record.mr_id, patientId: record.patient_id,
                visitCategory: category, rebuild: true
            });
        }

        try {
            await activityLogger.log({
                userId: req.user && req.user.id,
                userName: req.user && req.user.name,
                action: 'update_appointment_category',
                entityType: 'sunday_appointments',
                entityId: String(appointment.id),
                details: {
                    appointmentId: appointment.id,
                    patientId: appointment.patient_id,
                    oldCategory: appointment.consultation_category || null,
                    newCategory: category,
                    records: changedRecords.map(record => ({
                        mrId: record.mr_id,
                        oldCategory: record.mr_category
                    }))
                }
            });
        } catch (logError) {
            console.error('Failed to log appointment category change:', logError.message);
        }

        try {
            realtimeSync.broadcastBookingUpdate({
                id: appointment.id,
                patient_name: appointment.patient_name,
                appointment_date: appointment.appointment_date,
                session: appointment.session,
                status: appointment.status
            });
        } catch (rtErr) {
            console.error('Realtime broadcast error:', rtErr.message);
        }

        return res.json({
            success: true,
            message: 'Kategori berhasil diubah',
            data: {
                id: appointment.id,
                old_category: appointment.consultation_category || null,
                new_category: category,
                mr_ids: records.map(record => record.mr_id)
            }
        });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) { /* ignore */ }
        }
        console.error('Error updating appointment category:', error.message);
        return res.status(500).json({ success: false, message: 'Terjadi kesalahan' });
    } finally {
        if (conn) conn.release();
    }
});

router.put('/:id/status', verifyStaffToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { status, notes, cancellationReason } = req.body;
        
        const validStatuses = ['pending', 'pending_confirmation', 'confirmed', 'completed', 'cancelled', 'no_show'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ message: 'Status tidak valid' });
        }

        let trimmedNotes = typeof notes === 'string' ? notes.trim() : null;
        if (trimmedNotes === '') {
            trimmedNotes = null;
        }

        let trimmedCancellation = typeof cancellationReason === 'string' ? cancellationReason.trim() : null;
        if (trimmedCancellation === '') {
            trimmedCancellation = null;
        }
        const cancellationReasonToSave = status === 'cancelled'
            ? (trimmedCancellation || trimmedNotes || null)
            : null;
        const cancelledByValue = status === 'cancelled' ? 'staff' : null;
        const cancelledAtClause = status === 'cancelled' ? 'NOW()' : 'NULL';

        // Get appointment details first for notification
        const [appointments] = await db.query(
            `SELECT sa.*, bs.session_name, bs.start_time, bs.slot_duration, bs.break_start_time, bs.break_duration_minutes
             FROM sunday_appointments sa
             LEFT JOIN booking_settings bs ON sa.session = bs.session_number
             WHERE sa.id = ?`,
            [id]
        );

        if (appointments.length === 0) {
            return res.status(404).json({ message: 'Appointment tidak ditemukan' });
        }

        const appointment = appointments[0];
        const walkInBooking = isWalkIn(appointment);

        if (walkInBooking && WALK_IN_FORBIDDEN_STATUSES.includes(status)) {
            return res.status(400).json({ message: 'Booking walk-in tidak memerlukan konfirmasi kehadiran.' });
        }

        if (REACTIVATABLE_STATUSES.includes(appointment.status)
            && ACTIVE_BOOKING_STATUSES.includes(status)
            && await hasOtherActiveBooking(appointment)) {
            return res.status(409).json({ message: ACTIVE_BOOKING_CONFLICT_MESSAGE });
        }

        await db.query(
            `UPDATE sunday_appointments
             SET status = ?,
                 notes = ?,
                 cancellation_reason = ?,
                 cancelled_by = ?,
                 cancelled_at = ${cancelledAtClause},
                 updated_at = NOW()
             WHERE id = ?`,
            [status, trimmedNotes, cancellationReasonToSave, cancelledByValue, id]
        );

        // Create patient notification based on status change
        try {
            const appointmentDate = new Date(appointment.appointment_date);
            const formattedDate = DibyaDateTime.date(appointmentDate, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric'
            });

            // Calculate slot time
            // A walk-in has no slot time; name it "Walk-in" instead.
            const atText = walkInBooking
                ? `(${WALK_IN_LABEL})`
                : `pukul ${getSlotTimeFromBookingRow(appointment)}`;

            const statusMessages = {
                'confirmed': {
                    title: 'Janji Temu Dikonfirmasi',
                    message: `Janji temu Anda pada ${formattedDate} ${atText} telah dikonfirmasi. Sampai jumpa di klinik!`,
                    icon: 'fa fa-check-circle',
                    icon_color: 'text-success'
                },
                'cancelled': {
                    title: 'Janji Temu Dibatalkan',
                    message: `Janji temu Anda pada ${formattedDate} ${atText} telah dibatalkan.${cancellationReasonToSave ? ' Alasan: ' + cancellationReasonToSave : ''}`,
                    icon: 'fa fa-times-circle',
                    icon_color: 'text-danger'
                },
                'completed': {
                    title: 'Kunjungan Selesai',
                    message: `Terima kasih telah berkunjung pada ${formattedDate}. Semoga lekas sembuh!`,
                    icon: 'fa fa-heart',
                    icon_color: 'text-info'
                },
                'no_show': {
                    title: 'Tidak Hadir',
                    message: `Anda tidak hadir pada janji temu ${formattedDate} ${atText}. Silakan booking ulang jika masih membutuhkan konsultasi.`,
                    icon: 'fa fa-user-times',
                    icon_color: 'text-warning'
                }
            };

            if (statusMessages[status] && appointment.patient_id) {
                await createPatientNotification({
                    patient_id: appointment.patient_id,
                    type: 'appointment',
                    ...statusMessages[status]
                });
            }
        } catch (notifError) {
            console.error('Failed to create patient notification:', notifError);
        }

        // Broadcast status update to all staff
        realtimeSync.broadcastBookingUpdate({
            id: id,
            patient_name: appointment.patient_name,
            appointment_date: appointment.appointment_date,
            session: appointment.session,
            status: status
        });

        res.json({ message: 'Status berhasil diupdate' });

    } catch (error) {
        console.error('Error updating appointment status:', error);
        res.status(500).json({ message: 'Terjadi kesalahan' });
    }
});

module.exports = router;
module.exports.invalidateSessionSettingsCache = invalidateSessionSettingsCache;
