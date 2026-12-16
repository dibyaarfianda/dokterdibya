const db = require('../db');
const { lockObatRow, stockLedgerError } = require('./StockLedgerService');
const { createRecountSession } = require('./StockOpnameSessionService');
const { listPhotosByItems, PHOTO_REQUIRED } = require('./StockOpnamePhotoService');
const { PENDING_BILL_DAYS, MAX_COUNTED_QTY } = require('../constants/stockOpname');
const { formatDateLocal } = require('../utils/date');
const {
    MAIN_BILL_ITEM_OBAT_ID_SQL,
    ADDITIONAL_BILL_ITEM_OBAT_ID_SQL
} = require('./sunday-clinic/billing-obat-sql');

// Counter responses never carry system stock, the movement anchor, the bill snapshot or
// a difference. Every counter-facing object is built from these keys only.
const NOTE_MAX = 1000;
const SYSTEM_ACTOR_ID = 'system';
const SYSTEM_ACTOR_NAME = 'Sistem';
const COUNT_ERROR = 'Jumlah hitungan harus bilangan bulat 0 atau lebih';
const SPLIT_MAX_ROWS = 10;
const SPLIT_BATCH_NUMBER_MAX = 100;
const SPLIT_SUM_ERROR = 'Jumlah rincian harus sama dengan jumlah hitungan.';
const SPLIT_INVALID = 'Rincian per kedaluwarsa tidak valid';
const SPLIT_QTY_ERROR = 'Jumlah pada rincian harus bilangan bulat 1 atau lebih';
const SPLIT_MONTH_ERROR = 'Bulan kedaluwarsa tidak valid';
const SPLIT_MONTH_MISSING = 'Pilih bulan kedaluwarsa atau centang Tidak ada tanggal';
const EXPIRY_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function countedAtMillis(value) {
    if (value === null || value === undefined) return -Infinity;
    if (value instanceof Date) return value.getTime();
    const parsed = Date.parse(String(value).replace(' ', 'T'));
    return Number.isNaN(parsed) ? -Infinity : parsed;
}

// Newest count wins, by stock_opname_items.counted_at. counted_at has one-second precision:
// for two counts in the same second, the one with the higher item id is treated as later.
// A missing counted_at counts as the earliest.
function isCountedLater(a, b) {
    const left = countedAtMillis(a && a.counted_at);
    const right = countedAtMillis(b && b.counted_at);
    if (left !== right) return left > right;
    return Number(a && a.id) > Number(b && b.id);
}

function parseCountedQty(raw) {
    let n = null;
    if (typeof raw === 'number') n = raw;
    else if (typeof raw === 'string' && /^(0|[1-9]\d*)$/.test(raw)) n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= MAX_COUNTED_QTY ? n : null;
}

function parseSplitQty(raw) {
    let n = null;
    if (typeof raw === 'number') n = raw;
    else if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw)) n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= MAX_COUNTED_QTY ? n : null;
}

// 'YYYY-MM' -> last day of that month as 'YYYY-MM-DD', from local date parts (never toISOString).
function expiryMonthToDate(raw) {
    if (raw === null || raw === undefined) return null;
    const match = typeof raw === 'string' ? EXPIRY_MONTH_RE.exec(raw) : null;
    if (!match) throw stockLedgerError(SPLIT_MONTH_ERROR, 400);
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (year < 2000 || year > 2100) throw stockLedgerError(SPLIT_MONTH_ERROR, 400);
    const lastDay = new Date(year, month, 0).getDate();
    return `${match[1]}-${match[2]}-${String(lastDay).padStart(2, '0')}`;
}

// A stored DATE (mysql2 Date at WIB midnight, or a 'YYYY-MM-DD' string) -> 'YYYY-MM'.
function dateToExpiryMonth(value) {
    if (value === null || value === undefined) return null;
    const text = value instanceof Date ? formatDateLocal(value) : String(value);
    return /^\d{4}-\d{2}/.test(text) ? text.slice(0, 7) : null;
}

// Split of a count by expiry: [{ quantity, expiry_month: 'YYYY-MM' | null, batch_number? }];
// expiry_month is required on every row (null = no expiry date).
// Absent or [] means no split. Rows with the same expiry are merged (batch number of the first).
// The rows must add up to the counted quantity; a not-found count (0) therefore has no split.
function normalizeExpirySplit(raw, countedQty) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw stockLedgerError(SPLIT_INVALID, 400);
    if (raw.length === 0) return [];
    if (raw.length > SPLIT_MAX_ROWS) throw stockLedgerError('Rincian maksimal 10 baris', 400);

    const merged = new Map();
    for (const row of raw) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw stockLedgerError(SPLIT_INVALID, 400);
        const quantity = parseSplitQty(row.quantity);
        if (quantity === null) throw stockLedgerError(SPLIT_QTY_ERROR, 400);
        // "Tidak ada tanggal" must be an explicit null; a row without the key is refused.
        if (row.expiry_month === undefined) throw stockLedgerError(SPLIT_MONTH_MISSING, 400);
        const expiryDate = expiryMonthToDate(row.expiry_month);
        let batchNumber = null;
        if (row.batch_number !== undefined && row.batch_number !== null) {
            if (typeof row.batch_number !== 'string') throw stockLedgerError(SPLIT_INVALID, 400);
            batchNumber = row.batch_number.trim() || null;
            if (batchNumber && batchNumber.length > SPLIT_BATCH_NUMBER_MAX) {
                throw stockLedgerError('Nomor batch maksimal 100 karakter', 400);
            }
        }
        const key = expiryDate || '';
        const existing = merged.get(key);
        if (existing) existing.quantity += quantity;
        else merged.set(key, { quantity, expiry_date: expiryDate, batch_number: batchNumber });
    }

    const rows = Array.from(merged.values());
    const total = rows.reduce((sum, row) => sum + row.quantity, 0);
    if (total !== Number(countedQty)) throw stockLedgerError(SPLIT_SUM_ERROR, 400);
    return rows;
}

function normalizeCountInput(body) {
    const input = body || {};
    const notFound = input.not_found === true;
    const countedQty = notFound ? 0 : parseCountedQty(input.counted_qty);
    if (countedQty === null) throw stockLedgerError(COUNT_ERROR, 400);

    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > NOTE_MAX) throw stockLedgerError('Catatan maksimal 1000 karakter', 400);

    const split = normalizeExpirySplit(input.expiry_split, countedQty);
    if (notFound && split.length > 0) throw stockLedgerError(SPLIT_SUM_ERROR, 400);

    return { countedQty, notFound, note: note || null, split };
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

// Staff never learn that a doctor_only or scheduled session exists.
function assertVisible(session, doctor) {
    if (!session) throw stockLedgerError('Sesi tidak ditemukan', 404);
    if (!doctor && (Number(session.doctor_only) === 1 || session.status === 'scheduled')) {
        throw stockLedgerError('Sesi tidak ditemukan', 404);
    }
}

async function lockOpenSession(connection, sessionId, doctor) {
    const [rows] = await connection.query(
        'SELECT id, status, doctor_only FROM stock_opname_sessions WHERE id = ? FOR UPDATE',
        [sessionId]
    );
    const session = rows && rows[0];
    assertVisible(session, doctor);
    if (session.status !== 'open') throw stockLedgerError('Sesi sudah dikirim', 409);
    return session;
}

async function getSessionForCounter(sessionId, { doctor = false } = {}) {
    const [sessions] = await db.query(
        'SELECT id, kind, status, doctor_only, deadline_at FROM stock_opname_sessions WHERE id = ?',
        [sessionId]
    );
    const session = sessions && sessions[0];
    assertVisible(session, doctor);
    if (!doctor && session.status !== 'open') throw stockLedgerError('Sesi tidak ditemukan', 404);

    const [items] = await db.query(
        `SELECT i.id, i.obat_id, o.code, o.name, o.unit, i.counted_qty, i.not_found, i.note
         FROM stock_opname_items i
         LEFT JOIN obat o ON o.id = i.obat_id
         WHERE i.session_id = ?
         ORDER BY o.name, i.id`,
        [session.id]
    );

    const list = items || [];
    const splitByItem = new Map();
    const needsByObat = new Map();
    let photosByItem = new Map();
    if (list.length > 0) {
        const [splitRows] = await db.query(
            `SELECT item_id, quantity, expiry_date, batch_number
             FROM stock_opname_item_batches
             WHERE item_id IN (?)
             ORDER BY item_id, id`,
            [list.map((item) => item.id)]
        );
        for (const row of splitRows || []) {
            const key = Number(row.item_id);
            if (!splitByItem.has(key)) splitByItem.set(key, []);
            splitByItem.get(key).push({
                quantity: Number(row.quantity),
                expiry_month: dateToExpiryMonth(row.expiry_date),
                batch_number: row.batch_number || null
            });
        }

        // Only a yes/no leaves the database: stock differs from the batch total, or a batch that
        // holds stock has no expiry date. No quantity reaches the counter.
        const obatIds = Array.from(new Set(list.map((item) => Number(item.obat_id))));
        const [flagRows] = await db.query(
            `SELECT o.id AS obat_id,
                    (o.stock <> COALESCE(SUM(b.quantity_remaining), 0)
                     OR COALESCE(SUM(b.quantity_remaining > 0 AND b.expiry_date IS NULL), 0) > 0) AS needs_split
             FROM obat o
             LEFT JOIN obat_batches b ON b.obat_id = o.id
             WHERE o.id IN (?)
             GROUP BY o.id, o.stock`,
            [obatIds]
        );
        for (const row of flagRows || []) needsByObat.set(Number(row.obat_id), Number(row.needs_split) === 1);

        // Shelf photos: only id and upload time reach the counter.
        photosByItem = await listPhotosByItems(list.map((item) => item.id), db);
    }

    return {
        id: session.id,
        kind: session.kind,
        status: session.status,
        deadline_at: session.deadline_at,
        items: list.map((item) => ({
            id: item.id,
            obat_id: item.obat_id,
            code: item.code,
            name: item.name,
            unit: item.unit,
            counted_qty: item.counted_qty === null || item.counted_qty === undefined ? null : Number(item.counted_qty),
            not_found: Number(item.not_found) === 1,
            note: item.note,
            expiry_split: splitByItem.get(Number(item.id)) || [],
            needs_expiry_split: needsByObat.get(Number(item.obat_id)) === true,
            photos: photosByItem.get(Number(item.id)) || []
        }))
    };
}

async function loadPendingSnapshot(connection, obatId) {
    const [mainRows] = await connection.query(
        `SELECT COALESCE(SUM(bi.quantity), 0) AS qty, COUNT(DISTINCT b.id) AS bills
         FROM sunday_clinic_billing_items bi
         JOIN sunday_clinic_billings b ON b.id = bi.billing_id
         WHERE b.status = 'confirmed'
           AND b.confirmed_at >= NOW() - INTERVAL ${Number(PENDING_BILL_DAYS)} DAY
           AND bi.item_type = 'obat'
           AND ${MAIN_BILL_ITEM_OBAT_ID_SQL} = ?`,
        [obatId]
    );
    const [additionalRows] = await connection.query(
        `SELECT COALESCE(SUM(abi.quantity), 0) AS qty, COUNT(DISTINCT ab.id) AS bills
         FROM sunday_clinic_additional_billing_items abi
         JOIN sunday_clinic_additional_billings ab ON ab.id = abi.additional_billing_id
         WHERE ab.status = 'confirmed'
           AND ab.confirmed_at >= NOW() - INTERVAL ${Number(PENDING_BILL_DAYS)} DAY
           AND abi.item_type = 'obat'
           AND ${ADDITIONAL_BILL_ITEM_OBAT_ID_SQL} = ?`,
        [obatId]
    );
    const [saleRows] = await connection.query(
        `SELECT COALESCE(SUM(si.quantity), 0) AS qty
         FROM obat_sale_items si
         JOIN obat_sales s ON s.id = si.sale_id
         WHERE s.status = 'draft' AND si.obat_id = ?`,
        [obatId]
    );

    const main = mainRows[0] || {};
    const additional = additionalRows[0] || {};
    return {
        pendingBillQty: Number(main.qty || 0) + Number(additional.qty || 0),
        pendingBillCount: Number(main.bills || 0) + Number(additional.bills || 0),
        draftSaleQty: Number((saleRows[0] || {}).qty || 0)
    };
}

const EMPTY_SNAPSHOT = { pendingBillQty: 0, pendingBillCount: 0, draftSaleQty: 0 };

async function saveItemCount(sessionId, itemId, body, actor, { doctor = false } = {}) {
    const input = normalizeCountInput(body);

    return inTransaction(async (connection) => {
        // REPEATABLE READ: the transaction snapshot is created by the first non-locking read. Every
        // read before the obat row lock is a locking read (session row, then item row), so the plain
        // reads below (movement anchor, bill snapshot) see the state as of the obat lock, not older.
        await lockOpenSession(connection, sessionId, doctor);

        const [itemRows] = await connection.query(
            'SELECT id, obat_id FROM stock_opname_items WHERE id = ? AND session_id = ? FOR UPDATE',
            [itemId, sessionId]
        );
        const item = itemRows && itemRows[0];
        if (!item) throw stockLedgerError('Item tidak ditemukan', 404);

        // Every count needs a shelf photo. A locking read: photo add/remove lock the session row
        // first, so they serialize with this save.
        const [photoRows] = await connection.query(
            'SELECT id FROM stock_opname_item_photos WHERE item_id = ? LIMIT 1 LOCK IN SHARE MODE',
            [item.id]
        );
        if (!photoRows || photoRows.length === 0) throw stockLedgerError(PHOTO_REQUIRED, 400);

        // Stock and the last movement id are read while holding the obat row lock, so the
        // pair is consistent. An obat row that no longer exists can only be marked not found:
        // there is no system quantity to compare with, so it never becomes a request.
        let systemQty = 0;
        let anchorId = null;
        let snapshot = EMPTY_SNAPSHOT;
        try {
            const obat = await lockObatRow(connection, item.obat_id);
            systemQty = Number(obat.stock);
            const [anchorRows] = await connection.query(
                'SELECT MAX(id) AS anchor_movement_id FROM stock_movements WHERE obat_id = ?',
                [item.obat_id]
            );
            const anchor = anchorRows && anchorRows[0] ? anchorRows[0].anchor_movement_id : null;
            anchorId = anchor === null || anchor === undefined ? null : Number(anchor);
            snapshot = await loadPendingSnapshot(connection, item.obat_id);
        } catch (error) {
            if (!(error.code === 'OBAT_NOT_FOUND' && input.notFound)) throw error;
        }

        await connection.query(
            `UPDATE stock_opname_items
             SET counted_qty = ?, not_found = ?, system_qty_at_count = ?, anchor_movement_id = ?,
                 pending_bill_qty = ?, pending_bill_count = ?, draft_sale_qty = ?,
                 counted_at = NOW(), note = ?
             WHERE id = ? AND session_id = ?`,
            [input.countedQty, input.notFound ? 1 : 0, systemQty, anchorId,
                snapshot.pendingBillQty, snapshot.pendingBillCount, snapshot.draftSaleQty,
                input.note, item.id, sessionId]
        );

        // The split is replaced as a whole, in the same transaction as the count.
        await connection.query('DELETE FROM stock_opname_item_batches WHERE item_id = ?', [item.id]);
        if (input.split.length > 0) {
            await connection.query(
                'INSERT INTO stock_opname_item_batches (item_id, quantity, expiry_date, batch_number) VALUES ?',
                [input.split.map((row) => [item.id, row.quantity, row.expiry_date, row.batch_number])]
            );
        }

        return { id: item.id, counted_qty: input.countedQty, not_found: input.notFound };
    });
}

// The pending count is a locking read so it sees requests decided by transactions that
// committed after this one started; otherwise two concurrent approvals of a session's last
// two requests could each see the other still pending and leave the session submitted.
async function closeSessionIfDecided(connection, sessionId) {
    const [rows] = await connection.query(
        `SELECT COUNT(*) AS pending
         FROM stock_adjustment_requests sar
         JOIN stock_opname_items i ON i.id = sar.opname_item_id
         WHERE i.session_id = ? AND sar.status = 'pending'
         LOCK IN SHARE MODE`,
        [sessionId]
    );
    if (Number(rows[0].pending) > 0) return { closed: false };

    const [result] = await connection.query(
        `UPDATE stock_opname_sessions SET status = 'closed', closed_at = NOW()
         WHERE id = ? AND status = 'submitted'`,
        [sessionId]
    );
    return { closed: result.affectedRows === 1 };
}

async function closeSessionOfItem(connection, opnameItemId) {
    if (!opnameItemId) return { closed: false };
    const [rows] = await connection.query(
        'SELECT session_id FROM stock_opname_items WHERE id = ?',
        [opnameItemId]
    );
    if (!rows || !rows[0]) return { closed: false };
    return closeSessionIfDecided(connection, rows[0].session_id);
}

function requestNote(sessionId, itemNote) {
    const base = `Opname sesi #${sessionId}`;
    return (itemNote ? `${base}: ${itemNote}` : base).slice(0, NOTE_MAX);
}

async function submitSession(sessionId, actor, { doctor = false } = {}) {
    return inTransaction(async (connection) => {
        await lockOpenSession(connection, sessionId, doctor);

        const [items] = await connection.query(
            `SELECT id, obat_id, counted_qty, not_found, system_qty_at_count, note, counted_at
             FROM stock_opname_items
             WHERE session_id = ?
             ORDER BY id`,
            [sessionId]
        );
        const uncounted = items.filter((item) => item.counted_qty === null || item.counted_qty === undefined).length;
        if (uncounted > 0) throw stockLedgerError(`Masih ada ${uncounted} obat yang belum dihitung`, 400);

        // The newest count wins, by counted_at (isCountedLater). For each obat of this session:
        // - a pending opname request counted EARLIER than this session's item is rejected by Sistem;
        // - a count of the same obat in a submitted or closed session counted LATER covers the obat,
        //   so this item creates no request (a pending request of that later count stays pending).
        // Manual requests are left alone. Lock order: session row -> request rows -> items (shared
        // locks, so counted_at and session status come from the latest committed rows, not the snapshot).
        const obatIds = Array.from(new Set(items.map((item) => Number(item.obat_id))));
        const itemByObat = new Map(items.map((item) => [Number(item.obat_id), item]));
        const coveredItemIds = new Set();
        const supersededSessions = [];
        if (obatIds.length > 0) {
            const [others] = await connection.query(
                `SELECT id, obat_id, status, opname_item_id FROM stock_adjustment_requests
                 WHERE obat_id IN (?) AND source = 'opname' AND status IN ('pending', 'approved')
                 FOR UPDATE`,
                [obatIds]
            );
            const otherItemIds = Array.from(new Set(others.map((row) => row.opname_item_id).filter(Boolean)));
            const otherItems = new Map();
            if (otherItemIds.length > 0) {
                const [itemRows] = await connection.query(
                    'SELECT id, session_id, counted_at FROM stock_opname_items WHERE id IN (?) LOCK IN SHARE MODE',
                    [otherItemIds]
                );
                for (const row of itemRows) otherItems.set(Number(row.id), row);
            }

            // The later count is the newest measurement; if it found no difference or its difference
            // was rejected by the doctor, an older measurement must not reopen it.
            const [laterCounts] = await connection.query(
                `SELECT i.id, i.obat_id, i.counted_at
                 FROM stock_opname_items i
                 JOIN stock_opname_sessions s ON s.id = i.session_id
                 WHERE i.obat_id IN (?) AND i.session_id <> ? AND i.counted_qty IS NOT NULL
                   AND s.status IN ('submitted', 'closed')
                 LOCK IN SHARE MODE`,
                [obatIds, sessionId]
            );
            for (const row of laterCounts) {
                const mine = itemByObat.get(Number(row.obat_id));
                if (mine && isCountedLater(row, mine)) coveredItemIds.add(mine.id);
            }

            const older = [];
            for (const row of others) {
                const mine = itemByObat.get(Number(row.obat_id));
                if (!mine || row.status !== 'pending') continue;
                const theirs = otherItems.get(Number(row.opname_item_id))
                    || { id: row.opname_item_id || 0, counted_at: null };
                if (!isCountedLater(theirs, mine)) older.push(row);
            }

            if (older.length > 0) {
                await connection.query(
                    `UPDATE stock_adjustment_requests
                     SET status = 'rejected', decided_by_id = ?, decided_by_name = ?,
                         decided_at = NOW(), decision_note = ?
                     WHERE id IN (?) AND status = 'pending'`,
                    [SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME, `Digantikan hitungan sesi #${sessionId}`,
                        older.map((row) => row.id)]
                );
                const sessionIds = older
                    .map((row) => otherItems.get(Number(row.opname_item_id)))
                    .filter(Boolean)
                    .map((row) => row.session_id);
                supersededSessions.push(...new Set(sessionIds));
            }
        }

        const requestIds = [];
        for (const item of items) {
            if (coveredItemIds.has(item.id)) continue;
            const systemQty = Number(item.system_qty_at_count);
            const delta = Number(item.counted_qty) - systemQty;
            if (delta === 0) continue;
            const [result] = await connection.query(
                `INSERT INTO stock_adjustment_requests
                 (obat_id, batch_id, quantity_delta, reason_category, reason_note, source,
                  opname_item_id, status, stock_at_request, requested_by_id, requested_by_name)
                 VALUES (?, NULL, ?, 'opname', ?, 'opname', ?, 'pending', ?, ?, ?)`,
                [item.obat_id, delta, requestNote(sessionId, item.note), item.id, systemQty,
                    String(actor.id), actor.name]
            );
            requestIds.push(result.insertId);
        }

        const status = requestIds.length > 0 ? 'submitted' : 'closed';
        await connection.query(
            `UPDATE stock_opname_sessions
             SET status = ?, counted_by_id = ?, counted_by_name = ?, counted_by_is_doctor = ?,
                 submitted_at = NOW(), closed_at = ${status === 'closed' ? 'NOW()' : 'NULL'}
             WHERE id = ?`,
            [status, String(actor.id), actor.name, actor.isDoctor ? 1 : 0, sessionId]
        );

        for (const otherId of supersededSessions) {
            if (Number(otherId) !== Number(sessionId)) await closeSessionIfDecided(connection, otherId);
        }

        return { status, requestIds };
    });
}

async function requestRecount(requestId, { byDoctor = false } = {}, actor) {
    return inTransaction(async (connection) => {
        const [rows] = await connection.query(
            'SELECT * FROM stock_adjustment_requests WHERE id = ? FOR UPDATE',
            [requestId]
        );
        const request = rows && rows[0];
        if (!request) throw stockLedgerError('Pengajuan tidak ditemukan', 404, 'REQUEST_NOT_FOUND');
        if (request.status !== 'pending') {
            throw stockLedgerError('Pengajuan sudah diputuskan', 409, 'REQUEST_DECIDED');
        }
        if (request.source !== 'opname') {
            throw stockLedgerError('Hitung ulang hanya untuk pengajuan dari opname', 400);
        }

        const [obatRows] = await connection.query('SELECT stock FROM obat WHERE id = ?', [request.obat_id]);
        const stockNow = obatRows && obatRows[0] ? Number(obatRows[0].stock) : null;

        await connection.query(
            `UPDATE stock_adjustment_requests
             SET status = 'rejected', stock_at_decision = ?, decided_by_id = ?, decided_by_name = ?,
                 decided_at = NOW(), decision_note = ?
             WHERE id = ?`,
            [stockNow, String(actor.id), actor.name, 'Hitung ulang diminta', request.id]
        );

        const created = await createRecountSession({ obatId: request.obat_id, byDoctor: Boolean(byDoctor) }, actor, connection);
        await closeSessionOfItem(connection, request.opname_item_id);

        return { sessionId: created.id };
    });
}

module.exports = {
    assertVisible,
    lockOpenSession,
    isCountedLater,
    normalizeExpirySplit,
    dateToExpiryMonth,
    getSessionForCounter,
    saveItemCount,
    loadPendingSnapshot,
    submitSession,
    closeSessionIfDecided,
    closeSessionOfItem,
    requestRecount
};
