'use strict';

/**
 * Patient WhatsApp consent (patients.wa_consent). Read by PatientWhatsAppNotifier.
 * The number is the one the notifier would send to: whatsapp, else phone.
 */

const PATIENT_SOURCES = Object.freeze(['booking', 'profile', 'prompt']);
const MIN_DIGITS = 9;

class PatientWhatsAppConsentError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'PatientWhatsAppConsentError';
        this.status = status;
        this.code = code;
    }
}

function toLocalDigits(phone) {
    let digits = String(phone == null ? '' : phone).replace(/\D/g, '');
    if (!digits) return null;
    if (digits.startsWith('62')) digits = '0' + digits.substring(2);
    else if (!digits.startsWith('0')) digits = '0' + digits;
    return digits;
}

function maskPhone(phone) {
    const local = toLocalDigits(phone);
    if (!local || local.length - 1 < MIN_DIGITS) return null;
    return `${local.slice(0, 4)}••••${local.slice(-4)}`;
}

function createPatientWhatsAppConsent({ db, whatsapp } = {}) {
    const database = () => db || require('../db');
    const wa = () => whatsapp || require('./whatsappService');

    async function loadPatient(patientId) {
        const [rows] = await database().query(
            `SELECT wa_consent, COALESCE(NULLIF(whatsapp,''), phone) AS phone
             FROM patients WHERE id = ?`,
            [patientId]
        );
        if (!rows || rows.length === 0) {
            throw new PatientWhatsAppConsentError(404, 'PATIENT_NOT_FOUND', 'Data pasien tidak ditemukan.');
        }
        return rows[0];
    }

    function shape(patient, consentOverride) {
        const raw = consentOverride !== undefined ? consentOverride : patient.wa_consent;
        return {
            consent: raw === null || raw === undefined ? null : Number(raw) === 1,
            phone_masked: maskPhone(patient.phone)
        };
    }

    async function getConsent(patientId) {
        return shape(await loadPatient(patientId));
    }

    async function setConsent(patientId, { consent, source } = {}) {
        if (typeof consent !== 'boolean') {
            throw new PatientWhatsAppConsentError(400, 'INVALID_CONSENT', 'Pilihan persetujuan tidak valid.');
        }
        if (!PATIENT_SOURCES.includes(source)) {
            throw new PatientWhatsAppConsentError(400, 'INVALID_SOURCE', 'Sumber persetujuan tidak valid.');
        }
        const patient = await loadPatient(patientId);
        const normalized = patient.phone ? wa().formatPhoneNumber(String(patient.phone)) : null;
        if (consent && !normalized) {
            throw new PatientWhatsAppConsentError(400, 'NO_PHONE', 'Lengkapi nomor WhatsApp di profil terlebih dahulu.');
        }
        await database().query(
            `UPDATE patients SET wa_consent = ?, wa_consent_source = ?, wa_consent_at = NOW() WHERE id = ?`,
            [consent ? 1 : 0, source, patientId]
        );
        if (consent) {
            await database().query('DELETE FROM wa_opt_outs WHERE phone = ?', [normalized]);
        }
        return shape(patient, consent ? 1 : 0);
    }

    return { getConsent, setConsent };
}

let defaultInstance = null;
function getPatientWhatsAppConsent() {
    if (!defaultInstance) defaultInstance = createPatientWhatsAppConsent();
    return defaultInstance;
}

module.exports = {
    createPatientWhatsAppConsent,
    getPatientWhatsAppConsent,
    maskPhone,
    PatientWhatsAppConsentError,
    PATIENT_SOURCES
};
