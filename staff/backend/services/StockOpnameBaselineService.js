const db = require('../db');
const { stockLedgerError, differenceUnitValue } = require('./StockLedgerService');
const { STAFF_COUNT_WINDOW_DAYS } = require('../constants/stockOpname');

const BASELINE_ONLY_FULL = 'Hanya hitung penuh yang sudah selesai yang bisa dijadikan baseline';
const CARD_LIMIT_DEFAULT = 50;
const CARD_LIMIT_MAX = 200;
const CARD_COUNTS_MAX = 50;
// A count is part of history once the session was sent (submitted) or decided (closed).
const SENT_STATUSES = "('submitted','closed')";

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

// Read-only reads that must agree with each other (stock, movements, baseline) share one snapshot.
async function inSnapshot(work) {
    const connection = await db.getConnection();
    try {
        await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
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

function toInt(value) {
    return value === null || value === undefined ? 0 : Number(value);
}

function roundMoney(value) {
    return Math.round(value * 100) / 100;
}

async function setBaseline(sessionId, actor) {
    return inTransaction(async (connection) => {
        const [rows] = await connection.query(
            'SELECT id, kind, status FROM stock_opname_sessions WHERE id = ? FOR UPDATE',
            [sessionId]
        );
        const session = rows && rows[0];
        if (!session) throw stockLedgerError('Sesi tidak ditemukan', 404);
        if (session.kind !== 'full' || session.status !== 'closed') {
            throw stockLedgerError(BASELINE_ONLY_FULL, 409);
        }

        const [items] = await connection.query(
            `SELECT i.counted_qty, i.system_qty_at_count, o.default_cost_price, o.price AS sale_price,
                    (SELECT ob.cost_price FROM obat_batches ob
                     WHERE ob.obat_id = i.obat_id AND ob.cost_price > 0
                     ORDER BY ob.purchase_date DESC, ob.id DESC
                     LIMIT 1) AS latest_batch_cost
             FROM stock_opname_items i
             LEFT JOIN obat o ON o.id = i.obat_id
             WHERE i.session_id = ? AND i.counted_qty IS NOT NULL`,
            [session.id]
        );
        const baselineDiffValue = roundMoney((items || []).reduce((total, item) => {
            const diff = Math.abs(toInt(item.counted_qty) - toInt(item.system_qty_at_count));
            const unitValue = differenceUnitValue({
                salePrice: item.sale_price,
                defaultCostPrice: item.default_cost_price,
                latestBatchCost: item.latest_batch_cost
            });
            return total + diff * unitValue;
        }, 0));

        await connection.query(
            'UPDATE stock_opname_sessions SET is_baseline = 0 WHERE is_baseline = 1 AND id <> ?',
            [session.id]
        );
        await connection.query(
            'UPDATE stock_opname_sessions SET is_baseline = 1, baseline_diff_value = ? WHERE id = ?',
            [baselineDiffValue, session.id]
        );

        return { sessionId: Number(session.id), baselineDiffValue };
    });
}

async function loadBaselineSession(connection) {
    const [rows] = await connection.query(
        'SELECT id, opens_at, closed_at FROM stock_opname_sessions WHERE is_baseline = 1 ORDER BY id DESC LIMIT 1'
    );
    return rows && rows[0] ? rows[0] : null;
}

// Parent spec 6.1: the anchor is the count-time pair (system stock, last movement id), read under
// the obat row lock when the item was saved. An approved difference is itself a later movement,
// so qty + SUM(movements after the anchor) equals the real stock whether the request was approved
// or rejected, and sales between the count and the decision are kept.
async function getBaselineAnchors(connection) {
    const session = await loadBaselineSession(connection);
    const anchors = new Map();
    if (!session) return { session: null, anchors, opensAt: null };

    const [items] = await connection.query(
        `SELECT obat_id, system_qty_at_count, anchor_movement_id
         FROM stock_opname_items
         WHERE session_id = ? AND counted_qty IS NOT NULL`,
        [session.id]
    );
    for (const item of items || []) {
        anchors.set(Number(item.obat_id), {
            qty: toInt(item.system_qty_at_count),
            anchorMovementId: toInt(item.anchor_movement_id)
        });
    }
    return {
        session: { id: Number(session.id), closed_at: session.closed_at },
        anchors,
        opensAt: session.opens_at
    };
}

// An obat with no baseline item started at stock 0 (forced on create) when it was created after
// the baseline session opened; it anchors at zero. Older obat without an item have no anchor.
function anchorFor(baseline, obat) {
    if (!baseline.session) return null;
    const anchor = baseline.anchors.get(Number(obat.id));
    if (anchor) return anchor;
    const createdAt = obat.created_at ? new Date(obat.created_at) : null;
    const opensAt = baseline.opensAt ? new Date(baseline.opensAt) : null;
    if (createdAt && opensAt && createdAt > opensAt) return { qty: 0, anchorMovementId: 0 };
    return null;
}

// Movement sums after each obat's baseline anchor (0 for obat without a baseline item).
async function loadMovementsAfterAnchors(connection, sessionId) {
    const [rows] = await connection.query(
        `SELECT sm.obat_id, COALESCE(SUM(sm.quantity), 0) AS qty
         FROM stock_movements sm
         LEFT JOIN stock_opname_items i
           ON i.obat_id = sm.obat_id AND i.session_id = ? AND i.counted_qty IS NOT NULL
         WHERE sm.id > COALESCE(i.anchor_movement_id, 0)
         GROUP BY sm.obat_id`,
        [sessionId]
    );
    return new Map((rows || []).map((row) => [Number(row.obat_id), Number(row.qty)]));
}

function parseCardPaging({ limit, offset } = {}) {
    const l = Number(limit);
    const o = Number(offset);
    return {
        limit: Number.isInteger(l) && l > 0 ? Math.min(l, CARD_LIMIT_MAX) : CARD_LIMIT_DEFAULT,
        offset: Number.isInteger(o) && o > 0 ? o : 0
    };
}

async function getStockCard(obatId, paging = {}) {
    const { limit, offset } = parseCardPaging(paging);
    return inSnapshot(async (connection) => {
        const [obatRows] = await connection.query(
            'SELECT id, code, name, unit, is_active, stock, created_at FROM obat WHERE id = ?',
            [obatId]
        );
        const obat = obatRows && obatRows[0];
        if (!obat) throw stockLedgerError('Obat tidak ditemukan', 404, 'OBAT_NOT_FOUND');

        const baseline = await getBaselineAnchors(connection);
        const anchor = anchorFor(baseline, obat);

        const [countRows] = await connection.query(
            'SELECT COUNT(*) AS total FROM stock_movements WHERE obat_id = ?',
            [obat.id]
        );
        const total = Number((countRows[0] || {}).total || 0);

        const [movements] = await connection.query(
            `SELECT sm.id, sm.created_at, sm.movement_type, sm.quantity, sm.reference_type,
                    sm.reference_id, sm.created_by, ob.batch_number
             FROM stock_movements sm
             LEFT JOIN obat_batches ob ON ob.id = sm.batch_id
             WHERE sm.obat_id = ?
             ORDER BY sm.id DESC
             LIMIT ? OFFSET ?`,
            [obat.id, limit, offset]
        );
        const page = (movements || []).map((m) => ({
            id: Number(m.id),
            created_at: m.created_at,
            movement_type: m.movement_type,
            quantity: Number(m.quantity),
            balance: null,
            reference_type: m.reference_type,
            reference_id: m.reference_id,
            created_by: m.created_by,
            batch_number: m.batch_number || null
        }));

        if (page.length > 0 && anchor) {
            // Forward: balance after a row = anchor qty + movements in (anchor, row]. Rows at or
            // before the anchor are before the verified start and carry no balance.
            const oldestId = page[page.length - 1].id;
            const [sumRows] = await connection.query(
                `SELECT COALESCE(SUM(quantity), 0) AS qty FROM stock_movements
                 WHERE obat_id = ? AND id > ? AND id < ?`,
                [obat.id, anchor.anchorMovementId, oldestId]
            );
            let balance = anchor.qty + Number((sumRows[0] || {}).qty || 0);
            for (let i = page.length - 1; i >= 0; i -= 1) {
                if (page[i].id <= anchor.anchorMovementId) continue;
                balance += page[i].quantity;
                page[i].balance = balance;
            }
        } else if (page.length > 0) {
            // Backward from the current stock: balance after a row = stock - movements after it.
            const [sumRows] = await connection.query(
                `SELECT COALESCE(SUM(quantity), 0) AS qty FROM stock_movements
                 WHERE obat_id = ? AND id > ?`,
                [obat.id, page[0].id]
            );
            let balance = Number(obat.stock) - Number((sumRows[0] || {}).qty || 0);
            for (const row of page) {
                row.balance = balance;
                balance -= row.quantity;
            }
        }

        const [counts] = await connection.query(
            `SELECT i.counted_at, i.counted_qty, i.system_qty_at_count, i.session_id, s.kind
             FROM stock_opname_items i
             JOIN stock_opname_sessions s ON s.id = i.session_id
             WHERE i.obat_id = ? AND i.counted_qty IS NOT NULL AND s.status IN ${SENT_STATUSES}
             ORDER BY i.counted_at DESC, i.id DESC
             LIMIT ${CARD_COUNTS_MAX}`,
            [obat.id]
        );

        return {
            obat: {
                id: Number(obat.id),
                code: obat.code,
                name: obat.name,
                unit: obat.unit,
                is_active: Number(obat.is_active),
                stock: Number(obat.stock)
            },
            verified: Boolean(anchor),
            rows: page,
            counts: (counts || []).map((c) => ({
                counted_at: c.counted_at,
                counted_qty: Number(c.counted_qty),
                system_qty_at_count: toInt(c.system_qty_at_count),
                session_id: Number(c.session_id),
                kind: c.kind
            })),
            total
        };
    });
}

// Parent spec 6.3 "Hasil staf tidak sesuai": a doctor-session count below the newest zero-difference
// staff count of the previous 14 days plus the movements between the two anchors. A staff count is
// any sent session with counted_by_is_doctor = 0 (spec 4.2 d).
async function getDoctorMismatches() {
    return inSnapshot(async (connection) => {
        const [pairs] = await connection.query(
            `SELECT d.id AS doctor_item_id, d.session_id AS doctor_session_id, d.obat_id,
                    d.counted_qty AS doctor_qty, d.counted_at AS doctor_counted_at,
                    d.anchor_movement_id AS doctor_anchor,
                    st.session_id AS staff_session_id, st.counted_qty AS staff_qty,
                    st.counted_at AS staff_counted_at, st.anchor_movement_id AS staff_anchor,
                    o.code, o.name, o.unit
             FROM stock_opname_items d
             JOIN stock_opname_sessions ds ON ds.id = d.session_id
             JOIN stock_opname_items st ON st.obat_id = d.obat_id
             JOIN stock_opname_sessions ss ON ss.id = st.session_id
             LEFT JOIN obat o ON o.id = d.obat_id
             WHERE ds.kind = 'doctor' AND ds.status IN ${SENT_STATUSES}
               AND d.counted_qty IS NOT NULL
               AND ss.counted_by_is_doctor = 0 AND ss.status IN ${SENT_STATUSES}
               AND st.counted_qty IS NOT NULL AND st.counted_qty = st.system_qty_at_count
               AND st.counted_at < d.counted_at
               AND st.counted_at >= d.counted_at - INTERVAL ${Number(STAFF_COUNT_WINDOW_DAYS)} DAY
             ORDER BY d.counted_at DESC, d.id DESC, st.counted_at DESC, st.id DESC`
        );

        const newestStaffPerDoctorItem = new Map();
        for (const pair of pairs || []) {
            if (!newestStaffPerDoctorItem.has(pair.doctor_item_id)) {
                newestStaffPerDoctorItem.set(pair.doctor_item_id, pair);
            }
        }

        const flags = [];
        for (const pair of newestStaffPerDoctorItem.values()) {
            const [sumRows] = await connection.query(
                `SELECT COALESCE(SUM(quantity), 0) AS qty FROM stock_movements
                 WHERE obat_id = ? AND id > ? AND id <= ?`,
                [pair.obat_id, toInt(pair.staff_anchor), toInt(pair.doctor_anchor)]
            );
            const movementsBetween = Number((sumRows[0] || {}).qty || 0);
            const expectedQty = Number(pair.staff_qty) + movementsBetween;
            if (Number(pair.doctor_qty) >= expectedQty) continue;
            flags.push({
                obat_id: Number(pair.obat_id),
                code: pair.code,
                name: pair.name,
                unit: pair.unit,
                doctor_session_id: Number(pair.doctor_session_id),
                doctor_counted_at: pair.doctor_counted_at,
                doctor_qty: Number(pair.doctor_qty),
                staff_session_id: Number(pair.staff_session_id),
                staff_counted_at: pair.staff_counted_at,
                staff_qty: Number(pair.staff_qty),
                movements_between: movementsBetween,
                expected_qty: expectedQty
            });
        }
        return flags;
    });
}

module.exports = {
    BASELINE_ONLY_FULL,
    setBaseline,
    getBaselineAnchors,
    anchorFor,
    loadMovementsAfterAnchors,
    getStockCard,
    getDoctorMismatches
};
