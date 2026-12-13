'use strict';

/**
 * Saves a sent "Siapkan Kunjungan" form straight into the visit's anamnesa when staff press "Periksa"
 * (user decision 2026-12-12: no panel, no confirmation). The section is written as the system; the first
 * staff "Simpan" puts the staff member's name on it. An anamnesa a person saved is never touched, and a
 * failure here never blocks the visit.
 */

const logger = require('../utils/logger');
const { computeObstetricTotals, toRiwayatPersalinanList } = require('./PregnancyEpisodeRules');

// Stored in medical_records.doctor_name; the staff page shows "Dicatat oleh <name> <sent date> <time>".
const RECORDER_NAME = 'sistem berdasarkan pilihan pasien';
const ACTOR = Object.freeze({ id: 'system-pre-anamnesa', name: RECORDER_NAME });
const MAX_GA_DAYS = 45 * 7; // an older HPHT belongs to a pregnancy nobody closed, not to this one
const FULL_TERM_DAYS = 280;

const OBSTETRI_FIELDS = [
    'keluhan_utama', 'riwayat_kehamilan_saat_ini', 'hpht', 'hpl', 'usia_kehamilan', 'detail_riwayat_penyakit',
    'riwayat_keluarga', 'alergi_obat', 'alergi_makanan', 'alergi_lingkungan', 'gravida', 'para', 'abortus', 'anak_hidup',
    'usia_menarche', 'lama_siklus', 'siklus_teratur', 'metode_kb_terakhir', 'kegagalan_kb', 'jenis_kb_gagal'
];
const GYN_FIELDS = [
    'keluhan_utama', 'usia_menarche', 'siklus_mens', 'hpht', 'durasi_mens', 'jumlah_perdarahan', 'dismenore',
    'gravida', 'para', 'abortus', 'anak_hidup', 'cara_persalinan', 'penyakit_kandungan_lain', 'riwayat_pengobatan_gyn',
    'hasil_skrining', 'riwayat_keluarga', 'alergi_obat', 'alergi_makanan', 'alergi_lingkungan', 'metode_kb', 'kegagalan_kb', 'catatan'
];
const GYN_CHECKS = [
    'riwayat_kista', 'riwayat_mioma', 'riwayat_benjolan', 'riwayat_perdarahan_hub', 'riwayat_keputihan',
    'riwayat_endometriosis', 'skrining_iva', 'skrining_papsmear', 'skrining_kolposkopi'
];
const TOTALS = ['gravida', 'para', 'abortus', 'anak_hidup'];

const pad = n => String(n).padStart(2, '0');
const dayText = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minuteText = d => `${dayText(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayNumber = ymd => Date.UTC(...String(ymd).split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0))) / 86400000;
const addDays = (ymd, n) => new Date((dayNumber(ymd) + n) * 86400000).toISOString().slice(0, 10); // pure UTC maths
const joinLines = (...parts) => parts.map(p => String(p || '').trim()).filter(Boolean).join('\n');

/**
 * The anamnesa section for a proposal, in the shape the staff form itself saves.
 * `dating` = the ongoing pregnancy's USG dating ({hpht, hpl}) or null; it wins like in the form.
 * A visit after delivery (`proposal.pasca_salin`) is never dated; the flag keeps the form from doing it.
 */
function buildAnamnesa({ proposal, visitCategory, dating = null, now = new Date() }) {
    const obstetri = visitCategory === 'obstetri';
    const at = minuteText(now);
    const data = { record_datetime: at, record_date: at.slice(0, 10), record_time: at.slice(11) };
    (obstetri ? OBSTETRI_FIELDS : GYN_FIELDS).forEach(key => { data[key] = ''; });
    if (obstetri) Object.assign(data, { riwayat_persalinan: [], riwayat_ektopik: 'Tidak pernah', ektopik_kehamilan_ke: null });
    else GYN_CHECKS.forEach(key => { data[key] = false; });

    // This visit's answers come first; data of earlier visits (last group) only fills what is left.
    const filled = new Set();
    (proposal.groups || []).forEach(group => (group.fields || []).forEach(field => {
        if (!(field.erm_key in data) || filled.has(field.erm_key)) return;
        data[field.erm_key] = field.value;
        filled.add(field.erm_key);
    }));

    const notes = [...(proposal.extra_text || [])];
    if (proposal.hpht_forgotten) notes.push('Haid terakhir: pasien lupa');
    if (obstetri) {
        if (dating && dating.hpht && !proposal.pasca_salin) Object.assign(data, { hpht: dating.hpht, hpl: dating.hpl || '' });
        const age = data.hpht ? dayNumber(dayText(now)) - dayNumber(data.hpht) : null;
        if (age !== null && (age < 0 || age > MAX_GA_DAYS)) {
            notes.push(`Haid terakhir yang tercatat ${data.hpht.split('-').reverse().join('-')}, perlu dicek`);
            Object.assign(data, { hpht: '', hpl: '' });
        } else if (age !== null) {
            if (!data.hpl) data.hpl = addDays(data.hpht, FULL_TERM_DAYS);
            data.usia_kehamilan = `${Math.floor(age / 7)} minggu ${age % 7} hari`;
        }
    } else if ((proposal.history || []).length) {
        notes.push(`Kehamilan sebelumnya: ${proposal.history.map(h => h.display).join('; ')}`);
    }

    const danger = (proposal.danger || []).map(d => (d.answer ? `${d.label}: ${d.answer}` : d.label)).filter(Boolean);
    if (danger.length) notes.unshift(`TANDA BAHAYA dijawab pasien: ${danger.join(', ')}`);
    data.keluhan_utama = joinLines(data.keluhan_utama, proposal.story);
    const noteKey = obstetri ? 'riwayat_kehamilan_saat_ini' : 'catatan';
    data[noteKey] = joinLines(data[noteKey], ...notes);
    if (proposal.pasca_salin) data.pasca_salin = true;
    if (proposal.submitted_at) data.patient_submitted_at = minuteText(new Date(proposal.submitted_at));
    data.saved_at = now.toISOString();
    return data;
}

/** One earlier pregnancy the patient reported, as PregnancyEpisodeService.addExternal expects it. */
function externalFields(row) {
    const fields = { outcome: row.outcome };
    ['year', 'term', 'delivery_method', 'kuretase'].forEach(key => { if (row[key]) fields[key] = row[key]; });
    if (Array.isArray(row.babies) && row.babies.length) fields.babies = row.babies;
    // The service requires an indication for SC/vakum/forceps; the patient form does not ask for one.
    if (row.delivery_method && row.delivery_method !== 'Spt B (Spontan)') fields.delivery_indication = 'Menurut pasien, indikasi belum diisi';
    return fields;
}

function createPreAnamnesaRecorder({ db, preAnamnesa, medicalRecords, episodes, now = () => new Date() }) {
    async function existingAnamnesa(mrId, patientId) {
        const [rows] = await db.query(
            "SELECT id, doctor_name FROM medical_records WHERE mr_id = ? AND patient_id = ? AND record_type = 'anamnesa' LIMIT 1",
            [mrId, patientId]
        );
        return rows && rows[0] ? rows[0] : null;
    }

    /** What staff's "Simpan" also does: pregnancy history, the pregnancy of this visit, G/P/A from the pregnancies. */
    async function syncPregnancy({ mrId, patientId, history }) {
        const failed = [];
        for (const row of history) {
            try {
                await episodes.addExternal(patientId, externalFields(row), ACTOR);
            } catch (error) {
                failed.push(row.display);
                logger.warn('Patient-reported pregnancy not added', { mrId, error: error.message });
            }
        }
        try {
            await episodes.resolveFromVisit(patientId, mrId, ACTOR);
        } catch (error) {
            logger.warn('Pregnancy resolve after automatic anamnesa failed', { mrId, error: error.message });
        }
        const pregnancies = await episodes.list(patientId);
        const totals = computeObstetricTotals(pregnancies, { includeOngoing: true });
        const complete = history.length > 0 && !failed.length;
        await medicalRecords.saveInternalSections({
            mrId, patientId, actor: ACTOR,
            sections: [{
                recordType: 'anamnesa',
                update: data => {
                    if (totals.gravida > 0) {
                        TOTALS.forEach(key => { if (complete || data[key] === '') data[key] = String(totals[key]); });
                    }
                    data.riwayat_persalinan = toRiwayatPersalinanList(pregnancies);
                    if (failed.length) {
                        data.riwayat_kehamilan_saat_ini = joinLines(data.riwayat_kehamilan_saat_ini, `Kehamilan sebelumnya: ${failed.join('; ')}`);
                    }
                    return data;
                }
            }]
        });
    }

    /**
     * Returns 'saved', 'rebuilt', 'none' (no sent form), 'exists' (anamnesa already there) or 'failed'.
     * `rebuild` is for a category change: it rewrites the section for the other form, but only while the
     * system is still its last author.
     */
    async function recordVisit({ appointmentId, mrId, patientId, visitCategory, rebuild = false }) {
        try {
            if (!appointmentId || !mrId || !patientId) return 'none';
            const existing = await existingAnamnesa(mrId, patientId);
            if (existing && !(rebuild && existing.doctor_name === RECORDER_NAME)) return 'exists';
            if (!existing && rebuild) return 'none';
            const proposal = await preAnamnesa.proposalForRecord({ appointmentId, visitCategory, mrId });
            if (!proposal) return 'none';
            const obstetri = visitCategory === 'obstetri';
            const dating = obstetri ? await episodes.usgDating(patientId) : null;
            const data = buildAnamnesa({ proposal, visitCategory, dating, now: now() });
            await medicalRecords.saveInternalSections({
                mrId, patientId, actor: ACTOR,
                sections: [{ recordType: 'anamnesa', data, createOnly: !existing }]
            });
            if (obstetri) {
                try {
                    // A rebuild never adds the reported pregnancies a second time.
                    await syncPregnancy({ mrId, patientId, history: existing ? [] : (proposal.history || []) });
                } catch (error) {
                    logger.error('Pregnancy data of the automatic anamnesa not completed', { mrId, error: error.message });
                }
            }
            return existing ? 'rebuilt' : 'saved';
        } catch (error) {
            if (error.code === 'SECTION_EXISTS') return 'exists';
            logger.error('Automatic anamnesa from patient answers failed', { mrId, error: error.message });
            return 'failed';
        }
    }

    return { recordVisit };
}

let shared = null;
/** The app's recorder, built on first use. */
function getPreAnamnesaRecorder() {
    if (!shared) {
        const db = require('../db');
        shared = createPreAnamnesaRecorder({
            db,
            preAnamnesa: require('./PreAnamnesaService').createPreAnamnesaService({ db }),
            medicalRecords: require('./MedicalRecordService'),
            episodes: require('./PregnancyEpisodeService').createPregnancyEpisodeService({ db })
        });
    }
    return shared;
}

module.exports = { RECORDER_NAME, buildAnamnesa, createPreAnamnesaRecorder, getPreAnamnesaRecorder };
