'use strict';

// Intake form shown on the staff "Detail Pasien" page.
// 1. The intake linked to this patient id.
// 2. Legacy fallback by phone: only intakes linked to NO patient, and only when
//    this patient is the sole patient with that phone number. Otherwise another
//    person's form (same phone, e.g. a shared or clinic number) would be shown.

const INTAKE_COLUMNS = 'submission_id, quick_id, payload, status, high_risk, created_at, updated_at';

function lastTenDigits(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
}

function toIntake(row) {
    return {
        submissionId: row.submission_id,
        quickId: row.quick_id,
        payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
        status: row.status,
        highRisk: row.high_risk,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

async function findIntakeForPatient(db, patient) {
    const [linked] = await db.query(
        `SELECT ${INTAKE_COLUMNS}
         FROM patient_intake_submissions
         WHERE patient_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
        [patient.id]
    );
    if (linked.length > 0) return toIntake(linked[0]);

    const phone = lastTenDigits(patient.phone);
    if (!phone) return null;

    const [owners] = await db.query(
        `SELECT COUNT(*) AS n
         FROM patients
         WHERE RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', ''), 10) = ?`,
        [phone]
    );
    if (Number(owners[0] && owners[0].n) !== 1) return null;

    const [unlinked] = await db.query(
        `SELECT ${INTAKE_COLUMNS}
         FROM patient_intake_submissions
         WHERE patient_id IS NULL
           AND RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', ''), 10) = ?
         ORDER BY created_at DESC
         LIMIT 1`,
        [phone]
    );
    return unlinked.length > 0 ? toIntake(unlinked[0]) : null;
}

module.exports = { findIntakeForPatient };
