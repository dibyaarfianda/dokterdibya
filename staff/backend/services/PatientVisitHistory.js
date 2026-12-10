'use strict';

/**
 * What the patient portal shows under Riwayat Kunjungan: the patient's visits with a bill summary
 * (Klinik Privat only), and one visit's bill in detail (main bill + additional bills).
 *
 * Amounts reuse CheckupPrepayService (usable saldo, billAmounts, getBillForPatient,
 * getAdditionalBillForPatient) so the list, the detail and the VA page never disagree.
 * The patient id always comes from the session; a visit that is not hers is VISIT_NOT_FOUND (404).
 */

const crypto = require('crypto');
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
    // Whole rupiah of the bill: the cashier spends floor(total) from saldo and takes any cents in cash,
    // so cents never become a "+ Tunai Rp1" rest.
    const wholeTotal = total ? Math.floor(total) : null;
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
    if (saldo > 0 && wholeTotal !== null && saldo >= wholeTotal) return 'Saldo';
    const rest = METHOD_LABELS[paymentMethod] || 'Dibayar di kasir';
    if (saldo <= 0) return rest;
    return wholeTotal !== null
        ? `Saldo ${rupiah(saldo)} + ${rest} ${rupiah(wholeTotal - saldo)}`
        : `Saldo ${rupiah(saldo)} + ${rest}`;
}

/** Label and amount of the paid VA/QRIS order, only when that order is what paid this bill. */
function paidOrderInfo(paidAt, paidOrder) {
    return paidOrder && billPaidByVa(paidAt, paidOrder.paid_at)
        ? { label: paidOrder.method_label || null, amount: Number(paidOrder.amount_idr) || null }
        : { label: null, amount: null };
}
const NO_ORDER = { label: null, amount: null };

/** paymentLabel for one bill; orderInfo is paidOrderInfo(...) or null when no order paid it. */
function billPaymentLabel({ status, paymentMethod, saldoUsed, totalIdr, orderInfo }) {
    const info = orderInfo || NO_ORDER;
    return paymentLabel({
        status,
        paymentMethod: paymentMethod || null,
        saldoUsed,
        totalIdr,
        paidOrderLabel: info.label || null,
        paidOrderAmount: info.amount || null,
        paidByOrder: Boolean(info.label)
    });
}

// Visit invoice PDFs already uploaded, keyed by
// `visit:${mrId}:${per bill: key/status/updated_at/saldoShown/itemsHash}...:${todayWib}` (the PDF prints today's date),
// so a repeat view reuses the file instead of leaving a new R2 object each time. The saldo each section prints is
// in the key because it comes from the ledger, which does not touch the bill's updated_at.
// Bounded: the oldest entry goes first.
const INVOICE_CACHE_LIMIT = 500;
const ADDITIONAL_INVOICE_TITLE = 'Invoice Tagihan Tambahan';

function parseItemData(value, warn) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return {};
    try {
        return JSON.parse(value) || {};
    } catch (error) {
        if (warn) warn(error);
        return {};
    }
}

/** Short fingerprint of the loaded items: swapping items can keep the total, so updated_at may not move. */
function itemsHash(items) {
    const text = (items || [])
        .map(item => [item.id, Number(item.quantity) || 0, Number(item.price) || 0, Number(item.total) || 0].join(','))
        .join('|');
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}

/** Today's date in WIB (server time zone) as YYYY-MM-DD from local date parts: the PDF prints it. */
function localDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function createPatientVisitHistory({ db, prepay, ledger, logger, pdfGenerator, r2Storage, forBilling, now = () => new Date() }) {
    const prepayService = () => (typeof prepay === 'function' ? prepay() : prepay);
    const ledgerApi = () => ledger || require('./PatientCreditLedger');
    const pdfApi = () => pdfGenerator || require('../utils/pdf-generator');
    const r2Api = () => r2Storage || require('./r2Storage');
    const coverageFor = (executor, billing) => (forBilling || require('./CheckupPrepayCoverage').forBilling)(executor, billing);
    const invoiceCache = new Map();
    const parseItem = (item, kind, billId) => ({
        ...item,
        item_data: parseItemData(item.item_data, error => {
            if (logger && logger.warn) logger.warn('Patient invoice: bad item_data JSON', { kind, billId, itemId: item.id, message: error.message });
        })
    });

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
                `SELECT mr_id, status, portal_shown_at, id AS additional_billing_id
                   FROM sunday_clinic_additional_billings
                  WHERE patient_id = ? AND mr_id IN (?) AND status IN (?)`,
                [patientId, clinicMrIds, VISIBLE_BILL_STATUSES]
            );
            for (const row of additionalRows || []) {
                if (!isPortalShown(row)) continue;
                const entry = additionalByMr.get(row.mr_id) || { count: 0, unpaid: 0, firstUnpaidId: null };
                if (row.status !== 'cancelled') entry.count += 1;
                if (row.status === 'confirmed') {
                    entry.unpaid += 1;
                    const id = Number(row.additional_billing_id);
                    if (Number.isInteger(id) && id > 0 && (entry.firstUnpaidId === null || id < entry.firstUnpaidId)) entry.firstUnpaidId = id;
                }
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
        const orderInfoByMr = new Map();
        const orderLookupFailed = new Set();
        for (const bill of paidMain) {
            try {
                const detail = await prepayService().getBillForPatient(patientId, bill.mr_id);
                orderInfoByMr.set(bill.mr_id, paidOrderInfo(bill.paid_at, detail && detail.paid_order));
            } catch (error) {
                // Without the order we cannot tell how it was paid: show no label rather than a wrong one.
                orderLookupFailed.add(bill.mr_id);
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
                bill: null,
                // First bill the patient still has to pay: main first, then additional by id (null = nothing).
                unpaid_bill: null
            };
            const main = billByMr.get(visit.mr_id);
            if (main) {
                const additional = additionalByMr.get(visit.mr_id) || { count: 0, unpaid: 0, firstUnpaidId: null };
                if (main.status === 'confirmed') {
                    row.unpaid_bill = { mr_id: visit.mr_id, additional_billing_id: null };
                } else if (additional.firstUnpaidId !== null) {
                    row.unpaid_bill = { mr_id: visit.mr_id, additional_billing_id: additional.firstUnpaidId };
                }
                // Each bill previews the full usable saldo, like the bill detail and the VA page: whichever
                // bill is paid first spends it (accepted; the cashier and VA paths re-check saldo under lock).
                const { total, amountDue } = prepayService().billAmounts(main, usable);
                row.bill = {
                    status: main.status,
                    status_label: statusLabel(main.status),
                    payment_label: orderLookupFailed.has(main.mr_id) ? null : billPaymentLabel({
                        status: main.status,
                        paymentMethod: main.payment_method,
                        saldoUsed: usageById.get(String(main.id)) ? usageById.get(String(main.id)).used_idr : 0,
                        totalIdr: main.total,
                        orderInfo: orderInfoByMr.get(main.mr_id)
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
            'SELECT mr_id, visit_location, created_at AS visit_date FROM sunday_clinic_records WHERE mr_id = ? AND patient_id = ? LIMIT 1',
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
        const orderInfo = row.status === 'paid' ? paidOrderInfo(row.paid_at, bill.paid_order) : NO_ORDER;
        const paidOrderLabel = orderInfo.label;
        return {
            status: bill.status,
            status_label: statusLabel(bill.status),
            payment_label: billPaymentLabel({
                status: bill.status,
                paymentMethod: row.payment_method,
                saldoUsed,
                totalIdr: row.total,
                orderInfo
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
                `SELECT id, total FROM sunday_clinic_additional_billings
                  WHERE mr_id = ? AND patient_id = ? AND status IN (?) AND ${PORTAL_VISIBLE_SQL}
                  ORDER BY id`,
                [mrId, patientId, VISIBLE_BILL_STATUSES]
            );
            additional = [];
            for (const row of rows || []) {
                const bill = await prepayService().getAdditionalBillForPatient(patientId, mrId, Number(row.id));
                const orderInfo = bill.status === 'paid' ? paidOrderInfo(bill.paid_at, bill.paid_order) : NO_ORDER;
                additional.push({
                    ...bill,
                    status_label: statusLabel(bill.status),
                    payment_method_label: orderInfo.label,
                    payment_label: billPaymentLabel({
                        status: bill.status,
                        paymentMethod: bill.payment_method,
                        saldoUsed: bill.saldo_used_idr,
                        totalIdr: row.total != null ? row.total : bill.total_idr,
                        orderInfo
                    })
                });
            }
        }
        return { mr_id: mrId, main, additional };
    }

    const billNotFound = () => new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);

    /**
     * Read-only copy of what the staff invoice print feeds pdfGenerator.generateInvoice (main bill: items +
     * saldo coverage; additional bill: title + reference). Never writes invoice_url, printed_at or
     * portal_shown_at, and never adds a QR code. Only bills the patient can see (rule 2) have an invoice.
     */
    async function loadMainInvoice(patientId, mrId) {
        const [rows] = await db.query(
            `SELECT id, mr_id, patient_id, total, status, portal_shown_at, updated_at, paid_at, payment_method,
                    cancellation_reason, cancelled_at, cancelled_by, cancelled_by_name
               FROM sunday_clinic_billings
              WHERE mr_id = ? AND patient_id = ?
              ORDER BY created_at DESC LIMIT 1`,
            [mrId, patientId]
        );
        const billing = rows && rows[0];
        if (!billing || !VISIBLE_BILL_STATUSES.includes(billing.status) || !isPortalShown(billing)) throw billNotFound();
        const [items] = await db.query(
            `SELECT id, billing_id, item_type, item_code, item_name, quantity, price, total, item_data
               FROM sunday_clinic_billing_items WHERE billing_id = ? ORDER BY id`,
            [billing.id]
        );
        billing.items = (items || []).map(item => parseItem(item, 'main', billing.id));
        const order = await paidOrderOf(billing, mrId, () => prepayService().getBillForPatient(patientId, mrId));
        return {
            kind: 'main',
            billing,
            order,
            recordData: {
                mrId,
                status: billing.status,
                cancellation_reason: billing.cancellation_reason,
                cancelled_at: billing.cancelled_at,
                cancelled_by_name: billing.cancelled_by_name,
                prepay: withOnlinePart(await coverageFor(db, billing), order.info)
            }
        };
    }

    /**
     * The VA/QRIS order that paid this bill (paidOrderInfo), looked up once per bill. `failed` = the lookup
     * threw: we cannot tell how it was paid, so the invoice prints no label rather than a wrong one.
     * `detail` is what the lookup returned (the additional bill view also carries saldo_used_idr).
     */
    async function paidOrderOf(billing, mrId, lookup) {
        if (billing.status !== 'paid') return { info: NO_ORDER, failed: false, detail: null };
        try {
            const detail = await lookup();
            return { info: paidOrderInfo(billing.paid_at, detail && detail.paid_order), failed: false, detail };
        } catch (error) {
            if (logger && logger.warn) logger.warn('Visit invoice: paid order lookup failed', { mrId, billId: billing.id, message: error.message });
            return { info: NO_ORDER, failed: true, detail: null };
        }
    }

    // The VA/QRIS order that made the bill lunas is printed as an online payment, not as saldo.
    function withOnlinePart(prepay, info) {
        if (!prepay || !info || !info.label || !(info.amount > 0)) return prepay;
        return { ...prepay, online: { label: String(info.label).replace(/\s*\(.*\)\s*$/, ''), amount: info.amount } };
    }

    // Any bill the patient can see (rule 2) has an invoice, also when the main bill is not paid yet.
    async function loadAdditionalInvoice(patientId, mrId, additionalId) {
        const [rows] = await db.query(
            `SELECT ab.*
               FROM sunday_clinic_additional_billings ab
               JOIN sunday_clinic_billings parent ON parent.id = ab.parent_billing_id
              WHERE ab.id = ? AND ab.mr_id = ? AND ab.patient_id = ?`,
            [additionalId, mrId, patientId]
        );
        const billing = rows && rows[0];
        if (!billing || !VISIBLE_BILL_STATUSES.includes(billing.status) || !isPortalShown(billing)) throw billNotFound();
        const [items] = await db.query(
            `SELECT * FROM sunday_clinic_additional_billing_items
              WHERE additional_billing_id = ?
              ORDER BY id ASC`,
            [additionalId]
        );
        billing.items = (items || []).map(item => parseItem(item, 'additional', billing.id));
        return {
            kind: 'additional',
            billing,
            recordData: {
                mrId,
                invoiceReference: billing.reference_number,
                invoiceTitle: ADDITIONAL_INVOICE_TITLE,
                status: billing.status,
                cancellation_reason: billing.cancellation_reason,
                cancelled_at: billing.cancelled_at,
                cancelled_by_name: billing.cancelled_by_name
            }
        };
    }

    function rememberInvoice(key, value) {
        invoiceCache.delete(key);
        invoiceCache.set(key, value);
        while (invoiceCache.size > INVOICE_CACHE_LIMIT) {
            invoiceCache.delete(invoiceCache.keys().next().value);
        }
    }

    const isBillNotFound = error => error && error.code === 'BILL_NOT_FOUND';

    /** One invoice line for the PDF: name, quantity and the line total in whole rupiah. */
    const sectionItem = item => {
        const qty = Number(item.quantity) || 1;
        const lineTotal = item.total != null ? item.total : qty * (Number(item.price) || 0);
        return { name: item.item_name || item.description || '-', qty, subtotal: wholeRupiah(lineTotal) };
    };

    /**
     * Saldo the invoice prints as "Saldo dipakai": saldo spent on a paid bill minus the VA/QRIS credit that
     * passed through saldo (that part is printed as the online payment). Unpaid bills spend nothing yet.
     * A failed order lookup prints no saldo, because we cannot tell which part was online.
     */
    function saldoFromOwnBalance(usedIdr, order) {
        if (order.failed) return 0;
        const online = order.info.label ? Math.max(0, Number(order.info.amount) || 0) : 0;
        return Math.max(0, wholeRupiah(usedIdr) - online);
    }

    function invoiceSection({ key, title, reference, billing, usedIdr, order }) {
        const paid = billing.status === 'paid';
        const saldoUsed = paid ? saldoFromOwnBalance(usedIdr, order) : 0;
        return {
            key,
            status: billing.status,
            updatedAt: billing.updated_at,
            rawItems: billing.items,
            orderFailed: order.failed,
            pdf: {
                title,
                reference,
                items: (billing.items || []).map(sectionItem),
                total: wholeRupiah(billing.total),
                saldoUsed,
                paymentLabel: paid && !order.failed ? billPaymentLabel({
                    status: billing.status,
                    paymentMethod: billing.payment_method,
                    saldoUsed: usedIdr,
                    totalIdr: billing.total,
                    orderInfo: order.info
                }) : null,
                paidAt: paid ? (billing.paid_at || null) : null,
                status: billing.status
            }
        };
    }

    /**
     * Sections of the visit invoice: the main bill, then additional bills by id. Only bills the patient can see
     * (portal rule) and that are not cancelled. An additional bill is listed even while the main bill is unpaid.
     */
    async function loadVisitInvoiceSections(patientId, mrId) {
        const sections = [];
        let main = null;
        try {
            main = await loadMainInvoice(patientId, mrId);
        } catch (error) {
            if (!isBillNotFound(error)) throw error;
        }
        if (main && main.billing.status !== 'cancelled') {
            const prepay = main.recordData.prepay;
            sections.push(invoiceSection({
                key: `main${main.billing.id}`,
                title: 'Tagihan Utama',
                reference: mrId,
                billing: main.billing,
                usedIdr: prepay && prepay.mode === 'used' ? Number(prepay.deduct_idr) || 0 : 0,
                order: main.order
            }));
        }

        const [rows] = await db.query(
            `SELECT id FROM sunday_clinic_additional_billings
              WHERE mr_id = ? AND patient_id = ? AND status IN ('confirmed', 'paid') AND ${PORTAL_VISIBLE_SQL}
              ORDER BY id`,
            [mrId, patientId]
        );
        for (const row of rows || []) {
            let doc;
            try {
                doc = await loadAdditionalInvoice(patientId, mrId, Number(row.id));
            } catch (error) {
                if (isBillNotFound(error)) continue;
                throw error;
            }
            const { billing } = doc;
            if (billing.status === 'cancelled') continue;
            // Saldo spent and the paying order come from the same view the bill page uses.
            const order = await paidOrderOf(billing, mrId,
                () => prepayService().getAdditionalBillForPatient(patientId, mrId, Number(billing.id)));
            const reference = billing.reference_number || `${mrId}-T${billing.id}`;
            const suffix = String(reference).split('-').pop();
            sections.push(invoiceSection({
                key: `additional${billing.id}`,
                title: `Tagihan Tambahan ${suffix}`,
                reference,
                billing,
                usedIdr: order.detail ? Number(order.detail.saldo_used_idr) || 0 : 0,
                order
            }));
        }
        return sections;
    }

    /**
     * One combined invoice PDF for the whole visit (main bill + additional bills). `_additionalId` is accepted
     * for old links (/additional/:id/invoice) and ignored. Read-only: never writes invoice_url or printed_at.
     */
    async function getVisitInvoice(patientId, mrId, _additionalId = null) {
        const visit = await findOwnVisit(patientId, mrId);
        if ((visit.visit_location || DEFAULT_VISIT_LOCATION) !== DEFAULT_VISIT_LOCATION) throw billNotFound();

        const sections = await loadVisitInvoiceSections(patientId, mrId);
        if (!sections.length) throw billNotFound();
        const key = [
            'visit', mrId,
            ...sections.map(s => [s.key, s.status, s.updatedAt, s.pdf.saldoUsed, itemsHash(s.rawItems)].join('/')),
            localDateKey(now())
        ].join(':');
        // A failed paid-order lookup prints no payment label; do not keep that copy for the rest of the day.
        const cacheable = !sections.some(s => s.orderFailed);

        let file = cacheable ? invoiceCache.get(key) : null;
        if (!file) {
            const [patients] = await db.query(
                'SELECT full_name, birth_date, phone FROM patients WHERE id = ? LIMIT 1',
                [patientId]
            );
            const patient = (patients && patients[0]) || {};
            const pdfSections = sections.map(s => s.pdf);
            const result = await pdfApi().generateVisitInvoice(
                {
                    mrId,
                    visitDate: visit.visit_date || null,
                    sections: pdfSections,
                    grandTotal: pdfSections.reduce((sum, s) => sum + s.total, 0)
                },
                { fullName: patient.full_name, birthDate: patient.birth_date, phone: patient.phone }
            );
            file = { r2Key: result.r2Key, filename: result.filename };
            if (cacheable) rememberInvoice(key, file);
        }
        const downloadUrl = await r2Api().getSignedDownloadUrl(file.r2Key, 3600);
        return { downloadUrl, filename: file.filename };
    }

    return { listVisits, getVisitBill, getVisitInvoice };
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
