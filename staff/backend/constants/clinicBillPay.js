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

/** Additional bill id of a bill order (snapshot.additional_billing_id, positive integer), else null = main bill. */
function clinicBillAdditionalId(order) {
    const snapshot = parseOrderSnapshot(order);
    const id = snapshot ? snapshot.additional_billing_id : undefined;
    return Number.isInteger(id) && id > 0 ? id : null;
}

/** True when the order is a bill order for this mr_id and this bill (additionalId null/undefined/0 = main bill). */
function isSameClinicBill(order, mrId, additionalId) {
    if (!isClinicBillOrder(order)) return false;
    return clinicBillMrId(order) === mrId && clinicBillAdditionalId(order) === (additionalId || null);
}

// Order paid_at is written from the app clock into a DATETIME(0) column (MySQL rounds the
// milliseconds), the bill paid_at by NOW(): allow one second so an auto-lunas in the same
// second as the callback still counts as paid by the VA.
const VA_PAID_ROUNDING_MS = 1000;

/**
 * True when the bill was marked lunas at or after the VA order was paid, i.e. the VA money
 * paid this bill. False when the bill was already lunas before the VA money arrived, or when
 * either time is missing.
 */
function billPaidByVa(billPaidAt, orderPaidAt) {
    if (!billPaidAt || !orderPaidAt) return false;
    const billTime = new Date(billPaidAt).getTime();
    const orderTime = new Date(orderPaidAt).getTime();
    if (!Number.isFinite(billTime) || !Number.isFinite(orderTime)) return false;
    return billTime >= orderTime - VA_PAID_ROUNDING_MS;
}

module.exports = {
    VA_PAID_ROUNDING_MS,
    billPaidByVa,
    BILL_PRODUCT_CODE,
    BILL_CATEGORY,
    BILL_LABEL,
    BILL_EXPIRY_MINUTES,
    BILL_MIN_IDR,
    isClinicBillOrder,
    clinicBillCredit,
    clinicBillMrId,
    clinicBillAdditionalId,
    isSameClinicBill
};
