'use strict';

// Buat Gambar (stage 1). Spec: docs/superpowers/specs/2026-12-25-portal-image-generation-design.md

const LIMITS = Object.freeze({
    imagesPerDay: 5,
    failuresPerDay: 3,
    translationsPerDay: 15,
    totalPerDay: 20, // all accounts; PATIENT_IMAGE_DAILY_LIMIT overrides
    minText: 10,
    maxText: 300,
    maxPeople: 5,
    maxField: 300,
    maxPromptWords: 600,
    maxReferenceBytes: 10 * 1024 * 1024
});

const IMAGE_FOLDER = 'patient-images';
// A request still "generating" after this long was cut off (backend restart).
const STALE_MINUTES = 5;

function pilotPatients(env) {
    return String(env.PATIENT_IMAGE_PATIENTS || '').split(',').map((id) => id.trim()).filter(Boolean);
}

/** Stage 1: an empty list means nobody. */
function isImageAvailable(patientId, env = process.env) {
    return env.PATIENT_IMAGE_LIVE === 'true'
        && env.PATIENT_IMAGE_TRANSLATE_LIVE === 'true'
        && Boolean(env.OPENROUTER_API_KEY)
        && Boolean(env.BYTEPLUS_ARK_API_KEY)
        && pilotPatients(env).includes(String(patientId));
}

function totalPerDay(env = process.env) {
    const value = Number(env.PATIENT_IMAGE_DAILY_LIMIT);
    return env.PATIENT_IMAGE_DAILY_LIMIT !== undefined && env.PATIENT_IMAGE_DAILY_LIMIT !== ''
        && Number.isInteger(value) && value >= 0 ? value : LIMITS.totalPerDay;
}

module.exports = { LIMITS, IMAGE_FOLDER, STALE_MINUTES, isImageAvailable, totalPerDay };
