// Backend API for Obat (Medications)
// Save as: ~/dibyaklinik-backend/routes/obat.js

const express = require('express');
const { formatDateLocal } = require('../utils/date');
const router = express.Router();
const db = require('../db'); // Your database connection
const cache = require('../utils/cache');
const { verifyToken, requireMenuAccess, requireSuperadmin, requirePermission } = require('../middleware/auth');
const { validateObat, validateObatUpdate } = require('../middleware/validation');
const { assertNoDirectStockEdit } = require('../services/StockLedgerService');
const { DEFAULT_OBAT_UNIT } = require('../constants/obatUnits');

// ==================== OBAT ENDPOINTS ====================

// GET ALL OBAT
router.get('/api/obat', verifyToken, requirePermission('obat_alkes.view'), async (req, res) => {
    try {
        const { category, active } = req.query;
        
        // Generate cache key
        const cacheKey = `obat:list:${category || 'all'}:${active || 'active-only'}`;
        
        // Try to get from cache
        const cached = cache.get(cacheKey, 'medium');
        if (cached) {
            return res.json(cached);
        }
        
        let query = `
            SELECT o.*, s.id as supplier_id, s.code as supplier_code, s.name as supplier_name
            FROM obat o
            LEFT JOIN suppliers s ON o.default_supplier_id = s.id
            WHERE 1=1
        `;
        const params = [];

        if (category) {
            query += ' AND o.category = ?';
            params.push(category);
        }

        // Default to showing only active items unless explicitly requested
        if (active === 'false') {
            query += ' AND o.is_active = 0';
        } else if (active === 'all') {
            // Show all items (active and inactive)
        } else {
            // Default: show only active items
            query += ' AND o.is_active = 1';
        }

        query += ' ORDER BY o.category, o.name';

        const [rows] = await db.query(query, params);
        
        const response = {
            success: true,
            data: rows,
            count: rows.length
        };
        
        // Cache the result (medium TTL since obat changes less frequently)
        cache.set(cacheKey, response, 'medium');
        
        res.json(response);
    } catch (error) {
        console.error('Error fetching public obat:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch obat',
            error: error.message
        });
    }
});

// GET OBAT BY ID (Protected)
router.get('/api/obat/:id', verifyToken, requirePermission('obat_alkes.view'), async (req, res) => {
    try {
        const [rows] = await db.query('SELECT * FROM obat WHERE id = ?', [req.params.id]);
        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Obat not found' });
        }
        res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error('Error fetching obat by ID:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch obat', error: error.message });
    }
});

// HET (Harga Eceran Tertinggi) per sediaan. undefined = tidak dikirim (biarkan), null = kosongkan.
function normalizeHet(value) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return Number(value);
}

// ==================== PROTECTED ENDPOINTS (WRITE) ====================
// Note: Add authentication middleware here if needed

// ADD NEW OBAT
router.post('/api/obat', verifyToken, requirePermission('obat_alkes.create'), validateObat, async (req, res) => {
    try {
        const { code, name, category, price, unit, min_stock, default_supplier_id, het } = req.body;

        if (!code || !name || !category || price === undefined) {
            return res.status(400).json({
                success: false,
                message: 'Missing required fields: code, name, category, price'
            });
        }

        // Stok awal selalu 0; stok hanya berubah lewat pembelian/penyesuaian yang tercatat di ledger.
        const [result] = await db.query(
            'INSERT INTO obat (code, name, category, price, het, stock, unit, min_stock, default_supplier_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [code, name, category, price, normalizeHet(het) ?? null, 0, unit || DEFAULT_OBAT_UNIT, min_stock || 10, default_supplier_id || null]
        );

        // Invalidate obat cache
        cache.delPattern('obat:');

        res.status(201).json({
            success: true,
            message: 'Obat added successfully',
            id: result.insertId
        });
    } catch (error) {
        console.error('Error adding obat:', error);

        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({
                success: false,
                message: 'Kode obat sudah digunakan'
            });
        }

        res.status(500).json({
            success: false,
            message: 'Failed to add obat',
            error: error.message
        });
    }
});

// UPDATE OBAT
router.put('/api/obat/:id', verifyToken, requirePermission('obat_alkes.edit'), validateObatUpdate, async (req, res) => {
    try {
        const { name, category, price, stock, unit, min_stock, is_active, default_supplier_id, default_cost_price, discount, het } = req.body;
        const hetValue = normalizeHet(het);

        const [currentRows] = await db.query('SELECT stock FROM obat WHERE id = ?', [req.params.id]);
        if (!currentRows || currentRows.length === 0) {
            return res.status(404).json({ success: false, message: 'Obat not found' });
        }

        try {
            assertNoDirectStockEdit(stock, currentRows[0].stock);
        } catch (stockError) {
            return res.status(stockError.statusCode || 409).json({
                success: false,
                code: stockError.code,
                message: stockError.message
            });
        }

        const [result] = await db.query(
            `UPDATE obat SET name = ?, category = ?, price = ?, unit = COALESCE(?, unit), min_stock = ?, is_active = ?, default_supplier_id = ?, default_cost_price = ?, discount = ?, het = CASE WHEN ? THEN ? ELSE het END WHERE id = ?`,
            [name, category, price, unit || null, min_stock, is_active, default_supplier_id || null, default_cost_price || 0, discount || null, hetValue !== undefined ? 1 : 0, hetValue ?? null, req.params.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Obat not found' });
        }

        // Invalidate obat cache
        cache.delPattern('obat:');

        res.json({ success: true, message: 'Obat updated successfully' });
    } catch (error) {
        console.error('Error updating obat:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update obat',
            error: error.message
        });
    }
});

// TOGGLE OBAT ACTIVE STATUS
router.patch('/api/obat/:id/status', verifyToken, requirePermission('obat_alkes.edit'), async (req, res) => {
    try {
        const { is_active } = req.body;

        if (is_active === undefined || (is_active !== 0 && is_active !== 1 && is_active !== false && is_active !== true)) {
            return res.status(400).json({
                success: false,
                message: 'is_active harus bernilai true/false atau 1/0'
            });
        }

        const normalizedStatus = is_active === true || is_active === 1 ? 1 : 0;

        const [result] = await db.query(
            'UPDATE obat SET is_active = ? WHERE id = ?',
            [normalizedStatus, req.params.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: 'Obat tidak ditemukan'
            });
        }

        // Invalidate obat cache
        cache.delPattern('obat:');

        res.json({
            success: true,
            message: normalizedStatus ? 'Obat berhasil diaktifkan' : 'Obat berhasil dinonaktifkan',
            data: {
                id: req.params.id,
                is_active: normalizedStatus
            }
        });
    } catch (error) {
        console.error('Error updating obat status:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal mengubah status obat',
            error: error.message
        });
    }
});

// UPDATE STOCK - ditutup. Stok hanya berubah lewat pembelian, penjualan, atau Ajukan Penyesuaian.
router.patch('/api/obat/:id/stock', verifyToken, requirePermission('stock.update'), (req, res) => {
    res.status(410).json({
        success: false,
        code: 'STOCK_ENDPOINT_REMOVED',
        message: 'Endpoint ini sudah ditutup. Gunakan Ajukan Penyesuaian di Kelola Obat.'
    });
});

// DELETE OBAT (Superadmin/Dokter only)
router.delete('/api/obat/:id', verifyToken, requirePermission('obat_alkes.delete'), async (req, res) => {
    try {
        // Soft delete - set is_active to 0 instead of actually deleting
        const [result] = await db.query('UPDATE obat SET is_active = 0 WHERE id = ? AND is_active = 1', [req.params.id]);
        
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Obat not found or already deleted' });
        }
        
        // Invalidate obat cache
        cache.delPattern('obat:');
        
        res.json({ success: true, message: 'Obat deleted successfully' });
    } catch (error) {
        console.error('Error deleting obat:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to delete obat', 
            error: error.message 
        });
    }
});

// DELETE OBAT PERMANEN (only for inactive items without history)
router.delete('/api/obat/:id/permanent', verifyToken, requirePermission('obat_alkes.delete'), async (req, res) => {
    try {
        const obatId = req.params.id;

        const [obatRows] = await db.query(
            'SELECT id, name, is_active, stock FROM obat WHERE id = ?',
            [obatId]
        );

        if (obatRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Obat tidak ditemukan'
            });
        }

        const obat = obatRows[0];
        if (Number(obat.is_active) === 1) {
            return res.status(400).json({
                success: false,
                message: 'Nonaktifkan obat terlebih dahulu sebelum delete permanen'
            });
        }

        if (Number(obat.stock) !== 0) {
            return res.status(409).json({
                success: false,
                code: 'OBAT_HAS_STOCK',
                message: 'Obat masih punya stok. Ajukan penyesuaian sampai stok 0 dan tunggu persetujuan dokter sebelum menghapus permanen.'
            });
        }

        // Do not allow permanent delete for items that already have transaction history.
        const [historyRows] = await db.query(
            `SELECT
                (SELECT COUNT(*) FROM stock_movements WHERE obat_id = ?) AS movement_count,
                (SELECT COUNT(*) FROM obat_batches WHERE obat_id = ?) AS batch_count,
                (SELECT COUNT(*) FROM obat_sale_items WHERE obat_id = ?) AS sale_item_count,
                (SELECT COUNT(*) FROM stock_adjustment_requests WHERE obat_id = ?) AS adjustment_request_count`,
            [obatId, obatId, obatId, obatId]
        );

        const history = historyRows[0] || {};
        const movementCount = Number(history.movement_count || 0);
        const batchCount = Number(history.batch_count || 0);
        const saleItemCount = Number(history.sale_item_count || 0);
        const adjustmentRequestCount = Number(history.adjustment_request_count || 0);

        if (adjustmentRequestCount > 0) {
            return res.status(409).json({
                success: false,
                code: 'OBAT_HAS_ADJUSTMENT_REQUESTS',
                message: 'Obat ini punya riwayat pengajuan penyesuaian sehingga tidak bisa dihapus permanen.'
            });
        }

        if (movementCount > 0 || batchCount > 0 || saleItemCount > 0) {
            return res.status(400).json({
                success: false,
                message: 'Obat tidak bisa dihapus permanen karena sudah memiliki riwayat transaksi/stok',
                data: {
                    movementCount,
                    batchCount,
                    saleItemCount
                }
            });
        }

        const [deleteResult] = await db.query('DELETE FROM obat WHERE id = ?', [obatId]);

        if (deleteResult.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: 'Obat tidak ditemukan'
            });
        }

        // Invalidate obat cache
        cache.delPattern('obat:');

        res.json({
            success: true,
            message: `Obat "${obat.name}" berhasil dihapus permanen`
        });
    } catch (error) {
        console.error('Error deleting obat permanently:', error);
        res.status(500).json({
            success: false,
            message: 'Gagal menghapus obat permanen',
            error: error.message
        });
    }
});

// GET LOW STOCK ITEMS
router.get('/public/obat/low-stock', async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT * FROM obat WHERE stock <= min_stock AND is_active = 1 ORDER BY stock ASC'
        );

        res.json({
            success: true,
            data: rows,
            count: rows.length
        });
    } catch (error) {
        console.error('Error fetching low stock:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch low stock items',
            error: error.message
        });
    }
});

// ==================== DOWNLOAD PRICE LIST PDF ====================
const pdfGenerator = require('../utils/pdf-generator');

router.get('/api/obat/download/price-list', verifyToken, requirePermission('obat_logs.export'), async (req, res) => {
    try {
        // Fetch all active obat
        const [rows] = await db.query(
            'SELECT * FROM obat WHERE is_active = 1 ORDER BY category, name'
        );

        // Generate PDF
        const pdfBuffer = await pdfGenerator.generateObatPriceList(rows);

        // Send PDF
        const filename = `Daftar_Harga_Obat_${formatDateLocal(new Date())}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', pdfBuffer.length);
        res.send(pdfBuffer);

    } catch (error) {
        console.error('Error generating obat price list PDF:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to generate PDF',
            error: error.message
        });
    }
});

module.exports = router;

