const crypto = require('crypto');
const db = require('../db');
const logger = require('../utils/logger');
const { stockLedgerError } = require('./StockLedgerService');
const Selection = require('./StockOpnameSelection');
const {
    DOCTOR_CHECK_DEFAULT,
    RISK_DIFF_DAYS,
    RISK_TOP_OUT_COUNT,
    RISK_TOP_OUT_DAYS
} = require('../constants/stockOpname');

const randomInt = (max) => crypto.randomInt(max);

const SYSTEM_ACTOR = { id: null, name: 'Sistem' };
const DOCTOR_PICK_MAX = 50;

function parsePositiveInt(raw) {
    const n = typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : raw;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function toIds(rows, column) {
    return (rows || []).map((row) => Number(row[column]));
}

function mondayOf(date) {
    const dayNum = (date.getDay() + 6) % 7;
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() - dayNum);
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

// kind/status come only from code in this file, never from a request.
async function insertSession(connection, { kind, status, doctorOnly, weekKey = null, opensAt, deadlineAt, actor }) {
    const columns = ['kind', 'status', 'doctor_only', 'opens_at', 'deadline_at', 'created_by_id', 'created_by_name'];
    const values = [`'${kind}'`, `'${status}'`, doctorOnly ? '1' : '0', '?', '?', '?', '?'];
    const params = [opensAt, deadlineAt, actor.id === null || actor.id === undefined ? null : String(actor.id), actor.name || null];
    if (weekKey) {
        columns.push('week_key');
        values.push('?');
        params.push(weekKey);
    }
    const [result] = await connection.query(
        `INSERT INTO stock_opname_sessions (${columns.join(', ')}) VALUES (${values.join(', ')})`,
        params
    );
    return result.insertId;
}

async function insertItems(connection, sessionId, items) {
    if (!items.length) return;
    await connection.query(
        'INSERT INTO stock_opname_items (session_id, obat_id, selection_reason) VALUES ?',
        [items.map((item) => [sessionId, item.obatId, item.reason])]
    );
}

async function loadActiveIds(executor) {
    const [rows] = await executor.query('SELECT id FROM obat WHERE is_active = 1');
    return toIds(rows, 'id');
}

async function loadRiskIds(executor = db) {
    const [diffRows] = await executor.query(
        `SELECT DISTINCT obat_id FROM stock_opname_items
         WHERE counted_qty IS NOT NULL AND counted_qty <> system_qty_at_count
           AND counted_at >= NOW() - INTERVAL ${Number(RISK_DIFF_DAYS)} DAY`
    );
    const [topRows] = await executor.query(
        `SELECT obat_id FROM stock_movements
         WHERE movement_type = 'sale' AND created_at >= NOW() - INTERVAL ${Number(RISK_TOP_OUT_DAYS)} DAY
         GROUP BY obat_id ORDER BY SUM(-quantity) DESC LIMIT ${Number(RISK_TOP_OUT_COUNT)}`
    );
    return Array.from(new Set([...toIds(diffRows, 'obat_id'), ...toIds(topRows, 'obat_id')]));
}

async function selectSpotItems(executor) {
    const activeIds = await loadActiveIds(executor);
    const riskIds = await loadRiskIds(executor);
    return Selection.pickSpotItems({ activeIds, riskIds, randomInt });
}

async function ensureWeeklySpotSession(now) {
    const weekKey = Selection.weekKeyFor(now);
    const opensAt = Selection.randomOpensAt(mondayOf(now), randomInt);
    const deadlineAt = Selection.deadlineFor(opensAt);
    const [result] = await db.query(
        `INSERT IGNORE INTO stock_opname_sessions
         (kind, status, doctor_only, week_key, opens_at, deadline_at, created_by_name)
         VALUES ('spot', 'scheduled', 0, ?, ?, ?, ?)`,
        [weekKey, opensAt, deadlineAt, SYSTEM_ACTOR.name]
    );
    return result.affectedRows === 1 ? { created: true, id: result.insertId } : { created: false };
}

async function openDueSessions(now) {
    const [due] = await db.query(
        `SELECT id FROM stock_opname_sessions
         WHERE status = 'scheduled' AND opens_at <= ? ORDER BY opens_at`,
        [now]
    );
    let opened = 0;
    for (const row of due) {
        const didOpen = await inTransaction(async (connection) => {
            const [update] = await connection.query(
                `UPDATE stock_opname_sessions SET status = 'open'
                 WHERE id = ? AND status = 'scheduled'`,
                [row.id]
            );
            if (update.affectedRows !== 1) return false;
            await insertItems(connection, row.id, await selectSpotItems(connection));
            return true;
        });
        if (didOpen) opened += 1;
    }
    return { opened };
}

async function markMissedSessions(now) {
    const [result] = await db.query(
        `UPDATE stock_opname_sessions SET status = 'missed'
         WHERE kind = 'spot' AND status = 'open' AND deadline_at < ?`,
        [now]
    );
    if (result.affectedRows > 0) logger.warn(`Stock opname: ${result.affectedRows} cek acak terlewat`);
    return { missed: result.affectedRows };
}

async function createSpotNow(actor, now = new Date()) {
    const weekKey = Selection.weekKeyFor(now);
    return inTransaction(async (connection) => {
        const [existing] = await connection.query(
            `SELECT id FROM stock_opname_sessions
             WHERE kind = 'spot' AND week_key = ? AND status NOT IN ('missed', 'cancelled')
             FOR UPDATE`,
            [weekKey]
        );
        if (existing.length > 0) throw stockLedgerError('Cek acak minggu ini sudah ada', 409);

        const id = await insertSession(connection, {
            kind: 'spot', status: 'open', doctorOnly: false,
            opensAt: now, deadlineAt: Selection.deadlineFor(now), actor
        });
        await insertItems(connection, id, await selectSpotItems(connection));
        return { id };
    });
}

async function createFullSession({ deadlineAt } = {}, actor, now = new Date()) {
    const deadline = deadlineAt instanceof Date ? deadlineAt : new Date(deadlineAt);
    if (Number.isNaN(deadline.getTime())) throw stockLedgerError('Batas waktu tidak valid', 400);
    if (deadline.getTime() <= new Date(now).getTime()) throw stockLedgerError('Batas waktu harus setelah sekarang', 400);

    return inTransaction(async (connection) => {
        const [open] = await connection.query(
            `SELECT id FROM stock_opname_sessions
             WHERE kind = 'full' AND status = 'open' FOR UPDATE`
        );
        if (open.length > 0) throw stockLedgerError('Masih ada hitung penuh yang belum selesai', 409);

        const id = await insertSession(connection, {
            kind: 'full', status: 'open', doctorOnly: false,
            opensAt: now, deadlineAt: deadline, actor
        });
        const activeIds = await loadActiveIds(connection);
        await insertItems(connection, id, activeIds.map((obatId) => ({ obatId, reason: 'full' })));
        return { id };
    });
}

async function createDoctorSession({ obatIds, count } = {}, actor, now = new Date()) {
    let picked;
    if (obatIds !== undefined && obatIds !== null) {
        const ids = Array.from(new Set((Array.isArray(obatIds) ? obatIds : []).map(parsePositiveInt)));
        if (ids.length === 0 || ids.some((id) => id === null) || ids.length > DOCTOR_PICK_MAX) {
            throw stockLedgerError('Pilihan obat tidak valid', 400);
        }
        picked = ids;
    } else {
        const wanted = count === undefined || count === null ? DOCTOR_CHECK_DEFAULT : parsePositiveInt(count);
        if (wanted === null || wanted > DOCTOR_PICK_MAX) {
            throw stockLedgerError('Jumlah obat harus 1 sampai 50', 400);
        }
        picked = wanted;
    }

    return inTransaction(async (connection) => {
        let items;
        if (Array.isArray(picked)) {
            const [rows] = await connection.query('SELECT id FROM obat WHERE id IN (?)', [picked]);
            const found = new Set(toIds(rows, 'id'));
            if (picked.some((id) => !found.has(id))) throw stockLedgerError('Obat tidak ditemukan', 404);
            items = picked.map((obatId) => ({ obatId, reason: 'doctor_pick' }));
        } else {
            const activeIds = await loadActiveIds(connection);
            items = Selection.pickRandom(activeIds, picked, randomInt).map((obatId) => ({ obatId, reason: 'random' }));
        }
        const id = await insertSession(connection, {
            kind: 'doctor', status: 'open', doctorOnly: true,
            opensAt: now, deadlineAt: Selection.deadlineFor(now), actor
        });
        await insertItems(connection, id, items);
        return { id };
    });
}

// Runs inside the caller's transaction; never commits or releases.
async function createRecountSession({ obatId, byDoctor }, actor, connection, now = new Date()) {
    const id = await insertSession(connection, {
        kind: byDoctor ? 'doctor' : 'spot', status: 'open', doctorOnly: Boolean(byDoctor),
        opensAt: now, deadlineAt: Selection.deadlineFor(now), actor
    });
    await insertItems(connection, id, [{ obatId: Number(obatId), reason: 'recount' }]);
    return { id };
}

async function cancelSession(id, actor) {
    return inTransaction(async (connection) => {
        const [rows] = await connection.query(
            'SELECT id, status FROM stock_opname_sessions WHERE id = ? FOR UPDATE',
            [id]
        );
        if (rows.length === 0) throw stockLedgerError('Sesi tidak ditemukan', 404);
        if (!['scheduled', 'open'].includes(rows[0].status)) {
            throw stockLedgerError('Sesi sudah mulai dihitung', 409);
        }
        const [counted] = await connection.query(
            `SELECT COUNT(*) AS counted FROM stock_opname_items
             WHERE session_id = ? AND (counted_qty IS NOT NULL OR not_found = 1)`,
            [id]
        );
        if (Number(counted[0].counted) > 0) throw stockLedgerError('Sesi sudah mulai dihitung', 409);

        await connection.query(
            `UPDATE stock_opname_sessions SET status = 'cancelled'
             WHERE id = ? AND status IN ('scheduled', 'open')`,
            [id]
        );
        logger.info(`Stock opname session ${id} cancelled by ${actor && actor.name}`);
        return { id: Number(id), status: 'cancelled' };
    });
}

async function listOpenForStaff() {
    const [rows] = await db.query(
        `SELECT s.id, s.kind, s.deadline_at,
                COUNT(i.id) AS item_count,
                COALESCE(SUM(i.counted_qty IS NOT NULL), 0) AS counted_count,
                COALESCE(MAX(i.selection_reason = 'recount'), 0) AS is_recount
         FROM stock_opname_sessions s
         LEFT JOIN stock_opname_items i ON i.session_id = s.id
         WHERE s.status = 'open' AND s.doctor_only = 0
         GROUP BY s.id, s.kind, s.deadline_at
         ORDER BY s.deadline_at`
    );
    return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        deadline_at: row.deadline_at,
        item_count: Number(row.item_count),
        counted_count: Number(row.counted_count),
        is_recount: Number(row.is_recount) === 1
    }));
}

async function listForDoctor({ limit = 20, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    const [[totalRow]] = await db.query('SELECT COUNT(*) AS total FROM stock_opname_sessions');
    const diff = 'i.counted_qty IS NOT NULL AND i.counted_qty <> i.system_qty_at_count';
    const [rows] = await db.query(
        `SELECT s.*,
                COUNT(i.id) AS item_count,
                COALESCE(SUM(CASE WHEN ${diff} THEN 1 ELSE 0 END), 0) AS diff_count,
                COALESCE(SUM(CASE WHEN ${diff} THEN
                    ABS(i.counted_qty - i.system_qty_at_count) * (
                        CASE WHEN o.price > 0 THEN o.price WHEN o.default_cost_price > 0 THEN o.default_cost_price
                             ELSE COALESCE((SELECT b.cost_price FROM obat_batches b
                                            WHERE b.obat_id = o.id AND b.cost_price > 0
                                            ORDER BY b.purchase_date DESC, b.id DESC LIMIT 1), 0)
                        END)
                    ELSE 0 END), 0) AS diff_value
         FROM stock_opname_sessions s
         LEFT JOIN stock_opname_items i ON i.session_id = s.id
         LEFT JOIN obat o ON o.id = i.obat_id
         GROUP BY s.id
         ORDER BY s.id DESC
         LIMIT ? OFFSET ?`,
        [safeLimit, safeOffset]
    );
    return {
        total: Number(totalRow.total),
        rows: rows.map((row) => ({
            ...row,
            item_count: Number(row.item_count),
            diff_count: Number(row.diff_count),
            diff_value: Number(row.diff_value)
        }))
    };
}

// Doctor-only view of one session: system stock at count time, the difference, the bill
// snapshot and the Rupiah value. Never reachable from the staff routes.
async function getSessionDetailForDoctor(id) {
    const [sessions] = await db.query('SELECT * FROM stock_opname_sessions WHERE id = ?', [id]);
    const session = sessions && sessions[0];
    if (!session) throw stockLedgerError('Sesi tidak ditemukan', 404);

    const [items] = await db.query(
        `SELECT i.id, i.obat_id, i.selection_reason, i.counted_qty, i.not_found, i.system_qty_at_count,
                i.pending_bill_qty, i.pending_bill_count, i.draft_sale_qty, i.counted_at, i.note,
                o.code, o.name, o.unit,
                CASE WHEN o.price > 0 THEN o.price WHEN o.default_cost_price > 0 THEN o.default_cost_price
                     ELSE COALESCE((SELECT b.cost_price FROM obat_batches b
                                    WHERE b.obat_id = o.id AND b.cost_price > 0
                                    ORDER BY b.purchase_date DESC, b.id DESC LIMIT 1), 0)
                END AS unit_value
         FROM stock_opname_items i
         LEFT JOIN obat o ON o.id = i.obat_id
         WHERE i.session_id = ?
         ORDER BY o.name, i.id`,
        [session.id]
    );
    return {
        ...session,
        items: (items || []).map((item) => {
            const counted = item.counted_qty === null || item.counted_qty === undefined ? null : Number(item.counted_qty);
            const system = item.system_qty_at_count === null || item.system_qty_at_count === undefined
                ? null : Number(item.system_qty_at_count);
            const difference = counted === null || system === null ? null : counted - system;
            const unitValue = Number(item.unit_value || 0);
            return {
                ...item,
                counted_qty: counted,
                system_qty_at_count: system,
                not_found: Number(item.not_found) === 1,
                difference,
                unit_value: unitValue,
                difference_value: difference === null ? null : Math.round(Math.abs(difference) * unitValue * 100) / 100
            };
        })
    };
}

async function getBaselineInfo() {
    const [rows] = await db.query(
        `SELECT id, closed_at, baseline_diff_value FROM stock_opname_sessions
         WHERE is_baseline = 1 ORDER BY id DESC LIMIT 1`
    );
    if (!rows || rows.length === 0) return null;
    return {
        id: Number(rows[0].id),
        closed_at: rows[0].closed_at,
        baseline_diff_value: rows[0].baseline_diff_value === null ? null : Number(rows[0].baseline_diff_value)
    };
}

// The weekly session (week_key) wins. Without one, a "cek acak sekarang" session (kind spot,
// no week_key, opened in this ISO week, Monday 00:00 to next Monday 00:00 WIB) is reported, so
// the summary does not say "belum dibuat". Recount sessions are also spot without a week_key;
// they are not a cek acak and are left out.
async function getCurrentWeekSpotStatus(now) {
    const [rows] = await db.query(
        `SELECT status FROM stock_opname_sessions
         WHERE kind = 'spot' AND week_key = ? LIMIT 1`,
        [Selection.weekKeyFor(now)]
    );
    if (rows.length > 0 && rows[0].status !== 'cancelled') return rows[0].status;

    const weekStart = mondayOf(now);
    const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7);
    const [spotRows] = await db.query(
        `SELECT s.status FROM stock_opname_sessions s
         WHERE s.kind = 'spot' AND s.week_key IS NULL AND s.status <> 'cancelled'
           AND s.opens_at >= ? AND s.opens_at < ?
           AND NOT EXISTS (SELECT 1 FROM stock_opname_items i
                           WHERE i.session_id = s.id AND i.selection_reason = 'recount')
         ORDER BY s.opens_at DESC, s.id DESC
         LIMIT 1`,
        [weekStart, weekEnd]
    );
    return spotRows.length > 0 ? spotRows[0].status : 'none';
}

module.exports = {
    ensureWeeklySpotSession,
    openDueSessions,
    markMissedSessions,
    loadRiskIds,
    createSpotNow,
    createFullSession,
    createDoctorSession,
    createRecountSession,
    cancelSession,
    listOpenForStaff,
    listForDoctor,
    getSessionDetailForDoctor,
    getBaselineInfo,
    getCurrentWeekSpotStatus
};
