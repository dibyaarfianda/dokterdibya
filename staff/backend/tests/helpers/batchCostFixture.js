// Batch 292 as in production. Sale ids between 1352 and 1366 are picked for the test.
const SALE_IDS = [1352, 1353, 1354, 1355, 1357, 1358, 1359, 1360, 1362, 1364, 1366];
const SALE_QTY = [30, 30, 15, 30, 15, 15, 15, 1, 15, 15, 15];

const movement = (id, movement_type, quantity, reference_type, reference_id, cost_price = '5.65') =>
    ({ id, movement_type, reference_type, reference_id, quantity, cost_price });

function fixture() {
    return {
        batch: {
            id: 292, obat_id: 77, obat_name: 'Obat Uji', unit: 'tablet', batch_number: 'B292',
            invoice_number: 'INV-292', quantity_remaining: 366, cost_price: '5.65', default_cost_price: '5925.00'
        },
        movements: [
            movement(9001, 'purchase', 600, 'purchase', 292),
            ...SALE_IDS.map((saleId, i) => movement(9002 + i, 'sale', -SALE_QTY[i], 'obat_sale', saleId)),
            movement(9013, 'sale', -15, 'sunday_clinic_billing', 501),
            movement(9014, 'sale', -15, 'sunday_clinic_billing', 502),
            movement(9015, 'sale', -8, 'sunday_clinic_billing', 503)
        ],
        sales: SALE_IDS.map((id, i) => ({ id, cost_total: '100.00', status: i % 2 ? 'payment_pending' : 'paid' })),
        returns: []
    };
}

module.exports = { SALE_IDS, SALE_QTY, movement, fixture };
