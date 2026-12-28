'use strict';

/*
 * Publishes the POP-Q report (PDF) next to the resume medis of a Klinik Privat gynecology visit.
 * Called after the resume was saved: the resume and its report always show the same examination.
 * Gate: POPQ_REPORT_LIVE === 'true'; pilot list POPQ_REPORT_PATIENTS (comma-separated ids, empty = everyone).
 */
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { read, note } = require('../../../public/scripts/popq/popq-exam.js');

const { visitTimeOf } = require('../sunday-clinic/visitTime');

const DOCUMENT_TYPE = 'popq_report';
const GYN_CATEGORIES = ['gyn_repro', 'gyn_special'];
const DATE_PATHS = new Set(['/record_datetime', '/record_date', '/record_time']);
/* Only the person who saved the examination can sign it. The image is <staff id>.png in the signature
 * folder, which is outside the repository and outside every folder nginx serves. */
const SIGNERS = new Map([['UDZAQUCQWZ', 'dr. Dibya Arfianda, SpOG, M.Ked.Klin.']]);

function createPopqReportService(deps = {}) {
    const env = deps.env || process.env;
    const lazy = {
        get db() { return deps.db || require('../../db'); },
        get r2() { return deps.r2Storage || require('../r2Storage'); },
        get logger() { return deps.logger || require('../../utils/logger'); }
    };
    const buildPdf = options => (deps.buildPdf || require('./PopqReportPdf').buildPopqReportPdf)(options);

    function isOpenFor(patientId) {
        if (env.POPQ_REPORT_LIVE !== 'true') return false;
        const pilot = String(env.POPQ_REPORT_PATIENTS || '').split(',').map(id => id.trim()).filter(Boolean);
        return !pilot.length || pilot.includes(String(patientId));
    }

    async function signatureOf(staffId) {
        if (!SIGNERS.has(staffId)) return null;
        const dir = env.DOCTOR_SIGNATURE_DIR || '/var/lib/dokterdibya/signatures';
        try { return await fs.readFile(path.join(dir, `${staffId}.png`)); }
        catch (_) { lazy.logger.warn('Doctor signature image is missing; POP-Q report left unsigned'); return null; }
    }

    const parse = value => (typeof value === 'string' ? JSON.parse(value) : value) || {};

    async function load(mrId) {
        const [visits] = await lazy.db.query(
            `SELECT r.id, r.patient_id, r.mr_category, r.visit_location, DATE_FORMAT(r.created_at, '%Y-%m-%d') AS visit_date,
                    p.full_name, DATE_FORMAT(p.birth_date, '%Y-%m-%d') AS birth_date
             FROM sunday_clinic_records r JOIN patients p ON p.id = r.patient_id WHERE r.mr_id = ?`, [mrId]);
        if (visits.length !== 1) return null;
        const visit = visits[0];
        const [rows] = await lazy.db.query(
            `SELECT record_type, record_data, doctor_name, version FROM medical_records
             WHERE patient_id = ? AND mr_id = ? AND record_type IN ('pemeriksaan_ginekologi', 'anamnesa')`, [visit.patient_id, mrId]);
        const exam = rows.find(row => row.record_type === 'pemeriksaan_ginekologi');
        const anamnesa = rows.find(row => row.record_type === 'anamnesa');
        return { visit, exam: exam && { ...exam, data: parse(exam.record_data) }, anamnesa: parse(anamnesa && anamnesa.record_data) };
    }

    function parity(anamnesa) {
        const part = (letter, value) => (/^\d{1,2}$/.test(String(value === undefined || value === null ? '' : value).trim()) ? `${letter}${Number(value)}` : null);
        return [part('G', anamnesa.gravida), part('P', anamnesa.para), part('A', anamnesa.abortus)].filter(Boolean).join(' ');
    }

    async function remove(visit, mrId) {
        const [result] = await lazy.db.query('DELETE FROM patient_documents WHERE patient_id = ? AND mr_id = ? AND document_type = ?',
            [visit.patient_id, mrId, DOCUMENT_TYPE]);
        return result.affectedRows > 0;
    }

    /* Who stands behind the POP-Q: a doctor who saved the examination, until someone else changes the POP-Q
     * itself. Another person's edit of only the date or the free text is not on the report and changes nothing. */
    async function examinerId(mrId, version) {
        const [revisions] = await lazy.db.query(
            `SELECT actor_id, changed_paths FROM medical_record_revisions WHERE mr_id = ? AND record_type = 'pemeriksaan_ginekologi'
             AND to_version <= ? ORDER BY to_version DESC, id DESC`, [mrId, version]);
        const saved = revisions.find(({ actor_id: actor, changed_paths: raw }) => {
            const paths = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!Array.isArray(paths) || !paths.length) return true;
            if (paths.some(item => item === '' || item === '/popq' || item.startsWith('/popq/'))) return true;
            return SIGNERS.has(String(actor)) && paths.some(item => !DATE_PATHS.has(item));
        });
        return String((saved && saved.actor_id) || '');
    }

    async function publish(visit, mrId, exam, values, anamnesa) {
        const staffId = await examinerId(mrId, exam.version);
        const visited = await visitTimeOf(lazy.db, mrId);
        const signature = await signatureOf(staffId);
        const pdf = await buildPdf({ values, signature, meta: {
            patientName: visit.full_name, mrId, birthDate: visit.birth_date, visitDate: (visited && visited.date) || visit.visit_date,
            examiner: SIGNERS.get(staffId) || exam.doctor_name || '', parity: parity(anamnesa), note: note(exam.data.popq)
        } });
        const fileName = `Laporan-POP-Q-${mrId}.pdf`;
        const key = `patient-documents/${visit.patient_id}/popq/${mrId}-${crypto.randomUUID()}.pdf`;
        await lazy.r2.uploadBuffer(key, pdf, 'application/pdf', undefined, { contentDisposition: `inline; filename="${fileName}"` });

        const connection = await lazy.db.getConnection();
        try {
            await connection.beginTransaction();
            // Same lock order as MedicalRecordService: the visit first. A resume reset meanwhile wins.
            await connection.query('SELECT id FROM sunday_clinic_records WHERE id = ? FOR UPDATE', [visit.id]);
            const [resume] = await connection.query(
                "SELECT id FROM medical_records WHERE patient_id = ? AND mr_id = ? AND record_type = 'resume_medis'", [visit.patient_id, mrId]);
            await connection.query('DELETE FROM patient_documents WHERE patient_id = ? AND mr_id = ? AND document_type = ?',
                [visit.patient_id, mrId, DOCUMENT_TYPE]);
            if (resume.length) {
                await connection.query(
                    `INSERT INTO patient_documents
                     (patient_id, mr_id, document_type, title, description, file_path, file_url, file_name, file_type, file_size,
                      source_data, source, status, published_at, created_at)
                     VALUES (?, ?, ?, ?, 'Lampiran resume medis', ?, ?, ?, 'application/pdf', ?, ?, 'clinic', 'published', NOW(), NOW())`,
                    [visit.patient_id, mrId, DOCUMENT_TYPE, 'Laporan Pemeriksaan POP-Q', key, `/api/patient-documents/file/${key}`,
                        fileName, pdf.length, JSON.stringify({ values, note: note(exam.data.popq), signed: Boolean(signature), examVersion: exam.version })]);
            }
            await connection.commit();
            return resume.length ? 'published' : 'none';
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
    }

    /** Never throws. 'published' | 'incomplete' | 'not_open' | 'failed' | 'none' (no POP-Q in this visit). */
    async function sync(mrId) {
        let loaded = null;
        try {
            loaded = await load(mrId);
            if (!loaded) return 'none';
            const { visit, exam, anamnesa } = loaded;
            const applies = visit.visit_location === 'klinik_private' && GYN_CATEGORIES.includes(visit.mr_category);
            const { state, v } = read(applies && exam ? exam.data.popq : null);
            if (state !== 'ready') { await remove(visit, mrId); return state === 'incomplete' ? 'incomplete' : 'none'; }
            if (!isOpenFor(visit.patient_id)) return 'not_open';
            return await publish(visit, mrId, exam, v, anamnesa);
        } catch (error) {
            lazy.logger.error('POP-Q report failed', { code: error.code || error.name });
            // An older report would contradict the resume that was just saved.
            if (loaded) { try { await remove(loaded.visit, mrId); } catch (_) { /* reported as failed below */ } }
            return 'failed';
        }
    }
    return { sync, isOpenFor };
}

module.exports = { createPopqReportService, popqReportService: createPopqReportService(), DOCUMENT_TYPE };
