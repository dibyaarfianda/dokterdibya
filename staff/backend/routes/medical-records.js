const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
const express = require('express');
const router = express.Router();
const db = require('../db');
const { validateOperationalSchemaScope } = require('../services/OperationalSchemaValidator');
const { verifyToken, verifyStaffToken, requirePermission, isDelegatedAccountPermission } = require('../middleware/auth');
const logger = require('../utils/logger');
const medicalRecordService = require('../services/MedicalRecordService');
const { mutateSundayClinicDocuments, afterSundayClinicSave } = require('../services/SundayClinicSaveEffects');
const { withSafeAuditPath } = require('../utils/requestAudit');

// Create medical_records table if not exists
async function ensureMedicalRecordsTable() {
    return validateOperationalSchemaScope('medicalRecords');
}


// Routine writes use one service; client actor fields and timestamps are ignored.
function mutationFailure(res, error) {
    const known = error instanceof medicalRecordService.MedicalRecordError;
    if (!known) logger.error('Medical record mutation failed', { code: 'MEDICAL_RECORD_MUTATION_FAILED' });
    return res.status(known ? error.statusCode : 500).json({
        success: false,
        code: known ? error.code : 'MEDICAL_RECORD_MUTATION_FAILED',
        message: known ? error.message : 'Medical record mutation failed'
    });
}

function versionResponse(res, result, status = 200) {
    res.set('ETag', `"${result.version}"`);
    res.set('Cache-Control', 'no-store');
    return res.status(status).json({
        success: true,
        message: result.action === 'reset' ? 'Section reset successfully' : 'Medical record saved successfully',
        version: result.version,
        ...(result.sync ? { sync: result.sync } : {}),
        ...(result.data ? { data: result.data } : { deletedCount: result.deletedCount })
    });
}

async function postcommitSundayEffect(result, req) {
    try {
        await afterSundayClinicSave(result, {
            user: req.user, skipMedifySync: req.get('X-Skip-Medify-Sync') === '1'
        });
    } catch (_) {
        // The versioned clinical row and metadata already committed; keep the response successful.
        logger.warn('Sunday Clinic postcommit effect failed', { effect: 'unexpected' });
    }
}

function requireSectionWritePermission(action) {
    const general = requirePermission(`medical_records.${action}`);
    const anamnesa = requirePermission(`medical_records.${action}`, 'medical_records.anamnesa_write');
    return (req, res, next) => (req.body?.[action === 'create' ? 'type' : 'recordType'] === 'anamnesa'
        ? anamnesa : general)(req, res, next);
}

router.post('/api/medical-records', verifyStaffToken, requireSectionWritePermission('create'), async (req, res) => {
    try {
        const { patientId, mrId, type, data } = req.body;
        const result = await medicalRecordService.create({ patientId, mrId, recordType: type, data, actor: req.user,
            mutateDocuments: mutateSundayClinicDocuments });
        await postcommitSundayEffect(result, req);
        return versionResponse(res, result, 201);
    } catch (error) { return mutationFailure(res, error); }
});

// Get medical records for a patient
router.get('/api/medical-records/:patientId', verifyToken, requirePermission('medical_records.view'), async (req, res) => {
    try {
        const { patientId } = req.params;
        
        const [records] = await db.query(
            `SELECT * FROM medical_records 
             WHERE patient_id = ? 
             ORDER BY created_at DESC`,
            [patientId]
        );
        
        // Parse JSON data
        const parsedRecords = records.map(record => ({
            ...record,
            record_data: typeof record.record_data === 'string' ? JSON.parse(record.record_data) : record.record_data
        }));
        
        res.json({ 
            success: true, 
            data: parsedRecords 
        });
        
    } catch (error) {
        logger.error('Error fetching medical records:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to fetch medical records',
            error: error.message 
        });
    }
});

// Get latest complete medical record for a patient
router.get('/api/medical-records/:patientId/latest', verifyToken, requirePermission('medical_records.view'), async (req, res) => {
    try {
        const { patientId } = req.params;
        
        const [records] = await db.query(
            `SELECT * FROM medical_records 
             WHERE patient_id = ? AND record_type = 'complete'
             ORDER BY created_at DESC 
             LIMIT 1`,
            [patientId]
        );
        
        if (records.length === 0) {
            return res.json({ 
                success: true, 
                data: null 
            });
        }
        
        const record = {
            ...records[0],
            record_data: typeof records[0].record_data === 'string' ? JSON.parse(records[0].record_data) : records[0].record_data
        };
        
        res.json({ 
            success: true, 
            data: record 
        });
        
    } catch (error) {
        logger.error('Error fetching latest medical record:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to fetch latest medical record',
            error: error.message 
        });
    }
});

// ==================== PATIENT HISTORY SIDEBAR ENDPOINTS ====================

/**
 * GET /api/medical-records/copyable-data/:mrId
 * Get stable/copyable data from a previous visit's anamnesa
 * Used by sidebar to copy data to current form
 */
router.get('/api/medical-records/copyable-data/:mrId', verifyToken, async (req, res) => {
    try {
        const { mrId } = req.params;
        const normalizedMrId = mrId.trim().toUpperCase();

        // Get anamnesa record for this MR
        const [records] = await db.query(
            `SELECT record_data FROM medical_records
             WHERE mr_id = ? AND record_type = 'anamnesa'
             ORDER BY created_at DESC LIMIT 1`,
            [normalizedMrId]
        );

        if (records.length === 0) {
            return res.json({
                success: true,
                mrId: normalizedMrId,
                data: {}
            });
        }

        const recordData = typeof records[0].record_data === 'string'
            ? JSON.parse(records[0].record_data)
            : records[0].record_data;

        // Extract only stable/copyable fields (data that typically doesn't change within 1 month)
        // Include all variations: snake_case, camelCase, and English names
        const copyableFields = [
            // English names
            'blood_type', 'rhesus_factor',
            'drug_allergies', 'food_allergies', 'other_allergies',
            'past_medical_history', 'family_medical_history',
            'gravida_count', 'para_count', 'abortus_count', 'living_children_count',
            'previous_contraception', 'pregnancy_history',
            'menarche_age', 'cycle_length', 'cycle_regular',
            // camelCase Indonesian
            'golonganDarah', 'rhesus', 'alergiObat', 'alergiMakanan', 'alergiLain',
            'riwayatPenyakitDahulu', 'riwayatPenyakitKeluarga',
            'gravida', 'para', 'abortus', 'anakHidup',
            'riwayatKB', 'riwayatKehamilan',
            'menarche', 'siklusHaid', 'siklusTeratur',
            // snake_case Indonesian (actual field names from anamnesa form)
            'golongan_darah', 'anak_hidup',
            'alergi_obat', 'alergi_makanan', 'alergi_lingkungan',
            'riwayat_penyakit_dahulu', 'riwayat_keluarga', 'detail_riwayat_penyakit',
            'usia_menarche', 'lama_siklus', 'siklus_teratur',
            'metode_kb_terakhir', 'riwayat_kehamilan_saat_ini',
            'riwayat_persalinan', 'riwayat_ektopik', 'ektopik_kehamilan_ke'
        ];

        const copyableData = {};
        copyableFields.forEach(field => {
            if (recordData[field] !== undefined && recordData[field] !== null && recordData[field] !== '') {
                copyableData[field] = recordData[field];
            }
        });

        // Also check nested anamnesa structure
        if (recordData.anamnesa) {
            copyableFields.forEach(field => {
                if (recordData.anamnesa[field] !== undefined && recordData.anamnesa[field] !== null && recordData.anamnesa[field] !== '') {
                    copyableData[field] = recordData.anamnesa[field];
                }
            });
        }

        logger.info(`[CopyableData] Fetched copyable data for MR ${normalizedMrId}, fields: ${Object.keys(copyableData).length}`);

        res.json({
            success: true,
            mrId: normalizedMrId,
            data: copyableData
        });

    } catch (error) {
        logger.error('Error fetching copyable data:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch copyable data',
            error: error.message
        });
    }
});

/**
 * GET /api/medical-records/resume/:mrId
 * Get resume medis text for preview in sidebar
 */
router.get('/api/medical-records/resume/:mrId', verifyToken, async (req, res) => {
    try {
        const { mrId } = req.params;
        const normalizedMrId = mrId.trim().toUpperCase();

        const [records] = await db.query(
            `SELECT record_data FROM medical_records
             WHERE mr_id = ? AND record_type = 'resume_medis'
             ORDER BY created_at DESC LIMIT 1`,
            [normalizedMrId]
        );

        if (records.length === 0) {
            return res.json({
                success: true,
                mrId: normalizedMrId,
                data: null
            });
        }

        const recordData = typeof records[0].record_data === 'string'
            ? JSON.parse(records[0].record_data)
            : records[0].record_data;

        res.json({
            success: true,
            mrId: normalizedMrId,
            data: {
                resume: recordData.resume || recordData.resumeMedis || null,
                diagnosis: recordData.diagnosis || null,
                planning: recordData.planning || null
            }
        });

    } catch (error) {
        logger.error('Error fetching resume:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch resume',
            error: error.message
        });
    }
});

// ==================== CRUD OPERATIONS ====================

// Whole-document PUT and arbitrary numeric DELETE would bypass versions/tombstones.
const retiredMutation = (req, res) => res.status(410).json({
    success: false, code: 'MEDICAL_RECORD_MUTATION_RETIRED',
    message: 'Use versioned PATCH or the exact section reset endpoint'
});
router.put('/api/medical-records/:id', verifyStaffToken, retiredMutation);
router.delete('/api/medical-records/:id', verifyStaffToken, retiredMutation);

router.patch('/api/medical-records/:id', verifyStaffToken, requireSectionWritePermission('edit'), async (req, res) => {
    try {
        const result = await medicalRecordService.patch({
            id: req.params.id, mrId: req.body.mrId, patientId: req.body.patientId,
            recordType: req.body.recordType,
            changes: req.body.changes, ifMatch: req.get('If-Match'), actor: req.user,
            mutateDocuments: mutateSundayClinicDocuments
        });
        await postcommitSundayEffect(result, req);
        return versionResponse(res, result);
    } catch (error) { return mutationFailure(res, error); }
});

async function resetSection(req, res) {
    try {
        const legacy = req.method === 'DELETE';
        const result = await medicalRecordService.reset({
            mrId: legacy ? req.query.mrId : req.params.mrId,
            patientId: legacy ? req.query.patientId : req.body.patientId,
            recordType: req.params.recordType, ifMatch: req.get('If-Match'), actor: req.user,
            delegatedPermission: isDelegatedAccountPermission(req, ['medical_records.reset_section'])
        });
        return versionResponse(res, result);
    } catch (error) { return mutationFailure(res, error); }
}

function requireSectionResetRole(req, res, next) {
    try {
        medicalRecordService.assertResetRole(req.user, {
            delegatedPermission: isDelegatedAccountPermission(req, ['medical_records.reset_section'])
        });
        return next();
    } catch (error) { return mutationFailure(res, error); }
}

router.post('/api/medical-records/:mrId/sections/:recordType/reset',
    withSafeAuditPath('/api/medical-records/:mrId/sections/:recordType/reset'),
    verifyStaffToken, requireSectionResetRole, requirePermission('medical_records.reset_section'), resetSection);
// Safe adapter for cached clients: missing MR, patient or version cannot broaden scope.
router.delete('/api/medical-records/by-type/:recordType',
    withSafeAuditPath('/api/medical-records/by-type/:recordType'),
    verifyStaffToken, requireSectionResetRole, requirePermission('medical_records.reset_section'), resetSection);

// Generate AI Resume Medis (export function)
router.post('/api/medical-records/generate-resume', verifyToken, requirePermission('medical_records.export'), async (req, res) => {
    try {
        const { patientId, visitId } = req.body;
        
        if (!patientId) {
            return res.status(400).json({
                success: false,
                message: 'Patient ID is required'
            });
        }

        // Fetch medical records for this patient (optionally filtered by visit)
        let query = `SELECT record_type, record_data, doctor_name, created_at 
                     FROM medical_records 
                     WHERE patient_id = ?`;
        let params = [patientId];
        
        // If visitId provided, filter ONLY by mr_id (no legacy null records)
        // This ensures new visits don't include old obstetri data
        if (visitId) {
            if (typeof visitId === 'string' && visitId.match(/^[A-Za-z]+\d+$/i)) {
                // Sunday Clinic MR ID format - ONLY matching mr_id, no NULL
                query += ` AND mr_id = ?`;
                params.push(visitId.toUpperCase());
            } else if (!isNaN(visitId)) {
                // Legacy numeric visit_id
                query += ` AND visit_id = ?`;
                params.push(visitId);
            } else {
                // Default to mr_id for any other string format
                query += ` AND mr_id = ?`;
                params.push(visitId.toUpperCase());
            }
        }
        
        query += ` ORDER BY created_at DESC`;
        
        const [records] = await db.query(query, params);

        if (records.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No medical records found for this patient'
            });
        }

        // Fetch patient data from patients table
        let identitas = {};
        try {
            const [patients] = await db.query(
                'SELECT * FROM patients WHERE id = ? OR mr_id = ? OR new_id = ?',
                [patientId, patientId, patientId]
            );
            
            if (patients.length > 0) {
                const patient = patients[0];
                identitas = {
                    nama: patient.full_name || patient.nama || patient.name,
                    tanggal_lahir: patient.tanggal_lahir || patient.birth_date,
                    umur: patient.umur || patient.age,
                    alamat: patient.alamat || patient.address,
                    no_telp: patient.no_telp || patient.phone
                };
            }
        } catch (error) {
            logger.warn('Could not fetch patient data:', error.message);
        }

        // Organize records by type (take the most recent one for each type)
        const recordsByType = {};
        records.forEach(record => {
            if (!recordsByType[record.record_type]) {
                // Parse JSON if it's a string
                let data = record.record_data;
                if (typeof data === 'string') {
                    try {
                        data = JSON.parse(data);
                    } catch (e) {
                        logger.warn('Failed to parse record_data:', e.message);
                    }
                }
                recordsByType[record.record_type] = data;
            }
        });

        // Fetch billing items for this visit (obat and tindakan from billing)
        let billingItems = { obat: [], tindakan: [] };
        if (visitId) {
            try {
                const [billingRows] = await db.query(
                    `SELECT bi.item_name, bi.quantity, bi.item_data, bi.item_type
                     FROM sunday_clinic_billing_items bi
                     JOIN sunday_clinic_billings b ON bi.billing_id = b.id
                     WHERE b.mr_id = ? AND bi.item_type IN ('obat', 'tindakan')
                     ORDER BY bi.item_type, bi.id`,
                    [visitId.toUpperCase()]
                );
                // Group by type
                billingRows.forEach(row => {
                    if (row.item_type === 'obat') {
                        billingItems.obat.push(row);
                    } else if (row.item_type === 'tindakan') {
                        billingItems.tindakan.push(row);
                    }
                });
            } catch (e) {
                logger.warn('Could not fetch billing items:', e.message);
            }
        }

        // Generate resume using AI-like logic
        const resume = generateMedicalResume(identitas, recordsByType, billingItems);

        res.json({
            success: true,
            data: { resume }
        });

    } catch (error) {
        logger.error('Error generating resume:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to generate resume',
            error: error.message
        });
    }
});

/**
 * Generate professional medical resume from patient data
 * This creates a comprehensive medical summary similar to hospital discharge summaries
 * @param {Object} identitas - Patient identity data
 * @param {Object} records - Medical records by type
 * @param {Object} billingItems - Billing items { obat: [], tindakan: [] }
 */
const FETAL_PRESENTATION = { 'cephalic': 'Kepala', 'breech': 'Sungsang', 'shoulder': 'Bahu' };
const FETAL_GENDER = { 'male': 'Laki-laki', 'female': 'Perempuan', 'not_visible': 'Tidak tampak' };

/** Resume lines of each twin (`embryos` in trimester 1, `fetuses` later); [] when nothing was measured. */
function twinLines(data) {
    const isFirst = data.embryo_count === 'multiple';
    if (!isFirst && data.fetus_count !== 'multiple') return [];
    const twins = (isFirst ? data.embryos : data.fetuses) || {};
    const lines = [];
    for (const key of ['a', 'b']) {
        const twin = twins[key] || {};
        const items = [
            twin.gs && `Kantung Kehamilan (GS): ${twin.gs} minggu`,
            twin.crl && `Crown-Rump Length (CRL): ${twin.crl} cm`,
            twin.ga_weeks && `Usia Kehamilan: ${twin.ga_weeks} minggu`,
            twin.bpd && `Biparietal Diameter (BPD): ${twin.bpd} minggu`,
            twin.ac && `Abdominal Circumference (AC): ${twin.ac} minggu`,
            twin.fl && `Femur Length (FL): ${twin.fl} minggu`,
            twin.heart_rate && `Denyut Jantung Janin (DJJ): ${twin.heart_rate} bpm`,
            twin.efw && `Estimasi Berat Janin (EFW): ${twin.efw} gram`,
            twin.presentation && `Presentasi: ${FETAL_PRESENTATION[twin.presentation] || twin.presentation}`,
            twin.gender && `Jenis Kelamin: ${FETAL_GENDER[twin.gender] || twin.gender}`,
            twin.notes && `Catatan: ${twin.notes}`
        ].filter(Boolean);
        if (items.length > 0) {
            lines.push(`${isFirst ? 'Embrio' : 'Janin'} ${key.toUpperCase()}:`, ...items.map(item => `- ${item}`), '');
        }
    }
    return lines;
}

/** Sex, checklist and conclusion of one fetus; '' when nothing was filled in. */
function screeningChecklist(scr) {
    let resume = '';
    if (scr.gender) resume += `Jenis Kelamin: ${FETAL_GENDER[scr.gender] || scr.gender}\n\n`;

    // Kepala dan Otak - support both old and new field names
    const headItems = [];
    if (scr.hemisphere || scr.simetris_hemisfer) headItems.push('Simetris hemisfer');
    if (scr.falx_bpd) headItems.push('Falx cerebri jelas, BPD sesuai usia kehamilan');
    if (scr.lateral_vent || scr.ventrikel) headItems.push('Ventrikel lateral, Atrium < 10 mm');
    if (scr.cavum || scr.cavum_septum) headItems.push('Cavum septum pellucidum');
    if (headItems.length > 0) {
        resume += 'Kepala dan Otak:\n';
        headItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Muka dan Leher
    const faceItems = [];
    if (scr.profile || scr.profil_muka) faceItems.push('Profil muka normal');
    if (scr.nasal_bone || scr.tulang_hidung) faceItems.push('Tulang hidung tampak, ukuran normal');
    if (scr.upper_lip || scr.garis_bibir) faceItems.push('Garis bibir atas menyambung');
    if (faceItems.length > 0) {
        resume += 'Muka dan Leher:\n';
        faceItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Jantung dan Rongga Dada
    const heartItems = [];
    if (scr['4chamber'] || scr.four_chamber) heartItems.push('Gambaran jelas 4-chamber view');
    if (scr.heart_left || scr.jantung_kiri) heartItems.push('Jantung di sebelah kiri');
    // septum_interv: the old form stored this same "Apex" tick under that name
    if (scr.apex || scr.septum_interv) heartItems.push('Apex jantung ke arah kiri (~45°)');
    if (scr.heart_size || scr.besar_jantung) heartItems.push('Besar jantung <1/3 area dada');
    if (scr.dua_atrium) heartItems.push('Terlihat 2 atrium');
    if (scr.katup_atrioventricular) heartItems.push('Katup atrioventricular terlihat');
    if (scr.ritme_jantung) heartItems.push('Ritme jantung normal');
    if (scr.echogenic_pads) heartItems.push('Tidak ada echogenic intracardiac focus');
    if (heartItems.length > 0) {
        resume += 'Jantung dan Rongga Dada:\n';
        heartItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Tulang Belakang
    const spineItems = [];
    if (scr.vertebra) spineItems.push('Tidak tampak kelainan vertebra');
    if (scr.skin || scr.kulit_dorsal) spineItems.push('Garis kulit dorsal tampak baik');
    if (spineItems.length > 0) {
        resume += 'Tulang Belakang:\n';
        spineItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Anggota Gerak
    const limbItems = [];
    if (scr.upper_limbs || scr.alat_gerak_atas) limbItems.push('Alat gerak kiri kanan atas normal');
    if (scr.lower_limbs || scr.alat_gerak_bawah) limbItems.push('Alat gerak kiri kanan bawah normal');
    if (scr.visual_tangan) limbItems.push('Visualisasi tulang tangan dan kaki baik');
    if (limbItems.length > 0) {
        resume += 'Anggota Gerak:\n';
        limbItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Rongga Perut
    const abdomenItems = [];
    if (scr.stomach || scr.lambung_kiri) abdomenItems.push('Lambung di sebelah kiri');
    if (scr.liver || scr.posisi_liver) abdomenItems.push('Posisi liver dan echogenicity normal');
    if (scr.kidneys || scr.ginjal_kiri_kanan) abdomenItems.push('Terlihat ginjal kiri & kanan');
    if (scr.ginjal_echohypoic) abdomenItems.push('Ginjal tampak echohypoic normal');
    if (scr.bladder || scr.kandung_kemih) abdomenItems.push('Kandung kemih terisi');
    if (scr.cord || scr.insersi_tali_pusat) abdomenItems.push('Insersi tali pusat baik');
    if (scr.abdominal_wall || scr.dinding_perut) abdomenItems.push('Dinding perut tidak tampak defek');
    if (abdomenItems.length > 0) {
        resume += 'Rongga Perut:\n';
        abdomenItems.forEach(item => resume += `• ${item}\n`);
        resume += '\n';
    }

    // Kesimpulan Skrining
    if (scr.no_anomaly || scr.tidak_kelainan) {
        resume += 'Kesimpulan: Tidak tampak kelainan kongenital mayor\n\n';
    } else if (scr.suspect || scr.kecurigaan) {
        resume += 'Kesimpulan: Dicurigai ada kelainan\n';
        if (scr.suspect_notes || scr.kecurigaan_text) resume += `Catatan: ${scr.suspect_notes || scr.kecurigaan_text}\n`;
        resume += '\n';
    }
    return resume;
}

function generateMedicalResume(identitas, records, billingItems = { obat: [], tindakan: [] }) {
    // Handle legacy format (array) for backward compatibility
    if (Array.isArray(billingItems)) {
        billingItems = { obat: billingItems, tindakan: [] };
    }
    let resume = '';
    const today = DibyaDateTime.date(new Date(), {
        day: 'numeric', 
        month: 'long', 
        year: 'numeric',
        timeZone: 'Asia/Jakarta'
    });

    // Get patient name for header
    const patientName = identitas?.nama || 'PASIEN';

    // Header - Professional Format
    resume += '══════════════════════════════\n';
    resume += `                    RESUME MEDIS ${patientName.toUpperCase()}\n`;
    resume += '══════════════════════════════\n\n';

    // I. IDENTITAS PASIEN
    if (identitas && Object.keys(identitas).length > 0) {
        resume += 'I. IDENTITAS PASIEN\n';
        resume += '──────────────────────────────\n';
        if (identitas.nama) resume += `Nama               : ${identitas.nama}\n`;
        if (identitas.tanggal_lahir) resume += `Tanggal Lahir      : ${identitas.tanggal_lahir}\n`;
        if (identitas.umur) resume += `Usia               : ${identitas.umur} tahun\n`;
        if (identitas.alamat) resume += `Alamat             : ${identitas.alamat}\n`;
        if (identitas.no_telp) resume += `Nomor Telepon      : ${identitas.no_telp}\n`;
        resume += '\n';
    }

    // II. ANAMNESA
    if (records.anamnesa && typeof records.anamnesa === 'object') {
        const anamnesa = records.anamnesa;
        const hasData = Object.values(anamnesa).some(val => val && val !== '');
        
        if (hasData) {
            resume += 'II. ANAMNESA\n';
            resume += '──────────────────────────────\n';
            
            // Keluhan Utama
            if (anamnesa.keluhan_utama) {
                resume += `Pasien datang dengan keluhan ${anamnesa.keluhan_utama}.\n\n`;
            }
            
            // Riwayat Obstetri
            if (anamnesa.gravida || anamnesa.para || anamnesa.abortus) {
                resume += `Status Obstetri: Gravida ${anamnesa.gravida || 0}, Para ${anamnesa.para || 0}, Abortus ${anamnesa.abortus || 0} (G${anamnesa.gravida || 0}P${anamnesa.para || 0}A${anamnesa.abortus || 0})`;
                if (anamnesa.anak_hidup) resume += `, dengan ${anamnesa.anak_hidup} anak hidup`;
                resume += '.\n\n';
            }

            // Riwayat Persalinan Detail
            if (anamnesa.riwayat_persalinan && Array.isArray(anamnesa.riwayat_persalinan) && anamnesa.riwayat_persalinan.length > 0) {
                resume += 'Riwayat Persalinan:\n';
                let deliveryNum = 0;
                let abortusNum = 0;
                anamnesa.riwayat_persalinan.forEach(entry => {
                    if (entry.type === 'DELIVERY') {
                        deliveryNum++;
                        const parts = [`Tahun ${entry.tahun}`];
                        if (entry.persalinan) parts.push(entry.persalinan);
                        if (entry.metode_persalinan) parts.push(entry.metode_persalinan);
                        if (entry.berat_lahir) parts.push(`BB ${entry.berat_lahir}g`);
                        if (entry.jenis_kelamin) parts.push(entry.jenis_kelamin);
                        resume += `- Persalinan ${deliveryNum}: ${parts.join(', ')}\n`;
                    } else {
                        abortusNum++;
                        const kuretaseText = entry.kuretase === 'Ya' ? 'dengan kuretase' : 'tanpa kuretase';
                        resume += `- Abortus ${abortusNum}: Tahun ${entry.tahun}, ${kuretaseText}\n`;
                    }
                });
                resume += '\n';
            }

            // Riwayat Hamil Ektopik
            if (anamnesa.riwayat_ektopik && anamnesa.riwayat_ektopik === 'Pernah') {
                resume += `Riwayat Hamil Ektopik: Pernah`;
                if (anamnesa.ektopik_kehamilan_ke) {
                    resume += ` (pada kehamilan ke-${anamnesa.ektopik_kehamilan_ke})`;
                }
                resume += '\n\n';
            }

            // Riwayat Menstruasi dan Kehamilan
            if (anamnesa.hpht || anamnesa.hpl || anamnesa.usia_kehamilan) {
                resume += 'Riwayat Menstruasi dan Kehamilan:\n';
                if (anamnesa.hpht) resume += `- Hari Pertama Haid Terakhir (HPHT): ${anamnesa.hpht}\n`;
                if (anamnesa.hpl) resume += `- Hari Perkiraan Lahir (HPL): ${anamnesa.hpl}\n`;
                if (anamnesa.usia_kehamilan) resume += `- Usia Kehamilan Saat Ini: ${anamnesa.usia_kehamilan}\n`;
                if (anamnesa.usia_menarche) resume += `- Usia Menarche: ${anamnesa.usia_menarche} tahun\n`;
                if (anamnesa.lama_siklus) resume += `- Lama Siklus Menstruasi: ${anamnesa.lama_siklus} hari\n`;
                if (anamnesa.siklus_teratur) resume += `- Keteraturan Siklus: ${String(anamnesa.siklus_teratur).trim().toLowerCase() === 'ya' ? 'Teratur' : 'Tidak Teratur'}\n`;
                resume += '\n';
            }
            
            // Riwayat Kehamilan Saat Ini
            if (anamnesa.riwayat_kehamilan_saat_ini) {
                resume += `Riwayat Kehamilan Saat Ini:\n${anamnesa.riwayat_kehamilan_saat_ini}\n\n`;
            }
            
            // Riwayat Penyakit
            if (anamnesa.detail_riwayat_penyakit) {
                resume += `Riwayat Penyakit Terdahulu:\n${anamnesa.detail_riwayat_penyakit}\n\n`;
            }
            
            if (anamnesa.riwayat_keluarga) {
                resume += `Riwayat Penyakit Keluarga:\n${anamnesa.riwayat_keluarga}\n\n`;
            }
            
            // Alergi
            const alergiList = [];
            if (anamnesa.alergi_obat && anamnesa.alergi_obat !== 'Tidak ada') alergiList.push(`Obat: ${anamnesa.alergi_obat}`);
            if (anamnesa.alergi_makanan && anamnesa.alergi_makanan !== 'Tidak ada') alergiList.push(`Makanan: ${anamnesa.alergi_makanan}`);
            if (anamnesa.alergi_lingkungan) alergiList.push(`Lingkungan: ${anamnesa.alergi_lingkungan}`);
            
            if (alergiList.length > 0) {
                resume += `Riwayat Alergi: ${alergiList.join(', ')}\n\n`;
            } else {
                resume += 'Riwayat Alergi: Tidak ada alergi yang dilaporkan.\n\n';
            }
        }
    }

    // III. PEMERIKSAAN FISIK
    if (records.physical_exam && typeof records.physical_exam === 'object') {
        const pe = records.physical_exam;
        const hasData = Object.values(pe).some(val => val && val !== '');

        if (hasData) {
            resume += 'III. PEMERIKSAAN FISIK\n';
            resume += '──────────────────────────────\n';

            // Tanda Vital (support both form field names and MEDIFY field names)
            const tekananDarah = pe.tekanan_darah || pe.tensi;
            const respirasi = pe.respirasi || pe.rr;
            const keadaanUmum = pe.keadaan_umum;

            if (keadaanUmum || tekananDarah || pe.nadi || pe.suhu || respirasi || pe.spo2 || pe.gcs) {
                resume += 'Tanda-tanda Vital:\n';
                if (keadaanUmum) resume += `- Keadaan Umum     : ${keadaanUmum}\n`;
                if (tekananDarah) resume += `- Tekanan Darah    : ${tekananDarah} mmHg\n`;
                if (pe.nadi) resume += `- Nadi             : ${pe.nadi} kali/menit\n`;
                if (pe.suhu) resume += `- Suhu             : ${pe.suhu}°C\n`;
                if (respirasi) resume += `- Respirasi        : ${respirasi} kali/menit\n`;
                if (pe.spo2) resume += `- SpO2             : ${pe.spo2}%\n`;
                if (pe.gcs) resume += `- GCS              : ${pe.gcs}\n`;
                resume += '\n';
            }

            // Antropometri
            if (pe.tinggi_badan || pe.berat_badan) {
                resume += 'Antropometri:\n';
                if (pe.tinggi_badan) resume += `- Tinggi Badan     : ${pe.tinggi_badan} cm\n`;
                if (pe.berat_badan) resume += `- Berat Badan      : ${pe.berat_badan} kg\n`;
                if (pe.imt) resume += `- Indeks Massa Tubuh: ${pe.imt} kg/m² (${pe.kategori_imt || 'Normal'})\n`;
                resume += '\n';
            }

            // Pemeriksaan Sistemik
            if (pe.kepala_leher || pe.thorax || pe.abdomen || pe.ekstremitas) {
                resume += 'Pemeriksaan Sistemik:\n';
                if (pe.kepala_leher) {
                    resume += `- Kepala & Leher   : ${pe.kepala_leher}\n`;
                }
                if (pe.thorax) {
                    resume += `- Thorax           : ${pe.thorax}\n`;
                }
                if (pe.abdomen) {
                    resume += `- Abdomen          : ${pe.abdomen}\n`;
                }
                if (pe.ekstremitas) {
                    resume += `- Ekstremitas      : ${pe.ekstremitas}\n`;
                }
                resume += '\n';
            }
        }
    }

    // IV. PEMERIKSAAN OBSTETRI
    if (records.pemeriksaan_obstetri && typeof records.pemeriksaan_obstetri === 'object') {
        const obs = records.pemeriksaan_obstetri;
        if (obs.findings) {
            resume += 'IV. PEMERIKSAAN OBSTETRI\n';
            resume += '──────────────────────────────\n';
            resume += `${obs.findings}\n\n`;
        }
    }

    // V. PEMERIKSAAN ULTRASONOGRAFI (USG)
    if (records.usg && typeof records.usg === 'object') {
        const usg = records.usg;
        const hasData = Object.values(usg).some(val => val && val !== '' && val !== 'first');

        if (hasData) {
            resume += 'V. PEMERIKSAAN ULTRASONOGRAFI (USG)\n';
            resume += '──────────────────────────────\n';

            // Check if this is simple MEDIFY USG format (has hasil_usg or berat_janin)
            const isMedifyUSG = usg.hasil_usg || usg.berat_janin || (usg.presentasi && !usg.current_trimester);

            if (isMedifyUSG) {
                // Simple MEDIFY USG format
                if (usg.hasil_usg) {
                    resume += `Hasil USG:\n${usg.hasil_usg}\n\n`;
                }
                if (usg.berat_janin) {
                    resume += `Berat Janin Estimasi: ${usg.berat_janin} gram\n`;
                }
                if (usg.presentasi) {
                    resume += `Presentasi: ${usg.presentasi}\n`;
                }
                if (usg.plasenta) {
                    resume += `Plasenta: ${usg.plasenta}\n`;
                }
                if (usg.ketuban) {
                    resume += `Ketuban: ${usg.ketuban}\n`;
                }
                resume += '\n';
            }
            // Check if this is gynecology USG (has uterus or ovarium data but no trimester)
            else if ((usg.uterus_posisi || usg.uterus_length || usg.kesan ||
                                     usg.ovarium_kanan_visible || usg.ovarium_kiri_visible) &&
                                    !usg.trimester && !usg.current_trimester) {
                // Gynecology USG format
                if (usg.transabdominal || usg.transvaginal) {
                    const methods = [];
                    if (usg.transabdominal) methods.push('Transabdominal');
                    if (usg.transvaginal) methods.push('Transvaginal');
                    resume += `Metode: ${methods.join(' + ')}\n\n`;
                }

                // Uterus
                if (usg.uterus_posisi || usg.uterus_length) {
                    resume += 'Uterus:\n';
                    if (usg.uterus_posisi) resume += `- Posisi: ${usg.uterus_posisi}\n`;
                    if (usg.uterus_length && usg.uterus_width && usg.uterus_depth) {
                        resume += `- Ukuran: ${usg.uterus_length} x ${usg.uterus_width} x ${usg.uterus_depth} cm\n`;
                    }
                    if (usg.uterus_volume) resume += `- Volume: ${usg.uterus_volume} ml\n`;
                    if (usg.mioma === 'ada') {
                        resume += '- Mioma: Ada';
                        const miomaTypes = [];
                        if (usg.mioma_submukosa) miomaTypes.push('Submukosa');
                        if (usg.mioma_intramural) miomaTypes.push('Intramural');
                        if (usg.mioma_subserosa) miomaTypes.push('Subserosa');
                        if (miomaTypes.length > 0) resume += ` (${miomaTypes.join(', ')})`;
                        if (usg.mioma_size_1) resume += ` ukuran ${usg.mioma_size_1}x${usg.mioma_size_2 || '?'}x${usg.mioma_size_3 || '?'} cm`;
                        resume += '\n';
                    } else if (usg.mioma === 'tidak_ada') {
                        resume += '- Mioma: Tidak ada\n';
                    }
                    if (usg.adenomyosis === 'ada') resume += '- Adenomyosis: Ada\n';
                    resume += '\n';
                }

                // Endometrium
                if (usg.endometrium_thickness) {
                    resume += 'Endometrium:\n';
                    resume += `- Ketebalan: ${usg.endometrium_thickness} mm\n`;
                    const morphology = [];
                    if (usg.endo_trilaminar) morphology.push('Trilaminar');
                    if (usg.endo_echogenic) morphology.push('Echogenic');
                    if (usg.endo_normal) morphology.push('Normal');
                    if (usg.endo_polyp) morphology.push('Polip');
                    if (morphology.length > 0) resume += `- Morfologi: ${morphology.join(', ')}\n`;
                    resume += '\n';
                }

                // Ovarium
                if (usg.ovarium_kanan_visible || usg.ovarium_kiri_visible) {
                    resume += 'Ovarium:\n';
                    if (usg.ovarium_kanan_visible && usg.ovarium_kanan_1) {
                        resume += `- Kanan: ${usg.ovarium_kanan_1} x ${usg.ovarium_kanan_2 || '?'} x ${usg.ovarium_kanan_3 || '?'} cm\n`;
                    }
                    if (usg.ovarium_kiri_visible && usg.ovarium_kiri_1) {
                        resume += `- Kiri: ${usg.ovarium_kiri_1} x ${usg.ovarium_kiri_2 || '?'} x ${usg.ovarium_kiri_3 || '?'} cm\n`;
                    }
                    if (usg.ovarium_pco) resume += '- PCO (Polycystic Ovary): Ya\n';
                    if (usg.ovarium_massa) {
                        resume += '- Massa: Ada';
                        if (usg.massa_size_1) resume += ` ukuran ${usg.massa_size_1}x${usg.massa_size_2 || '?'} cm`;
                        resume += '\n';
                    }
                    resume += '\n';
                }

                // Kesan/Kesimpulan
                if (usg.kesan) {
                    resume += `Kesan/Kesimpulan:\n${usg.kesan}\n\n`;
                }
            } else {
                // Obstetri USG format (original)

            // Check current trimester
            const currentTrimester = usg.current_trimester || usg.trimester;
            
            // Skrining Kongenital - Check for screening data (nested or flat structure)
            let twinsPrinted = false; // the count and a checklist per fetus
            if (currentTrimester === 'screening' || usg.trimester === 'screening') {
                // Get screening data from nested object or flat structure
                const scr = usg.screening || usg;

                resume += 'Hasil Skrining Kelainan Kongenital:\n\n';

                // Date and gender from screening object
                if (scr.date) resume += `Tanggal Pemeriksaan: ${scr.date}\n`;
                const twinChecklists = scr.fetus_count === 'multiple' && scr.fetuses
                    ? ['a', 'b'].map(key => screeningChecklist(scr.fetuses[key] || {}))
                    : [];
                twinsPrinted = twinChecklists.some(Boolean);
                if (twinsPrinted) {
                    resume += 'Jumlah Janin: Kembar\n\n';
                    twinChecklists.forEach((text, index) => {
                        resume += `Skrining Janin ${index === 0 ? 'A' : 'B'}:\n${text || 'Belum dinilai\n\n'}`;
                    });
                } else {
                    if (!scr.gender) resume += '\n';
                    resume += screeningChecklist(scr);
                }
            }
            
            // Get data from current trimester
            let trimesterData = usg;
            if (currentTrimester === 'first' && usg.trimester_1) trimesterData = usg.trimester_1;
            if (currentTrimester === 'second' && usg.trimester_2) trimesterData = usg.trimester_2;
            if (currentTrimester === 'third' && usg.trimester_3) trimesterData = usg.trimester_3;
            if (currentTrimester === 'screening' && usg.screening) {
                trimesterData = { ...usg.screening };
                // The screening tab has no measurements; staff enter them on the trimester 2 tab of the same scan.
                const t2 = usg.trimester_2 || {};
                const sameScan = !t2.date || !usg.screening.date || t2.date === usg.screening.date;
                const checklists = trimesterData.fetus_count === 'multiple' && trimesterData.fetuses;
                // The form pre-selects "Tunggal"; only twins are worth printing.
                if (!checklists) delete trimesterData.fetus_count;
                delete trimesterData.fetuses;
                if (sameScan) {
                    for (const field of ['chorionicity', 'amnionicity', 'placenta', 'placenta_previa', 'amniotic_fluid', 'afi']) {
                        if (t2[field]) trimesterData[field] = t2[field];
                    }
                }
                if (sameScan && t2.fetus_count === 'multiple') {
                    trimesterData.fetus_count = 'multiple';
                    trimesterData.fetuses = {};
                    for (const key of ['a', 'b']) {
                        trimesterData.fetuses[key] = { ...t2.fetuses?.[key] };
                        if (checklists?.[key]?.gender) delete trimesterData.fetuses[key].gender;
                    }
                } else if (sameScan) {
                    for (const field of ['bpd', 'ac', 'fl', 'hc', 'heart_rate', 'efw']) {
                        if (!trimesterData[field] && t2[field]) trimesterData[field] = t2[field];
                    }
                }
            }

            const twins = twinLines(trimesterData);
            const isMultiple = twinsPrinted || [trimesterData.embryo_count, trimesterData.fetus_count].includes('multiple');
            if (twinsPrinted) delete trimesterData.fetus_count;
            if (twins.length > 0) {
                // The form hides these single-fetus fields for twins; they can hold old values.
                trimesterData = { ...trimesterData };
                for (const field of ['gs', 'crl', 'crl_cm', 'ga_weeks', 'bpd', 'ac', 'fl', 'hc', 'heart_rate', 'fetus_lie', 'presentation', 'gender']) {
                    delete trimesterData[field];
                }
            }

            // Trimester 1 specific fields: Jumlah Embrio, Implantasi
            if (trimesterData.embryo_count) {
                const embryoMap = {
                    'not_visible': 'Belum Tampak',
                    'single': 'Tunggal',
                    'multiple': 'Kembar'
                };
                resume += `Jumlah Embrio: ${embryoMap[trimesterData.embryo_count] || trimesterData.embryo_count}\n`;
            }

            // Trimester 2/3 field: Jumlah Janin (fetus_count)
            if (trimesterData.fetus_count) {
                const fetusMap = {
                    'single': 'Tunggal',
                    'multiple': 'Kembar'
                };
                resume += `Jumlah Janin: ${fetusMap[trimesterData.fetus_count] || trimesterData.fetus_count}\n`;
            }

            if (trimesterData.implantation) {
                const implantMap = {
                    'intrauterine': 'Intrauterine',
                    'ectopic': 'Ektopik'
                };
                resume += `Implantasi: ${implantMap[trimesterData.implantation] || trimesterData.implantation}\n`;
            }

            if (twins.length > 0) resume += twins.join('\n') + '\n';

            // Gestational Sac (GS) for Trimester 1
            if (trimesterData.gs) {
                resume += `Kantung Kehamilan (GS): ${trimesterData.gs} minggu\n`;
            }

            // Biometri Janin
            const biometri = [];
            // Check both crl and crl_cm (different field names in different components)
            const crlValue = trimesterData.crl || trimesterData.crl_cm;
            if (crlValue) biometri.push(`Crown-Rump Length (CRL): ${crlValue} cm`);
            // The form records these as the gestational age in weeks, not centimetres.
            if (trimesterData.bpd) biometri.push(`Biparietal Diameter (BPD): ${trimesterData.bpd} minggu`);
            if (trimesterData.ac) biometri.push(`Abdominal Circumference (AC): ${trimesterData.ac} minggu`);
            if (trimesterData.fl) biometri.push(`Femur Length (FL): ${trimesterData.fl} minggu`);
            if (trimesterData.hc) biometri.push(`Head Circumference (HC): ${trimesterData.hc} minggu`);
            
            if (biometri.length > 0) {
                resume += 'Biometri Janin:\n';
                biometri.forEach(item => resume += `- ${item}\n`);
                resume += '\n';
            }
            
            // Parameter Lainnya
            if (trimesterData.heart_rate) resume += `Denyut Jantung Janin (DJJ): ${trimesterData.heart_rate} bpm\n`;
            if (trimesterData.efw) resume += `Estimasi Berat Janin (EFW): ${trimesterData.efw} gram\n`;
            if (trimesterData.edd) resume += `Hari Perkiraan Lahir (EDD): ${trimesterData.edd}\n`;
            if (trimesterData.lmp) resume += `HPHT/LMP: ${trimesterData.lmp}\n`;
            if (trimesterData.ga_weeks) resume += `Usia Kehamilan: ${trimesterData.ga_weeks} minggu\n`;

            // Nuchal Translucency for Trimester 1
            if (trimesterData.nt) resume += `Nuchal Translucency (NT): ${trimesterData.nt} mm\n`;

            // Fetus position for Trimester 2/3
            if (trimesterData.fetus_lie) {
                const lieMap = { 'longitudinal': 'Longitudinal', 'transverse': 'Melintang', 'oblique': 'Oblique' };
                resume += `Letak Janin: ${lieMap[trimesterData.fetus_lie] || trimesterData.fetus_lie}\n`;
            }
            if (trimesterData.presentation) {
                resume += `Presentasi: ${FETAL_PRESENTATION[trimesterData.presentation] || trimesterData.presentation}\n`;
            }

            // Gender
            if (trimesterData.gender && currentTrimester !== 'screening') {
                resume += `Jenis Kelamin: ${FETAL_GENDER[trimesterData.gender] || trimesterData.gender}\n`;
            }

            // Chorionicity and amnionicity of twins
            const twinType = [trimesterData.chorionicity, trimesterData.amnionicity].filter(Boolean)
                .map(value => value.charAt(0).toUpperCase() + value.slice(1)).join(' ');
            if (isMultiple && twinType) resume += `Jenis Kembar: ${twinType}\n`;

            // Placenta
            if (trimesterData.placenta) {
                const placentaMap = { 'anterior': 'Anterior', 'posterior': 'Posterior', 'fundus': 'Fundus', 'lateral': 'Lateral' };
                resume += `Lokasi Plasenta: ${placentaMap[trimesterData.placenta] || trimesterData.placenta}\n`;
            }
            if (trimesterData.placenta_previa) resume += `Plasenta Previa: ${trimesterData.placenta_previa}\n`;
            const fluidMap = { 'adequate': 'Cukup', 'low': 'Kurang' };
            if (fluidMap[trimesterData.amniotic_fluid]) resume += `Air Ketuban: ${fluidMap[trimesterData.amniotic_fluid]}\n`;
            if (trimesterData.afi) resume += `Amniotic Fluid Index (AFI): ${trimesterData.afi} cm\n`;

            // Trimester 3 specific: Membrane Sweep
            if (trimesterData.membrane_sweep && trimesterData.membrane_sweep !== 'no') {
                const sweepMap = { 'successful': 'Berhasil', 'failed': 'Gagal' };
                resume += `Membrane Sweep: ${sweepMap[trimesterData.membrane_sweep] || trimesterData.membrane_sweep}\n`;
            }

            // Trimester 3 specific: Contraception plan
            if (trimesterData.contraception && Array.isArray(trimesterData.contraception) && trimesterData.contraception.length > 0) {
                const contraMap = {
                    'steril': 'MOW/Steril',
                    'iud': 'IUD CU',
                    'iud_mirena': 'IUD Mirena',
                    'implant': 'Implan',
                    'injection': 'Suntik',
                    'pill': 'Pil KB',
                    'condom': 'Kondom',
                    'vasectomy': 'MOP/Vasektomi',
                    'none': 'Tidak ada'
                };
                const contraNames = trimesterData.contraception.map(c => contraMap[c] || c).join(', ');
                resume += `Rencana KB: ${contraNames}\n`;
            }

            // Catatan per-trimester or general notes
            if (trimesterData.notes) {
                resume += `\nCatatan:\n${trimesterData.notes}\n`;
            } else if (usg.notes) {
                resume += `\nCatatan Tambahan:\n${usg.notes}\n`;
            }
            resume += '\n';
            } // End of else (obstetri USG)
        }
    }

    // VI. PEMERIKSAAN PENUNJANG
    if (records.penunjang && typeof records.penunjang === 'object') {
        const penunjang = records.penunjang;

        // Skip placeholder text
        const placeholderText = 'Mohon menunggu';
        const skipValues = [placeholderText, '', null, undefined];

        // Check for actual data (not placeholders)
        const hasInterpretation = penunjang.interpretation &&
                                  !penunjang.interpretation.includes(placeholderText) &&
                                  penunjang.interpretation.trim() !== '';
        const hasLabFindings = penunjang.lab_findings &&
                               !penunjang.lab_findings.includes(placeholderText) &&
                               penunjang.lab_findings.trim() !== '';
        const hasImagingFindings = penunjang.imaging_findings &&
                                   !penunjang.imaging_findings.includes(placeholderText) &&
                                   penunjang.imaging_findings.trim() !== '';
        const hasOtherFindings = penunjang.other_findings &&
                                 !penunjang.other_findings.includes(placeholderText) &&
                                 penunjang.other_findings.trim() !== '';
        const hasFiles = penunjang.files && penunjang.files.length > 0;

        if (hasInterpretation || hasLabFindings || hasImagingFindings || hasOtherFindings) {
            resume += 'VI. PEMERIKSAAN PENUNJANG\n';
            resume += '──────────────────────────────\n';

            // AI interpretation from uploaded files
            if (hasInterpretation) {
                resume += `Hasil Interpretasi:\n${penunjang.interpretation}\n\n`;
            }

            if (hasLabFindings) {
                resume += `A. Hasil Pemeriksaan Laboratorium:\n${penunjang.lab_findings}\n\n`;
            }

            if (hasImagingFindings) {
                resume += `B. Hasil Pemeriksaan Pencitraan/Imaging:\n${penunjang.imaging_findings}\n\n`;
            }

            if (hasOtherFindings) {
                resume += `C. Pemeriksaan Penunjang Lainnya:\n${penunjang.other_findings}\n\n`;
            }

            resume += '\n';
        }
    }

    // VII. DIAGNOSIS
    if (records.diagnosis && typeof records.diagnosis === 'object') {
        const diag = records.diagnosis;
        // Support both form field names (diagnosis_utama) and MEDIFY field names (diagnosis)
        const diagnosisUtama = diag.diagnosis_utama || diag.diagnosis;
        const hasData = diagnosisUtama || diag.diagnosis_sekunder;

        if (hasData) {
            resume += 'VII. DIAGNOSIS\n';
            resume += '──────────────────────────────\n';

            if (diagnosisUtama) {
                resume += `Diagnosis Utama:\n${diagnosisUtama}\n\n`;
            }

            if (diag.diagnosis_sekunder) {
                resume += `Diagnosis Sekunder:\n${diag.diagnosis_sekunder}\n\n`;
            }

            // Show obstetric info if available from MEDIFY (only with valid data)
            // Skip if gravida is null/undefined/0 - obstetric info should come from anamnesa, not diagnosis
            if (diag.usia_kehamilan_minggu && diag.usia_kehamilan_minggu > 0) {
                let obsInfo = `UK ${diag.usia_kehamilan_minggu}`;
                if (diag.usia_kehamilan_hari) obsInfo += ` ${diag.usia_kehamilan_hari}/7`;
                obsInfo += ' minggu';
                resume += `Status Obstetri: ${obsInfo}\n\n`;
            }

            resume += '\n';
        }
    }

    // VIII. RENCANA TATALAKSANA (PLANNING)
    const planning = (records.planning && typeof records.planning === 'object') ? records.planning : {};
    const hasPlanningData = Object.values(planning).some(val => val && val !== '');
    const hasTindakanBilling = billingItems.tindakan && billingItems.tindakan.length > 0;
    const hasObatBilling = billingItems.obat && billingItems.obat.length > 0;

    if (hasPlanningData || hasTindakanBilling || hasObatBilling) {
        resume += 'VIII. RENCANA TATALAKSANA\n';
        resume += '──────────────────────────────\n';

        // Tindakan section: combine billing items + custom entries from textarea
        let tindakanContent = '';

        // Add billing tindakan items
        if (hasTindakanBilling) {
            billingItems.tindakan.forEach(item => {
                tindakanContent += `- ${item.item_name}\n`;
            });
        }

        // Add custom entries from textarea (handle both string and array)
        let customTindakan = planning.tindakan;
        if (Array.isArray(customTindakan)) {
            customTindakan = customTindakan.join('\n');
        }
        if (customTindakan && typeof customTindakan === 'string' && customTindakan.trim()) {
            if (tindakanContent) tindakanContent += '\n'; // Add separator
            tindakanContent += customTindakan;
        }

        if (tindakanContent) {
            resume += `A. Tindakan Medis:\n${tindakanContent}\n\n`;
        }

        // Terapi section: combine billing items + custom entries from textarea
        let terapiContent = '';

        // Add billing items (obat from Input Terapi)
        if (hasObatBilling) {
            billingItems.obat.forEach(item => {
                let itemData = item.item_data;
                if (typeof itemData === 'string') {
                    try { itemData = JSON.parse(itemData); } catch (e) { itemData = {}; }
                }
                const caraPakai = itemData?.caraPakai || itemData?.latinSig || '';
                const qty = item.quantity || 1;
                terapiContent += `R/ ${item.item_name} No. ${qty}`;
                if (caraPakai) {
                    terapiContent += ` Sig. ${caraPakai}`;
                }
                terapiContent += '\n';
            });
        }

        // Add custom entries from textarea (vitamins, etc.) - handle both string and array
        // Support both 'terapi' (form) and 'obat' (MEDIFY) field names
        let customTerapi = planning.terapi || planning.obat;
        if (Array.isArray(customTerapi)) {
            // If it's an array of objects with item names, extract them
            if (customTerapi.length > 0 && typeof customTerapi[0] === 'object') {
                customTerapi = customTerapi.map(item => item.item_name || item.name || JSON.stringify(item)).join('\n');
            } else {
                customTerapi = customTerapi.join('\n');
            }
        }
        if (customTerapi && typeof customTerapi === 'string' && customTerapi.trim()) {
            if (terapiContent) terapiContent += '\n'; // Add separator
            terapiContent += customTerapi;
        }

        if (terapiContent) {
            resume += `B. Terapi:\n${terapiContent}\n\n`;
        }

        // Add raw plan text if available (from MEDIFY)
        if (planning.raw && !tindakanContent && !terapiContent) {
            resume += `${planning.raw}\n\n`;
        }

        // Add instructions if available (from MEDIFY)
        if (planning.instruksi) {
            let instruksiText = planning.instruksi;
            if (Array.isArray(instruksiText)) {
                instruksiText = instruksiText.join('\n');
            }
            if (instruksiText) {
                resume += `C. Instruksi:\n${instruksiText}\n\n`;
            }
        }

        if (planning.rencana) {
            resume += `D. Rencana Perawatan dan Follow-up:\n${planning.rencana}\n\n`;
        }

        if (planning.edukasi) {
            resume += `E. Edukasi Pasien:\n${planning.edukasi}\n\n`;
        }

        if (planning.rujukan) {
            resume += `F. Rujukan:\n${planning.rujukan}\n\n`;
        }

        resume += '\n';
    }

    // Footer
    resume += '══════════════════════════════\n';
    resume += 'Bila ada file USG dan Lab/Hasil Tes akan segera dikirimkan ke Portal Anda\n';
    resume += '══════════════════════════════\n';

    return resume;
}

module.exports = router;
module.exports.generateMedicalResume = generateMedicalResume;
