const crypto = require('crypto');
const db = require('../db');
const cache = require('../utils/cache');
const logger = require('../utils/logger');
const {
    parseWholeRupiah, oddPriceComparator, oddPriceMessage, loadPriceComparators
} = require('../utils/rupiah-price');
const { lockObatRow } = require('./StockLedgerService');

// Correction of a wrong batch purchase price. computeImpact works out every stored copy of the
// price that has to change; it only reads and does not lock, callers lock. A correction is
// requested by staff and applied, all copies in one transaction, when a doctor approves it.

const LIST_STATUSES = ['pending', 'approved', 'rejected', 'all'];
const REASON_MIN = 5;
const REASON_MAX = 1000;
const NOTE_MAX = 1000;
const PRICE_CHANGED_NOTE = 'harga batch sudah berubah';
const CANCELLED_NOTE = 'dibatalkan pengaju';

function correctionError(message, statusCode, code) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

// mysql2 returns DECIMAL as a string; all money arithmetic is in integer sen.
const toSen = (value) => Math.round(Number(value) * 100);
// A missing price is never a match (Number(null) is 0).
const hasCost = (value, sen) => value !== null && value !== undefined && toSen(value) === sen;
const ascending = (ids) => ids.map(Number).sort((a, b) => a - b);
// Stock coming into the batch in the first place: a purchase, or the adjustment that added it.
const isInboundOrigin = (m) => m.movement_type === 'purchase' || (m.movement_type === 'adjustment' && m.quantity > 0);

function summarizeMovements(movements) {
    const groups = new Map();
    for (const { movement_type, reference_type, quantity } of movements) {
        const key = JSON.stringify([movement_type, reference_type]);
        const group = groups.get(key) || { movement_type, reference_type, count: 0, quantity: 0 };
        group.count += 1;
        group.quantity += quantity;
        groups.set(key, group);
    }
    return [...groups.values()];
}

// Units each obat_sales row took from the batch, as a positive number.
function unitsPerSale(movements) {
    const units = new Map();
    for (const movement of movements) {
        if (movement.movement_type !== 'sale' || movement.reference_type !== 'obat_sale') continue;
        const saleId = Number(movement.reference_id);
        units.set(saleId, (units.get(saleId) || 0) - movement.quantity);
    }
    return units;
}

const parseAllocations = (value) => (typeof value === 'string' ? JSON.parse(value) : (value || []));
// An allocation of a billing return that carries this batch at the old price.
const isOldAllocation = (a, batchId, oldSen) => Number(a.batch_id) === batchId && hasCost(a.cost_price, oldSen);

function countAllocations(stockAllocations, batchId, oldSen) {
    return parseAllocations(stockAllocations).filter((a) => isOldAllocation(a, batchId, oldSen)).length;
}

function fingerprintOf({ batchId, oldSen, newSen, movements, sales, returns, defaultCostFollows }) {
    const payload = JSON.stringify({
        batch_id: batchId,
        old: (oldSen / 100).toFixed(2),
        new: newSen / 100,
        movements: ascending(movements.map((m) => m.id)),
        sales: ascending(sales.map((s) => s.id)),
        returns: ascending(returns.map((r) => r.id)),
        default_cost_follows: defaultCostFollows
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
}

async function computeImpact(connection, batchId, newCost) {
    const [[batch]] = await connection.query(
        `SELECT b.id, b.obat_id, b.batch_number, b.invoice_number, b.quantity_remaining, b.cost_price,
                o.name AS obat_name, o.unit, o.default_cost_price
         FROM obat_batches b
         JOIN obat o ON o.id = b.obat_id
         WHERE b.id = ?`,
        [batchId]
    );
    if (!batch) throw correctionError('Batch tidak ditemukan.', 404, 'BATCH_NOT_FOUND');

    const oldSen = toSen(batch.cost_price);
    const newSen = toSen(newCost);
    if (newSen === oldSen) throw correctionError('Harga baru sama dengan harga sekarang.', 400, 'SAME_COST');
    const diffSen = newSen - oldSen;
    const warnings = [];

    const [allMovements] = await connection.query(
        `SELECT id, movement_type, reference_type, reference_id, quantity, cost_price
         FROM stock_movements
         WHERE batch_id = ?
         ORDER BY id`,
        [batch.id]
    );
    const movements = [];
    const otherCostIds = [];
    for (const { cost_price, ...movement } of allMovements) {
        if (hasCost(cost_price, oldSen)) movements.push({ ...movement, quantity: Number(movement.quantity) });
        else otherCostIds.push(movement.id);
    }
    if (otherCostIds.length) {
        warnings.push({
            code: 'MOVEMENT_OTHER_COST',
            message: 'Sebagian pergerakan stok batch ini tercatat dengan harga lain dan tidak akan diubah.',
            ids: otherCostIds
        });
    }
    const unitsOut = movements
        .filter((m) => !isInboundOrigin(m))
        .reduce((sum, m) => sum - m.quantity, 0);

    const saleUnits = unitsPerSale(movements);
    const saleIds = ascending([...saleUnits.keys()]);
    let saleRows = [];
    if (saleIds.length) {
        [saleRows] = await connection.query('SELECT id, cost_total, status FROM obat_sales WHERE id IN (?)', [saleIds]);
    }
    // Sale confirmation commits the movements first and writes cost_total afterwards, so a draft
    // sale that already has movements is in progress: its totals are not there to correct yet.
    const draftSales = new Set(saleRows.filter((s) => s.status === 'draft').map((s) => Number(s.id)));
    const inProgressIds = saleIds.filter((id) => draftSales.has(id));
    if (inProgressIds.length) {
        warnings.push({
            code: 'SALE_IN_PROGRESS',
            message: 'Ada penjualan obat yang sedang dikonfirmasi.',
            ids: inProgressIds
        });
    }
    const costedSales = new Set(saleRows.filter((s) => s.cost_total !== null).map((s) => Number(s.id)));
    const sales = saleIds
        .filter((id) => !draftSales.has(id))
        .filter((id) => costedSales.has(id))
        .map((id) => ({ id, quantity: saleUnits.get(id), delta: (saleUnits.get(id) * diffSen) / 100 }));
    const uncostedIds = saleIds.filter((id) => !draftSales.has(id) && !costedSales.has(id));
    if (uncostedIds.length) {
        warnings.push({
            code: 'SALE_NO_COST_TOTAL',
            message: 'Sebagian penjualan tidak menyimpan total modal, jadi total modal dan labanya tidak diubah.',
            ids: uncostedIds
        });
    }

    const [returnRows] = await connection.query(
        'SELECT id, stock_allocations FROM sunday_clinic_billing_returns ORDER BY id'
    );
    const returns = returnRows
        .map((row) => ({ id: row.id, allocations: countAllocations(row.stock_allocations, batch.id, oldSen) }))
        .filter((row) => row.allocations > 0);

    const defaultCostFollows = hasCost(batch.default_cost_price, oldSen);
    const salesDeltaSen = sales.reduce((sum, s) => sum + s.quantity * diffSen, 0);
    // The inventory profit report (InventoryService getSummary / calculateProfit) costs only
    // 'sale' movements, of any reference type: write-offs and customer returns are not in it.
    const reportUnits = movements
        .filter((m) => m.movement_type === 'sale')
        .reduce((sum, m) => sum + Math.abs(m.quantity), 0);

    return {
        batch: {
            id: batch.id,
            obat_id: batch.obat_id,
            obat_name: batch.obat_name,
            unit: batch.unit,
            batch_number: batch.batch_number,
            invoice_number: batch.invoice_number,
            quantity_remaining: batch.quantity_remaining
        },
        old_cost: oldSen / 100,
        new_cost: newSen / 100,
        movements,
        movement_summary: summarizeMovements(movements),
        units_out: unitsOut,
        sales,
        returns,
        default_cost_follows: defaultCostFollows,
        hpp_delta: (unitsOut * diffSen) / 100,
        sales_cost_delta: salesDeltaSen / 100,
        // Subtracted from 0 so that nothing sold is 0, not -0.
        report_profit_delta: (0 - reportUnits * diffSen) / 100,
        warnings,
        fingerprint: fingerprintOf({
            batchId: batch.id, oldSen, newSen, movements, sales, returns, defaultCostFollows
        })
    };
}

// Commits what work() returns, rolls back what it throws.
async function inTransaction(work) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            logger.error('Batch cost correction rollback failed', { error: rollbackError.message });
        }
        throw error;
    } finally {
        connection.release();
    }
}

const VIEW_SELECT = `SELECT c.*, o.name AS obat_name, o.unit, b.batch_number, b.invoice_number,
        b.cost_price AS batch_cost_price
 FROM batch_cost_corrections c
 LEFT JOIN obat o ON o.id = c.obat_id
 LEFT JOIN obat_batches b ON b.id = c.batch_id`;

const parseJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value);

function toView({ batch_cost_price, ...row }) {
    return { ...row, impact_at_request: parseJson(row.impact_at_request), applied_json: parseJson(row.applied_json) };
}

async function loadView(connection, id) {
    const [[row]] = await connection.query(`${VIEW_SELECT} WHERE c.id = ?`, [id]);
    return toView(row);
}

async function oddPrice(connection, impact, price) {
    const comparators = await loadPriceComparators(connection, impact.batch.obat_id, impact.batch.id);
    return oddPriceComparator(price, comparators);
}

async function previewCorrection(batchId, newCost) {
    const price = parseWholeRupiah(newCost);
    return inTransaction(async (connection) => {
        const impact = await computeImpact(connection, batchId, price);
        return { ...impact, odd_price: await oddPrice(connection, impact, price) };
    });
}

function cleanReason(reason) {
    const trimmed = typeof reason === 'string' ? reason.trim() : '';
    if (trimmed.length < REASON_MIN || trimmed.length > REASON_MAX) {
        throw correctionError('Alasan wajib diisi (5-1000 karakter).', 400, 'INVALID_REASON');
    }
    return trimmed;
}

async function lockBatch(connection, batchId) {
    const [[batch]] = await connection.query(
        'SELECT id, cost_price FROM obat_batches WHERE id = ? FOR UPDATE',
        [batchId]
    );
    if (!batch) throw correctionError('Batch tidak ditemukan.', 404, 'BATCH_NOT_FOUND');
    return batch;
}

async function createCorrection(batchId, input, actor) {
    const { new_cost, reason, confirm_price } = input || {};
    const price = parseWholeRupiah(new_cost);
    const cleanedReason = cleanReason(reason);

    // Read before the transaction: a plain read inside it would fix the snapshot before the locks.
    const [[target]] = await db.query('SELECT obat_id FROM obat_batches WHERE id = ?', [batchId]);
    if (!target) throw correctionError('Batch tidak ditemukan.', 404, 'BATCH_NOT_FOUND');

    return inTransaction(async (connection) => {
        await lockObatRow(connection, target.obat_id);
        const batch = await lockBatch(connection, batchId);

        // Not FOR UPDATE: approval locks a request before its batch, so that would invert the order.
        const [pending] = await connection.query(
            "SELECT id FROM batch_cost_corrections WHERE batch_id = ? AND status = 'pending' LIMIT 1",
            [batch.id]
        );
        if (pending.length) {
            throw correctionError('Batch ini sudah punya pengajuan koreksi yang menunggu.', 409, 'CORRECTION_PENDING');
        }

        const impact = await computeImpact(connection, batch.id, price);
        const odd = confirm_price === true ? null : await oddPrice(connection, impact, price);
        if (odd) {
            const error = correctionError(oddPriceMessage(price, odd), 409, 'PRICE_OUT_OF_RANGE');
            error.data = { comparator: { label: odd.label, cost: odd.cost } };
            throw error;
        }

        const [result] = await connection.query(
            `INSERT INTO batch_cost_corrections
             (batch_id, obat_id, old_cost, new_cost, reason, status, impact_at_request,
              requested_by_id, requested_by_name)
             VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
            [batch.id, impact.batch.obat_id, impact.old_cost, impact.new_cost, cleanedReason,
                JSON.stringify(impact), actor.id, actor.name]
        );
        return loadView(connection, result.insertId);
    });
}

async function listCorrections({ status = 'pending', limit = 50, offset = 0 } = {}) {
    if (!LIST_STATUSES.includes(status)) {
        throw correctionError('Status tidak valid', 400, 'INVALID_STATUS');
    }
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
    const where = status === 'all' ? '' : 'WHERE c.status = ?';
    const filterParams = status === 'all' ? [] : [status];

    return inTransaction(async (connection) => {
        const [found] = await connection.query(
            `${VIEW_SELECT} ${where} ORDER BY c.requested_at DESC, c.id DESC LIMIT ? OFFSET ?`,
            [...filterParams, safeLimit, safeOffset]
        );
        const [[count]] = await connection.query(
            `SELECT COUNT(*) AS total FROM batch_cost_corrections c ${where}`,
            filterParams
        );

        const rows = [];
        for (const row of found) {
            const view = toView(row);
            if (row.status === 'pending') {
                // Checked first: computeImpact rejects a batch that already has the new price.
                if (hasCost(row.batch_cost_price, toSen(row.old_cost))) {
                    view.current_impact = await computeImpact(connection, row.batch_id, row.new_cost);
                } else {
                    view.current_impact = null;
                    view.stale = true;
                }
            }
            rows.push(view);
        }
        return { rows, total: Number(count.total) };
    });
}

async function lockCorrection(connection, id) {
    const [[request]] = await connection.query(
        'SELECT * FROM batch_cost_corrections WHERE id = ? FOR UPDATE',
        [id]
    );
    if (!request) throw correctionError('Pengajuan koreksi tidak ditemukan.', 404, 'CORRECTION_NOT_FOUND');
    return request;
}

function assertPending(request) {
    if (request.status !== 'pending') {
        throw correctionError('Pengajuan sudah diputuskan', 409, 'ALREADY_DECIDED');
    }
}

function expectRows(result, expected) {
    if (result.affectedRows !== expected) {
        const error = correctionError('Jumlah baris yang berubah tidak sesuai. Koreksi dibatalkan.', 500, 'APPLY_MISMATCH');
        // For the error log; the routes do not send the data of a 500.
        error.data = { expected, actual: result.affectedRows };
        throw error;
    }
}

async function decide(connection, id, status, actor, note, applied = null) {
    const cleaned = typeof note === 'string' ? note.trim().slice(0, NOTE_MAX) : '';
    const setApplied = applied ? 'applied_json = ?, ' : '';
    const [result] = await connection.query(
        `UPDATE batch_cost_corrections
         SET status = '${status}', ${setApplied}decided_by_id = ?, decided_by_name = ?,
             decided_at = NOW(), decision_note = ?
         WHERE id = ? AND status = 'pending'`,
        [...(applied ? [JSON.stringify(applied)] : []), actor.id, actor.name, cleaned || null, id]
    );
    expectRows(result, 1);
}

// Current values of the sale and return rows about to change, locked until commit.
async function lockAffectedRows(connection, impact) {
    let sales = [];
    if (impact.sales.length) {
        [sales] = await connection.query(
            'SELECT id, cost_total, profit FROM obat_sales WHERE id IN (?) ORDER BY id FOR UPDATE',
            [impact.sales.map((s) => s.id)]
        );
    }
    let returns = [];
    if (impact.returns.length) {
        // As text, so the UPDATE can compare the column with exactly what was read.
        [returns] = await connection.query(
            `SELECT id, CAST(stock_allocations AS CHAR) AS stock_allocations
             FROM sunday_clinic_billing_returns WHERE id IN (?) ORDER BY id FOR UPDATE`,
            [impact.returns.map((r) => r.id)]
        );
    }
    expectRows({ affectedRows: sales.length }, impact.sales.length);
    expectRows({ affectedRows: returns.length }, impact.returns.length);
    return { sales, returns };
}

// Before and after of every value the approval changes.
function buildApplied(impact, rows) {
    const { old_cost: before, new_cost: after } = impact;
    const oldSen = toSen(before);
    const money = (value, deltaSen) => (value === null ? null : (toSen(value) + deltaSen) / 100);
    const saleRows = new Map(rows.sales.map((row) => [Number(row.id), row]));

    const sales = impact.sales.map(({ id, delta }) => {
        const row = saleRows.get(id);
        return {
            id,
            cost_total_before: money(row.cost_total, 0),
            cost_total_after: money(row.cost_total, toSen(delta)),
            profit_before: money(row.profit, 0),
            profit_after: money(row.profit, -toSen(delta))
        };
    });
    const returns = rows.returns.map((row) => {
        const allocations = parseAllocations(row.stock_allocations);
        return {
            id: row.id,
            before: allocations,
            after: allocations.map((a) => (isOldAllocation(a, impact.batch.id, oldSen) ? { ...a, cost_price: after } : a))
        };
    });

    return {
        batch: { id: impact.batch.id, before, after },
        movements: impact.movements.map((m) => ({ id: m.id, before, after })),
        sales,
        returns,
        default_cost: impact.default_cost_follows ? { before, after } : null
    };
}

// Every UPDATE is guarded on the old value and must change exactly the rows it was computed for.
async function applyUpdates(connection, impact, applied, rows) {
    const { old_cost: before, new_cost: after } = impact;
    const update = async (expected, sql, params) => {
        const [result] = await connection.query(sql, params);
        expectRows(result, expected);
    };

    await update(1, 'UPDATE obat_batches SET cost_price = ? WHERE id = ? AND cost_price = ?',
        [after, impact.batch.id, before]);
    if (impact.movements.length) {
        await update(impact.movements.length,
            'UPDATE stock_movements SET cost_price = ? WHERE id IN (?) AND cost_price = ?',
            [after, impact.movements.map((m) => m.id), before]);
    }
    const deltas = new Map(impact.sales.map((s) => [s.id, s.delta]));
    for (const sale of applied.sales) {
        const delta = deltas.get(sale.id);
        await update(1,
            `UPDATE obat_sales SET cost_total = cost_total + ?, profit = profit - ?
             WHERE id = ? AND cost_total = ? AND profit <=> ?`,
            [delta, delta, sale.id, sale.cost_total_before, sale.profit_before]);
    }
    const originals = new Map(rows.returns.map((row) => [row.id, row.stock_allocations]));
    for (const entry of applied.returns) {
        // The impact counted these allocations; the locked row must still hold as many.
        const changed = entry.after.filter((a, i) => a !== entry.before[i]).length;
        expectRows({ affectedRows: changed }, impact.returns.find((r) => r.id === entry.id).allocations);
        await update(1,
            'UPDATE sunday_clinic_billing_returns SET stock_allocations = ? WHERE id = ? AND stock_allocations = ?',
            [JSON.stringify(entry.after), entry.id, originals.get(entry.id)]);
    }
    if (applied.default_cost) {
        await update(1, 'UPDATE obat SET default_cost_price = ? WHERE id = ? AND default_cost_price = ?',
            [after, impact.batch.obat_id, before]);
    }
}

async function approveCorrection(id, actor, { fingerprint, decision_note } = {}) {
    let batchId;
    const outcome = await inTransaction(async (connection) => {
        // Locks first, in this order; the first plain read after them fixes the snapshot, so a sale
        // committed while waiting is seen.
        const request = await lockCorrection(connection, id);
        assertPending(request);
        if (!actor.isDoctor && String(request.requested_by_id) === String(actor.id)) {
            throw correctionError('Permintaan Anda sendiri harus disetujui dokter.', 403, 'SELF_APPROVAL');
        }
        batchId = request.batch_id;
        await lockObatRow(connection, request.obat_id);
        const batch = await lockBatch(connection, request.batch_id);

        if (!hasCost(batch.cost_price, toSen(request.old_cost))) {
            await decide(connection, request.id, 'rejected', actor, PRICE_CHANGED_NOTE);
            // Returned, not thrown: the rejection has to be committed.
            return { priceChanged: true };
        }

        const impact = await computeImpact(connection, request.batch_id, request.new_cost);
        if (impact.warnings.some((w) => w.code === 'SALE_IN_PROGRESS')) {
            throw correctionError(
                'Ada penjualan obat yang sedang dikonfirmasi. Coba lagi sebentar.', 409, 'SALE_IN_PROGRESS');
        }
        if (impact.fingerprint !== fingerprint) {
            const error = correctionError(
                'Dampak koreksi sudah berubah. Periksa lagi sebelum menyetujui.', 409, 'IMPACT_CHANGED');
            error.data = { impact };
            throw error;
        }

        const rows = await lockAffectedRows(connection, impact);
        const applied = buildApplied(impact, rows);
        await applyUpdates(connection, impact, applied, rows);
        await decide(connection, request.id, 'approved', actor, decision_note, applied);
        // Read before the commit, so a failed read cannot report an error on an applied correction.
        return { view: await loadView(connection, request.id) };
    }).catch((error) => {
        if (error.code === 'APPLY_MISMATCH') error.data = { ...error.data, batchId };
        throw error;
    });

    if (outcome.priceChanged) {
        throw correctionError('Harga batch sudah berubah. Pengajuan ditolak otomatis.', 409, 'BATCH_COST_CHANGED');
    }
    cache.delPattern('obat:');
    return outcome.view;
}

async function rejectCorrection(id, actor, decisionNote) {
    return inTransaction(async (connection) => {
        const request = await lockCorrection(connection, id);
        assertPending(request);
        await decide(connection, request.id, 'rejected', actor, decisionNote);
        return loadView(connection, request.id);
    });
}

async function cancelCorrection(id, actor) {
    return inTransaction(async (connection) => {
        const request = await lockCorrection(connection, id);
        if (String(request.requested_by_id) !== String(actor.id)) {
            throw correctionError('Hanya pengaju yang bisa membatalkan.', 403, 'NOT_REQUESTER');
        }
        assertPending(request);
        await decide(connection, request.id, 'rejected', actor, CANCELLED_NOTE);
        return loadView(connection, request.id);
    });
}

module.exports = {
    computeImpact,
    previewCorrection,
    createCorrection,
    listCorrections,
    approveCorrection,
    rejectCorrection,
    cancelCorrection
};
