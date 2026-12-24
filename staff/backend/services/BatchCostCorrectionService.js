const crypto = require('crypto');

// Correction of a wrong batch purchase price. computeImpact works out every stored copy of the
// price that has to change; it only reads and does not lock, callers lock.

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

// Allocations of one billing return that carry this batch at the old price.
function countAllocations(stockAllocations, batchId, oldSen) {
    const allocations = typeof stockAllocations === 'string' ? JSON.parse(stockAllocations) : (stockAllocations || []);
    return allocations.filter((a) => Number(a.batch_id) === batchId && hasCost(a.cost_price, oldSen)).length;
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
        if (hasCost(cost_price, oldSen)) movements.push(movement);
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
        [saleRows] = await connection.query('SELECT id, cost_total FROM obat_sales WHERE id IN (?)', [saleIds]);
    }
    const costedSales = new Set(saleRows.filter((s) => s.cost_total !== null).map((s) => Number(s.id)));
    const sales = saleIds
        .filter((id) => costedSales.has(id))
        .map((id) => ({ id, quantity: saleUnits.get(id), delta: (saleUnits.get(id) * diffSen) / 100 }));
    const uncostedIds = saleIds.filter((id) => !costedSales.has(id));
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
        warnings,
        fingerprint: fingerprintOf({
            batchId: batch.id, oldSen, newSen, movements, sales, returns, defaultCostFollows
        })
    };
}

module.exports = { computeImpact };
