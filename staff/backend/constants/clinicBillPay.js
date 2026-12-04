'use strict';

/**
 * Paying a Klinik Privat bill by Duitku VA from the portal. A bill VA is a checkup_prepay payment
 * order with product_code 'tagihan_klinik' and snapshot {kind:'clinic_bill', mr_id, credit_idr}.
 * When paid it credits live saldo in the ledger-only category 'tagihan' (NOT a booking category).
 */

const { parseOrderSnapshot } = require('./checkupPrepayProducts');

const BILL_PRODUCT_CODE = 'tagihan_klinik';
const BILL_CATEGORY = 'tagihan';
const BILL_LABEL = 'Bayar tagihan';
const BILL_EXPIRY_MINUTES = 180;
const BILL_MIN_IDR = 10000;

function isClinicBillOrder(order) {
    if (!order || order.product_code !== BILL_PRODUCT_CODE) return false;
    const snapshot = parseOrderSnapshot(order);
    return !!snapshot && snapshot.kind === 'clinic_bill';
}

/** Saldo credited by a bill order: snapshot credit_idr when an integer in (0, amount_idr], else null. */
function clinicBillCredit(order) {
    const snapshot = parseOrderSnapshot(order);
    const credit = snapshot ? snapshot.credit_idr : undefined;
    const amount = Number(order && order.amount_idr);
    if (!Number.isInteger(credit) || credit <= 0) return null;
    if (!Number.isInteger(amount) || credit > amount) return null;
    return credit;
}

function clinicBillMrId(order) {
    const snapshot = parseOrderSnapshot(order);
    return snapshot && typeof snapshot.mr_id === 'string' && snapshot.mr_id ? snapshot.mr_id : null;
}

module.exports = {
    BILL_PRODUCT_CODE,
    BILL_CATEGORY,
    BILL_LABEL,
    BILL_EXPIRY_MINUTES,
    BILL_MIN_IDR,
    isClinicBillOrder,
    clinicBillCredit,
    clinicBillMrId
};
