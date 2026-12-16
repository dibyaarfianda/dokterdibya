'use strict';

/**
 * Rules for "Tambah Stok": an expiry date is required unless staff state there is none,
 * and saving the same batch twice needs a confirmation.
 */
const EXPIRY_REQUIRED = 'Tanggal kedaluwarsa harus diisi, atau centang "Tidak ada tanggal".';
const EXPIRY_BOTH = 'Pilih salah satu: isi tanggal kedaluwarsa atau centang "Tidak ada tanggal".';
const EXPIRY_INVALID = 'Tanggal kedaluwarsa tidak valid.';
const DUPLICATE_MESSAGE = 'Batch ini sudah pernah dicatat pada tanggal pembelian yang sama. Simpan lagi?';

function isCalendarDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
    if (!match) return false;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (year < 2000 || year > 2100) return false;
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function expiryProblem(body) {
    const hasDate = body.expiry_date !== undefined && body.expiry_date !== null && String(body.expiry_date).trim() !== '';
    const noExpiry = body.no_expiry === true;
    if (hasDate && noExpiry) return EXPIRY_BOTH;
    if (!hasDate) return noExpiry ? null : EXPIRY_REQUIRED;
    return isCalendarDate(String(body.expiry_date).trim()) ? null : EXPIRY_INVALID;
}

async function findDuplicateBatch(queryable, { obatId, batchNumber, purchaseDate }) {
    const [rows] = await queryable.query(
        `SELECT id, quantity_purchased FROM obat_batches
         WHERE obat_id = ? AND batch_number = ? AND purchase_date = ?
         ORDER BY id DESC LIMIT 1`,
        [obatId, String(batchNumber).trim(), purchaseDate]
    );
    return rows[0] || null;
}

module.exports = { expiryProblem, findDuplicateBatch, EXPIRY_REQUIRED, DUPLICATE_MESSAGE };
