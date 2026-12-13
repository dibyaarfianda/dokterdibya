'use strict';

const { isCaesareanOperation } = require('../constants/caesareanOperation');

/**
 * SQL condition: surgery_schedules `s` belongs to the patient `patientExpr` ('?' or a column).
 * Own patient id, else an mr_id of that patient; never by name, and never when the schedule's
 * mr_id also belongs to another patient. With '?' it takes the patient id three times.
 * Keep the patient match first: the conflict check is slow when it runs for every schedule.
 */
function schedulePatientLinkSql(patientExpr) {
    return `(s.patient_id = ${patientExpr} OR ((s.patient_id IS NULL OR s.patient_id = '') AND EXISTS (
                 SELECT 1 FROM sunday_clinic_records linked
                  WHERE linked.mr_id = s.mr_id COLLATE utf8mb4_unicode_ci
                    AND linked.patient_id = ${patientExpr}
               )))
          AND NOT EXISTS (
                 SELECT 1 FROM sunday_clinic_records conflict
                  WHERE conflict.mr_id = s.mr_id COLLATE utf8mb4_unicode_ci
                    AND conflict.patient_id <> ${patientExpr}
               )`;
}

/** SC schedules (any status) dated on or after the HPHT of each pregnancy: rows carry pregnancy_id. */
async function loadCaesareanSchedules(conn, pregnancyIds) {
    if (!pregnancyIds.length) return [];
    const [rows] = await conn.query(
        `SELECT p.id AS pregnancy_id, s.surgery_date, s.location, s.status,
                s.operation_type_other, ot.code AS op_code, ot.name AS op_name, ot.name_id AS op_name_id
           FROM pregnancies p
           JOIN surgery_schedules s
             ON s.surgery_date >= COALESCE(p.hpht, DATE_SUB(p.hpl, INTERVAL 280 DAY))
           LEFT JOIN surgery_operation_types ot ON ot.id = s.operation_type_id
          WHERE p.id IN (?)
          AND ${schedulePatientLinkSql('p.patient_id COLLATE utf8mb4_unicode_ci')}`,
        [pregnancyIds]
    );
    return (rows || []).filter(r => isCaesareanOperation([r.op_code, r.op_name, r.op_name_id, r.operation_type_other]));
}

module.exports = { schedulePatientLinkSql, loadCaesareanSchedules };
