/**
 * Inventory Routes
 * Handles stock batches, movements, and inventory management
 */

const express = require('express');
const { formatDateLocal } = require('../utils/date');
const router = express.Router();
const db = require('../db');
const logger = require('../utils/logger');
const { verifyToken, requireMenuAccessOrAccountPermission, requirePermission } = require('../middleware/auth');
const InventoryService = require('../services/InventoryService');
const { expiryProblem, findDuplicateBatch, DUPLICATE_MESSAGE } = require('../services/PurchaseEntryRules');
const { createAdjustmentRequest, actorFromRequest } = require('../services/StockAdjustmentRequestService');
const {
    parseWholeRupiah, oddPriceComparator, oddPriceMessage, loadPriceComparators
} = require('../utils/rupiah-price');
const costCorrectionService = require('../services/BatchCostCorrectionService');

const LOCK_CODES = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

// Error answers of the batch cost correction routes.
function respondCorrectionError(res, error, context = {}) {
    if (LOCK_CODES.has(error?.code)) {
        return res.status(409).json({ success: false, message: 'Sedang diproses, coba lagi' });
    }
    const serverFault = !error?.statusCode || error.statusCode >= 500;
    if (serverFault) {
        logger.error('Batch cost correction route error',
            { code: error?.code, ...context, ...error?.data, message: error?.message });
    }
    if (error?.statusCode) {
        return res.status(error.statusCode).json({
            success: false,
            code: error.code || null,
            message: error.message,
            // The data of a 500 is for the log only.
            ...(!serverFault && error.data !== undefined && { data: error.data })
        });
    }
    return res.status(500).json({ success: false, message: 'Gagal memproses koreksi harga' });
}

// A positive integer id from the path, or null after answering 400.
function correctionPathId(res, value) {
    const id = /^[1-9]\d*$/.test(value) ? Number(value) : null;
    if (Number.isSafeInteger(id) && id) return id;
    res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Pengajuan tidak valid' });
    return null;
}

/**
 * POST /api/inventory/purchase
 * Record a new purchase (add stock)
 */
router.post('/purchase', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.purchase'), async (req, res) => {
    try {
        const {
            obat_id,
            supplier_id,
            batch_number,
            purchase_date,
            expiry_date,
            cost_price,
            quantity,
            invoice_number,
            notes
        } = req.body;

        // Validation
        if (!obat_id) {
            return res.status(400).json({
                success: false,
                message: 'Obat harus dipilih'
            });
        }

        let costPrice;
        try {
            costPrice = parseWholeRupiah(cost_price);
        } catch (error) {
            return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
        }

        if (!quantity || quantity <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Jumlah harus diisi'
            });
        }

        if (!purchase_date) {
            return res.status(400).json({
                success: false,
                message: 'Tanggal pembelian harus diisi'
            });
        }

        if (!batch_number || !String(batch_number).trim()) {
            return res.status(400).json({
                success: false,
                message: 'No. batch harus diisi'
            });
        }

        const expiryError = expiryProblem(req.body);
        if (expiryError) {
            return res.status(400).json({ success: false, message: expiryError });
        }

        if (req.body.confirm_price !== true) {
            const odd = oddPriceComparator(costPrice, await loadPriceComparators(db, obat_id));
            if (odd) {
                return res.status(409).json({
                    success: false,
                    code: 'PRICE_OUT_OF_RANGE',
                    message: oddPriceMessage(costPrice, odd),
                    comparator: { label: odd.label, cost: odd.cost }
                });
            }
        }

        if (req.body.confirm_duplicate !== true) {
            const duplicate = await findDuplicateBatch(db, { obatId: obat_id, batchNumber: batch_number, purchaseDate: purchase_date });
            if (duplicate) {
                return res.status(409).json({ success: false, code: 'DUPLICATE_BATCH', message: DUPLICATE_MESSAGE });
            }
        }

        const result = await InventoryService.recordPurchase({
            obatId: obat_id,
            supplierId: supplier_id,
            batchNumber: String(batch_number).trim(),
            purchaseDate: purchase_date,
            expiryDate: expiry_date ? String(expiry_date).trim() : null,
            costPrice,
            quantity: parseInt(quantity),
            invoiceNumber: invoice_number,
            notes,
            createdBy: req.user?.name || req.user?.id || 'system'
        });

        res.status(201).json(result);
    } catch (error) {
        logger.error('Record purchase error:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Gagal mencatat pembelian'
        });
    }
});

/**
 * GET /api/inventory/batches
 * List all batches with filters
 */
router.get('/batches', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const { obat_id, include_empty, supplier_id } = req.query;

        let query = `
            SELECT ob.*, o.name as obat_name, o.code as obat_code, o.price as selling_price,
                   s.name as supplier_name, s.code as supplier_code,
                   DATEDIFF(ob.expiry_date, CURDATE()) as days_until_expiry
            FROM obat_batches ob
            JOIN obat o ON ob.obat_id = o.id
            LEFT JOIN suppliers s ON ob.supplier_id = s.id
            WHERE 1=1
        `;
        const params = [];

        if (obat_id) {
            query += ` AND ob.obat_id = ?`;
            params.push(obat_id);
        }

        if (include_empty !== 'true') {
            query += ` AND ob.quantity_remaining > 0`;
        }

        if (supplier_id) {
            query += ` AND ob.supplier_id = ?`;
            params.push(supplier_id);
        }

        query += ` ORDER BY ob.purchase_date DESC, ob.id DESC`;

        const [batches] = await db.query(query, params);

        res.json({
            success: true,
            data: batches
        });
    } catch (error) {
        logger.error('Get batches error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil data batch'
        });
    }
});

/**
 * GET /api/inventory/batches/:obatId
 * Get batches for specific obat
 */
router.get('/batches/:obatId', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const includeEmpty = req.query.include_empty === 'true';
        const batches = await InventoryService.getBatches(req.params.obatId, includeEmpty);

        res.json({
            success: true,
            data: batches
        });
    } catch (error) {
        logger.error('Get obat batches error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil data batch'
        });
    }
});

/**
 * POST /api/inventory/batches/:batchId/cost-correction/preview
 * What a corrected batch price would change (nothing is written)
 */
router.post('/batches/:batchId/cost-correction/preview', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.purchase'), async (req, res) => {
    const batchId = correctionPathId(res, req.params.batchId);
    if (!batchId) return;
    try {
        const data = await costCorrectionService.previewCorrection(batchId, req.body?.new_cost);
        res.json({ success: true, data });
    } catch (error) {
        respondCorrectionError(res, error, { batchId });
    }
});

/**
 * POST /api/inventory/batches/:batchId/cost-corrections
 * Ask the doctor to approve a corrected batch price
 */
router.post('/batches/:batchId/cost-corrections', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.purchase'), async (req, res) => {
    const batchId = correctionPathId(res, req.params.batchId);
    if (!batchId) return;
    try {
        const { new_cost, reason, confirm_price } = req.body || {};
        const data = await costCorrectionService.createCorrection(
            batchId, { new_cost, reason, confirm_price }, actorFromRequest(req));
        res.status(201).json({ success: true, data });
    } catch (error) {
        respondCorrectionError(res, error, { batchId });
    }
});

/**
 * GET /api/inventory/cost-corrections
 * List batch price correction requests
 */
router.get('/cost-corrections', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Math.min(200, Math.max(1, Number.isNaN(parsedLimit) ? 50 : parsedLimit));
        const parsedOffset = Number.parseInt(req.query.offset, 10);
        const offset = Math.max(0, Number.isNaN(parsedOffset) ? 0 : parsedOffset);
        const { rows, total } = await costCorrectionService.listCorrections({ status: req.query.status, limit, offset });
        res.json({ success: true, data: rows, pagination: { total, limit, offset } });
    } catch (error) {
        respondCorrectionError(res, error);
    }
});

/**
 * POST /api/inventory/cost-corrections/:id/cancel
 * The requester withdraws a pending correction
 */
router.post('/cost-corrections/:id/cancel', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.purchase'), async (req, res) => {
    const id = correctionPathId(res, req.params.id);
    if (!id) return;
    try {
        const data = await costCorrectionService.cancelCorrection(id, actorFromRequest(req));
        res.json({ success: true, data });
    } catch (error) {
        respondCorrectionError(res, error, { correctionId: id });
    }
});

/**
 * GET /api/inventory/movements/:obatId
 * Get stock movement history for an obat
 */
router.get('/movements/:obatId', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 50;
        const offset = parseInt(req.query.offset) || 0;

        const movements = await InventoryService.getMovements(req.params.obatId, limit, offset);

        res.json({
            success: true,
            data: movements
        });
    } catch (error) {
        logger.error('Get movements error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil riwayat pergerakan stok'
        });
    }
});

/**
 * GET /api/inventory/activity-log
 * Get all stock movements with filters for activity log page
 */
router.get('/activity-log', verifyToken, requirePermission('obat_logs.view'), async (req, res) => {
    try {
        const {
            start_date,
            end_date,
            movement_type,
            created_by,
            obat_id
        } = req.query;
        const limit = parseInt(req.query.limit) || 100;
        const offset = parseInt(req.query.offset) || 0;

        const selectFields = `
            sm.id,
            sm.created_at,
            sm.movement_type,
            sm.quantity,
            sm.cost_price,
            sm.reference_type,
            sm.reference_id,
            sm.notes,
            sm.created_by,
            o.id as obat_id,
            o.code as obat_code,
            o.name as obat_name,
            o.price as selling_price,
            o.default_cost_price,
            ob.batch_number,
            ob.expiry_date,
            ob.cost_price as batch_cost_price,
            s.name as supplier_name,
            COALESCE(NULLIF(sm.cost_price, 0), NULLIF(ob.cost_price, 0), NULLIF(o.default_cost_price, 0), 0) AS effective_cost_price,
            CASE
                WHEN sm.movement_type = 'sale' THEN COALESCE(
                    (
                        SELECT osi.price
                        FROM obat_sale_items osi
                        WHERE osi.sale_id = sm.reference_id
                          AND sm.reference_type = 'obat_sale'
                          AND osi.obat_id = sm.obat_id
                        ORDER BY osi.id DESC
                        LIMIT 1
                    ),
                    (
                        SELECT bi.unit_price
                        FROM billing_items bi
                        WHERE bi.billing_id = sm.reference_id
                          AND sm.reference_type = 'billing'
                          AND bi.item_type = 'medication'
                          AND (
                                (bi.item_code REGEXP '^[0-9]+$' AND CAST(bi.item_code AS UNSIGNED) = sm.obat_id)
                              OR CONVERT(bi.item_code USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(o.code USING utf8mb4) COLLATE utf8mb4_unicode_ci
                          )
                        ORDER BY bi.id DESC
                        LIMIT 1
                    ),
                    (
                        SELECT scbi.price
                        FROM sunday_clinic_billing_items scbi
                        WHERE scbi.billing_id = sm.reference_id
                          AND sm.reference_type = 'sunday_clinic_billing'
                          AND scbi.item_type = 'obat'
                          AND CAST(JSON_UNQUOTE(JSON_EXTRACT(scbi.item_data, '$.obatId')) AS UNSIGNED) = sm.obat_id
                        ORDER BY scbi.id DESC
                        LIMIT 1
                    ),
                    NULLIF(o.price, 0),
                    NULLIF(sm.cost_price, 0),
                    NULLIF(ob.cost_price, 0),
                    NULLIF(o.default_cost_price, 0),
                    0
                )
                ELSE COALESCE(NULLIF(sm.cost_price, 0), NULLIF(ob.cost_price, 0), NULLIF(o.default_cost_price, 0), 0)
            END AS display_price
        `;

        const fromClause = `
            FROM stock_movements sm
            JOIN obat o ON sm.obat_id = o.id
            LEFT JOIN obat_batches ob ON sm.batch_id = ob.id
            LEFT JOIN suppliers s ON ob.supplier_id = s.id
        `;

        let whereClause = ` WHERE 1=1 `;
        const params = [];

        // Date range filter
        if (start_date) {
            whereClause += ` AND DATE(sm.created_at) >= ?`;
            params.push(start_date);
        }
        if (end_date) {
            whereClause += ` AND DATE(sm.created_at) <= ?`;
            params.push(end_date);
        }

        // Movement type filter
        if (movement_type) {
            whereClause += ` AND sm.movement_type = ?`;
            params.push(movement_type);
        }

        // Created by filter
        if (created_by) {
            whereClause += ` AND sm.created_by LIKE ?`;
            params.push(`%${created_by}%`);
        }

        // Obat filter
        if (obat_id) {
            whereClause += ` AND sm.obat_id = ?`;
            params.push(obat_id);
        }

        // Get total count
        const countQuery = `SELECT COUNT(*) as total ${fromClause} ${whereClause}`;
        const [countResult] = await db.query(countQuery, params);
        const total = countResult[0]?.total || 0;

        // Add sorting and pagination
        const dataQuery = `
            SELECT ${selectFields}
            ${fromClause}
            ${whereClause}
            ORDER BY sm.created_at DESC
            LIMIT ? OFFSET ?
        `;
        const dataParams = [...params, limit, offset];

        const [movements] = await db.query(dataQuery, dataParams);

        // Get unique users for filter dropdown
        const [users] = await db.query(`
            SELECT DISTINCT created_by
            FROM stock_movements
            WHERE created_by IS NOT NULL
            ORDER BY created_by
        `);

        res.json({
            success: true,
            data: movements,
            pagination: {
                total,
                limit,
                offset,
                pages: Math.ceil(total / limit)
            },
            filters: {
                users: users.map(u => u.created_by)
            }
        });
    } catch (error) {
        logger.error('Get activity log error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil log aktivitas'
        });
    }
});

/**
 * GET /api/inventory/expiring
 * Get items expiring within N days
 */
router.get('/expiring', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const days = parseInt(req.query.days) || 60;
        const items = await InventoryService.getExpiringItems(days);

        res.json({
            success: true,
            data: items
        });
    } catch (error) {
        logger.error('Get expiring items error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil data item kadaluarsa'
        });
    }
});

/**
 * POST /api/inventory/adjust
 * Ajukan penyesuaian stok manual (menunggu persetujuan dokter; stok tidak berubah di sini)
 */
router.post('/adjust', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.adjust'), async (req, res) => {
    try {
        const result = await createAdjustmentRequest(req.body, actorFromRequest(req));

        res.status(201).json({
            success: true,
            data: result,
            message: 'Pengajuan penyesuaian dikirim. Stok berubah setelah disetujui dokter.'
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }
        logger.error('Adjust stock request error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengirim pengajuan penyesuaian'
        });
    }
});

/**
 * POST /api/inventory/deduct
 * Ditutup: pengurangan stok manual tidak lagi diizinkan.
 */
router.post('/deduct', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.adjust'), (req, res) => {
    res.status(410).json({
        success: false,
        code: 'STOCK_ENDPOINT_REMOVED',
        message: 'Endpoint ini sudah ditutup. Gunakan Ajukan Penyesuaian di Kelola Obat.'
    });
});

/**
 * GET /api/inventory/profit
 * Get profit analysis for a period
 */
router.get('/profit', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const startDate = req.query.start_date || formatDateLocal(new Date(new Date().setDate(1)));
        const endDate = req.query.end_date || formatDateLocal(new Date());

        const result = await InventoryService.calculateProfit(startDate, endDate + ' 23:59:59');

        res.json({
            success: true,
            period: { startDate, endDate },
            ...result
        });
    } catch (error) {
        logger.error('Get profit error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal menghitung profit'
        });
    }
});

/**
 * GET /api/inventory/summary
 * Get summary for dashboard
 */
router.get('/summary', verifyToken, requireMenuAccessOrAccountPermission('obat_alkes', 'inventory.view'), async (req, res) => {
    try {
        const startDate = req.query.start_date || formatDateLocal(new Date(new Date().setDate(1)));
        const endDate = req.query.end_date || formatDateLocal(new Date());

        const summary = await InventoryService.getSummary(startDate, endDate + ' 23:59:59');

        res.json({
            success: true,
            period: { startDate, endDate },
            ...summary
        });
    } catch (error) {
        logger.error('Get summary error:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengambil ringkasan'
        });
    }
});

module.exports = router;
