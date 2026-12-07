'use strict';

/**
 * Walk-in bookings: created by staff for patients who come without an online
 * booking. They have no session and no slot.
 */

const WALK_IN_SOURCE = 'walk_in';
const PORTAL_SOURCE = 'portal';
const WALK_IN_LABEL = 'Walk-in';
// A walk-in is confirmed on creation; it never waits for patient confirmation.
const WALK_IN_FORBIDDEN_STATUSES = ['pending', 'pending_confirmation'];

function isWalkIn(row) {
    if (!row) return false;
    return row.booking_source === WALK_IN_SOURCE || row.session == null;
}

const INVALID_WALK_IN_DATE_MESSAGE = 'Tanggal walk-in tidak valid. Pilih hari ini atau tanggal berikutnya.';
const VALID_CATEGORIES = ['obstetri', 'gyn_repro', 'gyn_special'];
const DEFAULT_CATEGORY = 'obstetri';

class WalkInError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'WalkInError';
        this.status = status;
        this.code = code;
    }
}

function isValidDateString(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
}

/**
 * Creates a confirmed walk-in booking (no session, no slot) for a patient.
 * `today` is a WIB 'YYYY-MM-DD' string supplied by the caller.
 */
async function createWalkInBooking(db, { patientId, appointmentDate, category, chiefComplaint, staffId, today }) {
    if (!isValidDateString(appointmentDate) || !isValidDateString(today) || appointmentDate < today) {
        throw new WalkInError(400, 'INVALID_DATE', INVALID_WALK_IN_DATE_MESSAGE);
    }
    const safeCategory = VALID_CATEGORIES.includes(category) ? category : DEFAULT_CATEGORY;
    const complaint = typeof chiefComplaint === 'string' && chiefComplaint.trim() ? chiefComplaint.trim() : '-';

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        // Lock the patient row first so two staff members cannot both pass the duplicate check.
        const [patients] = await connection.query(
            'SELECT id, full_name, phone FROM patients WHERE id = ? FOR UPDATE',
            [patientId]
        );
        if (!patients.length) {
            throw new WalkInError(404, 'PATIENT_NOT_FOUND', 'Pasien tidak ditemukan.');
        }
        const patient = patients[0];

        const [existing] = await connection.query(
            `SELECT id FROM sunday_appointments
             WHERE patient_id = ? AND appointment_date = ? AND status NOT IN ('cancelled', 'no_show')
             LIMIT 1`,
            [patient.id, appointmentDate]
        );
        if (existing.length) {
            throw new WalkInError(409, 'ALREADY_BOOKED', `Pasien sudah memiliki booking pada ${appointmentDate}.`);
        }

        const [result] = await connection.query(
            `INSERT INTO sunday_appointments
             (patient_id, patient_name, patient_phone, appointment_date, session, slot_number,
              chief_complaint, consultation_category, status, booking_source, created_by_staff, confirmed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [
                patient.id, patient.full_name, patient.phone || null, appointmentDate, null, null,
                complaint, safeCategory, 'confirmed', WALK_IN_SOURCE, staffId
            ]
        );
        await connection.commit();

        return {
            id: result.insertId,
            patient_id: patient.id,
            patient_name: patient.full_name,
            patient_phone: patient.phone || null,
            appointment_date: appointmentDate,
            session: null,
            slot_number: null,
            chief_complaint: complaint,
            consultation_category: safeCategory,
            status: 'confirmed',
            booking_source: WALK_IN_SOURCE,
            created_by_staff: staffId
        };
    } catch (error) {
        try { await connection.rollback(); } catch (_) { /* keep original error */ }
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    WalkInError,
    createWalkInBooking,
    WALK_IN_SOURCE,
    PORTAL_SOURCE,
    WALK_IN_LABEL,
    WALK_IN_FORBIDDEN_STATUSES,
    isWalkIn,
    isValidDateString,
    INVALID_WALK_IN_DATE_MESSAGE
};
