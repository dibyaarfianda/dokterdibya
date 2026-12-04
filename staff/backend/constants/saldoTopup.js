'use strict';

/**
 * Free-amount saldo top-up ("Isi saldo"). A top-up is a checkup_prepay payment order whose
 * product_code is 'isi_saldo' and whose item_snapshot says {kind:'topup', credit_idr}. The credit
 * (what lands in saldo) can be lower than amount_idr (what the patient pays, fees included).
 * The saldo lands in its own category 'isi_saldo'; it is deliberately NOT a booking category.
 */

const { CONSULTATION_CATEGORIES } = require('./consultationCategories');
const { parseOrderSnapshot } = require('./checkupPrepayProducts');
const { BILL_CATEGORY, BILL_LABEL } = require('./clinicBillPay');

const TOPUP_PRODUCT_CODE = 'isi_saldo';
const TOPUP_CATEGORY = 'isi_saldo';
const TOPUP_LABEL = 'Isi saldo';
const TOPUP_MIN_IDR = 50000;
const TOPUP_STEP_IDR = 1000;
const TOPUP_MAX_BALANCE_IDR = 5000000;

function isTopupOrder(order) {
    if (!order || order.product_code !== TOPUP_PRODUCT_CODE) return false;
    const snapshot = parseOrderSnapshot(order);
    return !!snapshot && snapshot.kind === 'topup';
}

/** Saldo credited by a top-up order: snapshot credit_idr when an integer in (0, amount_idr], else null. */
function topupCredit(order) {
    const snapshot = parseOrderSnapshot(order);
    const credit = snapshot ? snapshot.credit_idr : undefined;
    const amount = Number(order && order.amount_idr);
    if (!Number.isInteger(credit) || credit <= 0) return null;
    if (!Number.isInteger(amount) || credit > amount) return null;
    return credit;
}

function saldoCategoryLabel(code) {
    if (code === TOPUP_CATEGORY) return TOPUP_LABEL;
    if (code === BILL_CATEGORY) return BILL_LABEL;
    return CONSULTATION_CATEGORIES[code] || code;
}

module.exports = {
    TOPUP_PRODUCT_CODE,
    TOPUP_CATEGORY,
    TOPUP_LABEL,
    TOPUP_MIN_IDR,
    TOPUP_STEP_IDR,
    TOPUP_MAX_BALANCE_IDR,
    isTopupOrder,
    topupCredit,
    saldoCategoryLabel
};
