// Tanggungan petugas: which staff bear an approved stock shortage, and what has been paid.
// Record only. Nothing here writes stock, batches, movements, payroll or closing, and nothing
// here creates a liability on its own: the approver names the staff and the amounts.
// Spec: docs/superpowers/specs/2026-12-18-staff-liability-design.md
const db = require('../db');
const { ROLE_IDS } = require('../constants/roles');
const { stockLedgerError, effectiveUnitCost, differenceUnitValue } = require('./StockLedgerService');

const PAYMENT_METHODS = ['tunai', 'transfer', 'potong_gaji'];
const MAX_ENTRIES = 10;
const MAX_AMOUNT = 100000000;
const NOTE_MAX = 500;
const LIST_LIMIT = 500;

function rupiah(value) {
    return 'Rp' + Math.round(Number(value) || 0).toLocaleString('id-ID');
}

function parseAmount(raw) {
    const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    if (!Number.isInteger(n) || n <= 0 || n > MAX_AMOUNT) {
        throw stockLedgerError('Jumlah harus bilangan bulat lebih dari 0.', 400, 'INVALID_AMOUNT');
    }
    return n;
}

function cleanText(raw, label) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length > NOTE_MAX) {
        throw stockLedgerError(`${label} paling banyak ${NOTE_MAX} karakter.`, 400, 'TEXT_TOO_LONG');
    }
    return text || null;
}

// Today as a calendar date in server time (WIB); never toISOString for a date-only value.
function todayLocal(now = new Date()) {
    const pad = (x) => String(x).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function parsePaidOn(raw, now = new Date()) {
    const text = String(raw || '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
    const real = date && date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1
        && date.getDate() === Number(match[3]);
    if (!real) throw stockLedgerError('Tanggal pembayaran tidak valid.', 400, 'INVALID_DATE');
    if (text > todayLocal(now)) throw stockLedgerError('Tanggal pembayaran tidak boleh di masa depan.', 400, 'INVALID_DATE');
    return text;
}

function normalizeEntries(raw) {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ENTRIES) {
        throw stockLedgerError('Pilih paling sedikit satu petugas.', 400, 'INVALID_ENTRIES');
    }
    const seen = new Set();
    return raw.map((entry) => {
        const staffId = String((entry && entry.staff_id) || '').trim();
        if (!staffId) throw stockLedgerError('Petugas harus dipilih.', 400, 'INVALID_ENTRIES');
        if (seen.has(staffId)) throw stockLedgerError('Petugas yang sama dipilih dua kali.', 400, 'INVALID_ENTRIES');
        seen.add(staffId);
        return { staffId, amount: parseAmount(entry.amount_idr) };
    });
}

// What the request list shows for a shortage: default amount (purchase cost) and the ceiling
// (selling price). Zero for anything that is not a shortage.
function liabilityFigures(row) {
    const delta = Number(row.quantity_delta) || 0;
    if (delta >= 0) return { suggested: 0, cap: 0 };
    const cost = effectiveUnitCost({ defaultCostPrice: row.default_cost_price, latestBatchCost: row.latest_batch_cost });
    const value = differenceUnitValue({
        salePrice: row.sale_price, defaultCostPrice: row.default_cost_price, latestBatchCost: row.latest_batch_cost
    });
    return { suggested: Math.round(-delta * cost), cap: Math.ceil(-delta * value) };
}

function toView(row, payments) {
    const amount = Number(row.amount_idr) || 0;
    const paid = Math.min(amount, Number(row.paid_idr) || 0);
    const waived = row.status === 'waived';
    const remaining = waived ? 0 : Math.max(0, amount - paid);
    return {
        id: Number(row.id),
        adjustment_request_id: Number(row.adjustment_request_id),
        obat_id: Number(row.obat_id),
        obat_name: row.obat_name,
        unit: row.unit || '',
        quantity: Number(row.quantity),
        staff_id: row.staff_id,
        staff_name: row.staff_name,
        amount_idr: amount,
        paid_idr: paid,
        remaining_idr: remaining,
        state: waived ? 'waived' : (remaining === 0 ? 'paid' : 'open'),
        note: row.note || null,
        waived_reason: row.waived_reason || null,
        waived_by_name: row.waived_by_name || null,
        waived_at: row.waived_at || null,
        created_by_name: row.created_by_name,
        created_at: row.created_at,
        payments: payments || []
    };
}

async function listAssignableStaff() {
    const [rows] = await db.query(
        `SELECT u.new_id AS id, u.name
         FROM users u
         WHERE u.user_type = 'staff' AND u.is_active = 1
           AND (u.role_id IS NULL OR u.role_id NOT IN (?, ?))
         ORDER BY u.name ASC`,
        [ROLE_IDS.DOKTER, ROLE_IDS.FINANCE_MANAGER]
    );
    return (rows || []).map((row) => ({ id: row.id, name: row.name || row.id }));
}

// status: 'open' (something still to pay) or 'all'. staffId limits the list to one staff.
async function listLiabilities({ status = 'open', staffId = null } = {}) {
    if (!['open', 'all'].includes(status)) throw stockLedgerError('Status tidak valid', 400);
    const where = staffId ? 'WHERE l.staff_id = ?' : '';
    const [rows] = await db.query(
        `SELECT l.*, COALESCE(p.paid_idr, 0) AS paid_idr
         FROM staff_liabilities l
         LEFT JOIN (SELECT liability_id, SUM(amount_idr) AS paid_idr
                      FROM staff_liability_payments GROUP BY liability_id) p ON p.liability_id = l.id
         ${where}
         ORDER BY l.staff_name ASC, l.created_at DESC, l.id DESC
         LIMIT ${LIST_LIMIT}`,
        staffId ? [String(staffId)] : []
    );
    const list = rows || [];
    const byLiability = new Map();
    if (list.length) {
        const [payRows] = await db.query(
            `SELECT id, liability_id, paid_on, amount_idr, method, note, recorded_by_name, created_at
             FROM staff_liability_payments WHERE liability_id IN (?) ORDER BY paid_on ASC, id ASC`,
            [list.map((row) => row.id)]
        );
        for (const pay of payRows || []) {
            const key = Number(pay.liability_id);
            if (!byLiability.has(key)) byLiability.set(key, []);
            byLiability.get(key).push({
                id: Number(pay.id),
                paid_on: pay.paid_on,
                amount_idr: Number(pay.amount_idr),
                method: pay.method,
                note: pay.note || null,
                recorded_by_name: pay.recorded_by_name
            });
        }
    }
    const views = list.map((row) => toView(row, byLiability.get(Number(row.id))));
    return status === 'open' ? views.filter((view) => view.state === 'open') : views;
}

// What a staff member sees of her own liabilities: no approver names, no internal notes.
async function listMine(staffId) {
    const views = await listLiabilities({ status: 'all', staffId });
    return views.map((view) => ({
        id: view.id,
        obat_name: view.obat_name,
        unit: view.unit,
        quantity: view.quantity,
        amount_idr: view.amount_idr,
        paid_idr: view.paid_idr,
        remaining_idr: view.remaining_idr,
        state: view.state,
        created_at: view.created_at,
        payments: view.payments.map((pay) => ({ paid_on: pay.paid_on, amount_idr: pay.amount_idr, method: pay.method }))
    }));
}

// { staff_id: remaining } for every staff with something still open (payroll reminder).
async function outstandingByStaff() {
    const [rows] = await db.query(
        `SELECT l.staff_id, SUM(GREATEST(l.amount_idr - COALESCE(p.paid_idr, 0), 0)) AS remaining_idr
         FROM staff_liabilities l
         LEFT JOIN (SELECT liability_id, SUM(amount_idr) AS paid_idr
                      FROM staff_liability_payments GROUP BY liability_id) p ON p.liability_id = l.id
         WHERE l.status = 'active'
         GROUP BY l.staff_id
         HAVING remaining_idr > 0`
    );
    const result = {};
    for (const row of rows || []) result[row.staff_id] = Number(row.remaining_idr);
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

async function createForRequest(requestId, body, actor) {
    const entries = normalizeEntries(body && body.entries);
    const note = cleanText(body && body.note, 'Catatan');
    return inTransaction(async (connection) => {
        const [reqRows] = await connection.query(
            'SELECT * FROM stock_adjustment_requests WHERE id = ? FOR UPDATE', [requestId]
        );
        const request = reqRows && reqRows[0];
        if (!request) throw stockLedgerError('Pengajuan tidak ditemukan', 404, 'REQUEST_NOT_FOUND');
        if (request.status !== 'approved') {
            throw stockLedgerError('Tanggungan hanya untuk pengajuan yang sudah disetujui.', 409, 'REQUEST_NOT_APPROVED');
        }
        const quantity = -Number(request.quantity_delta);
        if (!(quantity > 0)) {
            throw stockLedgerError('Tanggungan hanya untuk selisih kurang.', 409, 'NOT_A_SHORTAGE');
        }

        const [obatRows] = await connection.query(
            `SELECT o.name, o.unit, o.price AS sale_price, o.default_cost_price,
                    (SELECT ob.cost_price FROM obat_batches ob
                      WHERE ob.obat_id = o.id AND ob.cost_price > 0
                      ORDER BY ob.purchase_date DESC, ob.id DESC LIMIT 1) AS latest_batch_cost
             FROM obat o WHERE o.id = ?`,
            [request.obat_id]
        );
        const obat = (obatRows && obatRows[0]) || {};

        const [staffRows] = await connection.query(
            `SELECT new_id AS id, name FROM users
             WHERE user_type = 'staff' AND is_active = 1 AND new_id IN (?)`,
            [entries.map((entry) => entry.staffId)]
        );
        const staffNames = new Map((staffRows || []).map((row) => [String(row.id), row.name || String(row.id)]));
        if (entries.some((entry) => !staffNames.has(entry.staffId))) {
            throw stockLedgerError('Petugas tidak ditemukan atau tidak aktif.', 400, 'STAFF_NOT_FOUND');
        }

        const [existing] = await connection.query(
            `SELECT staff_id, staff_name, amount_idr FROM staff_liabilities
             WHERE adjustment_request_id = ? AND status = 'active' FOR UPDATE`,
            [request.id]
        );
        const taken = new Map((existing || []).map((row) => [String(row.staff_id), row.staff_name]));
        const repeat = entries.find((entry) => taken.has(entry.staffId));
        if (repeat) {
            throw stockLedgerError(`${taken.get(repeat.staffId)} sudah menanggung selisih ini.`, 409, 'ALREADY_LIABLE');
        }

        const { cap } = liabilityFigures({ ...obat, quantity_delta: request.quantity_delta });
        const before = (existing || []).reduce((sum, row) => sum + Number(row.amount_idr), 0);
        const added = entries.reduce((sum, entry) => sum + entry.amount, 0);
        if (cap > 0 && before + added > cap) {
            throw stockLedgerError(`Total tanggungan melebihi nilai selisih (${rupiah(cap)}).`, 400, 'OVER_CAP');
        }

        const ids = [];
        for (const entry of entries) {
            const [result] = await connection.query(
                `INSERT INTO staff_liabilities
                    (adjustment_request_id, obat_id, obat_name, unit, quantity, staff_id, staff_name,
                     amount_idr, note, created_by_id, created_by_name)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [request.id, request.obat_id, obat.name || `Obat #${request.obat_id}`, obat.unit || null, quantity,
                    entry.staffId, staffNames.get(entry.staffId), entry.amount, note, actor.id, actor.name]
            );
            ids.push(result.insertId);
        }
        return { ids, total_idr: before + added };
    });
}

async function lockLiability(connection, id) {
    const [rows] = await connection.query('SELECT * FROM staff_liabilities WHERE id = ? FOR UPDATE', [id]);
    const liability = rows && rows[0];
    if (!liability) throw stockLedgerError('Tanggungan tidak ditemukan', 404, 'LIABILITY_NOT_FOUND');
    if (liability.status === 'waived') throw stockLedgerError('Tanggungan sudah dihapus.', 409, 'LIABILITY_WAIVED');
    const [paidRows] = await connection.query(
        'SELECT COALESCE(SUM(amount_idr), 0) AS paid_idr FROM staff_liability_payments WHERE liability_id = ?', [id]
    );
    const paid = Number(paidRows && paidRows[0] ? paidRows[0].paid_idr : 0);
    const remaining = Math.max(0, Number(liability.amount_idr) - paid);
    if (remaining === 0) throw stockLedgerError('Tanggungan sudah lunas.', 409, 'LIABILITY_PAID');
    return { liability, remaining };
}

async function recordPayment(id, body, actor, now = new Date()) {
    const amount = parseAmount(body && body.amount_idr);
    const paidOn = parsePaidOn(body && body.paid_on, now);
    const method = String((body && body.method) || '');
    if (!PAYMENT_METHODS.includes(method)) throw stockLedgerError('Cara bayar tidak valid.', 400, 'INVALID_METHOD');
    const note = cleanText(body && body.note, 'Catatan');
    return inTransaction(async (connection) => {
        const { liability, remaining } = await lockLiability(connection, id);
        if (amount > remaining) {
            throw stockLedgerError(`Jumlah melebihi sisa tanggungan (${rupiah(remaining)}).`, 400, 'OVER_REMAINING');
        }
        const [result] = await connection.query(
            `INSERT INTO staff_liability_payments
                (liability_id, paid_on, amount_idr, method, note, recorded_by_id, recorded_by_name)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [liability.id, paidOn, amount, method, note, actor.id, actor.name]
        );
        return { id: result.insertId, liability_id: Number(liability.id), remaining_idr: remaining - amount };
    });
}

async function waiveLiability(id, body, actor) {
    const reason = cleanText(body && body.reason, 'Alasan');
    if (!reason) throw stockLedgerError('Alasan penghapusan wajib diisi.', 400, 'REASON_REQUIRED');
    return inTransaction(async (connection) => {
        const { liability, remaining } = await lockLiability(connection, id);
        await connection.query(
            `UPDATE staff_liabilities
             SET status = 'waived', waived_reason = ?, waived_by_id = ?, waived_by_name = ?, waived_at = NOW()
             WHERE id = ?`,
            [reason, actor.id, actor.name, liability.id]
        );
        return { id: Number(liability.id), status: 'waived', waived_idr: remaining };
    });
}

module.exports = {
    PAYMENT_METHODS,
    liabilityFigures,
    listAssignableStaff,
    listLiabilities,
    listMine,
    outstandingByStaff,
    createForRequest,
    recordPayment,
    waiveLiability
};
