'use strict';

// Is every waiting Tanya Dokter question on the doctor's WhatsApp? The rule compares questions
// with send rows, so a forward that left no row at all (not configured, crash) is caught too.
// The Fonnte forward died silently for weeks; this is what shows it on the Dashboard.
const { PURPOSE_FORWARD, followUpRef } = require('./TanyaDoctorForward');

const GRACE_MINUTES = 5;
const OPTED_OUT_PROBLEM = 'Nomor WhatsApp dokter tercatat berhenti berlangganan (STOP). Pesan tidak dikirim.';
const WINDOW_MINUTES = 7 * 24 * 60;
const REACHED = new Set(['sent', 'delivered', 'read']);

// questions: [{ id, patient_name, assigned_doctor_id, at, age_minutes, last_patient_reply_id }]
// rows: [{ ref_id, status, error_message }]
function findProblems(questions, rows) {
    const byRef = new Map();
    for (const row of rows || []) byRef.set(String(row.ref_id), row);
    const problems = [];
    for (const q of questions || []) {
        const age = Number(q.age_minutes);
        if (!Number.isFinite(age) || age < GRACE_MINUTES || age > WINDOW_MINUTES) continue;
        const ref = q.last_patient_reply_id ? followUpRef(q.id, q.last_patient_reply_id) : String(q.id);
        const row = byRef.get(ref);
        if (row && REACHED.has(row.status)) continue;
        problems.push({
            question_id: q.id,
            patient_name: q.patient_name || 'Pasien',
            at: q.at,
            reason: (row && row.error_message) || 'tidak terkirim'
        });
    }
    return problems;
}

// The template sender skips an opted-out number; a STOP sent earlier from the doctor's phone
// (tested on 17 Dec 2026) would silently stop every forward.
async function doctorOptedOut(db, env) {
    const raw = String(env.TANYA_WA_DOCTOR_PHONE || '').trim();
    if (!raw) return false;
    const phone = require('./whatsappService').formatPhoneNumber(raw);
    if (!phone) return false;
    const [rows] = await db.query('SELECT 1 FROM wa_opt_outs WHERE phone = ? LIMIT 1', [phone]);
    return Boolean(rows && rows.length > 0);
}

async function loadForwardStatus({ db = require('../db'), forward, env = process.env } = {}) {
    const fwd = forward || require('./TanyaDoctorForward').getTanyaDoctorForward();
    if (!fwd.isEnabled()) return { enabled: false, config_problem: null, problems: [] };

    // A waiting question's newest message is the patient's: the question itself, or her newest
    // follow-up (a follow-up puts an answered thread back to 'open').
    const mine = String(env.TANYA_WA_DOCTOR_USER_ID || '').trim();
    const [questions] = await db.query(
        `SELECT q.id, q.patient_name, q.last_patient_reply_id,
                COALESCE(r.created_at, q.created_at) AS at,
                TIMESTAMPDIFF(MINUTE, COALESCE(r.created_at, q.created_at), NOW()) AS age_minutes
         FROM (
             SELECT pq.id, pq.created_at, p.full_name AS patient_name,
                    (SELECT MAX(qr.id) FROM question_replies qr
                     WHERE qr.question_id = pq.id AND qr.sender_type = 'patient') AS last_patient_reply_id
             FROM patient_questions pq
             LEFT JOIN patients p ON p.id = pq.patient_id
             WHERE pq.status = 'open'
               AND (? = '' OR pq.assigned_doctor_id IS NULL OR pq.assigned_doctor_id = ?)
         ) q
         LEFT JOIN question_replies r ON r.id = q.last_patient_reply_id
         ORDER BY at DESC
         LIMIT 200`,
        [mine, mine]
    );
    let rows = [];
    if (questions && questions.length > 0) {
        const refs = questions.map(q => (q.last_patient_reply_id ? followUpRef(q.id, q.last_patient_reply_id) : String(q.id)));
        [rows] = await db.query(
            `SELECT ref_id, status, error_message FROM wa_messages
             WHERE direction = 'outbound' AND purpose = ? AND ref_id IN (?)`,
            [PURPOSE_FORWARD, refs]
        );
    }
    let configProblem = fwd.configProblem();
    if (!configProblem && await doctorOptedOut(db, env)) configProblem = OPTED_OUT_PROBLEM;
    return { enabled: true, config_problem: configProblem, problems: findProblems(questions, rows) };
}

module.exports = { loadForwardStatus, findProblems, GRACE_MINUTES, WINDOW_MINUTES, OPTED_OUT_PROBLEM };
