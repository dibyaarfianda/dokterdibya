'use strict';

// Rapikan Batch (spec 2026-12-16-batch-repair-design.md): the doctor applies a count's expiry
// split to obat_batches so that the batch total equals obat.stock. This service never writes
// obat.stock, never writes stock_movements and never deletes an obat_batches row.
const db = require('../db');
const cache = require('../utils/cache');
const { lockObatRow, stockLedgerError, effectiveUnitCost } = require('./StockLedgerService');
const { isCountedLater } = require('./StockOpnameCountService');
const { formatDateLocal } = require('../utils/date');

const STALE = 'Rincian ini sudah tidak berlaku. Muat ulang.';
const REQUEST_PENDING = 'Putuskan dulu selisih hitungan ini.';
const REQUEST_REJECTED = 'Selisih hitungan ini ditolak. Hitung ulang obat ini.';
const NEWER_OPEN_COUNT = 'Ada hitungan lebih baru untuk obat ini yang belum dikirim.';
const INCOMING_AFTER_COUNT = 'Ada barang masuk setelah hitungan. Hitung ulang obat ini.';
const STOCK_MISMATCH = 'Hitungan sudah tidak sesuai stok. Hitung ulang obat ini.';
const NOT_FOUND = 'Rincian tidak ditemukan';
const SENT_STATUSES = ['submitted', 'closed'];
const ACTOR_MAX = 100;

// DATE values arrive as mysql2 Dates at WIB midnight or as strings; never toISOString().
function dateText(value) {
    if (value === null || value === undefined || value === '') return null;
    const text = value instanceof Date ? formatDateLocal(value) : String(value);
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

function monthKey(value) {
    const text = dateText(value);
    return text ? text.slice(0, 7) : null;
}

function byPurchaseThenId(a, b) {
    const left = dateText(a.purchase_date) || '';
    const right = dateText(b.purchase_date) || '';
    if (left !== right) return left < right ? -1 : 1;
    return Number(a.id) - Number(b.id);
}

// Pure. split: [{ quantity, expiry_date: 'YYYY-MM-DD'|null, batch_number }] (one row per expiry).
// What went out since the count is taken from the split, earliest expiry first, rows without
// expiry last. A split row reuses the oldest existing batch with the same expiry month (the
// counter only records a month); every other batch that is not 0 is set to 0.
function planBatchRepair({ split, outflowSinceCount, existingBatches, unitCost, itemId, today }) {
    const rows = (split || []).map((row, index) => ({
        index,
        quantity: Number(row.quantity),
        expiry_date: dateText(row.expiry_date),
        batch_number: row.batch_number || null
    }));
    const total = rows.reduce((sum, row) => sum + row.quantity, 0);
    let outflow = Number(outflowSinceCount) || 0;
    if (outflow < 0 || outflow > total) throw stockLedgerError(STOCK_MISMATCH, 409, 'BATCH_REPAIR_STALE');

    const deductionOrder = rows.slice().sort((a, b) => {
        if (a.expiry_date === b.expiry_date) return a.index - b.index;
        if (a.expiry_date === null) return 1;
        if (b.expiry_date === null) return -1;
        return a.expiry_date < b.expiry_date ? -1 : 1;
    });
    for (const row of deductionOrder) {
        if (outflow <= 0) break;
        const take = Math.min(row.quantity, outflow);
        row.quantity -= take;
        outflow -= take;
    }

    const existing = (existingBatches || []).slice().sort(byPurchaseThenId);
    const used = new Set();
    const keep = [];
    const create = [];
    for (const row of rows) {
        if (row.quantity <= 0) continue;
        const key = row.expiry_date ? row.expiry_date.slice(0, 7) : null;
        const match = existing.find((batch) => !used.has(Number(batch.id)) && monthKey(batch.expiry_date) === key);
        if (match) {
            used.add(Number(match.id));
            keep.push({ batchId: Number(match.id), quantity: row.quantity });
        } else {
            create.push({
                quantity: row.quantity,
                expiry_date: row.expiry_date,
                batch_number: row.batch_number,
                cost_price: unitCost,
                purchase_date: today,
                notes: `Perapian batch, hitungan #${itemId}`
            });
        }
    }
    const zero = existing
        .filter((batch) => !used.has(Number(batch.id)) && Number(batch.quantity_remaining) !== 0)
        .map((batch) => Number(batch.id));

    return { keep, create, zero };
}

function latestBatchCost(batches) {
    const priced = (batches || []).filter((batch) => Number(batch.cost_price) > 0).sort(byPurchaseThenId);
    return priced.length > 0 ? priced[priced.length - 1].cost_price : 0;
}

function batchView(batch) {
    return {
        id: Number(batch.id),
        batch_number: batch.batch_number || null,
        expiry_date: dateText(batch.expiry_date),
        purchase_date: dateText(batch.purchase_date),
        quantity_remaining: Number(batch.quantity_remaining),
        cost_price: Number(batch.cost_price)
    };
}

function newestCountId(rows) {
    let newest = null;
    for (const row of rows || []) {
        if (!newest || isCountedLater(row, newest)) newest = row;
    }
    return newest ? Number(newest.id) : null;
}

// Rules 2-5 of the spec and the plan, for one item. With locking=true the caller already holds
// the item row lock; this takes the obat row lock and the batch row locks first, so every plain
// read below (the transaction snapshot) is taken after the obat lock. Every writer of stock or
// counts of this obat takes the same obat lock, so those reads cannot be overtaken.
async function assess(connection, item, { locking }) {
    let obat;
    if (locking) {
        obat = await lockObatRow(connection, item.obat_id);
    } else {
        const [obatRows] = await connection.query(
            'SELECT id, code, name, unit, stock, default_cost_price FROM obat WHERE id = ?',
            [item.obat_id]
        );
        obat = obatRows && obatRows[0];
        if (!obat) return null;
    }

    const [batches] = await connection.query(
        `SELECT id, batch_number, purchase_date, expiry_date, quantity_remaining, cost_price
         FROM obat_batches
         WHERE obat_id = ?
         ORDER BY purchase_date ASC, id ASC${locking ? '\n         FOR UPDATE' : ''}`,
        [item.obat_id]
    );
    const [splitRows] = await connection.query(
        `SELECT quantity, expiry_date, batch_number
         FROM stock_opname_item_batches
         WHERE item_id = ?
         ORDER BY id`,
        [item.id]
    );
    const split = (splitRows || []).map((row) => ({
        quantity: Number(row.quantity),
        expiry_date: dateText(row.expiry_date),
        batch_number: row.batch_number || null
    }));

    const result = { obat, batches: batches || [], split, blocked: null, plan: null };
    const block = (text) => { result.blocked = text; return result; };

    if (locking) {
        // Rule 1: the newest sent count of the obat (counted_at, tie -> higher item id).
        const [sent] = await connection.query(
            `SELECT i.id, i.counted_at
             FROM stock_opname_items i
             JOIN stock_opname_sessions s ON s.id = i.session_id
             WHERE i.obat_id = ? AND i.counted_qty IS NOT NULL
               AND s.status IN ('submitted', 'closed')`,
            [item.obat_id]
        );
        if (newestCountId(sent) !== Number(item.id)) return block(STALE);
        if (split.length === 0 && Number(item.counted_qty) !== 0) return block(STALE);
    }

    // Rule 2: the own difference, if there is one, must be approved.
    const [requests] = await connection.query(
        `SELECT id, status
         FROM stock_adjustment_requests
         WHERE opname_item_id = ?
         ORDER BY id DESC`,
        [item.id]
    );
    const own = requests && requests[0];
    if (own && own.status === 'pending') return block(REQUEST_PENDING);
    if (own && own.status !== 'approved') return block(REQUEST_REJECTED);
    const ownRequestId = own ? Number(own.id) : null;

    // Rule 3: no newer count of the obat in an open session.
    const [openCounts] = await connection.query(
        `SELECT i.id, i.counted_at
         FROM stock_opname_items i
         JOIN stock_opname_sessions s ON s.id = i.session_id
         WHERE i.obat_id = ? AND i.counted_qty IS NOT NULL AND s.status = 'open'`,
        [item.obat_id]
    );
    if ((openCounts || []).some((row) => Number(row.id) !== Number(item.id) && isCountedLater(row, item))) {
        return block(NEWER_OPEN_COUNT);
    }

    // Rules 4 and 5: movements after the count-time anchor, the own approved difference excluded.
    const anchor = item.anchor_movement_id === null || item.anchor_movement_id === undefined ? 0 : Number(item.anchor_movement_id);
    const [movements] = await connection.query(
        `SELECT id, quantity, reference_type, reference_id
         FROM stock_movements
         WHERE obat_id = ? AND id > ?
         ORDER BY id`,
        [item.obat_id, anchor]
    );
    const isOwn = (m) => ownRequestId !== null
        && m.reference_type === 'stock_adjustment_request'
        && Number(m.reference_id) === ownRequestId;
    let outflow = 0;
    for (const movement of movements || []) {
        if (isOwn(movement)) continue;
        const quantity = Number(movement.quantity);
        if (quantity > 0) return block(INCOMING_AFTER_COUNT);
        if (quantity < 0) outflow -= quantity;
    }
    if (Number(obat.stock) !== Number(item.counted_qty) - outflow) return block(STOCK_MISMATCH);

    const unitCost = effectiveUnitCost({
        defaultCostPrice: obat.default_cost_price,
        latestBatchCost: latestBatchCost(result.batches)
    });
    try {
        result.plan = planBatchRepair({
            split,
            outflowSinceCount: outflow,
            existingBatches: result.batches,
            unitCost,
            itemId: item.id,
            today: formatDateLocal(new Date())
        });
    } catch (error) {
        if (error.statusCode === 409) return block(error.message);
        throw error;
    }
    return result;
}

async function inTransaction(work) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function lockItem(connection, itemId) {
    const [rows] = await connection.query(
        `SELECT i.id, i.session_id, i.obat_id, i.counted_qty, i.not_found, i.counted_at,
                i.anchor_movement_id, i.batch_repair_status, s.status AS session_status
         FROM stock_opname_items i
         JOIN stock_opname_sessions s ON s.id = i.session_id
         WHERE i.id = ?
         FOR UPDATE`,
        [itemId]
    );
    const item = rows && rows[0];
    if (!item) throw stockLedgerError(NOT_FOUND, 404, 'BATCH_REPAIR_NOT_FOUND');
    const decidable = item.batch_repair_status === null || item.batch_repair_status === undefined;
    if (!decidable || !SENT_STATUSES.includes(item.session_status)
        || item.counted_qty === null || item.counted_qty === undefined) {
        throw stockLedgerError(STALE, 409, 'BATCH_REPAIR_STALE');
    }
    return item;
}

function actorName(actor) {
    return String(actor.name || actor.id).slice(0, ACTOR_MAX);
}

async function applyRepair(itemId, actor) {
    const name = actorName(actor);
    const outcome = await inTransaction(async (connection) => {
        const item = await lockItem(connection, itemId);
        const assessed = await assess(connection, item, { locking: true });
        if (assessed.blocked) throw stockLedgerError(assessed.blocked, 409, 'BATCH_REPAIR_REFUSED');

        const { plan, batches, obat } = assessed;
        const after = new Map(batches.map((batch) => [Number(batch.id), batchView(batch)]));
        const writeQuantity = async (batchId, quantity) => {
            await connection.query(
                'UPDATE obat_batches SET quantity_remaining = ? WHERE id = ? AND obat_id = ?',
                [quantity, batchId, obat.id]
            );
            after.get(batchId).quantity_remaining = quantity;
        };
        for (const row of plan.keep) await writeQuantity(row.batchId, row.quantity);
        for (const batchId of plan.zero) await writeQuantity(batchId, 0);

        const created = [];
        for (const row of plan.create) {
            const [insert] = await connection.query(
                `INSERT INTO obat_batches
                 (obat_id, purchase_date, expiry_date, batch_number, cost_price, quantity_purchased, quantity_remaining, notes, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [obat.id, row.purchase_date, row.expiry_date, row.batch_number, row.cost_price,
                    row.quantity, row.quantity, row.notes, name]
            );
            created.push({
                id: Number(insert.insertId),
                batch_number: row.batch_number,
                expiry_date: row.expiry_date,
                purchase_date: row.purchase_date,
                quantity_remaining: row.quantity,
                cost_price: Number(row.cost_price)
            });
        }

        await connection.query(
            `INSERT INTO batch_repair_log (obat_id, opname_item_id, before_json, after_json, actor)
             VALUES (?, ?, ?, ?, ?)`,
            [obat.id, item.id, JSON.stringify(batches.map(batchView)),
                JSON.stringify([...after.values(), ...created]), name]
        );

        const [status] = await connection.query(
            `UPDATE stock_opname_items
             SET batch_repair_status = 'applied', batch_repair_at = NOW(), batch_repair_by = ?
             WHERE id = ? AND batch_repair_status IS NULL`,
            [name, item.id]
        );
        if (!status || status.affectedRows !== 1) throw stockLedgerError(STALE, 409, 'BATCH_REPAIR_STALE');

        return {
            item_id: Number(item.id),
            obat_id: Number(obat.id),
            kept: plan.keep.length,
            created: plan.create.length,
            zeroed: plan.zero.length
        };
    });
    cache.delPattern('obat:');
    return outcome;
}

async function ignoreRepair(itemId, actor) {
    return inTransaction(async (connection) => {
        const item = await lockItem(connection, itemId);
        const [status] = await connection.query(
            `UPDATE stock_opname_items
             SET batch_repair_status = 'ignored', batch_repair_at = NOW(), batch_repair_by = ?
             WHERE id = ? AND batch_repair_status IS NULL`,
            [actorName(actor), item.id]
        );
        if (!status || status.affectedRows !== 1) throw stockLedgerError(STALE, 409, 'BATCH_REPAIR_STALE');
        return { item_id: Number(item.id), status: 'ignored' };
    });
}

// Per obat, the newest sent count that has split rows (or counted 0, when some batch still holds
// a quantity) and is not applied or ignored yet. Read-only, one consistent snapshot.
async function listRepairCandidates() {
    const connection = await db.getConnection();
    try {
        await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        const [rows] = await connection.query(
            `SELECT i.id, i.obat_id, i.session_id, i.counted_qty, i.counted_at, i.anchor_movement_id
             FROM stock_opname_items i
             JOIN stock_opname_sessions s ON s.id = i.session_id
             LEFT JOIN obat o ON o.id = i.obat_id
             WHERE i.counted_qty IS NOT NULL AND s.status IN ('submitted', 'closed')
               AND i.batch_repair_status IS NULL
               AND (i.counted_qty = 0 OR EXISTS (SELECT 1 FROM stock_opname_item_batches b WHERE b.item_id = i.id))
             ORDER BY o.name, i.id`
        );
        const candidates = rows || [];
        const result = [];
        if (candidates.length > 0) {
            const obatIds = Array.from(new Set(candidates.map((row) => Number(row.obat_id))));
            const [sent] = await connection.query(
                `SELECT i.id, i.obat_id, i.counted_at
                 FROM stock_opname_items i
                 JOIN stock_opname_sessions s ON s.id = i.session_id
                 WHERE i.obat_id IN (?) AND i.counted_qty IS NOT NULL
                   AND s.status IN ('submitted', 'closed')`,
                [obatIds]
            );
            const newestByObat = new Map();
            for (const obatId of obatIds) {
                newestByObat.set(obatId, newestCountId((sent || []).filter((row) => Number(row.obat_id) === obatId)));
            }

            for (const item of candidates) {
                if (newestByObat.get(Number(item.obat_id)) !== Number(item.id)) continue;
                const assessed = await assess(connection, item, { locking: false });
                if (!assessed) continue;
                const { obat, batches, split, plan, blocked } = assessed;
                const holding = batches.filter((batch) => Number(batch.quantity_remaining) !== 0);
                if (split.length === 0 && holding.length === 0) continue;

                const byId = new Map(batches.map((batch) => [Number(batch.id), batch]));
                const proposed = plan
                    ? [
                        ...plan.keep.map((row) => {
                            const batch = byId.get(row.batchId);
                            return {
                                batch_id: row.batchId,
                                quantity: row.quantity,
                                expiry_date: dateText(batch.expiry_date),
                                batch_number: batch.batch_number || null
                            };
                        }),
                        ...plan.create.map((row) => ({
                            batch_id: null,
                            quantity: row.quantity,
                            expiry_date: row.expiry_date,
                            batch_number: row.batch_number
                        }))
                    ]
                    : split.map((row) => ({ batch_id: null, ...row }));

                result.push({
                    item_id: Number(item.id),
                    obat_id: Number(item.obat_id),
                    code: obat.code,
                    name: obat.name,
                    unit: obat.unit,
                    counted_qty: Number(item.counted_qty),
                    counted_at: item.counted_at,
                    session_id: Number(item.session_id),
                    stock: Number(obat.stock),
                    current_batches: holding.map(batchView),
                    proposed,
                    blocked_reason: blocked
                });
            }
        }
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    planBatchRepair,
    listRepairCandidates,
    applyRepair,
    ignoreRepair
};
