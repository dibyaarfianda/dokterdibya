'use strict';

/**
 * What the patient portal shows under Riwayat Kunjungan: the patient's visits with a bill summary
 * (Klinik Privat only), and one visit's bill in detail (main bill + additional bills).
 *
 * Amounts reuse CheckupPrepayService (usable saldo, billAmounts, getBillForPatient,
 * getAdditionalBillForPatient) so the list, the detail and the VA page never disagree.
 * The patient id always comes from the session; a visit that is not hers is VISIT_NOT_FOUND (404).
 */

const { PremiumError } = require('./PremiumPaymentService');
const { DEFAULT_VISIT_LOCATION, locationDisplay } = require('../constants/visitLocations');
const { billPaidByVa } = require('../constants/clinicBillPay');
const { PORTAL_VISIBLE_SQL, isPortalShown } = require('../constants/clinicBillPortal');

const VISIBLE_BILL_STATUSES = ['confirmed', 'paid', 'cancelled'];

const wholeRupiah = value => Math.ceil(Number(value) || 0);

const STATUS_LABELS = { paid: 'Lunas', confirmed: 'Belum dibayar', cancelled: 'Dibatalkan' };
const METHOD_LABELS = { cash: 'Tunai', debit: 'Kartu debit', transfer: 'Transfer bank', saldo: 'Saldo' };

function statusLabel(status) {
    return STATUS_LABELS[status] || null;
}

function rupiah(amount) {
    return `Rp${wholeRupiah(amount).toLocaleString('id-ID')}`;
}

// "VA BNI" -> "Virtual Account BNI"; "QRIS" and labels already spelled out stay as they are.
function orderMethodLabel(label) {
    const text = String(label || '').trim();
    if (!text) return null;
    if (/^(virtual account|qris)/i.test(text)) return text;
    if (/^va\s/i.test(text)) return `Virtual Account ${text.slice(3).trim()}`;
    return text;
}

/**
 * How a paid bill was paid, in words for the patient. Not paid -> null.
 * An online payment (main bill 'online', or a VA/QRIS order that paid the bill) shows the order's method;
 * its saldo is just the VA credit, so no "Saldo + ..." split there. Otherwise a bill fully covered by
 * saldo is "Saldo", and part saldo is "Saldo Rp50.000 + <rest>".
 */
function paymentLabel({ status, paymentMethod = null, saldoUsed = 0, totalIdr = null, paidOrderLabel = null, paidOrderAmount = null, paidByOrder = false }) {
    if (status !== 'paid') return null;
    const total = Number(totalIdr) > 0 ? Number(totalIdr) : null;
    const orderLabel = paidByOrder ? orderMethodLabel(paidOrderLabel) : null;
    if (orderLabel) {
        // The order paid only part when saldo the patient already had covered the rest.
        const orderAmount = Number(paidOrderAmount);
        if (total && orderAmount > 0 && orderAmount < total) {
            return `Saldo ${rupiah(total - orderAmount)} + ${orderLabel} ${rupiah(orderAmount)}`;
        }
        return orderLabel;
    }
    if (paymentMethod === 'online') return 'Pembayaran online';
    const saldo = Math.max(0, Number(saldoUsed) || 0);
    if (paymentMethod === 'saldo') return 'Saldo';
    if (saldo > 0 && Number(totalIdr) > 0 && saldo >= Number(totalIdr)) return 'Saldo';
    const rest = METHOD_LABELS[paymentMethod] || 'Dibayar di kasir';
    if (saldo <= 0) return rest;
    return total && saldo < total
        ? `Saldo ${rupiah(saldo)} + ${rest} ${rupiah(total - saldo)}`
        : `Saldo ${rupiah(saldo)} + ${rest}`;
}

/** Label and amount of the paid VA/QRIS order, only when that order is what paid this bill. */
function paidOrderInfo(paidAt, paidOrder) {
    return paidOrder && billPaidByVa(paidAt, paidOrder.paid_at)
        ? { label: paidOrder.method_label || null, amount: Number(paidOrder.amount_idr) || null }
        : { label: null, amount: null };
}
function paidOrderFor(paidAt, paidOrder) {
    return paidOrderInfo(paidAt, paidOrder).label;
}

function createPatientVisitHistory({ db, prepay, ledger, logger }) {
    const prepayService = () => (typeof prepay === 'function' ? prepay() : prepay);
    const ledgerApi = () => ledger || require('./PatientCreditLedger');

    async function listVisits(patientId) {
        const [visits] = await db.query(
            `SELECT mr_id, mr_category, visit_location, status, created_at AS visit_date, finalized_at
               FROM sunday_clinic_records
              WHERE patient_id = ?
              ORDER BY created_at DESC`,
            [patientId]
        );
        const rows = visits || [];
        const clinicMrIds = rows
            .filter(visit => (visit.visit_location || DEFAULT_VISIT_LOCATION) === DEFAULT_VISIT_LOCATION)
            .map(visit => visit.mr_id);

        const billByMr = new Map();
        const additionalByMr = new Map();
        let usable = 0;
        if (clinicMrIds.length) {
            const [billRows] = await db.query(
                `SELECT id, mr_id, total, status, paid_at, portal_shown_at, payment_method
                   FROM sunday_clinic_billings
                  WHERE patient_id = ? AND mr_id IN (?) AND status IN (?)`,
                [patientId, clinicMrIds, VISIBLE_BILL_STATUSES]
            );
            for (const bill of billRows || []) {
                if (isPortalShown(bill)) billByMr.set(bill.mr_id, bill);
            }

            const [additionalRows] = await db.query(
                `SELECT mr_id, status, portal_shown_at
                   FROM sunday_clinic_additional_billings
                  WHERE patient_id = ? AND mr_id IN (?) AND status IN (?)`,
                [patientId, clinicMrIds, VISIBLE_BILL_STATUSES]
            );
            for (const row of additionalRows || []) {
                if (!isPortalShown(row)) continue;
                const entry = additionalByMr.get(row.mr_id) || { count: 0, unpaid: 0 };
                if (row.status !== 'cancelled') entry.count += 1;
                if (row.status === 'confirmed') entry.unpaid += 1;
                additionalByMr.set(row.mr_id, entry);
            }
            if ([...billByMr.values()].some(bill => bill.status === 'confirmed')) {
                usable = await prepayService().usableLiveSaldo(patientId);
            }
        }

        // Paid main bills: saldo actually spent and the order that paid them, for the payment label.
        const paidMain = [...billByMr.values()].filter(bill => bill.status === 'paid');
        const usageById = paidMain.length
            ? await ledgerApi().getUsageForBillings(db, paidMain.map(bill => bill.id))
            : new Map();
        const orderLabelByMr = new Map();
        for (const bill of paidMain) {
            try {
                const detail = await prepayService().getBillForPatient(patientId, bill.mr_id);
                orderLabelByMr.set(bill.mr_id, paidOrderInfo(bill.paid_at, detail && detail.paid_order));
            } catch (error) {
                if (logger && logger.warn) logger.warn('Visit history: paid order lookup failed', { mrId: bill.mr_id, message: error.message });
            }
        }

        return rows.map(visit => {
            const display = locationDisplay(visit.visit_location);
            const row = {
                mr_id: visit.mr_id,
                mr_category: visit.mr_category,
                visit_location: visit.visit_location,
                status: visit.status,
                visit_date: visit.visit_date,
                finalized_at: visit.finalized_at || null,
                location_name: display.name,
                location_short: display.shortName,
                location_logo: display.logo,
                location_color: display.color,
                bill: null
            };
            const main = billByMr.get(visit.mr_id);
            if (main) {
                const additional = additionalByMr.get(visit.mr_id) || { count: 0, unpaid: 0 };
                // Each bill previews the full usable saldo, like the bill detail and the VA page: whichever
                // bill is paid first spends it (accepted; the cashier and VA paths re-check saldo under lock).
                const { total, amountDue } = prepayService().billAmounts(main, usable);
                row.bill = {
                    status: main.status,
                    status_label: statusLabel(main.status),
                    payment_label: paymentLabel({
                        status: main.status,
                        paymentMethod: main.payment_method || null,
                        saldoUsed: usageById.get(String(main.id)) ? usageById.get(String(main.id)).used_idr : 0,
                        totalIdr: total,
                        paidOrderLabel: (orderLabelByMr.get(main.mr_id) || {}).label || null,
                        paidOrderAmount: (orderLabelByMr.get(main.mr_id) || {}).amount || null,
                        paidByOrder: Boolean((orderLabelByMr.get(main.mr_id) || {}).label)
                    }),
                    total_idr: total,
                    amount_due_idr: main.status === 'confirmed' ? amountDue : 0,
                    paid_at: main.status === 'paid' ? (main.paid_at || null) : null,
                    additional_count: additional.count,
                    additional_unpaid_count: additional.unpaid
                };
            }
            return row;
        });
    }

    async function findOwnVisit(patientId, mrId) {
        const [rows] = await db.query(
            'SELECT mr_id, visit_location FROM sunday_clinic_records WHERE mr_id = ? AND patient_id = ? LIMIT 1',
            [mrId, patientId]
        );
        if (!rows || !rows.length) throw new PremiumError('VISIT_NOT_FOUND', 'Kunjungan tidak ditemukan', 404);
        return rows[0];
    }

    async function loadMainBill(patientId, mrId) {
        const [rows] = await db.query(
            `SELECT id, mr_id, total, status, paid_at, portal_shown_at, payment_method
               FROM sunday_clinic_billings
              WHERE mr_id = ? AND patient_id = ?
              ORDER BY created_at DESC LIMIT 1`,
            [mrId, patientId]
        );
        return rows && rows[0] ? rows[0] : null;
    }

    async function loadItems(billingId) {
        const [items] = await db.query(
            'SELECT item_name, quantity, price, total FROM sunday_clinic_billing_items WHERE billing_id = ? ORDER BY id',
            [billingId]
        );
        return (items || []).map(item => ({
            name: item.item_name,
            quantity: Number(item.quantity) || 0,
            price_idr: wholeRupiah(item.price),
            total_idr: wholeRupiah(item.total)
        }));
    }

    async function mainBillDetail(patientId, mrId) {
        const row = await loadMainBill(patientId, mrId);
        if (!row || !['confirmed', 'paid', 'cancelled'].includes(row.status)) {
            return row && row.status === 'draft' ? { status: 'draft' } : null;
        }
        // Confirmed (or cancelled) but the invoice was never printed: the patient still sees "being prepared".
        if (!isPortalShown(row)) return { status: 'draft' };

        const items = await loadItems(row.id);
        if (row.status === 'cancelled') {
            return { status: 'cancelled', status_label: statusLabel('cancelled'), total_idr: wholeRupiah(row.total), items };
        }

        // Same amounts as the VA page (usable saldo, ceil totals); paid bills show the saldo actually spent.
        const bill = await prepayService().getBillForPatient(patientId, mrId);
        let saldoUsed = bill.saldo_used_idr;
        let amountDue = bill.amount_due_idr;
        if (row.status === 'paid') {
            const usage = await ledgerApi().getUsageForBillings(db, [row.id]);
            const entry = usage && usage.get(String(row.id));
            saldoUsed = entry ? Math.max(0, Number(entry.used_idr) || 0) : 0;
            amountDue = 0;
        }
        const orderInfo = row.status === 'paid' ? paidOrderInfo(row.paid_at, bill.paid_order) : { label: null, amount: null };
        const paidOrderLabel = orderInfo.label;
        return {
            status: bill.status,
            status_label: statusLabel(bill.status),
            payment_label: paymentLabel({
                status: bill.status,
                paymentMethod: row.payment_method || null,
                saldoUsed,
                totalIdr: bill.total_idr,
                paidOrderLabel,
                paidOrderAmount: orderInfo.amount,
                paidByOrder: Boolean(paidOrderLabel)
            }),
            total_idr: bill.total_idr,
            items,
            saldo_used_idr: saldoUsed,
            amount_due_idr: amountDue,
            paid_at: bill.paid_at,
            va_allowed: Boolean(bill.va_allowed),
            va_reason: bill.va_reason || null,
            // The bill row records no payment method; a paid VA order names it only when that VA paid this bill
            // (bill lunas at/after the VA was paid). A VA paid after a cash payment only became saldo.
            payment_method_label: paidOrderLabel
        };
    }

    async function getVisitBill(patientId, mrId) {
        const visit = await findOwnVisit(patientId, mrId);
        if ((visit.visit_location || DEFAULT_VISIT_LOCATION) !== DEFAULT_VISIT_LOCATION) {
            return { mr_id: mrId, main: null, additional: [] };
        }

        const main = await mainBillDetail(patientId, mrId);
        let additional = [];
        if (main && main.status !== 'draft') {
            const [rows] = await db.query(
                `SELECT id FROM sunday_clinic_additional_billings
                  WHERE mr_id = ? AND patient_id = ? AND status IN (?) AND ${PORTAL_VISIBLE_SQL}
                  ORDER BY id`,
                [mrId, patientId, VISIBLE_BILL_STATUSES]
            );
            additional = [];
            for (const row of rows || []) {
                const bill = await prepayService().getAdditionalBillForPatient(patientId, mrId, Number(row.id));
                const orderInfo = bill.status === 'paid' ? paidOrderInfo(bill.paid_at, bill.paid_order) : { label: null, amount: null };
                const orderLabel = orderInfo.label;
                additional.push({
                    ...bill,
                    status_label: statusLabel(bill.status),
                    payment_method_label: orderLabel,
                    payment_label: paymentLabel({
                        status: bill.status,
                        paymentMethod: bill.payment_method || null,
                        saldoUsed: bill.saldo_used_idr,
                        totalIdr: bill.total_idr,
                        paidOrderLabel: orderLabel,
                        paidOrderAmount: orderInfo.amount,
                        paidByOrder: Boolean(orderLabel)
                    })
                });
            }
        }
        return { mr_id: mrId, main, additional };
    }

    return { listVisits, getVisitBill };
}

let defaultService = null;
function getPatientVisitHistory() {
    if (!defaultService) {
        defaultService = createPatientVisitHistory({
            db: require('../db'),
            prepay: () => require('./CheckupPrepayService').getCheckupPrepayService(),
            ledger: require('./PatientCreditLedger'),
            logger: require('../utils/logger')
        });
    }
    return defaultService;
}

module.exports = { createPatientVisitHistory, getPatientVisitHistory, paymentLabel, statusLabel };
