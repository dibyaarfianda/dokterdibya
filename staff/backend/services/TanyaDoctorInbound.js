'use strict';

// A WhatsApp message from the doctor's phone to the clinic number = an answer to Tanya Dokter.
// The doctor replies to the forwarded question (Balas); Meta sends `context.id`, the id of the
// message replied to, which is the wa_message_id of our outbound row. Its ref_id names the question.
//
// The sender number comes from Meta's signed webhook payload (the route verifies the signature),
// never from anything typed. Only TANYA_WA_DOCTOR_PHONE is a doctor, and only while
// TANYA_WA_NOTIFY_ENABLED=true. Every reply to the doctor is free-form text: allowed because the
// doctor has just written to the number.
const { ROLE_NAMES } = require('../constants/roles');
const { saveDoctorAnswer } = require('./TanyaDoctorAnswer');
const { PURPOSE_FORWARD, questionIdFromRef } = require('./TanyaDoctorForward');

const PURPOSE_ANSWER = 'tanya_dokter_jawab';
const CODE_FORMAT = /^\s*(QST[A-Z0-9]+)\s*[:\-]\s*([\s\S]+)$/i;

const REPLIES = Object.freeze({
    need_reply: 'Untuk menjawab, tekan lama pesan pertanyaannya lalu pilih Balas.',
    closed: 'Pertanyaan ini sudah ditutup. Jawaban tidak dikirim.',
    not_text: 'Hanya jawaban berupa teks yang dapat dikirim.',
    not_found: 'Pertanyaan tidak ditemukan.',
    no_doctor: 'Akun dokter untuk pertanyaan ini tidak ditemukan. Mohon jawab lewat panel staf.',
    error: 'Jawaban tidak tersimpan karena gangguan. Mohon kirim ulang.'
});

function createTanyaDoctorInbound({
    db, env = process.env, sendText, formatPhone, logger
} = {}) {
    const database = db || require('../db');
    const log = logger || require('../utils/logger');
    const format = formatPhone || ((p) => require('./whatsappService').formatPhoneNumber(p));
    const send = sendText || ((phone, text) => require('./whatsappService').sendViaMetaCloud(phone, text));

    function isDoctorPhone(phone) {
        if (env.TANYA_WA_NOTIFY_ENABLED !== 'true') return false;
        const doctor = format(String(env.TANYA_WA_DOCTOR_PHONE || '').trim());
        return !!doctor && !!phone && String(doctor) === String(phone);
    }

    async function tell(phone, text) {
        try {
            const result = await send(phone, text);
            if (result && result.success === false) {
                log.warn(`[TanyaDoctorInbound] reply to doctor failed code=${result.errorCode || 'unknown'}`);
            }
        } catch (err) {
            log.warn(`[TanyaDoctorInbound] reply to doctor failed code=${(err && err.code) || 'unknown'}`);
        }
    }

    // Which question, and which text is the answer.
    async function resolveTarget(msg, text) {
        const contextId = msg.context && msg.context.id;
        if (contextId) {
            const [rows] = await database.query(
                `SELECT ref_id FROM wa_messages
                 WHERE wa_message_id = ? AND direction = 'outbound' AND purpose = ? LIMIT 1`,
                [contextId, PURPOSE_FORWARD]
            );
            if (rows && rows.length > 0) {
                return { questionId: questionIdFromRef(rows[0].ref_id), answer: text.trim() };
            }
        }
        // Sent without "Balas": the old format `QSTxxxx: jawaban` still works.
        const coded = text.match(CODE_FORMAT);
        if (coded) return { questionId: coded[1].toUpperCase(), answer: coded[2].trim() };
        return null;
    }

    async function answer(msg) {
        if (msg.type !== 'text' || !msg.text || typeof msg.text.body !== 'string') {
            return { action: 'not_text' };
        }
        const target = await resolveTarget(msg, msg.text.body);
        if (!target || !target.answer) return { action: 'need_reply' };

        const [questions] = await database.query(
            `SELECT pq.id, pq.patient_id, pq.status, pq.assigned_doctor_id, p.full_name AS patient_name
             FROM patient_questions pq
             LEFT JOIN patients p ON p.id = pq.patient_id
             WHERE pq.id = ?`,
            [target.questionId]
        );
        if (!questions || questions.length === 0) return { action: 'not_found' };
        const question = questions[0];
        if (question.status === 'closed') return { action: 'closed' };

        const senderId = question.assigned_doctor_id || String(env.TANYA_WA_DOCTOR_USER_ID || '').trim();
        if (!senderId) return { action: 'no_doctor' };
        const [doctors] = await database.query(
            'SELECT new_id, name FROM users WHERE new_id = ? AND role = ? LIMIT 1',
            [senderId, ROLE_NAMES.DOKTER]
        );
        if (!doctors || doctors.length === 0) return { action: 'no_doctor' };

        await saveDoctorAnswer({
            db: database,
            question,
            senderId: doctors[0].new_id,
            senderName: doctors[0].name || 'Dokter',
            message: target.answer,
            logger: log
        });
        return { action: 'answered', patientName: question.patient_name || 'pasien' };
    }

    async function handle(msg, phone) {
        // The row is the duplicate guard (Meta may deliver a message twice). The answer text is
        // not stored here: it lives in question_replies.
        const [insert] = await database.query(
            `INSERT IGNORE INTO wa_messages
                (direction, purpose, phone, wa_message_id, status, body_text, message_type)
             VALUES ('inbound', ?, ?, ?, 'received', NULL, ?)`,
            [PURPOSE_ANSWER, phone, msg.id, String(msg.type || 'unknown').slice(0, 20)]
        );
        if (insert && insert.affectedRows === 0) return { action: 'duplicate' };

        let result;
        try {
            result = await answer(msg);
        } catch (err) {
            log.error(`[TanyaDoctorInbound] answer failed code=${(err && err.code) || 'unknown'}`);
            result = { action: 'error' };
        }
        // Not awaited: a slow Graph API call must not delay the 200 to Meta (tell never rejects).
        tell(phone, result.action === 'answered'
            ? `Jawaban untuk ${result.patientName} terkirim.`
            : REPLIES[result.action]);
        return { action: result.action };
    }

    return { isDoctorPhone, handle };
}

let shared = null;
function getTanyaDoctorInbound() {
    if (!shared) shared = createTanyaDoctorInbound();
    return shared;
}

module.exports = { createTanyaDoctorInbound, getTanyaDoctorInbound, PURPOSE_ANSWER, REPLIES };
