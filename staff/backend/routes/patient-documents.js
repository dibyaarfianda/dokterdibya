const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
/**
 * Patient Documents Routes
 * Handles document sharing with patients (Resume Medis, USG Photos, Lab Results)
 *
 * Features:
 * - Upload documents for patients
 * - Publish documents to patient portal
 * - Generate Resume Medis PDF
 * - Track document access (view/download)
 * - Share via WhatsApp/Email/Link
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const db = require('../db');
const { resumeTitleOf } = require('../services/sunday-clinic/visitTime');
const logger = require('../utils/logger');
const {
    verifyPatientToken,
    verifyStaffToken,
    requireSuperadminOrAccountPermission
} = require('../middleware/auth');
const r2Storage = require('../services/r2Storage');
const whatsappService = require('../services/whatsappService');
const { createPatientNotification } = require('./patient-notifications');

function extractR2Key(candidate) {
    if (!candidate || typeof candidate !== 'string') return null;
    const value = candidate.trim();
    const proxyPrefix = '/api/patient-documents/file/';
    if (value.startsWith(proxyPrefix)) {
        try {
            return decodeURIComponent(value.slice(proxyPrefix.length));
        } catch (_error) {
            return null;
        }
    }
    if (!value.startsWith('http://') && !value.startsWith('https://') && !value.startsWith('/')) {
        return value;
    }
    return null;
}

async function resolveSecureDocumentUrl(filePath, fileUrl, expiresInSeconds = 3600) {
    const r2Key = extractR2Key(filePath) || extractR2Key(fileUrl);
    if (r2Key && r2Storage.isR2Configured()) {
        const boundedExpiry = Math.max(1, Math.min(3600, Math.floor(Number(expiresInSeconds) || 3600)));
        return r2Storage.getSignedDownloadUrl(r2Key, boundedExpiry);
    }
    if (typeof fileUrl === 'string' && /^https:\/\//i.test(fileUrl)) {
        return fileUrl;
    }
    if (typeof fileUrl === 'string' && fileUrl.startsWith('/uploads/')) {
        return fileUrl;
    }
    return null;
}

// =====================================================
// MULTER CONFIGURATION
// =====================================================

const memoryStorage = multer.memoryStorage();

const diskStorage = multer.diskStorage({
    destination: async (req, file, cb) => {
        const uploadDir = path.join(__dirname, '../../uploads/patient-documents');
        try {
            await fs.mkdir(uploadDir, { recursive: true });
            cb(null, uploadDir);
        } catch (error) {
            cb(error);
        }
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        const name = path.basename(file.originalname, ext)
            .replace(/[^a-zA-Z0-9]/g, '-')
            .substring(0, 50);
        cb(null, `${name}-${uniqueSuffix}${ext}`);
    }
});

const storage = r2Storage.isR2Configured() ? memoryStorage : diskStorage;

const upload = multer({
    storage: storage,
    limits: { fileSize: 20 * 1024 * 1024 }, // 20MB max
    fileFilter: (req, file, cb) => {
        const allowedTypes = /jpeg|jpg|png|gif|pdf|mp4|webm/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const allowedMimes = [
            'image/jpeg', 'image/png', 'image/gif',
            'application/pdf',
            'video/mp4', 'video/webm'
        ];
        const mimetype = allowedMimes.includes(file.mimetype);

        if (mimetype && extname) {
            return cb(null, true);
        } else {
            cb(new Error('Only images (JPEG, PNG, GIF), PDF, and video (MP4, WebM) files are allowed'));
        }
    }
});

// =====================================================
// HELPER FUNCTIONS
// =====================================================

/**
 * Generate a secure share token
 */
function generateShareToken() {
    return crypto.randomBytes(32).toString('hex');
}

/**
 * Get GMT+7 timestamp
 */
function getGMT7Timestamp() {
    const now = new Date();
    const utcTime = now.getTime() + (now.getTimezoneOffset() * 60 * 1000);
    const gmt7Time = new Date(utcTime + (7 * 60 * 60 * 1000));
    return gmt7Time.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Detect device type from user agent
 */
function detectDeviceType(userAgent) {
    if (!userAgent) return 'unknown';
    const ua = userAgent.toLowerCase();
    if (/mobile|android|iphone|ipad|phone/i.test(ua)) {
        if (/ipad|tablet/i.test(ua)) return 'tablet';
        return 'mobile';
    }
    return 'desktop';
}

// =====================================================
// STAFF ROUTES (Protected with verifyStaffToken)
// =====================================================

/**
 * GET /api/patient-documents/check-sent/:mrId
 * Check if documents have been sent for a specific MR/visit
 */
router.get('/check-sent/:mrId', verifyStaffToken, async (req, res) => {
    try {
        const { mrId } = req.params;

        if (!mrId) {
            return res.status(400).json({ success: false, message: 'MR ID is required' });
        }

        // Check for published documents by type
        const [docs] = await db.query(`
            SELECT document_type, COUNT(*) as count, MAX(created_at) as last_sent
            FROM patient_documents
            WHERE mr_id = ? AND status = 'published'
            GROUP BY document_type
        `, [mrId]);

        const sentStatus = {
            resume: false,
            usg: false,
            lab: false,
            timestamp: null
        };

        let latestTimestamp = null;

        docs.forEach(doc => {
            if (doc.document_type === 'resume_medis') {
                sentStatus.resume = true;
            } else if (doc.document_type === 'usg_photo') {
                sentStatus.usg = true;
            } else if (doc.document_type === 'lab_result' || doc.document_type === 'lab_interpretation') {
                sentStatus.lab = true;
            }

            if (!latestTimestamp || new Date(doc.last_sent) > new Date(latestTimestamp)) {
                latestTimestamp = doc.last_sent;
            }
        });

        sentStatus.timestamp = latestTimestamp;

        res.json({
            success: true,
            hasSentDocuments: sentStatus.resume || sentStatus.usg || sentStatus.lab,
            sentStatus
        });

    } catch (error) {
        logger.error('Error checking sent documents:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to check sent documents'
        });
    }
});

/**
 * POST /api/patient-documents/upload
 * Upload a document for a patient
 */
router.post('/upload', verifyStaffToken, upload.single('file'), async (req, res) => {
    try {
        const { patientId, mrId, documentType, title, description } = req.body;
        const file = req.file;

        if (!file) {
            return res.status(400).json({ success: false, message: 'No file uploaded' });
        }

        if (!patientId) {
            return res.status(400).json({ success: false, message: 'Patient ID is required' });
        }

        if (!documentType) {
            return res.status(400).json({ success: false, message: 'Document type is required' });
        }

        let filePath, fileUrl;

        // Upload to R2 or local storage
        if (r2Storage.isR2Configured()) {
            const result = await r2Storage.uploadFile(
                file.buffer,
                file.originalname,
                file.mimetype,
                `patient-documents/${patientId}`
            );
            filePath = result.key;
            fileUrl = `/api/patient-documents/file/${result.key}`;
        } else {
            filePath = file.filename;
            fileUrl = `/uploads/patient-documents/${file.filename}`;
        }

        // Insert into database
        const [insertResult] = await db.query(`
            INSERT INTO patient_documents (
                patient_id, mr_id, document_type, title, description,
                file_path, file_url, file_name, file_type, file_size,
                status, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NOW())
        `, [
            patientId,
            mrId || null,
            documentType,
            title || file.originalname,
            description || null,
            filePath,
            fileUrl,
            file.originalname,
            file.mimetype,
            file.size,
            req.user?.id || null
        ]);

        logger.info('Patient document uploaded', {
            documentId: insertResult.insertId,
            patientId,
            documentType,
            fileName: file.originalname
        });

        res.json({
            success: true,
            document: {
                id: insertResult.insertId,
                patientId,
                mrId,
                documentType,
                title: title || file.originalname,
                fileUrl,
                fileName: file.originalname,
                fileType: file.mimetype,
                fileSize: file.size,
                status: 'draft'
            }
        });

    } catch (error) {
        logger.error('Patient document upload error', error);
        res.status(500).json({ success: false, message: 'Upload failed: ' + error.message });
    }
});

/**
 * POST /api/patient-documents/publish
 * Publish documents to patient portal
 */
router.post('/publish', verifyStaffToken, async (req, res) => {
    try {
        const { documentIds, notifyChannels } = req.body;

        if (!documentIds || !Array.isArray(documentIds) || documentIds.length === 0) {
            return res.status(400).json({ success: false, message: 'Document IDs are required' });
        }

        const [linkedLabReports] = await db.query('SELECT id FROM patient_documents WHERE id IN (?) AND lab_report_id IS NOT NULL', [documentIds]);
        if (linkedLabReports.length) return res.status(409).json({ success: false, code: 'LAB_REPORT_MANAGED', message: 'Terbitkan hasil melalui menu Laboratorium.' });

        const publishedAt = getGMT7Timestamp();
        const publishedBy = req.user?.id || null;

        // Update documents to published status
        const [updateResult] = await db.query(`
            UPDATE patient_documents
            SET status = 'published',
                published_at = ?,
                published_by = ?,
                notification_channels = ?
            WHERE id IN (?) AND status = 'draft'
        `, [publishedAt, publishedBy, JSON.stringify(notifyChannels || {}), documentIds]);

        // Get published documents for response
        const [documents] = await db.query(`
            SELECT pd.*, p.full_name as patient_name, p.phone as patient_phone
            FROM patient_documents pd
            LEFT JOIN patients p ON pd.patient_id = p.id
            WHERE pd.id IN (?)
        `, [documentIds]);

        logger.info('Documents published to patient portal', {
            documentIds,
            count: updateResult.affectedRows,
            publishedBy
        });

        // Create patient notifications for each unique patient
        const patientDocs = {};
        for (const doc of documents) {
            if (!patientDocs[doc.patient_id]) {
                patientDocs[doc.patient_id] = [];
            }
            patientDocs[doc.patient_id].push(doc);
        }

        for (const [patientId, docs] of Object.entries(patientDocs)) {
            for (const doc of docs) {
                let notifTitle = 'Dokumen Baru';
                let notifMessage = `Dokter telah mengirimkan dokumen: ${doc.title}`;
                let notifIcon = 'fa fa-file-text';
                let notifIconColor = 'text-info';

                let notifType = 'new_document';
                let notifLink = '/dokumen-medis.html';

                if (doc.document_type === 'resume_medis') {
                    notifTitle = 'Resume Medis Baru';
                    notifMessage = `Resume medis Anda telah tersedia.`;
                    notifIcon = 'fa fa-file-medical-alt';
                    notifIconColor = 'text-success';
                    notifType = 'new_document';
                    notifLink = '/dokumen-medis.html';
                } else if (doc.document_type === 'usg_photo' || doc.document_type === 'patient_usg') {
                    notifTitle = 'Foto USG Baru';
                    notifMessage = `Foto USG Anda telah tersedia.`;
                    notifIcon = 'fa fa-image';
                    notifIconColor = 'text-primary';
                    notifType = 'new_usg';
                    notifLink = '/album-usg.html';
                } else if (doc.document_type === 'lab_result' || doc.document_type === 'patient_lab') {
                    notifTitle = 'Hasil Lab Baru';
                    notifMessage = `Hasil laboratorium Anda telah tersedia.`;
                    notifIcon = 'fa fa-flask';
                    notifIconColor = 'text-warning';
                    notifType = 'new_lab';
                    notifLink = '/hasil-lab.html';
                }

                await createPatientNotification({
                    patient_id: patientId,
                    type: notifType,
                    title: notifTitle,
                    message: notifMessage,
                    link: notifLink,
                    icon: notifIcon,
                    icon_color: notifIconColor
                });
            }
        }

        res.json({
            success: true,
            publishedCount: updateResult.affectedRows,
            documents
        });

    } catch (error) {
        logger.error('Document publish error', error);
        res.status(500).json({ success: false, message: 'Publish failed: ' + error.message });
    }
});

/**
 * POST /api/patient-documents/publish-from-mr
 * Publish documents directly from a medical record (Resume Medis, Lab Results, etc.)
 */
router.post('/publish-from-mr', verifyStaffToken, async (req, res) => {
    try {
        const { patientId, mrId, documents, notifyChannels } = req.body;

        if (!patientId) {
            return res.status(400).json({ success: false, message: 'Patient ID is required' });
        }

        if (!documents || !Array.isArray(documents) || documents.length === 0) {
            return res.status(400).json({ success: false, message: 'Documents array is required' });
        }

        const publishedAt = getGMT7Timestamp();
        const publishedBy = req.user?.id || null;
        const createdDocuments = [];
        // The page proposes the date of today; the title of a resume shows the visit.
        if (mrId && documents.some(doc => doc.type === 'resume_medis')) {
            const [[patient]] = await db.query('SELECT full_name FROM patients WHERE id = ?', [patientId]);
            const title = await resumeTitleOf(db, mrId, patient?.full_name);
            documents.filter(doc => doc.type === 'resume_medis').forEach(doc => { doc.title = title; });
        }

        for (const doc of documents) {
            // For resume_medis, we store the text content as source_data
            // For files (usg_photo, lab_result), we expect file_path/file_url

            // Check for existing document - same patient, mr_id, and document_type
            // For file-based docs (usg_photo, lab_result), also check file_url to allow multiple files
            // For text-based docs (resume_medis), UPDATE (overwrite) instead of creating duplicate
            if (mrId) {
                let existing = [];
                const fileBasedTypes = ['usg_photo', 'lab_result', 'patient_usg', 'patient_lab'];

                if (fileBasedTypes.includes(doc.type) && doc.fileUrl) {
                    // For file-based docs, check by file_url to allow multiple unique files
                    [existing] = await db.query(`
                        SELECT id FROM patient_documents
                        WHERE patient_id = ? AND mr_id = ? AND document_type = ? AND file_url = ? AND status = 'published' AND lab_report_id IS NULL
                    `, [patientId, mrId, doc.type, doc.fileUrl]);
                } else {
                    // For text-based docs (resume_medis), check only by type (overwrite)
                    [existing] = await db.query(`
                        SELECT id FROM patient_documents
                        WHERE patient_id = ? AND mr_id = ? AND document_type = ? AND status = 'published' AND lab_report_id IS NULL
                    `, [patientId, mrId, doc.type]);
                }

                if (existing.length > 0) {
                    // Update existing document (overwrite)
                    await db.query(`
                        UPDATE patient_documents SET
                            title = ?,
                            description = ?,
                            file_path = ?,
                            file_url = ?,
                            file_name = ?,
                            file_type = ?,
                            file_size = ?,
                            source_data = ?,
                            published_at = ?,
                            published_by = ?,
                            notification_channels = ?,
                            updated_at = NOW()
                        WHERE id = ?
                    `, [
                        doc.title,
                        doc.description || null,
                        doc.filePath || null,
                        doc.fileUrl || null,
                        doc.fileName || doc.title,
                        doc.fileType || 'text/plain',
                        doc.fileSize || 0,
                        doc.sourceData ? JSON.stringify(doc.sourceData) : null,
                        publishedAt,
                        publishedBy,
                        JSON.stringify(notifyChannels || {}),
                        existing[0].id
                    ]);

                    logger.info('Existing document updated (overwritten)', {
                        patientId,
                        mrId,
                        documentType: doc.type,
                        documentId: existing[0].id
                    });

                    createdDocuments.push({
                        id: existing[0].id,
                        type: doc.type,
                        title: doc.title,
                        status: 'updated',
                        message: 'Dokumen diperbarui'
                    });
                    continue;
                }
            }

            const [insertResult] = await db.query(`
                INSERT INTO patient_documents (
                    patient_id, mr_id, document_type, title, description,
                    file_path, file_url, file_name, file_type, file_size,
                    source_data, status, published_at, published_by,
                    notification_channels, created_by, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, NOW())
            `, [
                patientId,
                mrId || null,
                doc.type,
                doc.title,
                doc.description || null,
                doc.filePath || null,
                doc.fileUrl || null,
                doc.fileName || doc.title,
                doc.fileType || 'text/plain',
                doc.fileSize || 0,
                doc.sourceData ? JSON.stringify(doc.sourceData) : null,
                publishedAt,
                publishedBy,
                JSON.stringify(notifyChannels || {}),
                publishedBy
            ]);

            createdDocuments.push({
                id: insertResult.insertId,
                type: doc.type,
                title: doc.title,
                status: 'published'
            });
        }

        logger.info('Documents published from MR', {
            patientId,
            mrId,
            documentCount: createdDocuments.length,
            publishedBy
        });

        // Create patient notifications for published/updated documents
        const documentsToNotify = createdDocuments.filter(d => d.status === 'published' || d.status === 'updated');
        if (documentsToNotify.length > 0) {
            // Get patient name for notification
            const [patientInfo] = await db.query(
                'SELECT full_name FROM patients WHERE id = ?',
                [patientId]
            );
            const patientName = patientInfo[0]?.full_name || 'Pasien';

            for (const doc of documentsToNotify) {
                const isUpdated = doc.status === 'updated';
                const actionText = isUpdated ? 'Diperbarui' : 'Baru';

                let notifTitle = `Dokumen ${actionText}`;
                let notifMessage = `Dokter telah mengirimkan dokumen: ${doc.title}`;
                let notifIcon = 'fa fa-file-text';
                let notifIconColor = 'text-info';

                // Customize notification based on document type
                let notifType = 'new_document';
                let notifLink = '/dokumen-medis.html';

                if (doc.type === 'resume_medis') {
                    notifTitle = `Resume Medis ${actionText}`;
                    notifMessage = isUpdated
                        ? `Resume medis Anda telah diperbarui. Klik untuk melihat.`
                        : `Resume medis Anda telah tersedia. Klik untuk melihat.`;
                    notifIcon = 'fa fa-file-medical-alt';
                    notifIconColor = 'text-success';
                    notifType = 'new_document';
                    notifLink = '/dokumen-medis.html';
                } else if (doc.type === 'usg_photo' || doc.type === 'patient_usg') {
                    notifTitle = `Foto USG ${actionText}`;
                    notifMessage = isUpdated
                        ? `Foto USG Anda telah diperbarui. Klik untuk melihat.`
                        : `Foto USG Anda telah tersedia. Klik untuk melihat.`;
                    notifIcon = 'fa fa-image';
                    notifIconColor = 'text-primary';
                    notifType = 'new_usg';
                    notifLink = '/album-usg.html';
                } else if (doc.type === 'lab_result' || doc.type === 'patient_lab') {
                    notifTitle = `Hasil Lab ${actionText}`;
                    notifMessage = isUpdated
                        ? `Hasil laboratorium Anda telah diperbarui. Klik untuk melihat.`
                        : `Hasil laboratorium Anda telah tersedia. Klik untuk melihat.`;
                    notifIcon = 'fa fa-flask';
                    notifIconColor = 'text-warning';
                    notifType = 'new_lab';
                    notifLink = '/hasil-lab.html';
                }

                await createPatientNotification({
                    patient_id: patientId,
                    type: notifType,
                    title: notifTitle,
                    message: notifMessage,
                    link: notifLink,
                    icon: notifIcon,
                    icon_color: notifIconColor
                });
            }

            logger.info('Patient notifications created for documents', {
                patientId,
                documentCount: documentsToNotify.length
            });
        }

        res.json({
            success: true,
            documents: createdDocuments
        });

    } catch (error) {
        logger.error('Publish from MR error', error);
        res.status(500).json({ success: false, message: 'Publish failed: ' + error.message });
    }
});

/**
 * GET /api/patient-documents/by-patient/:patientId
 * Get all documents for a patient (staff view)
 */
router.get('/by-patient/:patientId', verifyStaffToken, async (req, res) => {
    try {
        const { patientId } = req.params;
        const { status, type } = req.query;

        let query = `
            SELECT pd.*,
                   u.name as published_by_name
            FROM patient_documents pd
            LEFT JOIN users u ON pd.published_by = u.new_id
            WHERE pd.patient_id = ?
        `;
        const params = [patientId];

        if (status) {
            query += ' AND pd.status = ?';
            params.push(status);
        }

        if (type) {
            query += ' AND pd.document_type = ?';
            params.push(type);
        }

        query += ' ORDER BY pd.created_at DESC';

        const [documents] = await db.query(query, params);
        const secureDocuments = await Promise.all(documents.map(async doc => {
            let fileUrl = null;
            try {
                fileUrl = await resolveSecureDocumentUrl(doc.file_path, doc.file_url);
            } catch (error) {
                logger.warn('Error generating signed URL for staff document list', {
                    id: doc.id,
                    error: error.message
                });
            }
            return {
                ...doc,
                file_path: undefined,
                file_url: fileUrl
            };
        }));

        res.json({
            success: true,
            documents: secureDocuments
        });

    } catch (error) {
        logger.error('Get patient documents error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * DELETE /api/patient-documents/:id
 * Delete a document (superadmin/dokter only)
 */
router.delete('/:id', verifyStaffToken, requireSuperadminOrAccountPermission('r2_files.delete'), async (req, res) => {
    try {
        const { id } = req.params;

        // Get document info first
        const [docs] = await db.query('SELECT * FROM patient_documents WHERE id = ?', [id]);

        if (docs.length === 0) {
            return res.status(404).json({ success: false, message: 'Document not found' });
        }

        const doc = docs[0];

        if (doc.lab_report_id) {
            return res.status(409).json({ success: false, code: 'LAB_REPORT_MANAGED', message: 'Kelola laporan ini melalui menu Laboratorium.' });
        }

        // Delete file from storage
        if (doc.file_path) {
            try {
                if (r2Storage.isR2Configured() && doc.file_path.includes('/')) {
                    await r2Storage.deleteFile(doc.file_path);
                } else {
                    const filePath = path.join(__dirname, '../../uploads/patient-documents', doc.file_path);
                    await fs.unlink(filePath);
                }
            } catch (fileError) {
                logger.warn('Could not delete file', { path: doc.file_path, error: fileError.message });
            }
        }

        // Soft delete in database
        await db.query(`
            UPDATE patient_documents
            SET status = 'deleted', updated_by = ?, updated_at = NOW()
            WHERE id = ?
        `, [req.user?.id || null, id]);

        logger.info('Document deleted', { documentId: id, deletedBy: req.user?.id });

        res.json({ success: true, message: 'Document deleted' });

    } catch (error) {
        logger.error('Delete document error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// =====================================================
// PATIENT ROUTES (For patient portal)
// =====================================================

/**
 * GET /api/patient-documents/unread-usg-count
 * Get count of unviewed USG photos for the authenticated patient
 */
router.get('/unread-usg-count', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const [rows] = await db.query(
            `SELECT COUNT(*) as count FROM patient_documents
             WHERE patient_id = ? AND document_type IN ('usg_photo','usg_2d','usg_4d','patient_usg')
             AND status = 'published' AND first_viewed_at IS NULL`,
            [patientId]
        );

        res.json({ success: true, count: rows[0].count });
    } catch (error) {
        logger.error('Unread USG count error', error);
        res.status(500).json({ success: false, message: 'Failed to get unread count' });
    }
});

/**
 * GET /api/patient-documents/unread-counts
 * Get unread counts broken down by category: usg, lab, resume_medis
 */
router.get('/unread-counts', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const [rows] = await db.query(
            `SELECT
                SUM(CASE WHEN document_type IN ('usg_photo','usg_2d','usg_4d','patient_usg') THEN 1 ELSE 0 END) as usg,
                SUM(CASE WHEN document_type = 'lab_result' THEN 1 ELSE 0 END) as lab,
                SUM(CASE WHEN document_type = 'resume_medis' THEN 1 ELSE 0 END) as resume_medis
             FROM patient_documents
             WHERE patient_id = ? AND status = 'published' AND first_viewed_at IS NULL`,
            [patientId]
        );

        const raw = rows[0] || { usg: 0, lab: 0, resume_medis: 0 };
        const usg = Number(raw.usg) || 0;
        const lab = Number(raw.lab) || 0;
        const resume_medis = Number(raw.resume_medis) || 0;
        const total = usg + lab + resume_medis;

        logger.info(`[DOC-BADGE] unread-counts patient=${patientId} usg=${usg} lab=${lab} resume=${resume_medis} total=${total}`);

        res.json({
            success: true,
            counts: { usg, lab, resume_medis, total }
        });
    } catch (error) {
        logger.error('Unread counts error', error);
        res.status(500).json({ success: false, message: 'Failed to get unread counts' });
    }
});

/**
 * POST /api/patient-documents/mark-all-viewed
 * Mark all documents of a specific category as viewed
 */
router.post('/mark-all-viewed', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { category } = req.body;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const typeMap = {
            'usg': ['usg_photo', 'usg_2d', 'usg_4d', 'patient_usg'],
            'lab': ['lab_result'],
            'resume_medis': ['resume_medis']
        };

        const types = typeMap[category];
        if (!types) {
            return res.status(400).json({ success: false, message: 'Invalid category' });
        }

        await db.query(
            `UPDATE patient_documents
             SET first_viewed_at = COALESCE(first_viewed_at, NOW()),
                 view_count = view_count + 1
             WHERE patient_id = ? AND document_type IN (${types.map(() => '?').join(',')})
             AND status = 'published' AND first_viewed_at IS NULL`,
            [patientId, ...types]
        );

        logger.info(`[DOC-BADGE] mark-all-viewed patient=${patientId} category=${category}`);

        res.json({ success: true });
    } catch (error) {
        logger.error('Mark all viewed error', error);
        res.status(500).json({ success: false, message: 'Failed to mark documents as viewed' });
    }
});

/**
 * GET /api/patient-documents/my-documents
 * Get documents for authenticated patient
 * Query params: type (optional) - filter by document_type
 */
router.get('/my-documents', verifyPatientToken, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { type } = req.query;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        let query = `
            SELECT
                pd.id, pd.document_type, pd.title, pd.description,
                pd.file_path, pd.file_url, pd.file_name, pd.file_type, pd.file_size,
                pd.published_at, pd.first_viewed_at, pd.view_count, pd.download_count,
                pd.created_at, pd.mr_id,
                COALESCE(scr.visit_location, 'klinik_private') as visit_location
            FROM patient_documents pd
            LEFT JOIN sunday_clinic_records scr ON pd.mr_id = scr.mr_id
            WHERE pd.patient_id = ? AND pd.status = 'published'
        `;
        const params = [patientId];

        // Filter by type if provided (supports comma-separated types e.g. 'usg_photo,usg_2d,usg_4d')
        if (type) {
            const types = type.split(',').map(t => t.trim()).filter(Boolean);
            if (types.length === 1) {
                query += ' AND pd.document_type = ?';
                params.push(types[0]);
            } else if (types.length > 1) {
                query += ` AND pd.document_type IN (${types.map(() => '?').join(',')})`;
                params.push(...types);
            }
        }

        query += ' ORDER BY pd.published_at DESC';

        const [documents] = await db.query(query, params);

        // Add location display info
        const locationConfig = {
            'klinik_private': { name: 'Klinik Privat', logo: '/images/dibyablacklogo.svg', color: '#3c8dbc' },
            'rsia_melinda': { name: 'RSIA Melinda', logo: '/images/melinda-logo.png', color: '#e91e63' },
            'rsud_gambiran': { name: 'RSUD Gambiran', logo: '/images/gambiran-logo.png', color: '#17a2b8' },
            'rs_bhayangkara': { name: 'RS Bhayangkara', logo: '/images/bhayangkara-logo.png', color: '#28a745' }
        };

        // Generate signed URLs for R2 files (with graceful fallback)
        const enrichedDocuments = await Promise.all(documents.map(async (doc) => {
            let fileUrl = null;
            try {
                fileUrl = await resolveSecureDocumentUrl(doc.file_path, doc.file_url);
            } catch (e) {
                logger.warn('Error generating signed URL for document', {
                    id: doc.id,
                    error: e.message,
                    r2_configured: r2Storage.isR2Configured()
                });
            }

            return {
                ...doc,
                file_path: undefined,
                file_url: fileUrl,
                location_name: locationConfig[doc.visit_location]?.name || 'Klinik Privat',
                location_logo: locationConfig[doc.visit_location]?.logo || '/images/dibyablacklogo.svg',
                location_color: locationConfig[doc.visit_location]?.color || '#3c8dbc'
            };
        }));

        res.json({
            success: true,
            documents: enrichedDocuments
        });

    } catch (error) {
        logger.error('Get my documents error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * POST /api/patient-documents/:id/view
 * Track document view by patient
 */
router.post('/:id/view', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        // Update view tracking
        await db.query(`
            UPDATE patient_documents
            SET first_viewed_at = COALESCE(first_viewed_at, NOW()),
                view_count = view_count + 1,
                last_viewed_at = NOW()
            WHERE id = ? AND patient_id = ? AND status = 'published'
        `, [id, patientId]);

        res.json({ success: true, message: 'View tracked' });

    } catch (error) {
        logger.error('Track document view error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * GET /api/patient-documents/:id/content
 * Get document content (for resume_medis without file)
 */
router.get('/:id/content', verifyPatientToken, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    try {
        const { id } = req.params;
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const [documents] = await db.query(`
            SELECT id, document_type, title, description, source_data, file_path, file_url, file_name
            FROM patient_documents
            WHERE id = ? AND patient_id = ? AND status = 'published'
        `, [id, patientId]);

        if (documents.length === 0) {
            return res.status(404).json({ success: false, message: 'Document not found' });
        }

        const doc = documents[0];

        // Parse source_data if exists
        let content = null;
        if (doc.source_data) {
            try {
                const sourceData = JSON.parse(doc.source_data);
                content = sourceData.content || null;
            } catch (e) {
                content = doc.source_data;
            }
        }

        // Handle "resume:DRD0xxx" format - fetch content from medical_records
        if (!content && doc.file_url && doc.file_url.startsWith('resume:')) {
            const mrId = doc.file_url.replace('resume:', '');
            const [resumeRecords] = await db.query(
                `SELECT record_data FROM medical_records WHERE mr_id = ? AND record_type = 'resume_medis' ORDER BY id DESC LIMIT 1`,
                [mrId]
            );
            if (resumeRecords.length > 0) {
                try {
                    const recordData = typeof resumeRecords[0].record_data === 'string'
                        ? JSON.parse(resumeRecords[0].record_data)
                        : resumeRecords[0].record_data;
                    content = recordData.resume || null;
                } catch (e) {
                    logger.error('Error parsing resume record_data', e);
                }
            }
        }

        const secureFileUrl = content
            ? null
            : await resolveSecureDocumentUrl(doc.file_path, doc.file_url);

        res.json({
            success: true,
            document: {
                id: doc.id,
                title: doc.title,
                description: doc.description,
                documentType: doc.document_type,
                content,
                fileUrl: secureFileUrl,
                fileName: doc.file_name
            }
        });

    } catch (error) {
        logger.error('Get document content error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * POST /api/patient-documents/:id/track
 * Track document access (view/download)
 */
router.post('/:id/track', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { action } = req.body;
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!['view', 'download', 'print', 'share'].includes(action)) {
            return res.status(400).json({ success: false, message: 'Invalid action' });
        }

        const [docs] = await db.query(
            `SELECT patient_id FROM patient_documents
             WHERE id = ? AND patient_id = ? AND status = 'published'
             LIMIT 1`,
            [id, patientId]
        );
        if (docs.length === 0) {
            return res.status(404).json({ success: false, message: 'Document not found' });
        }

        const ipAddress = req.ip || req.connection?.remoteAddress;
        const userAgent = req.headers['user-agent'];
        const deviceType = detectDeviceType(userAgent);

        // Insert access log
        await db.query(`
            INSERT INTO patient_document_access_logs
            (document_id, patient_id, action, ip_address, user_agent, device_type, accessed_at)
            VALUES (?, ?, ?, ?, ?, ?, NOW())
        `, [id, patientId, action, ipAddress, userAgent, deviceType]);

        // Update document counters
        if (action === 'view') {
            await db.query(`
                UPDATE patient_documents
                SET view_count = view_count + 1,
                    last_viewed_at = NOW(),
                    first_viewed_at = COALESCE(first_viewed_at, NOW())
                WHERE id = ? AND patient_id = ?
            `, [id, patientId]);
        } else if (action === 'download') {
            await db.query(`
                UPDATE patient_documents
                SET download_count = download_count + 1,
                    last_downloaded_at = NOW()
                WHERE id = ? AND patient_id = ?
            `, [id, patientId]);
        }

        res.json({ success: true });

    } catch (error) {
        logger.error('Track document access error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * GET /api/patient-documents/share/:token
 * Access document via share link
 */
router.get('/share/:token', async (req, res) => {
    try {
        const { token } = req.params;

        // Find share record
        const [shares] = await db.query(`
            SELECT s.*, d.file_path, d.file_url, d.file_name, d.file_type, d.title, d.patient_id
            FROM patient_document_shares s
            JOIN patient_documents d ON s.document_id = d.id
            WHERE s.share_token = ? AND s.status != 'failed'
        `, [token]);

        if (shares.length === 0) {
            return res.status(404).json({ success: false, message: 'Share link not found' });
        }

        const share = shares[0];

        // Check expiry
        if (share.expires_at && new Date(share.expires_at) < new Date()) {
            return res.status(410).json({ success: false, message: 'Share link has expired' });
        }

        // Update share status to opened
        await db.query(`
            UPDATE patient_document_shares
            SET status = 'opened', opened_at = NOW()
            WHERE id = ?
        `, [share.id]);

        // Track access
        await db.query(`
            INSERT INTO patient_document_access_logs
            (document_id, patient_id, action, ip_address, user_agent, device_type, accessed_at)
            VALUES (?, ?, 'view', ?, ?, ?, NOW())
        `, [
            share.document_id,
            share.patient_id,
            req.ip,
            req.headers['user-agent'],
            detectDeviceType(req.headers['user-agent'])
        ]);

        const remainingShareSeconds = share.expires_at
            ? Math.max(1, Math.floor((new Date(share.expires_at).getTime() - Date.now()) / 1000))
            : 3600;
        const signedFileUrl = await resolveSecureDocumentUrl(
            share.file_path,
            share.file_url,
            remainingShareSeconds
        );
        if (!signedFileUrl) {
            return res.status(503).json({ success: false, message: 'Document is temporarily unavailable' });
        }

        res.json({
            success: true,
            document: {
                title: share.title,
                fileUrl: signedFileUrl,
                fileName: share.file_name,
                fileType: share.file_type
            }
        });

    } catch (error) {
        logger.error('Share link access error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * POST /api/patient-documents/:id/create-share-link
 * Create a shareable link for a document
 */
router.post('/:id/create-share-link', verifyStaffToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { expiresInHours = 72, channel = 'link' } = req.body;

        // Check document exists
        const [docs] = await db.query('SELECT * FROM patient_documents WHERE id = ?', [id]);
        if (docs.length === 0) {
            return res.status(404).json({ success: false, message: 'Document not found' });
        }

        const token = generateShareToken();
        const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);
        const shareUrl = `${process.env.BASE_URL || 'https://dokterdibya.com'}/shared-document/${token}`;

        // Insert share record
        await db.query(`
            INSERT INTO patient_document_shares
            (document_id, channel, share_token, share_url, expires_at, status, shared_by, created_at)
            VALUES (?, ?, ?, ?, ?, 'pending', ?, NOW())
        `, [id, channel, token, shareUrl, expiresAt, req.user?.id || null]);

        res.json({
            success: true,
            shareUrl,
            token,
            expiresAt: expiresAt.toISOString()
        });

    } catch (error) {
        logger.error('Create share link error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * POST /api/patient-documents/notify-whatsapp
 * Send WhatsApp notification to patient about their documents
 */
router.post('/notify-whatsapp', verifyStaffToken, async (req, res) => {
    try {
        const { patientId, documentIds, phone } = req.body;

        if (!patientId) {
            return res.status(400).json({ success: false, message: 'Patient ID is required' });
        }

        if (!documentIds || !Array.isArray(documentIds) || documentIds.length === 0) {
            return res.status(400).json({ success: false, message: 'Document IDs are required' });
        }

        // Get patient info
        const [patients] = await db.query(`
            SELECT id, full_name, phone FROM patients WHERE id = ?
        `, [patientId]);

        if (patients.length === 0) {
            return res.status(404).json({ success: false, message: 'Patient not found' });
        }

        const patient = patients[0];
        const patientPhone = phone || patient.phone;

        if (!patientPhone) {
            return res.status(400).json({ success: false, message: 'Patient phone number is required' });
        }

        // Get documents
        const [documents] = await db.query(`
            SELECT id, title, document_type FROM patient_documents
            WHERE id IN (?) AND status = 'published'
        `, [documentIds]);

        if (documents.length === 0) {
            return res.status(404).json({ success: false, message: 'No published documents found' });
        }

        // Create a share token for the notification
        const token = generateShareToken();
        const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72 hours

        // Create share records for all documents (upsert to handle re-sends)
        for (const doc of documents) {
            await db.query(`
                INSERT INTO patient_document_shares
                (document_id, channel, recipient_phone, share_token, expires_at, status, shared_by, created_at)
                VALUES (?, 'whatsapp', ?, ?, ?, 'pending', ?, NOW())
                ON DUPLICATE KEY UPDATE
                    recipient_phone = VALUES(recipient_phone),
                    expires_at = VALUES(expires_at),
                    status = 'pending',
                    shared_by = VALUES(shared_by),
                    created_at = NOW()
            `, [doc.id, patientPhone, token, expiresAt, req.user?.id || null]);
        }

        // Send WhatsApp notification
        const notificationResult = await whatsappService.sendDocumentNotification({
            phone: patientPhone,
            patientName: patient.full_name,
            documents: documents.map(d => ({ title: d.title })),
            shareToken: token
        });

        // Update document whatsapp_status
        const whatsappStatus = notificationResult.method === 'fonnte' ? 'sent' : 'pending';
        await db.query(`
            UPDATE patient_documents
            SET whatsapp_sent_at = NOW(),
                whatsapp_status = ?
            WHERE id IN (?)
        `, [whatsappStatus, documentIds]);

        // Update share status
        if (notificationResult.success && notificationResult.method === 'fonnte') {
            await db.query(`
                UPDATE patient_document_shares
                SET status = 'sent', sent_at = NOW()
                WHERE share_token = ?
            `, [token]);
        }

        logger.info('WhatsApp notification sent', {
            patientId,
            documentIds,
            method: notificationResult.method,
            success: notificationResult.success
        });

        res.json({
            success: true,
            method: notificationResult.method,
            waLink: notificationResult.waLink || null,
            message: notificationResult.note || (notificationResult.method === 'fonnte' ? 'Pesan WhatsApp terkirim otomatis' : null),
            shareToken: token
        });

    } catch (error) {
        logger.error('WhatsApp notification error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// =====================================================
// FILE SERVING
// =====================================================

/**
 * GET /api/patient-documents/file/*
 * Serve document files (proxy for R2 or local)
 */
router.get('/file/*', verifyStaffToken, async (req, res) => {
    try {
        const key = req.params[0];

        if (!key) {
            return res.status(400).json({ error: 'File key is required' });
        }

        if (r2Storage.isR2Configured()) {
            const fileBuffer = await r2Storage.getFileBuffer(key);
            const ext = path.extname(key).toLowerCase();
            const contentTypes = {
                '.png': 'image/png',
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.gif': 'image/gif',
                '.pdf': 'application/pdf',
                '.mp4': 'video/mp4',
                '.webm': 'video/webm'
            };
            const contentType = contentTypes[ext] || 'application/octet-stream';

            res.setHeader('Content-Type', contentType);
            res.setHeader('Cache-Control', 'private, max-age=3600');
            res.send(fileBuffer);
        } else {
            const filePath = path.join(__dirname, '../../uploads/patient-documents', key);
            res.sendFile(filePath);
        }

    } catch (error) {
        logger.error('File serve error', { error: error.message });
        res.status(404).json({ error: 'File not found' });
    }
});

// =====================================================
// RESUME MEDIS PDF GENERATION
// =====================================================

/**
 * POST /api/patient-documents/generate-resume-pdf
 * Generate Resume Medis as PDF and save as document
 */
router.post('/generate-resume-pdf', verifyStaffToken, async (req, res) => {
    try {
        const { patientId, mrId, resumeContent, patientData } = req.body;

        if (!patientId || !resumeContent) {
            return res.status(400).json({
                success: false,
                message: 'Patient ID and resume content are required'
            });
        }

        // For now, we'll store the resume as text content
        // PDF generation can be added later using pdfkit or similar
        const title = await resumeTitleOf(db, mrId, patientData?.fullName);

        const [insertResult] = await db.query(`
            INSERT INTO patient_documents (
                patient_id, mr_id, document_type, title, description,
                file_path, file_url, file_name, file_type, file_size,
                source_data, status, created_by, created_at
            ) VALUES (?, ?, 'resume_medis', ?, ?, ?, ?, ?, 'text/plain', ?, ?, 'draft', ?, NOW())
        `, [
            patientId,
            mrId || null,
            title,
            'Resume medis yang di-generate oleh AI',
            `resume-${mrId || patientId}-${Date.now()}.txt`,
            null, // Will be updated when PDF is generated
            `resume-${mrId || patientId}.txt`,
            Buffer.byteLength(resumeContent, 'utf8'),
            JSON.stringify({ content: resumeContent, patientData, generatedAt: new Date().toISOString() }),
            req.user?.id || null
        ]);

        logger.info('Resume Medis document created', {
            documentId: insertResult.insertId,
            patientId,
            mrId
        });

        res.json({
            success: true,
            document: {
                id: insertResult.insertId,
                title,
                documentType: 'resume_medis',
                status: 'draft'
            }
        });

    } catch (error) {
        logger.error('Generate resume PDF error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// =====================================================
// PATIENT UPLOAD ROUTES (Protected with verifyPatientToken)
// Allow patients to upload their own historical documents
// =====================================================

/**
 * POST /api/patient-documents/patient-upload
 * Allow patient to upload their own historical USG/Lab documents
 * Files are stored in R2 with proxy URL
 */
router.post('/patient-upload', verifyPatientToken, upload.single('file'), async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;
        const { documentType, title, description, originalDate } = req.body;
        const file = req.file;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        if (!file) {
            return res.status(400).json({ success: false, message: 'No file uploaded' });
        }

        // Validate document type - only allow patient upload types
        const allowedTypes = ['patient_usg', 'patient_lab', 'patient_other'];
        if (!documentType || !allowedTypes.includes(documentType)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid document type. Allowed: patient_usg, patient_lab, patient_other'
            });
        }

        // Validate file size (10MB max for patient uploads)
        if (file.size > 10 * 1024 * 1024) {
            return res.status(400).json({
                success: false,
                message: 'Ukuran file melebihi batas maksimal 10 MB'
            });
        }

        let filePath, fileUrl;

        // Upload to R2 (preferred) or local storage
        if (r2Storage.isR2Configured()) {
            const result = await r2Storage.uploadFile(
                file.buffer,
                file.originalname,
                file.mimetype,
                `patient-uploads/${patientId}`
            );
            filePath = result.key;
            // Use proxy URL to avoid regional network issues
            fileUrl = `/api/patient-documents/file/${result.key}`;
        } else {
            // Fallback to local storage
            const uploadDir = path.join(__dirname, '../../uploads/patient-uploads');
            await fs.mkdir(uploadDir, { recursive: true });

            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
            const ext = path.extname(file.originalname);
            const fileName = `${patientId}-${uniqueSuffix}${ext}`;
            const localPath = path.join(uploadDir, fileName);

            await fs.writeFile(localPath, file.buffer);
            filePath = fileName;
            fileUrl = `/uploads/patient-uploads/${fileName}`;
        }

        // Generate title if not provided
        const docTitle = title || generateDefaultTitle(documentType, file.originalname);

        // Insert into database with source='patient'
        const [insertResult] = await db.query(`
            INSERT INTO patient_documents (
                patient_id, document_type, title, description,
                file_path, file_url, file_name, file_type, file_size,
                source, original_date, uploaded_by_patient,
                status, published_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'patient', ?, 1, 'published', NOW(), NOW())
        `, [
            patientId,
            documentType,
            docTitle,
            description || null,
            filePath,
            fileUrl,
            file.originalname,
            file.mimetype,
            file.size,
            originalDate || null
        ]);

        logger.info('Patient self-upload document', {
            documentId: insertResult.insertId,
            patientId,
            documentType,
            fileName: file.originalname,
            originalDate
        });

        res.json({
            success: true,
            document: {
                id: insertResult.insertId,
                patientId,
                documentType,
                title: docTitle,
                fileUrl,
                fileName: file.originalname,
                fileType: file.mimetype,
                fileSize: file.size,
                source: 'patient',
                originalDate,
                status: 'published'
            }
        });

    } catch (error) {
        logger.error('Patient self-upload error', error);
        res.status(500).json({ success: false, message: 'Upload gagal: ' + error.message });
    }
});

/**
 * GET /api/patient-documents/my-uploads
 * Get patient's own uploaded documents
 */
router.get('/my-uploads', verifyPatientToken, async (req, res) => {
    try {
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        const [documents] = await db.query(`
            SELECT
                id, document_type, title, description,
                file_path, file_url, file_name, file_type, file_size,
                source, original_date, status,
                first_viewed_at, view_count,
                created_at
            FROM patient_documents
            WHERE patient_id = ?
              AND source = 'patient'
              AND status != 'deleted'
            ORDER BY COALESCE(original_date, created_at) DESC
        `, [patientId]);

        const secureDocuments = await Promise.all(documents.map(async doc => ({
            ...doc,
            file_path: undefined,
            file_url: await resolveSecureDocumentUrl(doc.file_path, doc.file_url)
        })));

        res.json({
            success: true,
            documents: secureDocuments
        });

    } catch (error) {
        logger.error('Get patient uploads error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * DELETE /api/patient-documents/my-uploads/:id
 * Delete patient's own uploaded document
 */
router.delete('/my-uploads/:id', verifyPatientToken, async (req, res) => {
    try {
        const { id } = req.params;
        const patientId = req.patient?.patientId || req.patient?.id;

        if (!patientId) {
            return res.status(401).json({ success: false, message: 'Patient not authenticated' });
        }

        // Verify ownership and source
        const [docs] = await db.query(`
            SELECT id, file_path, source FROM patient_documents
            WHERE id = ? AND patient_id = ? AND source = 'patient'
        `, [id, patientId]);

        if (docs.length === 0) {
            return res.status(404).json({ success: false, message: 'Document not found' });
        }

        // Soft delete
        await db.query(`
            UPDATE patient_documents SET status = 'deleted' WHERE id = ?
        `, [id]);

        // Optionally delete from R2 (uncomment if you want hard delete)
        // if (r2Storage.isR2Configured() && docs[0].file_path) {
        //     await r2Storage.deleteFile(docs[0].file_path);
        // }

        logger.info('Patient deleted own upload', { documentId: id, patientId });

        res.json({ success: true, message: 'Dokumen berhasil dihapus' });

    } catch (error) {
        logger.error('Delete patient upload error', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * Helper function to generate default title for patient uploads
 */
function generateDefaultTitle(documentType, filename) {
    const typeNames = {
        'patient_usg': 'Foto USG',
        'patient_lab': 'Hasil Lab',
        'patient_other': 'Dokumen'
    };
    const baseName = typeNames[documentType] || 'Dokumen';
    const date = DibyaDateTime.date(new Date(), { day: 'numeric', month: 'short', year: 'numeric' });
    return `${baseName} - ${date}`;
}

module.exports = router;
