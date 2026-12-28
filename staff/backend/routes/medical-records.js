const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
const {
    FETAL_LIE, FETAL_PRESENTATION, FETAL_GENDER, FETAL_COUNT, PLACENTA, IMPLANTATION, MEMBRANE_SWEEP, CONTRACEPTION
} = require('../constants/usgLabels');
const { screeningTab } = require('../services/ScreeningTab');
const HEALTH = require('../constants/healthEvents');
const { hydrate: hydrateHealthEvent } = require('../services/PatientHealthEvents');
const express = require('express');
const { popqResumeText } = require('../services/popq/popqResumeText');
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
        ...(result.popqReport && result.popqReport !== 'none' ? { popqReport: result.popqReport } : {}),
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
        let healthPatientId = null;
        try {
            const [patients] = await db.query(
                'SELECT * FROM patients WHERE id = ? OR mr_id = ? OR new_id = ?',
                [patientId, patientId, patientId]
            );
            
            if (patients.length > 0) {
                const patient = patients[0];
                healthPatientId = patient.id;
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

        const healthEvents = visitId ? await loadVisitHealthEvents(healthPatientId, visitId) : [];

        // Generate resume using AI-like logic
        const resume = generateMedicalResume(identitas, recordsByType, billingItems, healthEvents);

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
/** The answer as text; '' for an empty one ("-" is how staff leave a field empty). */
function answer(value) {
    const text = String(value ?? '').trim();
    return /^-*$/.test(text) ? '' : text;
}

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** [year, month, day] of a DATE column (a Date at local midnight) or a 'YYYY-MM-DD' text; null otherwise. */
function calendarParts(value) {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : [value.getFullYear(), value.getMonth() + 1, value.getDate()];
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
    return match ? match.slice(1).map(Number) : null;
}

function calendarLabel(value) {
    const parts = calendarParts(value);
    return parts ? `${parts[2]} ${MONTHS[parts[1] - 1]} ${parts[0]}` : String(value ?? '');
}

function ageOn(birthDate, today = new Date()) {
    const parts = calendarParts(birthDate);
    if (!parts) return null;
    const [year, month, day] = parts;
    const hadBirthday = today.getMonth() + 1 > month || (today.getMonth() + 1 === month && today.getDate() >= day);
    return today.getFullYear() - year - (hadBirthday ? 0 : 1);
}

const GYN_LABELS = {
    jumlah_perdarahan: { sedikit: 'Sedikit', normal: 'Normal', banyak: 'Banyak' },
    dismenore: { tidak_ada: 'Tidak Ada', ringan: 'Ringan', berat: 'Berat' },
    cara_persalinan: { belum_pernah: 'Belum Pernah', normal: 'Normal', sesar: 'Sesar', vakum: 'Vakum/Forceps' },
    metode_kb: {
        tidak_pernah: 'Tidak Pernah', pil: 'Pil', suntik_1bln: 'Suntik 1 Bulan', suntik_3bln: 'Suntik 3 Bulan',
        implant: 'Implant', iud: 'IUD', kondom: 'Kondom', steril: 'Sterilisasi'
    },
    uterus_posisi: { anteverted: 'Anteverted', retroverted: 'Retroverted', anteflexed: 'Anteflexed', retroflexed: 'Retroflexed' },
    septa: { tidak_ada: 'Tidak ada', tipis: 'Tipis', tebal: 'Tebal' },
    dinding: { halus: 'Halus', tidak_teratur: 'Tidak teratur' }
};

function gynLabel(field, value) {
    const text = answer(value);
    return GYN_LABELS[field][text] || text;
}

/** Labels of the ticked boxes among [field, label] pairs. */
function ticked(data, pairs) {
    return pairs.filter(([field]) => data[field]).map(([, label]) => label).join(', ');
}

/** "3 x 2 x 1" of the filled-in sizes; '' without a first one. */
function sizeOf(...values) {
    const sizes = values.map(answer);
    return sizes[0] ? sizes.filter(Boolean).join(' x ') : '';
}

/** The gynaecology USG form; '' when nothing was filled in. */
function gynUsgText(usg) {
    const blocks = [];
    const block = (title, lines) => {
        const filled = lines.filter(Boolean);
        if (filled.length > 0) blocks.push(`${title}:\n${filled.map(line => `- ${line}\n`).join('')}`);
    };

    const methods = [];
    if (usg.transabdominal || usg.keduanya) methods.push('Transabdominal');
    if (usg.transvaginal || usg.keduanya) methods.push('Transvaginal');
    if (methods.length > 0) blocks.push(`Metode: ${methods.join(' + ')}\n`);

    const uterusSize = sizeOf(usg.uterus_length, usg.uterus_width, usg.uterus_depth);
    const miomaTypes = ticked(usg, [['mioma_submukosa', 'Submukosa'], ['mioma_intramural', 'Intramural'], ['mioma_subserosa', 'Subserosa']]);
    const miomaSize = sizeOf(usg.mioma_size_1, usg.mioma_size_2, usg.mioma_size_3);
    const presence = { ada: 'Ada', tidak_ada: 'Tidak' };
    block('Uterus', [
        answer(usg.uterus_posisi) && `Posisi: ${gynLabel('uterus_posisi', usg.uterus_posisi)}`,
        uterusSize && `Ukuran: ${uterusSize} cm`,
        answer(usg.uterus_volume) && `Volume: ${usg.uterus_volume} ml`,
        presence[usg.mioma] && `Mioma: ${[
            presence[usg.mioma] + (usg.mioma === 'ada' && miomaTypes ? ` (${miomaTypes})` : ''),
            usg.mioma === 'ada' && miomaSize && `ukuran ${miomaSize} cm`,
            usg.mioma === 'ada' && usg.mioma_multiple === 'ya' && 'multiple'
        ].filter(Boolean).join(', ')}`,
        presence[usg.adenomyosis] && `Adenomyosis: ${presence[usg.adenomyosis]}`
    ]);

    const morphology = ticked(usg, [
        ['endo_trilaminar', 'Trilaminar'], ['endo_echogenic', 'Echogenic'], ['endo_irregular', 'Tidak teratur'], ['endo_normal', 'Normal'],
        ['endo_thick', 'Tebal'], ['endo_polyp', 'Polip'], ['endo_fluid', 'Cairan']
    ]);
    block('Endometrium', [
        answer(usg.endometrium_thickness) && `Ketebalan: ${usg.endometrium_thickness} mm`,
        morphology && `Morfologi: ${morphology}`
    ]);

    const ovary = (side) => {
        const size = sizeOf(usg[`ovarium_${side}_1`], usg[`ovarium_${side}_2`], usg[`ovarium_${side}_3`]);
        const follicles = [usg[`folikel_${side}_min`], usg[`folikel_${side}_max`]].map(answer).filter(Boolean).join(' - ');
        return [
            size ? `${size} cm` : usg[`ovarium_${side}_visible`] && 'Teridentifikasi',
            follicles && `folikel ${follicles} mm`
        ].filter(Boolean).join(', ');
    };
    const massSize = sizeOf(usg.massa_size_1, usg.massa_size_2);
    const massTypes = ticked(usg, [
        ['massa_kista_sederhana', 'Kista sederhana'], ['massa_kista_kompleks', 'Kista kompleks'], ['massa_padat', 'Padat'], ['massa_campuran', 'Campuran']
    ]);
    const echo = ticked(usg, [['echo_anekoik', 'Anekoik'], ['echo_rendah', 'Rendah'], ['echo_echogenik', 'Echogenik']]);
    // The form shows the details of a mass only while "Ada Massa" is ticked.
    const mass = usg.ovarium_massa;
    block('Ovarium', [
        ovary('kanan') && `Kanan: ${ovary('kanan')}`,
        ovary('kiri') && `Kiri: ${ovary('kiri')}`,
        usg.ovarium_pco && 'PCO (Polycystic): Ya',
        mass && `Massa: Ada${massSize ? `, ukuran ${massSize} cm` : ''}`,
        mass && massTypes && `Jenis Massa: ${massTypes}`,
        mass && echo && `Internal Echo: ${echo}`,
        mass && answer(usg.septa) && `Septa: ${gynLabel('septa', usg.septa)}`,
        mass && answer(usg.dinding) && `Dinding: ${gynLabel('dinding', usg.dinding)}`
    ]);

    if (answer(usg.kesan)) blocks.push(`Kesan / Kesimpulan:\n${usg.kesan}\n`);
    return blocks.join('\n');
}

// Fields only the gynaecology USG form writes.
const GYN_USG_FIELD = /^(transabdominal|transvaginal|keduanya|uterus_|mioma|adenomyosis|endo|ovarium_|folikel_|massa_|echo_|septa$|dinding$|kesan$)/;

/** Trimester 1 sac: a size in cm; records from before the sizes hold weeks in `gs`. */
function sacLine(data) {
    if (data.gs_cm) return `Kantung Kehamilan (GS): ${data.gs_cm} cm`;
    return data.gs ? `Kantung Kehamilan (GS): ${data.gs} minggu` : '';
}

/** Trimester 1 age: computed by the form from CRL or GS; older records hold typed weeks. */
function sizeAgeLine(data) {
    const days = parseInt(data.ga_days, 10);
    if (Number.isFinite(days)) {
        const source = { crl: ' (dari CRL)', gs: ' (dari GS)' }[data.ga_source] || '';
        return `Usia Kehamilan${source}: ${Math.floor(days / 7)} minggu ${days % 7} hari`;
    }
    return data.ga_weeks ? `Usia Kehamilan (by CRL): ${data.ga_weeks} minggu` : '';
}

/** Resume lines of each twin (`embryos` in trimester 1, `fetuses` later); [] when nothing was measured. */
function twinLines(data) {
    const isFirst = data.embryo_count === 'multiple';
    if (!isFirst && data.fetus_count !== 'multiple') return [];
    const twins = (isFirst ? data.embryos : data.fetuses) || {};
    const lines = [];
    for (const key of ['a', 'b']) {
        const twin = twins[key] || {};
        const items = [
            sacLine(twin),
            twin.crl && `Crown Rump Length (CRL): ${twin.crl} cm`,
            sizeAgeLine(twin),
            twin.bpd && `BPD (Diameter Parietal): ${twin.bpd} minggu`,
            twin.ac && `AC (Lingkar Perut): ${twin.ac} minggu`,
            twin.fl && `FL (Panjang Femur): ${twin.fl} minggu`,
            twin.heart_rate && `Detak Jantung Janin (DJJ): ${twin.heart_rate} x/menit`,
            twin.efw && `Taksiran Berat Janin (EFW): ${twin.efw} gram`,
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

/** Checklist and conclusion of one fetus; '' when nothing was filled in. */
function screeningChecklist(scr) {
    let resume = '';
    // Kepala dan Otak - support both old and new field names
    const headItems = [];
    if (scr.hemisphere) headItems.push('Simetris hemisfer, Falx cerebri jelas');
    else if (scr.simetris_hemisfer) headItems.push('Simetris hemisfer');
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
    if (scr.skin || scr.kulit_dorsal) spineItems.push('Garis kulit tampak baik');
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
    const suspicion = answer(scr.suspect_notes || scr.kecurigaan_text);
    const conclusions = [];
    if (scr.no_anomaly || scr.tidak_kelainan) conclusions.push('Tidak ditemukan kelainan');
    if (scr.suspect || scr.kecurigaan || suspicion) conclusions.push(`Kecurigaan${suspicion ? `: ${suspicion}` : ''}`);
    if (conclusions.length > 0) resume += `Kesimpulan: ${conclusions.join('\n')}\n\n`;
    return resume;
}


// Kesehatan Saya events (screening, KB, HPV) printed in the resume. Words come from constants/healthEvents.js only.
const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function healthEventDate(event) {
    const [y, m, d] = String(event.event_date || '').slice(0, 10).split('-').map(Number);
    if (!y || !m || !MONTH_NAMES[m - 1]) return '';
    return event.date_precision === 'month' ? `${MONTH_NAMES[m - 1]} ${y}` : `${d} ${MONTH_NAMES[m - 1]} ${y}`;
}

/** Events saved for this visit only. A failure never fails the resume: it logs the message and returns []. */
async function loadVisitHealthEvents(patientId, mrId) {
    if (!patientId || !mrId) return [];
    try {
        const [rows] = await db.query(
            `SELECT * FROM patient_health_events
              WHERE patient_id = ? AND mr_id = ? AND voided_at IS NULL
              ORDER BY event_date, id`,
            [patientId, String(mrId).toUpperCase()]
        );
        return (rows || []).map(hydrateHealthEvent);
    } catch (e) {
        logger.warn('Could not fetch health events:', e.message);
        return [];
    }
}

function healthEventLines(events) {
    const list = Array.isArray(events) ? events : [];
    const asc = (kinds) => list.filter((e) => e && kinds.includes(e.kind));
    const byDate = (a, b) => (a.event_date === b.event_date ? Number(a.id) - Number(b.id) : (a.event_date < b.event_date ? -1 : 1));
    const detailOf = (e) => (e.detail && typeof e.detail === 'object' ? e.detail : {});
    const lines = [];
    const push = (e, text) => lines.push(`- ${text}`); // detail.note is never printed: the resume reaches the patient
    for (const e of asc(['skrining_serviks']).sort(byDate)) {
        const d = detailOf(e);
        const method = HEALTH.METHOD_LABELS[d.method];
        const result = HEALTH.RESULT_LABELS[d.result];
        if (method && result) push(e, `${method} ${healthEventDate(e)}: ${result}`);
    }
    for (const e of asc(['kb_pasang', 'kb_kontrol', 'kb_lepas']).sort(byDate)) {
        const d = detailOf(e);
        if (e.kind === 'kb_pasang') {
            const device = HEALTH.DEVICE_LABELS[d.device] || 'IUD/implan';
            const life = Number(d.life_years) > 0 ? ` (masa pakai ${d.life_years} tahun)` : '';
            push(e, `Pasang ${device} ${healthEventDate(e)}${life}`);
        } else if (e.kind === 'kb_kontrol') {
            push(e, `Kontrol IUD/implan ${healthEventDate(e)}`);
        } else {
            push(e, `${d.replaced ? 'Lepas pasang' : 'Lepas'} IUD/implan ${healthEventDate(e)}`);
        }
    }
    for (const e of asc(['hpv_dosis']).sort(byDate)) {
        const d = detailOf(e);
        const dose = d.dose_no ? ` dosis ${d.dose_no}${d.planned_doses ? ` dari ${d.planned_doses}` : ''}` : '';
        push(e, `Vaksin HPV${dose}: ${healthEventDate(e)}`);
    }
    return lines;
}

function generateMedicalResume(identitas, records, billingItems = { obat: [], tindakan: [] }, healthEvents = []) {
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
        if (identitas.tanggal_lahir) resume += `Tanggal Lahir      : ${calendarLabel(identitas.tanggal_lahir)}\n`;
        const age = ageOn(identitas.tanggal_lahir) ?? identitas.umur;
        if (age) resume += `Usia               : ${age} tahun\n`;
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
                        if (entry.bulan) parts.push(`bulan ${entry.bulan}`);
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

            if (answer(anamnesa.cara_persalinan)) {
                resume += `Cara Persalinan Terakhir: ${gynLabel('cara_persalinan', anamnesa.cara_persalinan)}\n\n`;
            }

            // Riwayat Menstruasi (dan Kehamilan)
            const regular = answer(anamnesa.siklus_teratur);
            const menstrual = [
                answer(anamnesa.hpht) && `Hari Pertama Haid Terakhir (HPHT): ${anamnesa.hpht}`,
                answer(anamnesa.hpl) && `Hari Perkiraan Lahir (HPL): ${anamnesa.hpl}`,
                answer(anamnesa.usia_kehamilan) && `Usia Kehamilan Saat Ini: ${anamnesa.usia_kehamilan}`,
                answer(anamnesa.usia_menarche) && `Usia Menarche: ${anamnesa.usia_menarche} tahun`,
                answer(anamnesa.lama_siklus) && `Lama Siklus Menstruasi: ${anamnesa.lama_siklus} hari`,
                regular && `Keteraturan Siklus: ${regular.toLowerCase() === 'ya' ? 'Teratur' : 'Tidak Teratur'}`,
                answer(anamnesa.siklus_mens) && `Siklus Menstruasi: ${anamnesa.siklus_mens} hari`,
                answer(anamnesa.durasi_mens) && `Durasi Menstruasi: ${anamnesa.durasi_mens} hari`,
                answer(anamnesa.jumlah_perdarahan) && `Jumlah Perdarahan: ${gynLabel('jumlah_perdarahan', anamnesa.jumlah_perdarahan)}`,
                answer(anamnesa.dismenore) && `Dismenore: ${gynLabel('dismenore', anamnesa.dismenore)}`
            ].filter(Boolean);
            if (menstrual.length > 0) {
                const pregnant = answer(anamnesa.hpl) || answer(anamnesa.usia_kehamilan);
                resume += `Riwayat Menstruasi${pregnant ? ' dan Kehamilan' : ''}:\n`;
                menstrual.forEach(line => resume += `- ${line}\n`);
                resume += '\n';
            }

            // Riwayat Penyakit Kandungan dan Skrining (ginekologi)
            const gynDiseases = [
                ticked(anamnesa, [
                    ['riwayat_kista', 'Kista'], ['riwayat_mioma', 'Mioma/Fibroid'], ['riwayat_endometriosis', 'Endometriosis'],
                    ['riwayat_benjolan', 'Benjolan'], ['riwayat_perdarahan_hub', 'Perdarahan Hub'], ['riwayat_keputihan', 'Keputihan']
                ]),
                answer(anamnesa.penyakit_kandungan_lain)
            ].filter(Boolean).join(', ');
            if (gynDiseases) resume += `Riwayat Penyakit Kandungan: ${gynDiseases}\n\n`;
            if (answer(anamnesa.riwayat_pengobatan_gyn)) {
                resume += `Pengobatan/Operasi Ginekologi:\n${anamnesa.riwayat_pengobatan_gyn}\n\n`;
            }
            const cervical = ticked(anamnesa, [['skrining_iva', 'IVA'], ['skrining_papsmear', 'Pap Smear'], ['skrining_kolposkopi', 'Kolposkopi']]);
            if (cervical) resume += `Skrining Mulut Rahim: ${cervical}\n`;
            if (answer(anamnesa.hasil_skrining)) resume += `Hasil Skrining: ${anamnesa.hasil_skrining}\n`;
            if (cervical || answer(anamnesa.hasil_skrining)) resume += '\n';

            // Riwayat Kehamilan Saat Ini
            if (anamnesa.riwayat_kehamilan_saat_ini) {
                resume += `Riwayat Kehamilan Saat Ini:\n${anamnesa.riwayat_kehamilan_saat_ini}\n\n`;
            }
            
            // Riwayat Penyakit
            if (answer(anamnesa.detail_riwayat_penyakit)) {
                resume += `Riwayat Penyakit Terdahulu:\n${anamnesa.detail_riwayat_penyakit}\n\n`;
            }
            
            if (answer(anamnesa.riwayat_keluarga)) {
                resume += `Riwayat Penyakit Keluarga:\n${anamnesa.riwayat_keluarga}\n\n`;
            }
            
            // Alergi
            const alergiList = [['Obat', anamnesa.alergi_obat], ['Makanan', anamnesa.alergi_makanan], ['Lingkungan', anamnesa.alergi_lingkungan]]
                .filter(([, value]) => answer(value) && answer(value).toLowerCase() !== 'tidak ada')
                .map(([label, value]) => `${label}: ${value}`);

            if (alergiList.length > 0) {
                resume += `Riwayat Alergi: ${alergiList.join(', ')}\n\n`;
            } else {
                resume += 'Riwayat Alergi: Tidak ada alergi yang dilaporkan.\n\n';
            }

            // Riwayat KB (obstetri: teks bebas; ginekologi: pilihan)
            const kbFailed = { ya: 'Pernah', tidak: 'Tidak Pernah' }[answer(anamnesa.kegagalan_kb).toLowerCase()];
            const kb = [
                answer(anamnesa.metode_kb_terakhir) && `Metode KB Terakhir: ${anamnesa.metode_kb_terakhir}`,
                answer(anamnesa.metode_kb) && `Metode KB: ${gynLabel('metode_kb', anamnesa.metode_kb)}`,
                kbFailed && `Kegagalan KB: ${kbFailed}${kbFailed === 'Pernah' && answer(anamnesa.jenis_kb_gagal) ? ` (${anamnesa.jenis_kb_gagal})` : ''}`
            ].filter(Boolean);
            if (kb.length > 0) resume += `${kb.join('\n')}\n\n`;

            const healthLines = healthEventLines(healthEvents);
            if (healthLines.length > 0) resume += `Skrining, KB & Vaksin HPV:\n${healthLines.join('\n')}\n\n`;

            if (answer(anamnesa.catatan)) resume += `Catatan Tambahan:\n${anamnesa.catatan}\n\n`;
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
                if (pe.imt) resume += `- Indeks Massa Tubuh: ${pe.imt} kg/m²${pe.kategori_imt ? ` (${pe.kategori_imt})` : ''}\n`;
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

    // IV. PEMERIKSAAN GINEKOLOGI
    const gynExam = answer(records.pemeriksaan_ginekologi?.content);
    const popq = popqResumeText(records.pemeriksaan_ginekologi?.popq);
    if (gynExam || popq) {
        resume += 'IV. PEMERIKSAAN GINEKOLOGI\n';
        resume += '──────────────────────────────\n';
        if (gynExam) resume += `${gynExam}\n\n`;
        if (popq) resume += `${popq}\n\n`;
    }

    // V. PEMERIKSAAN ULTRASONOGRAFI (USG)
    if (records.usg && typeof records.usg === 'object') {
        const usg = records.usg;
        const isGynUsg = !usg.trimester && !usg.current_trimester && Object.keys(usg).some(key => GYN_USG_FIELD.test(key));
        const gynText = isGynUsg ? gynUsgText(usg) : '';
        const hasData = isGynUsg && !usg.hasil_usg && !usg.berat_janin
            ? Boolean(gynText)
            : Object.values(usg).some(val => val && val !== '' && val !== 'first');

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
            else if (isGynUsg) {
                resume += `${gynText}\n`;
            } else {
                // Obstetri USG format (original)

            // Check current trimester
            const currentTrimester = usg.current_trimester || usg.trimester;
            
            // The resume reads only the tab that was saved.
            let trimesterData = usg;
            if (currentTrimester === 'first' && usg.trimester_1) trimesterData = usg.trimester_1;
            if (currentTrimester === 'second' && usg.trimester_2) trimesterData = usg.trimester_2;
            if (currentTrimester === 'third' && usg.trimester_3) trimesterData = usg.trimester_3;
            if (currentTrimester === 'screening' && usg.screening) trimesterData = screeningTab(usg);

            // Congenital screening: printed after the measurements, as on the form
            let checklistText = '';
            if (currentTrimester === 'screening' || usg.trimester === 'screening') {
                const scr = usg.screening || usg; // nested or old flat structure
                const perFetus = scr.fetus_count === 'multiple' && scr.fetuses
                    ? ['a', 'b'].map(key => screeningChecklist(scr.fetuses[key] || {}))
                    : [];
                checklistText = 'Hasil Skrining Kelainan Kongenital:\n\n' + (perFetus.some(Boolean)
                    ? perFetus.map((text, index) => `Skrining Janin ${index === 0 ? 'A' : 'B'}:\n${text || 'Belum dinilai\n\n'}`).join('')
                    : screeningChecklist(scr));
            }

            const twins = twinLines(trimesterData);
            const isMultiple = [trimesterData.embryo_count, trimesterData.fetus_count].includes('multiple');
            if (twins.length > 0) {
                // The form hides these single-fetus fields for twins; they can hold old values.
                trimesterData = { ...trimesterData };
                for (const field of ['gs', 'gs_cm', 'crl', 'crl_cm', 'ga_weeks', 'ga_days', 'ga_source', 'bpd', 'ac', 'fl', 'hc', 'heart_rate', 'fetus_lie', 'presentation', 'gender']) {
                    delete trimesterData[field];
                }
            }

            if (trimesterData.date) resume += `Tanggal Pemeriksaan: ${trimesterData.date}\n`;

            // Trimester 1 specific fields: Jumlah Embrio, Implantasi
            if (trimesterData.embryo_count) {
                resume += `Jumlah Embrio: ${FETAL_COUNT[trimesterData.embryo_count] || trimesterData.embryo_count}\n`;
            }

            // Trimester 2/3 field: Jumlah Janin (fetus_count)
            if (trimesterData.fetus_count) {
                resume += `Jumlah Janin: ${FETAL_COUNT[trimesterData.fetus_count] || trimesterData.fetus_count}\n`;
            }

            if (trimesterData.implantation) {
                resume += `Implantasi: ${IMPLANTATION[trimesterData.implantation] || trimesterData.implantation}\n`;
            }

            if (twins.length > 0) resume += twins.join('\n') + '\n';

            // Gestational Sac (GS) for Trimester 1
            if (sacLine(trimesterData)) resume += `${sacLine(trimesterData)}\n`;

            // Biometri Janin
            const biometri = [];
            // Check both crl and crl_cm (different field names in different components)
            const crlValue = trimesterData.crl || trimesterData.crl_cm;
            if (crlValue) biometri.push(`Crown Rump Length (CRL): ${crlValue} cm`);
            // The form records these as the gestational age in weeks, not centimetres.
            if (trimesterData.bpd) biometri.push(`BPD (Diameter Parietal): ${trimesterData.bpd} minggu`);
            if (trimesterData.ac) biometri.push(`AC (Lingkar Perut): ${trimesterData.ac} minggu`);
            if (trimesterData.fl) biometri.push(`FL (Panjang Femur): ${trimesterData.fl} minggu`);
            if (trimesterData.hc) biometri.push(`HC (Lingkar Kepala): ${trimesterData.hc} minggu`);
            
            if (biometri.length > 0) {
                resume += 'Biometri Janin:\n';
                biometri.forEach(item => resume += `- ${item}\n`);
                resume += '\n';
            }
            
            // Parameter Lainnya
            if (trimesterData.heart_rate) resume += `Detak Jantung Janin (DJJ): ${trimesterData.heart_rate} x/menit\n`;
            if (trimesterData.efw) resume += `Taksiran Berat Janin (EFW): ${trimesterData.efw} gram\n`;
            if (trimesterData.edd) resume += `Hari Perkiraan Lahir (HPL): ${trimesterData.edd}\n`;
            if (trimesterData.lmp) resume += `HPHT/LMP: ${trimesterData.lmp}\n`;
            if (sizeAgeLine(trimesterData)) resume += `${sizeAgeLine(trimesterData)}\n`;

            // Nuchal Translucency for Trimester 1
            if (trimesterData.nt) resume += `Nuchal Translucency (NT): ${trimesterData.nt} mm\n`;

            // Fetus position for Trimester 2/3
            if (trimesterData.fetus_lie) {
                resume += `Letak Janin: ${FETAL_LIE[trimesterData.fetus_lie] || trimesterData.fetus_lie}\n`;
            }
            if (trimesterData.presentation) {
                resume += `Presentasi: ${FETAL_PRESENTATION[trimesterData.presentation] || trimesterData.presentation}\n`;
            }

            // Gender
            if (trimesterData.gender) {
                resume += `Jenis Kelamin: ${FETAL_GENDER[trimesterData.gender] || trimesterData.gender}\n`;
            }

            // Chorionicity and amnionicity of twins
            const twinType = [trimesterData.chorionicity, trimesterData.amnionicity].filter(Boolean)
                .map(value => value.charAt(0).toUpperCase() + value.slice(1)).join(' ');
            if (isMultiple && twinType) resume += `Jenis Kembar: ${twinType}\n`;

            // Placenta
            if (trimesterData.placenta) {
                resume += `Lokasi Plasenta: ${PLACENTA[trimesterData.placenta] || trimesterData.placenta}\n`;
            }
            if (trimesterData.placenta_previa) resume += `Plasenta Previa: ${trimesterData.placenta_previa}\n`;
            const fluidMap = { 'adequate': 'Cukup', 'low': 'Kurang' };
            if (fluidMap[trimesterData.amniotic_fluid]) resume += `Air Ketuban: ${fluidMap[trimesterData.amniotic_fluid]}\n`;
            if (trimesterData.afi) resume += `Amniotic Fluid Index (AFI): ${trimesterData.afi} cm\n`;

            // Trimester 3 specific: Membrane Sweep
            if (trimesterData.membrane_sweep && trimesterData.membrane_sweep !== 'no') {
                resume += `Stripping of membrane: ${MEMBRANE_SWEEP[trimesterData.membrane_sweep] || trimesterData.membrane_sweep}\n`;
            }

            // Trimester 3 specific: Contraception plan
            if (trimesterData.contraception && Array.isArray(trimesterData.contraception) && trimesterData.contraception.length > 0) {
                resume += `Rencana Kontrasepsi: ${trimesterData.contraception.map(c => CONTRACEPTION[c] || c).join(', ')}\n`;
            }

            // Catatan per-trimester or general notes
            if (trimesterData.notes) {
                resume += `\nCatatan:\n${trimesterData.notes}\n`;
            } else if (usg.notes) {
                resume += `\nCatatan Tambahan:\n${usg.notes}\n`;
            }
            resume += '\n';
            if (checklistText) resume += `${checklistText}\n`;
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

        const nextVisit = planning.kontrol_interval === 'tidak_perlu' ? 'Tidak perlu' : calendarLabel(planning.kontrol_date);
        if (nextVisit) resume += `Kontrol Berikutnya: ${nextVisit}\n\n`;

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
module.exports.loadVisitHealthEvents = loadVisitHealthEvents;
