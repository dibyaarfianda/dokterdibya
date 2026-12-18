'use strict';

// Tanya Dokter -> the doctor's WhatsApp, through the official Meta number (template
// `tanya_dokter_baru`). New questions and patient follow-ups. The doctor answers by replying to
// the message (TanyaDoctorInbound). Fonnte is not used.
//
// Switch: TANYA_WA_NOTIFY_ENABLED=true. Phone: TANYA_WA_DOCTOR_PHONE. Both are read at call time.
const { sanitizeParam, resolveTemplate } = require('../config/whatsapp-templates');

const PURPOSE_FORWARD = 'tanya_dokter_baru';
const MAX_QUESTION_CHARS = 600;
const CUT_AT = 560;
const CUT_SUFFIX = ' ... (lanjutan di panel staf)';
const IMAGE_SUFFIX = ' [dengan foto]';
const NO_TEXT = '(tanpa teks)';
const NO_NAME = 'Pasien';

// 'QSTABC' (the question itself) or 'QSTABC:r12' (follow-up reply 12) -> 'QSTABC'.
function questionIdFromRef(refId) {
    const text = String(refId === undefined || refId === null ? '' : refId);
    const at = text.indexOf(':r');
    return at === -1 ? text : text.slice(0, at);
}

function followUpRef(questionId, replyId) {
    return `${questionId}:r${replyId}`;
}

// Template parameters may not hold line breaks, and the whole body is limited by Meta.
function questionParam(text, hasImage) {
    let clean = sanitizeParam(text, 100000);
    if (!clean) clean = NO_TEXT;
    const chars = Array.from(clean);
    if (chars.length > MAX_QUESTION_CHARS) clean = chars.slice(0, CUT_AT).join('') + CUT_SUFFIX;
    return hasImage ? clean + IMAGE_SUFFIX : clean;
}

function createTanyaDoctorForward({ sender, env = process.env, logger } = {}) {
    const log = logger || require('../utils/logger');
    const getSender = () => sender || require('./WhatsAppTemplateSender').createWhatsAppTemplateSender();

    function isEnabled() {
        return env.TANYA_WA_NOTIFY_ENABLED === 'true';
    }

    function doctorPhone() {
        return String(env.TANYA_WA_DOCTOR_PHONE || '').trim();
    }

    // A text for the staff alert card while the switch is on but nothing can be sent.
    function configProblem() {
        if (!isEnabled()) return null;
        if (!doctorPhone()) return 'Nomor WhatsApp dokter belum diisi.';
        if (!getSender().isConfigured()) return 'WhatsApp Meta belum dikonfigurasi.';
        if (!resolveTemplate(PURPOSE_FORWARD)) return 'Template WhatsApp Tanya Dokter belum terdaftar.';
        return null;
    }

    // One doctor phone: a question assigned to another doctor is not forwarded to it.
    function isForThisDoctor(question) {
        const assigned = question && question.assigned_doctor_id;
        const mine = String(env.TANYA_WA_DOCTOR_USER_ID || '').trim();
        return !assigned || !mine || String(assigned) === mine;
    }

    async function forward({ question, refType, refId, patientName, text, hasImage }) {
        if (!isEnabled() || !doctorPhone() || !question || !question.id) return { status: 'skipped', reason: 'off' };
        if (!isForThisDoctor(question)) return { status: 'skipped', reason: 'other_doctor' };
        try {
            return await getSender().send({
                purpose: PURPOSE_FORWARD,
                refType,
                refId,
                phone: doctorPhone(),
                values: {
                    nama: sanitizeParam(patientName, 80) || NO_NAME,
                    kode: String(question.id),
                    pertanyaan: questionParam(text, hasImage)
                }
            });
        } catch (err) {
            // Never the question text or the phone number.
            log.warn(`[TanyaDoctorForward] ref=${refId} failed code=${(err && err.code) || 'unknown'}`);
            return { status: 'failed', reason: 'error' };
        }
    }

    function forwardQuestion({ question, patientName, text, hasImage = false }) {
        return forward({ question, refType: 'patient_question', refId: String(question && question.id), patientName, text, hasImage });
    }

    function forwardFollowUp({ question, replyId, patientName, text }) {
        return forward({
            question, refType: 'question_reply', refId: followUpRef(question && question.id, replyId),
            patientName, text, hasImage: false
        });
    }

    return { isEnabled, configProblem, forwardQuestion, forwardFollowUp };
}

let shared = null;
function getTanyaDoctorForward() {
    if (!shared) shared = createTanyaDoctorForward();
    return shared;
}

module.exports = {
    createTanyaDoctorForward, getTanyaDoctorForward,
    PURPOSE_FORWARD, questionIdFromRef, followUpRef, questionParam
};
