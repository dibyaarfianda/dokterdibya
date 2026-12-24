'use strict';

/**
 * Purchase price rules: whole rupiah only, and a price far from what was paid
 * before needs a confirmation.
 */
const NOT_WHOLE_MESSAGE = 'Harga harus rupiah bulat tanpa koma.';
const MAX_PRICE = 99999999;
const ODD_FACTOR = 5;

function parseWholeRupiah(value) {
    if (Number.isInteger(value) && value >= 1 && value <= MAX_PRICE) return value;
    const error = new Error(NOT_WHOLE_MESSAGE);
    error.statusCode = 400;
    error.code = 'PRICE_NOT_WHOLE_RUPIAH';
    throw error;
}

function oddPriceComparator(newCost, comparators) {
    // Compared in integer sen: old costs may carry decimals.
    const newSen = Math.round(newCost * 100);
    for (const { label, cost } of comparators) {
        if (!(cost > 0)) continue;
        const costSen = Math.round(cost * 100);
        if (newSen > ODD_FACTOR * costSen) return { label, cost, direction: 'di atas' };
        if (newSen * ODD_FACTOR < costSen) return { label, cost, direction: 'di bawah' };
    }
    return null;
}

const formatRupiah = (value) => `Rp${Math.round(value).toLocaleString('id-ID')}`;

// The confirmation question for a price that oddPriceComparator flagged.
function oddPriceMessage(newCost, odd) {
    return `Harga ${formatRupiah(newCost)} jauh ${odd.direction} ${odd.label} ${formatRupiah(odd.cost)}. Yakin?`;
}

async function loadPriceComparators(queryable, obatId, excludeBatchId) {
    const exclude = excludeBatchId ? ' AND id <> ?' : '';
    const [batches] = await queryable.query(
        `SELECT cost_price FROM obat_batches
         WHERE obat_id = ? AND cost_price > 0${exclude}
         ORDER BY purchase_date DESC, id DESC LIMIT 1`,
        excludeBatchId ? [obatId, excludeBatchId] : [obatId]
    );
    const [obat] = await queryable.query('SELECT default_cost_price FROM obat WHERE id = ?', [obatId]);

    // DECIMAL columns arrive as strings from mysql2.
    return [
        { label: 'pembelian terakhir', cost: Number(batches[0]?.cost_price) },
        { label: 'harga dasar', cost: Number(obat[0]?.default_cost_price) }
    ].filter((comparator) => comparator.cost > 0);
}

module.exports = { parseWholeRupiah, oddPriceComparator, oddPriceMessage, loadPriceComparators };
