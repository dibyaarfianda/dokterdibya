const db = require('../db');
const cache = require('../utils/cache');
const logger = require('../utils/logger');
const StockLedgerService = require('./StockLedgerService');
const { closeSessionOfItem, isCountedLater } = require('./StockOpnameCountService');
const { liabilityFigures } = require('./StaffLiabilityService');

const { ADJUSTMENT_REASON_CATEGORIES, stockLedgerError, differenceUnitValue } = StockLedgerService;

const STALE_REQUEST_DAYS = 7;
const MAX_ABS_DELTA = 100000;
const LIST_STATUSES = ['pending', 'approved', 'rejected', 'all'];

function actorFromRequest(req) {
    return { id: String(req.user.id), name: req.user.name || String(req.user.id) };
}

function parseDelta(raw) {
    if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw !== 0 ? raw : null;
    }
    if (typeof raw === 'string' && /^-?[1-9]\d*$/.test(raw)) {
        const n = Number(raw);
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}

function parsePositiveInt(raw) {
    if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw > 0 ? raw : null;
    }
    if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw)) {
        const n = Number(raw);
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}

function normalizeAdjustmentInput(body) {
    const input = body || {};

    const obatId = parsePositiveInt(input.obat_id);
    if (!obatId) throw stockLedgerError('Obat harus dipilih', 400);

    const quantityDelta = parseDelta(input.quantity_delta);
    if (quantityDelta === null) {
        throw stockLedgerError('Jumlah penyesuaian harus bilangan bulat selain 0', 400);
    }
    if (Math.abs(quantityDelta) > MAX_ABS_DELTA) {
        throw stockLedgerError('Jumlah penyesuaian terlalu besar', 400);
    }

    const reasonCategory = input.reason_category;
    if (!ADJUSTMENT_REASON_CATEGORIES.includes(reasonCategory) || reasonCategory === 'opname') {
        throw stockLedgerError('Kategori alasan tidak valid', 400);
    }

    if (reasonCategory === 'dipakai_poli_melinda' && quantityDelta > 0) {
        throw stockLedgerError('Alasan ini hanya untuk pengurangan stok', 400);
    }

    const reasonNote = typeof input.reason_note === 'string' ? input.reason_note.trim() : '';
    if (!reasonNote || reasonNote.length > 1000) {
        throw stockLedgerError('Catatan alasan wajib diisi (maksimal 1000 karakter)', 400);
    }

    const hasBatch = input.batch_id !== undefined && input.batch_id !== null && input.batch_id !== '';
    let batchId = null;
    if (hasBatch) {
        if (quantityDelta > 0) {
            throw stockLedgerError('Batch hanya bisa dipilih untuk pengurangan stok', 400);
        }
        batchId = parsePositiveInt(input.batch_id);
        if (!batchId) throw stockLedgerError('Batch tidak ditemukan untuk obat ini', 400);
    }
    if (reasonCategory === 'kedaluwarsa' && !batchId) {
        throw stockLedgerError('Pilih batch untuk obat kedaluwarsa', 400);
    }

    return { obatId, batchId, quantityDelta, reasonCategory, reasonNote };
}

function nullableNumber(value) {
    return value === null || value === undefined ? null : Number(value);
}

// Must stay idempotent: the drug-audit route maps listed rows through it a second time.
function toRequestView(row) {
    const unitValue = differenceUnitValue({
        salePrice: row.sale_price,
        defaultCostPrice: row.default_cost_price,
        latestBatchCost: row.latest_batch_cost
    });
    const delta = Number(row.quantity_delta);
    const pendingBillQty = nullableNumber(row.pending_bill_qty);
    const draftSaleQty = nullableNumber(row.draft_sale_qty);
    // Stock written down after the count. A sale recorded late (goods that left the shelf before
    // the count) is already inside the difference, so approving would subtract it twice.
    const fromCount = row.source === 'opname' && row.counted_qty !== null && row.counted_qty !== undefined;
    const outAfterCount = fromCount ? nullableNumber(row.out_after_count) : null;
    const inAfterCount = fromCount ? nullableNumber(row.in_after_count) : null;
    const currentStock = nullableNumber(row.current_stock);
    // Tanggungan petugas: default amount (purchase cost), ceiling (selling price), total recorded.
    const liability = liabilityFigures(row);
    return {
        ...row,
        liability_total: Number(row.liability_total || 0),
        liability_suggested: liability.suggested,
        liability_cap: liability.cap,
        pending_bill_qty: pendingBillQty,
        pending_bill_count: nullableNumber(row.pending_bill_count),
        draft_sale_qty: draftSaleQty,
        counted_qty: nullableNumber(row.counted_qty),
        opname_session_id: nullableNumber(row.opname_session_id),
        other_pending_count: Number(row.other_pending_count || 0),
        maybe_unbilled: delta < 0 && -delta <= (pendingBillQty || 0) + (draftSaleQty || 0),
        value: delta * unitValue,
        out_after_count: outAfterCount,
        in_after_count: inAfterCount,
        stock_if_approved: currentStock === null ? null : currentStock + delta,
        stock_matches_count: Boolean(fromCount && row.status === 'pending' && delta !== 0
            && ((outAfterCount || 0) > 0 || (inAfterCount || 0) > 0)
            && currentStock !== null && currentStock === Number(row.counted_qty)),
        is_stale: row.status === 'pending' && Number(row.age_days) > STALE_REQUEST_DAYS
    };
}

async function createAdjustmentRequest(body, actor) {
    const input = normalizeAdjustmentInput(body);

    const [obatRows] = await db.query('SELECT id, stock FROM obat WHERE id = ?', [input.obatId]);
    if (!obatRows || !obatRows[0]) {
        throw stockLedgerError('Obat tidak ditemukan', 404, 'OBAT_NOT_FOUND');
    }

    if (input.batchId) {
        const [batchRows] = await db.query(
            'SELECT id FROM obat_batches WHERE id = ? AND obat_id = ?',
            [input.batchId, input.obatId]
        );
        if (!batchRows || !batchRows[0]) {
            throw stockLedgerError('Batch tidak ditemukan untuk obat ini', 400);
        }
    }

    const [result] = await db.query(
        `INSERT INTO stock_adjustment_requests
         (obat_id, batch_id, quantity_delta, reason_category, reason_note, source,
          status, stock_at_request, requested_by_id, requested_by_name)
         VALUES (?, ?, ?, ?, ?, 'manual', 'pending', ?, ?, ?)`,
        [input.obatId, input.batchId, input.quantityDelta, input.reasonCategory,
            input.reasonNote, Number(obatRows[0].stock), actor.id, actor.name]
    );

    return { id: result.insertId, status: 'pending' };
}

async function listAdjustmentRequests({ status = 'pending', limit = 50, offset = 0 } = {}) {
    if (!LIST_STATUSES.includes(status)) {
        throw stockLedgerError('Status tidak valid', 400);
    }
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    const where = status === 'all' ? '' : 'WHERE sar.status = ?';
    const filterParams = status === 'all' ? [] : [status];

    const [rows] = await db.query(
        `SELECT sar.*,
                o.code, o.name, o.unit, o.stock AS current_stock, o.default_cost_price, o.price AS sale_price,
                b.batch_number,
                (SELECT ob.cost_price FROM obat_batches ob
                  WHERE ob.obat_id = sar.obat_id AND ob.cost_price > 0
                  ORDER BY ob.purchase_date DESC, ob.id DESC LIMIT 1) AS latest_batch_cost,
                DATEDIFF(NOW(), sar.requested_at) AS age_days,
                soi.pending_bill_qty, soi.pending_bill_count, soi.draft_sale_qty, soi.counted_qty,
                soi.session_id AS opname_session_id, soi.counted_at,
                (SELECT COALESCE(SUM(CASE WHEN m.quantity < 0 THEN -m.quantity ELSE 0 END), 0) FROM stock_movements m
                  WHERE soi.id IS NOT NULL AND m.obat_id = sar.obat_id
                    AND m.id > COALESCE(soi.anchor_movement_id, 0)) AS out_after_count,
                (SELECT COALESCE(SUM(CASE WHEN m.quantity > 0 THEN m.quantity ELSE 0 END), 0) FROM stock_movements m
                  WHERE soi.id IS NOT NULL AND m.obat_id = sar.obat_id
                    AND m.id > COALESCE(soi.anchor_movement_id, 0)) AS in_after_count,
                (SELECT COUNT(*) FROM stock_adjustment_requests other
                  WHERE other.obat_id = sar.obat_id AND other.status = 'pending'
                    AND other.id <> sar.id) AS other_pending_count,
                (SELECT COALESCE(SUM(sl.amount_idr), 0) FROM staff_liabilities sl
                  WHERE sl.adjustment_request_id = sar.id AND sl.status = 'active') AS liability_total
         FROM stock_adjustment_requests sar
         LEFT JOIN obat o ON o.id = sar.obat_id
         LEFT JOIN obat_batches b ON b.id = sar.batch_id
         LEFT JOIN stock_opname_items soi ON soi.id = sar.opname_item_id
         ${where}
         ORDER BY sar.requested_at DESC, sar.id DESC
         LIMIT ? OFFSET ?`,
        [...filterParams, safeLimit, safeOffset]
    );

    const [countRows] = await db.query(
        `SELECT COUNT(*) AS total
         FROM stock_adjustment_requests sar
         LEFT JOIN obat o ON o.id = sar.obat_id
         ${where}`,
        filterParams
    );

    return {
        rows: (rows || []).map(toRequestView),
        total: Number(countRows && countRows[0] ? countRows[0].total : 0)
    };
}

async function lockRequest(connection, id) {
    const [rows] = await connection.query(
        'SELECT * FROM stock_adjustment_requests WHERE id = ? FOR UPDATE',
        [id]
    );
    if (!rows || !rows[0]) {
        throw stockLedgerError('Pengajuan tidak ditemukan', 404, 'REQUEST_NOT_FOUND');
    }
    if (rows[0].status !== 'pending') {
        throw stockLedgerError('Pengajuan sudah diputuskan', 409, 'REQUEST_DECIDED');
    }
    return rows[0];
}

function cleanNote(note) {
    const trimmed = typeof note === 'string' ? note.trim() : '';
    return trimmed || null;
}

// A count of the same obat, saved but not yet submitted, that was counted LATER than this
// request's own count (isCountedLater: counted_at, then item id) measured the stock after it.
// Approving this one now would correct the same difference twice. An unsubmitted count that is
// EARLIER does not block: when it is submitted, this newer request already covers the obat.
async function assertNoNewerUnsubmittedCount(connection, request) {
    const ownItemId = request.opname_item_id === null || request.opname_item_id === undefined ? 0 : request.opname_item_id;
    const [ownRows] = await connection.query(
        'SELECT id, counted_at FROM stock_opname_items WHERE id = ?',
        [ownItemId]
    );
    const own = (ownRows && ownRows[0]) || { id: ownItemId, counted_at: null };
    const [rows] = await connection.query(
        `SELECT i.id, i.session_id, i.counted_at
         FROM stock_opname_items i
         JOIN stock_opname_sessions s ON s.id = i.session_id
         WHERE i.obat_id = ? AND i.counted_qty IS NOT NULL AND s.status = 'open'
           AND i.id <> ?`,
        [request.obat_id, ownItemId]
    );
    const newer = (rows || []).find((row) => isCountedLater(row, own));
    if (newer) {
        throw stockLedgerError(
            `Ada hitungan lebih baru untuk obat ini yang belum dikirim (sesi #${newer.session_id}). Tunggu sampai sesi itu dikirim.`,
            409,
            'NEWER_COUNT_PENDING'
        );
    }
}

async function approveAdjustmentRequest(id, actor, decisionNote) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const request = await lockRequest(connection, id);

        const applied = await StockLedgerService.applyAdjustmentInTransaction(connection, {
            requestId: request.id,
            obatId: request.obat_id,
            batchId: request.batch_id,
            quantityDelta: request.quantity_delta,
            reasonCategory: request.reason_category,
            actorName: actor.name
        });

        // Checked while applyAdjustmentInTransaction holds the obat row lock, which saveItemCount
        // also takes before writing a count, so the two serialize. Throwing rolls back everything.
        if (request.source === 'opname') {
            await assertNoNewerUnsubmittedCount(connection, request);
        }

        await connection.query(
            `UPDATE stock_adjustment_requests
             SET status = 'approved', stock_at_decision = ?, decided_by_id = ?, decided_by_name = ?,
                 decided_at = NOW(), decision_note = ?, movement_ids = ?
             WHERE id = ?`,
            [applied.stockBefore, actor.id, actor.name, cleanNote(decisionNote),
                JSON.stringify(applied.movementIds), request.id]
        );
        await closeSessionOfItem(connection, request.opname_item_id);

        await connection.commit();
        cache.delPattern('obat:');

        return {
            id: request.id,
            status: 'approved',
            stockAfter: applied.stockAfter,
            movementIds: applied.movementIds
        };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function rejectAdjustmentRequest(id, actor, decisionNote) {
    const note = cleanNote(decisionNote);
    if (!note) {
        throw stockLedgerError('Catatan penolakan wajib diisi', 400);
    }

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const request = await lockRequest(connection, id);

        const [obatRows] = await connection.query('SELECT stock FROM obat WHERE id = ?', [request.obat_id]);
        const stockNow = obatRows && obatRows[0] ? Number(obatRows[0].stock) : null;

        await connection.query(
            `UPDATE stock_adjustment_requests
             SET status = 'rejected', stock_at_decision = ?, decided_by_id = ?, decided_by_name = ?,
                 decided_at = NOW(), decision_note = ?
             WHERE id = ?`,
            [stockNow, actor.id, actor.name, note, request.id]
        );
        await closeSessionOfItem(connection, request.opname_item_id);

        await connection.commit();
        return { id: request.id, status: 'rejected' };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

const LATE_KLOP_NOTE = 'Klop setelah mutasi dicatat';

function signed(n) {
    return n > 0 ? `+${n}` : String(n);
}

// The approver states that stock written down after the count (a sale recorded late) had already
// left the shelf before it. The count then stands against the stock of now: the item's baseline
// (system_qty_at_count, anchor_movement_id) moves to now and the difference becomes
// counted - stock. Nothing left = closed as "Klop" (status rejected, no stock movement);
// otherwise the request stays pending with the new difference. Never writes stock.
async function reconcileLateMovements(id, actor) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const request = await lockRequest(connection, id);
        if (request.source !== 'opname' || !request.opname_item_id) {
            throw stockLedgerError('Hanya untuk pengajuan dari stok opname.', 409, 'NOT_OPNAME_REQUEST');
        }
        const obat = await StockLedgerService.lockObatRow(connection, request.obat_id);
        const [itemRows] = await connection.query(
            'SELECT id, counted_qty, system_qty_at_count, anchor_movement_id FROM stock_opname_items WHERE id = ? FOR UPDATE',
            [request.opname_item_id]
        );
        const item = itemRows && itemRows[0];
        if (!item || item.counted_qty === null || item.counted_qty === undefined) {
            throw stockLedgerError('Hitungan untuk pengajuan ini tidak ditemukan.', 409, 'COUNT_NOT_FOUND');
        }
        await assertNoNewerUnsubmittedCount(connection, request);

        const anchor = item.anchor_movement_id === null || item.anchor_movement_id === undefined ? 0 : Number(item.anchor_movement_id);
        const [movedRows] = await connection.query(
            `SELECT COALESCE(SUM(CASE WHEN quantity < 0 THEN -quantity ELSE 0 END), 0) AS out_qty,
                    COALESCE(SUM(CASE WHEN quantity > 0 THEN quantity ELSE 0 END), 0) AS in_qty,
                    MAX(id) AS last_id
             FROM stock_movements WHERE obat_id = ? AND id > ?`,
            [request.obat_id, anchor]
        );
        const moved = (movedRows && movedRows[0]) || {};
        const outQty = Number(moved.out_qty) || 0;
        const inQty = Number(moved.in_qty) || 0;
        if (outQty <= 0 && inQty <= 0) {
            throw stockLedgerError('Tidak ada mutasi setelah hitungan.', 409, 'NO_LATE_MOVEMENT');
        }

        const stockNow = Number(obat.stock);
        const previousDelta = Number(request.quantity_delta);
        const quantityDelta = Number(item.counted_qty) - stockNow;
        const movedText = [outQty > 0 ? `keluar ${outQty}` : '', inQty > 0 ? `masuk ${inQty}` : ''].filter(Boolean).join(', ');
        const note = `Mutasi setelah hitungan (${movedText}) dinyatakan terjadi sebelum hitungan oleh ${actor.name}. Selisih ${signed(previousDelta)} menjadi ${signed(quantityDelta)}.`;

        await connection.query(
            'UPDATE stock_opname_items SET system_qty_at_count = ?, anchor_movement_id = ? WHERE id = ?',
            [stockNow, moved.last_id, item.id]
        );

        if (quantityDelta === 0) {
            await connection.query(
                `UPDATE stock_adjustment_requests
                 SET status = 'rejected', stock_at_decision = ?, decided_by_id = ?, decided_by_name = ?,
                     decided_at = NOW(), decision_note = ?
                 WHERE id = ?`,
                [stockNow, actor.id, actor.name, `${LATE_KLOP_NOTE}. ${note}`.slice(0, 1000), request.id]
            );
            await closeSessionOfItem(connection, request.opname_item_id);
        } else {
            await connection.query(
                'UPDATE stock_adjustment_requests SET quantity_delta = ?, stock_at_request = ?, reason_note = ? WHERE id = ?',
                [quantityDelta, stockNow, `${request.reason_note || ''} | ${note}`.slice(0, 1000), request.id]
            );
        }

        await connection.commit();
        logger.info('Late movements declared before the count', {
            requestId: request.id, obatId: request.obat_id, previousDelta, quantityDelta, outQty, inQty, by: actor.id
        });
        return { id: request.id, status: quantityDelta === 0 ? 'matched' : 'pending', previousDelta, quantityDelta, stockNow };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    LATE_KLOP_NOTE,
    reconcileLateMovements,
    STALE_REQUEST_DAYS,
    actorFromRequest,
    normalizeAdjustmentInput,
    toRequestView,
    createAdjustmentRequest,
    listAdjustmentRequests,
    approveAdjustmentRequest,
    rejectAdjustmentRequest
};
