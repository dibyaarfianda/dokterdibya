'use strict';

const {
    db,
    logger,
    findRecordByMrId,
    ROLE_NAMES,
    isSuperadminRole,
    activityLogger,
    sundayClinicMedifySyncQueue,
    normalizeMrId,
    getActorFromRequest,
    getBillingSnapshot,
    getAdditionalBillingSnapshot,
    ADDITIONAL_BILLING_PAYMENT_METHODS,
    realtimeSync,
    parseJson,
    isPatientUser,
    writeBillingAudit,
    writeAdditionalBillingAudit,
    createAdditionalBillingError,
    parseAdditionalBillingId,
    normalizeAdditionalBillingText,
    normalizeAdditionalBillingItems,
    insertAdditionalBillingItems,
    getAdditionalBillingRecordForUpdate,
    loadAdditionalBillingDocument,
    parseAuditSnapshot
} = require('./shared');
const { updateQueueStatus } = require('./queue');
const xenditPayment = require('../../utils/xendit-payment');
const { cancelMainBilling, cancelAdditionalBilling } = require('./billing-cancellation');
const { forBilling } = require('../CheckupPrepayCoverage');
const {
    lockLiveBalances,
    getLiveBalances,
    getPendingRefundHold,
    planUsage,
    recordUsage,
    recordAdditionalUsage,
    getUsageForAdditionalBillings
} = require('../PatientCreditLedger');
const { PAYMENT_METHODS: DUITKU_PAYMENT_METHODS } = require('../../utils/duitku-payment');
const { BILL_PRODUCT_CODE, billPaidByVa, clinicBillAdditionalId } = require('../../constants/clinicBillPay');

const SALDO_CHANGED_MESSAGE = 'Saldo pasien berubah. Muat ulang tagihan.';
const formatThousands = value => String(Math.trunc(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const BILLING_COLUMNS = [
    'id', 'mr_id', 'patient_id', 'subtotal', 'total', 'status', 'pending_changes',
    'change_requests', 'last_modified_by', 'last_modified_at', 'billing_data',
    'confirmed_at', 'confirmed_by', 'printed_at', 'printed_by', 'invoice_url',
    'etiket_url', 'created_at', 'updated_at', 'paid_at', 'paid_by',
    'accounting_date',
    'cancellation_reason', 'cancelled_at', 'cancelled_by', 'cancelled_by_name'
].join(', ');

const BILLING_ITEM_COLUMNS = [
    'id', 'billing_id', 'item_type', 'item_code', 'item_name',
    'quantity', 'price', 'total', 'item_data'
].join(', ');

const BILLING_REVISION_COLUMNS = [
    'id', 'mr_id', 'message', 'requested_by', 'status',
    'approved_at', 'approved_by', 'created_at', 'updated_at',
    'cancellation_reason', 'cancelled_at', 'cancelled_by', 'cancelled_by_name'
].join(', ');

async function getBillingPending(req, res, next) {
    try {
        // Open invoices are represented by the current billing status.
        const [billings] = await db.query(
            `SELECT
                scb.id,
                scb.mr_id,
                scb.total AS total_amount,
                scb.status,
                scb.created_at,
                scr.patient_id,
                COALESCE(p.full_name, sa.patient_name, scr.mr_id) as patient_name,
                COALESCE(p.phone, sa.patient_phone) as patient_phone,
                sa.appointment_date
             FROM sunday_clinic_billings scb
             LEFT JOIN sunday_clinic_records scr ON scr.mr_id = scb.mr_id
             LEFT JOIN patients p ON p.id = scr.patient_id
             LEFT JOIN sunday_appointments sa ON sa.id = scr.appointment_id
             WHERE scb.status IN ('draft', 'confirmed')
               AND scb.total > 0
             ORDER BY scb.created_at DESC
             LIMIT 50`
        );

        res.json({
            success: true,
            billings: billings.map(b => ({
                id: b.id,
                mr_id: b.mr_id,
                patient_name: b.patient_name,
                patient_phone: b.patient_phone,
                total_amount: b.total_amount,
                status: b.status,
                is_confirmed: b.status === 'confirmed',
                payment_status: 'unpaid',
                appointment_date: b.appointment_date,
                created_at: b.created_at
            }))
        });

    } catch (error) {
        console.error('Error fetching pending billings:', error);
        next(error);
    }
}

// Newest orders of a visit scanned for one bill: a visit has few bill orders (one open per bill).
const BILL_ORDER_SCAN_LIMIT = 50;

/** Newest live bill orders of this visit (main and additional), newest first. Throws on a DB error. */
async function loadVisitBillOrders(mrId, client = db) {
    const [rows] = await client.query(
        `SELECT order_ref, status, payment_method, amount_idr, created_at, expires_at, paid_at, qr_string, item_snapshot
           FROM payment_orders
          WHERE product_code = '${BILL_PRODUCT_CODE}'
            AND gateway_mode = 'live'
            AND JSON_UNQUOTE(JSON_EXTRACT(item_snapshot, '$.mr_id')) = ?
          ORDER BY created_at DESC, id DESC LIMIT ${BILL_ORDER_SCAN_LIMIT}`,
        [mrId]
    );
    return Array.isArray(rows) ? rows : [];
}

/**
 * Cashier view of the newest order of one bill (additionalId null = main bill), or null.
 * qr_string only while the order is a pending, unexpired QRIS (spec 6); never for expired/paid/failed/VA.
 */
function billVaPaymentView(orders, additionalId, billRow = null, now = new Date()) {
    const order = (orders || []).find(row => clinicBillAdditionalId(row) === (additionalId || null));
    if (!order) return null;
    const expiresAt = order.expires_at ? new Date(order.expires_at) : null;
    const unexpired = Boolean(expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt > now);
    const expired = order.status === 'pending' && order.expires_at && !unexpired;
    const method = DUITKU_PAYMENT_METHODS[order.payment_method];
    const methodType = method ? method.type : null;
    const billPaidAt = billRow && billRow.status === 'paid' ? billRow.paid_at : null;
    const openQris = order.status === 'pending' && unexpired && methodType === 'qris' && Boolean(order.qr_string);
    return {
        status: expired ? 'expired' : order.status,
        method_label: (method && method.label) || order.payment_method,
        amount_idr: Number(order.amount_idr) || 0,
        created_at: order.created_at,
        paid_at: order.paid_at || null,
        bill_paid_by_va: order.status === 'paid' && billPaidByVa(billPaidAt, order.paid_at),
        order_ref: order.order_ref,
        method_type: methodType,
        expires_at: order.expires_at || null,
        qr_string: openQris ? order.qr_string : null
    };
}

/** Newest live VA/QRIS order for this visit's main bill (read-only); a lookup failure only hides the line. */
async function loadBillVaPayment(mrId, billingRow = null) {
    try {
        return billVaPaymentView(await loadVisitBillOrders(mrId), null, billingRow);
    } catch (error) {
        logger.warn('Failed to load bill VA payment', { mrId, error: error.message });
        return null;
    }
}

/**
 * The VA/QRIS order that made this main bill lunas, as the invoice names it: { label, amount } or null.
 * Its money passes through saldo in the ledger; the invoice prints it as an online payment instead.
 */
function withOnlinePayment(prepay, online) {
    return prepay && online ? { ...prepay, online } : prepay;
}

async function loadOnlinePaymentForInvoice(mrId, billRow, client = db) {
    if (!billRow || billRow.status !== 'paid') return null;
    try {
        const view = billVaPaymentView(await loadVisitBillOrders(mrId, client), null, billRow);
        if (!view || view.status !== 'paid' || view.bill_paid_by_va !== true || !(view.amount_idr > 0)) return null;
        return { label: String(view.method_label || '').replace(/\s*\(.*\)\s*$/, '') || 'VA/QRIS', amount: view.amount_idr };
    } catch (error) {
        logger.warn('Failed to load online payment for invoice', { mrId, error: error.message });
        return null;
    }
}

/**
 * The QR printed on an invoice: only for a confirmed bill whose newest order is a pending, unexpired
 * QRIS (spec 6). Any lookup failure prints the invoice without the QR.
 */
async function loadOpenQrisForInvoice(mrId, additionalId, billRow, client = db) {
    if (!billRow || billRow.status !== 'confirmed') return null;
    try {
        const view = billVaPaymentView(await loadVisitBillOrders(mrId, client), additionalId, billRow);
        if (!view || !view.qr_string) return null;
        return { qrString: view.qr_string, amountIdr: view.amount_idr, expiresAt: view.expires_at };
    } catch (error) {
        logger.warn('Failed to load open QRIS for invoice', { mrId, additionalId, error: error.message });
        return null;
    }
}

async function getBillingByMrId(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({
            success: false,
            message: 'MR ID tidak valid.'
        });
    }

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        // Get billing record
        const [billingRows] = await db.query(
            // portal_shown_at / patient_cash_chosen_at: the patient's view and choice on the cashier card.
            `SELECT ${BILLING_COLUMNS}, portal_shown_at, patient_cash_chosen_at FROM sunday_clinic_billings WHERE mr_id = ? ORDER BY created_at DESC LIMIT 1`,
            [normalizedMrId]
        );

        let billing = null;
        if (billingRows.length > 0) {
            const billingRow = billingRows[0];
            const [itemRows] = await db.query(
                `SELECT ${BILLING_ITEM_COLUMNS} FROM sunday_clinic_billing_items WHERE billing_id = ? ORDER BY id`,
                [billingRow.id]
            );
            const [[pendingPayment]] = await db.query(
                `SELECT id, payment_method, amount, expires_at
                 FROM tagihan_payments
                 WHERE billing_id = ? AND status = 'pending'
                 ORDER BY created_at DESC
                 LIMIT 1`,
                [billingRow.id]
            );

            billing = {
                ...billingRow,
                has_pending_payment: !!pendingPayment,
                pending_payment: pendingPayment || null,
                // Live prepay saldo that pays (or paid) this bill; see CheckupPrepayCoverage.
                prepay: await forBilling(db, billingRow),
                va_payment: await loadBillVaPayment(normalizedMrId, billingRow),
                items: itemRows.map(item => ({
                    ...item,
                    item_data: parseJson(item.item_data, {})
                })),
                billing_data: parseJson(billingRow.billing_data, {}),
                change_requests: parseJson(billingRow.change_requests, [])
            };
        }

        res.json({
            success: true,
            data: billing
        });
    } catch (error) {
        logger.error('Failed to load Sunday clinic billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrId(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({
            success: false,
            message: 'MR ID tidak valid.'
        });
    }

    try {
        const { items = [], billingData = {} } = req.body;
        const hasRequestedStatus = Object.prototype.hasOwnProperty.call(req.body, 'status');
        const requestedStatus = hasRequestedStatus ? req.body.status : 'draft';
        if (!['draft', 'confirmed'].includes(requestedStatus)) {
            return res.status(400).json({ success: false, message: 'Status tagihan tidak valid. Gunakan aksi pembayaran atau pembatalan yang sesuai.' });
        }
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();

            // Check if billing exists
            const [existingRows] = await connection.query(
                `SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
                [normalizedMrId]
            );

            let billingId;
            let beforeSnapshot = null;
            let auditAction = 'billing_created';
            let statusToPersist = requestedStatus;

            if (existingRows.length > 0) {
                // Update existing billing
                const existingBilling = existingRows[0];
                billingId = existingBilling.id;
                beforeSnapshot = await getBillingSnapshot(connection, billingId);
                auditAction = 'billing_saved';
                statusToPersist = hasRequestedStatus ? requestedStatus : existingBilling.status;

                // Guard: paid billing cannot be edited
                if (existingBilling.status === 'cancelled') {
                    await connection.rollback();
                    return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
                }
                if (existingBilling.status === 'paid') {
                    await connection.rollback();
                    return res.status(400).json({ success: false, message: 'Tagihan sudah dibayar, tidak dapat diubah.' });
                }

                // Guard: confirmed billing - block if pending payment
                if (existingBilling.status === 'confirmed') {
                    const [[pendingPay]] = await connection.query(
                        `SELECT id FROM tagihan_payments WHERE billing_id = ? AND status = 'pending'`, [billingId]
                    );
                    if (pendingPay) {
                        await connection.rollback();
                        return res.status(400).json({ success: false, message: 'Ada pembayaran pending. Batalkan pembayaran terlebih dahulu.' });
                    }
                }

                // Delete existing items
                await connection.query(
                    `DELETE FROM sunday_clinic_billing_items WHERE billing_id = ?`,
                    [billingId]
                );
            } else {
                // Create new billing (will update totals later)
                const [result] = await connection.query(
                    `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, created_at, updated_at)
                     VALUES (?, ?, 0, 0, ?, ?, NOW(), NOW())`,
                    [normalizedMrId, recordRow.patient_id, statusToPersist, JSON.stringify(billingData)]
                );
                billingId = result.insertId;
            }

            // Insert items with validated prices
            let subtotal = 0;
            for (const item of items) {
                const quantity = item.quantity || 1;
                const itemType = item.item_type || 'tindakan';
                const itemName = item.item_name || '';
                const itemCode = item.item_code || null;
                let validatedPrice = 0;

                // Validate price based on item type
                if (itemType === 'obat') {
                    // Look up obat price from database
                    let obatRow = null;

                    if (itemCode) {
                        const [rows] = await connection.query(
                            `SELECT id, code, name, price FROM obat WHERE code = ?`,
                            [itemCode]
                        );
                        if (rows.length > 0) {
                            obatRow = rows[0];
                        }
                    }

                    if (!obatRow && itemName) {
                        const [rows] = await connection.query(
                            `SELECT id, code, name, price FROM obat WHERE LOWER(name) = ? LIMIT 1`,
                            [itemName.toLowerCase()]
                        );
                        if (rows.length > 0) {
                            obatRow = rows[0];
                        }
                    }

                    if (obatRow) {
                        validatedPrice = parseFloat(obatRow.price || 0);
                    } else {
                        logger.warn('Obat not found for billing item', { itemName, itemCode });
                    }
                } else if (itemType === 'tindakan') {
                    // Look up tindakan price from database
                    let tindakanRow = null;

                    if (itemCode) {
                        const [rows] = await connection.query(
                            `SELECT id, code, name, price FROM tindakan WHERE code = ?`,
                            [itemCode]
                        );
                        if (rows.length > 0) {
                            tindakanRow = rows[0];
                        }
                    }

                    if (!tindakanRow && itemName) {
                        const [rows] = await connection.query(
                            `SELECT id, code, name, price FROM tindakan WHERE LOWER(name) = ? LIMIT 1`,
                            [itemName.toLowerCase()]
                        );
                        if (rows.length > 0) {
                            tindakanRow = rows[0];
                        }
                    }

                    if (tindakanRow) {
                        validatedPrice = parseFloat(tindakanRow.price || 0);
                    } else {
                        logger.warn('Tindakan not found for billing item', { itemName, itemCode });
                    }
                } else if (itemType === 'admin') {
                    // Look up admin fee from tindakan table
                    const [adminRows] = await connection.query(
                        `SELECT id, code, name, price FROM tindakan
                         WHERE LOWER(category) = 'administratif'
                         OR LOWER(name) LIKE '%admin%'
                         ORDER BY id ASC LIMIT 1`,
                        []
                    );

                    if (adminRows.length > 0) {
                        validatedPrice = parseFloat(adminRows[0].price || 0);
                    } else {
                        // Fall back to default admin fee if not found in database
                        validatedPrice = 5000;
                        logger.warn('Admin fee not found in database, using default: 5000');
                    }
                }

                const itemTotal = quantity * validatedPrice;
                subtotal += itemTotal;

                await connection.query(
                    `INSERT INTO sunday_clinic_billing_items
                     (billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        billingId,
                        itemType,
                        itemCode,
                        itemName,
                        quantity,
                        validatedPrice,
                        itemTotal,
                        JSON.stringify(item.item_data || {})
                    ]
                );
            }

            // Update billing totals
            const total = subtotal;
            const actorName = getActorFromRequest(req).actorName;
            await connection.query(
                `UPDATE sunday_clinic_billings
                 SET subtotal = ?, total = ?, status = ?, billing_data = ?,
                     pending_changes = FALSE,
                     last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
                 WHERE id = ?`,
                [subtotal, total, statusToPersist, JSON.stringify(billingData), actorName, billingId]
            );

            const afterSnapshot = await getBillingSnapshot(connection, billingId);
            await writeBillingAudit(connection, req, {
                billingId,
                mrId: normalizedMrId,
                action: auditAction,
                summary: auditAction === 'billing_created'
                    ? 'Tagihan dibuat'
                    : 'Tagihan disimpan dan total diperbarui',
                beforeSnapshot,
                afterSnapshot
            });

            await connection.commit();

            res.json({
                success: true,
                message: 'Billing berhasil disimpan',
                data: {
                    billingId,
                    mrId: normalizedMrId
                }
            });
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    } catch (error) {
        logger.error('Failed to save Sunday clinic billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrIdObat(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const items = Array.isArray(req.body.items) ? req.body.items : null;

    if (!normalizedMrId) {
        return res.status(400).json({
            success: false,
            message: 'MR ID tidak valid.'
        });
    }

    if (!items) {
        return res.status(400).json({
            success: false,
            message: 'Payload items harus berupa array.'
        });
    }

    let connection;
    let medifySyncResult = null;

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [billingRows] = await connection.query(
            `SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        let billingId;
        let beforeSnapshot = null;

        if (billingRows.length === 0) {
            const [insertResult] = await connection.query(
                `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, created_at, updated_at)
                 VALUES (?, ?, 0, 0, 'draft', ?, NOW(), NOW())`,
                [normalizedMrId, recordRow.patient_id, JSON.stringify({ source: 'therapy-modal' })]
            );
            billingId = insertResult.insertId;
        } else {
            const existingBilling = billingRows[0];
            billingId = existingBilling.id;

            // Guard: paid billing cannot be edited
            if (existingBilling.status === 'cancelled') {
                await connection.rollback();
                return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
            }
            if (existingBilling.status === 'paid') {
                await connection.rollback();
                return res.status(400).json({ success: false, message: 'Tagihan sudah dibayar, tidak dapat diubah.' });
            }

            // Guard: confirmed billing - block if pending payment
            if (existingBilling.status === 'confirmed') {
                const [[pendingPay]] = await connection.query(
                    `SELECT id FROM tagihan_payments WHERE billing_id = ? AND status = 'pending'`, [billingId]
                );
                if (pendingPay) {
                    await connection.rollback();
                    return res.status(400).json({ success: false, message: 'Ada pembayaran pending. Batalkan pembayaran terlebih dahulu.' });
                }
            }

            beforeSnapshot = await getBillingSnapshot(connection, billingId);
        }

        // NOTE: No longer deleting existing items - now APPENDING new items
        // This allows users to add medications incrementally without losing previous selections

        for (const rawItem of items) {
            const name = typeof rawItem.name === 'string' ? rawItem.name.trim() : '';
            const quantity = Number(rawItem.quantity) > 0 ? Number(rawItem.quantity) : 1;
            const unit = typeof rawItem.unit === 'string' && rawItem.unit.trim() ? rawItem.unit.trim() : 'tablet';
            const caraPakai = typeof rawItem.caraPakai === 'string' ? rawItem.caraPakai.trim() : '';
            const latinSig = typeof rawItem.latinSig === 'string' ? rawItem.latinSig.trim() : '';
            const obatId = rawItem.obatId || rawItem.id || null;

            let obatRow = null;

            if (obatId) {
                const [rows] = await connection.query(
                    `SELECT id, code, name, price FROM obat WHERE id = ?`,
                    [obatId]
                );
                if (rows.length > 0) {
                    obatRow = rows[0];
                }
            }

            if (!obatRow && name) {
                const [rows] = await connection.query(
                    `SELECT id, code, name, price FROM obat WHERE LOWER(name) = ? LIMIT 1`,
                    [name.toLowerCase()]
                );
                if (rows.length > 0) {
                    obatRow = rows[0];
                }
            }

            if (!obatRow) {
                throw new Error(`Obat tidak ditemukan: ${name || obatId || 'tanpa nama'}`);
            }

            const price = parseFloat(obatRow.price || 0);
            const total = price * quantity;

            await connection.query(
                `INSERT INTO sunday_clinic_billing_items
                 (billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
                 VALUES (?, 'obat', ?, ?, ?, ?, ?, ?)` ,
                [
                    billingId,
                    obatRow.code || null,
                    obatRow.name,
                    quantity,
                    price,
                    total,
                    JSON.stringify({
                        caraPakai,
                        latinSig,
                        unit,
                        obatId: obatRow.id,
                        source: 'therapy-modal'
                    })
                ]
            );
        }

        const [[totals]] = await connection.query(
            `SELECT COALESCE(SUM(total), 0) AS subtotal FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billingId]
        );

        await connection.query(
            `UPDATE sunday_clinic_billings
             SET subtotal = ?, total = ?, pending_changes = FALSE,
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [
                totals.subtotal,
                totals.subtotal,
                req.user.name || req.user.id || 'Staff',
                billingId
            ]
        );

        const afterSnapshot = await getBillingSnapshot(connection, billingId);
        await writeBillingAudit(connection, req, {
            billingId,
            mrId: normalizedMrId,
            action: 'item_added',
            summary: `${items.length} item obat ditambahkan ke tagihan`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();

        if (recordRow.visit_location === 'rsia_melinda') {
            try {
                medifySyncResult = await sundayClinicMedifySyncQueue.enqueueTerapi({
                    mrId: normalizedMrId,
                    patientId: recordRow.patient_id,
                    visitLocation: recordRow.visit_location,
                    therapyItems: items,
                    eventAt: new Date().toISOString(),
                    createdBy: req.user?.name || req.user?.id || null
                });
            } catch (syncError) {
                logger.warn('Failed to enqueue terapi sync to Medify', {
                    mrId: normalizedMrId,
                    patientId: recordRow.patient_id,
                    error: syncError.message
                });
            }
        }

        const responsePayload = {
            success: true,
            message: 'Daftar obat berhasil diperbarui',
            data: {
                mrId: normalizedMrId,
                billingId,
                subtotal: totals.subtotal
            }
        };

        if (medifySyncResult) {
            responsePayload.sync = medifySyncResult;
        }

        res.json(responsePayload);
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback obat update', { error: rollbackError.message });
            }
        }

        logger.error('Failed to update obat items for Sunday clinic billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

// Portal pop up + push for a bill the patient can now see (first invoice print, or approve-changes on a
// bill already shown): fire-and-forget after the commit/update.
function notifyBillConfirmedSafely(mrId) {
    Promise.resolve()
        .then(() => require('../ClinicBillAutoPay').getClinicBillAutoPay().notifyBillConfirmed(mrId))
        .catch(error => logger.warn('Bill confirmed notification failed', { mr_id: mrId, error: error && error.message }));
}

// Portal pop up + push for an additional bill at its first invoice print: fire-and-forget after the commit.
function notifyAdditionalBillConfirmedSafely(mrId, additionalBillingId) {
    Promise.resolve()
        .then(() => require('../ClinicBillAutoPay').getClinicBillAutoPay().notifyAdditionalBillConfirmed(mrId, additionalBillingId))
        .catch(error => logger.warn('Additional bill confirmed notification failed', {
            mr_id: mrId,
            additional_billing_id: additionalBillingId,
            error: error && error.message
        }));
}

async function postBillingByMrIdConfirm(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    let connection;

    try {
        // Block patient users from confirming
        if (isPatientUser(req)) {
            return res.status(403).json({
                success: false,
                message: 'Akses ditolak'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        // Get billing ID first
        const [[billing]] = await connection.query(
            `SELECT id, status, portal_shown_at FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        if (!billing) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: 'Billing tidak ditemukan'
            });
        }

        if (billing.status === 'cancelled') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat dikonfirmasi.' });
        }
        if (billing.status === 'paid') {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: 'Billing sudah dibayar'
            });
        }

        const beforeSnapshot = await getBillingSnapshot(connection, billing.id);
        const staffName = getActorFromRequest(req).actorName;

        await connection.query(
            `UPDATE sunday_clinic_billings
             SET status = 'confirmed',
                 confirmed_at = NOW(),
                 confirmed_by = ?,
                 pending_changes = FALSE,
                 portal_shown_at = COALESCE(portal_shown_at, NOW()),
                 last_modified_by = ?,
                 last_modified_at = NOW(),
                 updated_at = NOW()
             WHERE mr_id = ?`,
            [staffName, staffName, normalizedMrId]
        );

        const afterSnapshot = await getBillingSnapshot(connection, billing.id);
        await writeBillingAudit(connection, req, {
            billingId: billing.id,
            mrId: normalizedMrId,
            action: 'billing_confirmed',
            summary: 'Tagihan dikonfirmasi',
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();
        connection.release();
        connection = null;
        // Confirm shows the bill in the portal (spec 2026-12-10 payment choice); notify once, after commit.
        const portalSent = !billing.portal_shown_at;
        if (portalSent) notifyBillConfirmedSafely(normalizedMrId);

        // NOTE: Stock deduction moved to payment completion endpoint
        // Stock will be deducted when billing is marked as 'paid'

        // Get patient name for notification
        const [[record]] = await db.query(
            `SELECT r.mr_id, p.full_name as patient_name
             FROM sunday_clinic_records r
             JOIN patients p ON r.patient_id = p.id
             WHERE r.mr_id = ?`,
            [normalizedMrId]
        );

        const patientName = record?.patient_name || 'Pasien';

        // Broadcast notification to all connected clients
        if (realtimeSync && realtimeSync.broadcast) {
            realtimeSync.broadcast({
                type: 'billing_confirmed',
                mrId: normalizedMrId,
                patientName,
                doctorName: staffName,
                timestamp: new Date().toISOString()
            });
        }

        // Log activity
        await activityLogger.logFromRequest(req, 'Confirm Billing',
            `Confirmed billing for ${patientName} (MR: ${normalizedMrId}) by ${staffName}`);

        res.json({
            success: true,
            message: 'Billing berhasil dikonfirmasi',
            patientName,
            portal_sent: portalSent
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback billing confirmation', { error: rollbackError.message });
            }
        }
        logger.error('Failed to confirm billing', { error: error.message });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function postBillingByMrIdMarkPaid(req, res, next) {
    try {
        const result = await markMainBillingPaid({ mrId: req.params.mrId, user: req.user, body: req.body || {} });
        res.status(result.status).json(result.body);
    } catch (error) {
        next(error);
    }
}

const SALDO_SHORT_MESSAGE = 'Saldo pasien tidak cukup untuk melunasi tagihan.';
// Spec 2026-12-10 payment choice: the cashier marks a bill paid only after a choice is recorded
// (the patient chose cash in the portal, or staff used "Pasien mengganti pembayaran").
const CHOICE_REQUIRED_MESSAGE = 'Pasien belum memilih cara bayar. Pakai "Pasien mengganti pembayaran" bila pasien membayar di kasir.';
const PENDING_CHANGES_MESSAGE = 'Tagihan sedang menunggu persetujuan perubahan.';

/**
 * Mark a confirmed main bill paid (cashier handler and system callers).
 * Returns { status, body, code? }; thrown errors propagate.
 * requireFullSaldo (system path): the live saldo must cover the whole total and the bill
 * must have no pending changes; the cashier's expected_prepay_idr check is skipped.
 */
async function markMainBillingPaid({ mrId, user, body, requireFullSaldo = false }) {
    const req = { user, body, params: { mrId } };
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const { payment_method, notes } = req.body;
    let lockName = null;
    let lockAcquired = false;
    let lockConnection = null;
    let markPaidTransactionStarted = false;

    try {
        // Get current billing
        const [[billing]] = await db.query(
            `SELECT ${BILLING_COLUMNS} FROM sunday_clinic_billings WHERE mr_id = ?`,
            [normalizedMrId]
        );

        if (!billing) {
            return { status: 404, code: 'NOT_FOUND', body: {
                success: false,
                message: 'Billing tidak ditemukan'
            } };
        }

        // Prevent concurrent duplicate processing for the same billing.
        lockName = `sunday_mark_paid_${billing.id}`;
        lockConnection = await db.getConnection();
        const [[lockRow]] = await lockConnection.query('SELECT GET_LOCK(?, 5) AS acquired', [lockName]);
        lockAcquired = Number(lockRow?.acquired || 0) === 1;
        if (!lockAcquired) {
            return { status: 409, code: 'LOCK_BUSY', body: {
                success: false,
                message: 'Billing sedang diproses oleh request lain. Silakan coba lagi.'
            } };
        }

        // Hold the invoice row through stock deduction and the paid update.
        await lockConnection.beginTransaction();
        markPaidTransactionStarted = true;
        const [[billingLocked]] = await lockConnection.query(
            `SELECT ${BILLING_COLUMNS} FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        if (!billingLocked) {
            return { status: 404, code: 'NOT_FOUND', body: {
                success: false,
                message: 'Billing tidak ditemukan'
            } };
        }

        if (billingLocked.status === 'paid') {
            return { status: 400, code: 'ALREADY_PAID', body: {
                success: false,
                message: 'Billing sudah dibayar'
            } };
        }

        if (billingLocked.status !== 'confirmed') {
            return { status: 400, code: 'NOT_CONFIRMED', body: {
                success: false,
                message: 'Billing harus dikonfirmasi terlebih dahulu sebelum pembayaran'
            } };
        }

        if (!requireFullSaldo) {
            const [[choiceRow]] = await lockConnection.query(
                'SELECT patient_cash_chosen_at FROM sunday_clinic_billings WHERE id = ?',
                [billingLocked.id]
            );
            if (!choiceRow || !choiceRow.patient_cash_chosen_at) {
                return { status: 409, code: 'CHOICE_REQUIRED', body: { success: false, message: CHOICE_REQUIRED_MESSAGE } };
            }
        }

        // Live prepay saldo (bayar di muka, Tahap 2) pays this bill first. Planned under the
        // patient's saldo lock BEFORE any stock movement: stock is deducted on other
        // connections, so refusing after it would leave stock out for a bill that stays
        // confirmed. The lock is held until this transaction commits or rolls back.
        const [[saldoRecord]] = await lockConnection.query(
            'SELECT mr_category FROM sunday_clinic_records WHERE mr_id = ?',
            [normalizedMrId]
        );
        const saldoBalances = await lockLiveBalances(lockConnection, billingLocked.patient_id);
        // Tahap 3: a pending withdrawal request holds its amount. Read after the saldo lock on the
        // same connection, with a locking read (a plain read could miss a request committed after
        // this transaction's snapshot). Usable saldo = live - hold. Without live saldo the hold
        // cannot change the plan, so its (gap-locking) read is skipped.
        const saldoLive = saldoBalances.reduce((sum, entry) => sum + Math.max(0, Math.trunc(Number(entry.balance_idr) || 0)), 0);
        const saldoHold = saldoLive > 0
            ? await getPendingRefundHold(lockConnection, billingLocked.patient_id, { forUpdate: true })
            : 0;
        // Saldo is spent in whole rupiah. The cashier path takes floor(total) and collects the cents in
        // cash (CheckupPrepayCoverage previews the same). The system path (bill paid by VA) has no one
        // to collect cents, and the VA charged ceil(total) - usable saldo, so it spends ceil(total).
        const billTotal = Math.max(0, Number(billingLocked.total) || 0);
        const saldoTarget = requireFullSaldo ? Math.ceil(billTotal) : Math.floor(billTotal);
        const saldoPlan = planUsage(
            saldoBalances,
            Math.min(saldoTarget, Math.max(0, saldoLive - saldoHold)),
            saldoRecord?.mr_category || null
        );
        const saldoPlanned = saldoPlan.reduce((sum, entry) => sum + entry.amount_idr, 0);
        if (requireFullSaldo) {
            // System path (bill paid by VA into saldo): the saldo must pay the whole bill, and a
            // bill waiting for change approval is never closed automatically.
            if (billingLocked.pending_changes) {
                return { status: 409, code: 'PENDING_CHANGES', body: { success: false, message: PENDING_CHANGES_MESSAGE } };
            }
            if (saldoPlanned < saldoTarget) {
                return { status: 409, code: 'SALDO_SHORT', body: { success: false, message: SALDO_SHORT_MESSAGE } };
            }
        } else {
            // The cashier must have seen exactly this amount, both ways: saldo that appeared (an old
            // cached page sends nothing) and saldo the page showed that is gone by the click.
            const saldoExpected = Number(req.body?.expected_prepay_idr || 0);
            if ((saldoPlanned > 0 || saldoExpected > 0) && saldoExpected !== saldoPlanned) {
                return { status: 409, code: 'SALDO_CHANGED', body: { success: false, message: SALDO_CHANGED_MESSAGE } };
            }
        }

        const beforeSnapshot = await getBillingSnapshot(db, billingLocked.id);

        const InventoryService = require('../InventoryService');

        // Get all obat items from billing and validate mapping first.
        // If mapping or stock is invalid, do not allow billing to be marked paid.
        const [obatItemsRaw] = await db.query(
            `SELECT bi.item_code, bi.item_name, bi.quantity,
                    COALESCE(
                        NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(bi.item_data, '$.obatId')) AS UNSIGNED), 0),
                        (SELECT o.id FROM obat o WHERE bi.item_code IS NOT NULL AND o.code = bi.item_code LIMIT 1),
                        (SELECT o.id FROM obat o WHERE bi.item_code REGEXP '^[0-9]+$' AND o.id = CAST(bi.item_code AS UNSIGNED) LIMIT 1),
                        (SELECT o.id FROM obat o WHERE LOWER(TRIM(o.name)) = LOWER(TRIM(bi.item_name)) ORDER BY o.is_active DESC, o.id ASC LIMIT 1)
                    ) AS obat_id
             FROM sunday_clinic_billing_items bi
             WHERE bi.billing_id = ? AND bi.item_type = 'obat'`,
            [billingLocked.id]
        );

        const invalidObatItems = obatItemsRaw.filter(item => !item.obat_id);
        if (invalidObatItems.length > 0) {
            return { status: 400, code: 'STOCK', body: {
                success: false,
                message: `Data obat tidak valid: ${invalidObatItems.map(i => i.item_name || i.item_code || 'tanpa nama').join(', ')}. Simpan ulang item obat sebelum menandai lunas.`
            } };
        }

        // Aggregate required qty per obat and pre-check stock availability.
        const requiredByObatId = new Map();
        for (const item of obatItemsRaw) {
            const obatId = Number(item.obat_id);
            const qty = parseInt(item.quantity, 10) || 0;
            requiredByObatId.set(obatId, (requiredByObatId.get(obatId) || 0) + qty);
        }

        if (requiredByObatId.size > 0) {
            const obatIds = Array.from(requiredByObatId.keys());
            const placeholders = obatIds.map(() => '?').join(',');
            const [stocks] = await db.query(
                `SELECT id, name, stock FROM obat WHERE id IN (${placeholders})`,
                obatIds
            );

            const [existingDeductionRows] = await db.query(
                `SELECT obat_id, ABS(SUM(quantity)) AS deducted_qty
                 FROM stock_movements
                 WHERE reference_type = 'sunday_clinic_billing'
                   AND reference_id = ?
                   AND movement_type = 'sale'
                   AND obat_id IN (${placeholders})
                 GROUP BY obat_id`,
                [billingLocked.id, ...obatIds]
            );
            const deductedMap = new Map(existingDeductionRows.map(row => [Number(row.obat_id), Number(row.deducted_qty || 0)]));

            const stockMap = new Map(stocks.map(row => [Number(row.id), row]));
            const insufficient = [];

            for (const obatId of obatIds) {
                const requiredQty = requiredByObatId.get(obatId) || 0;
                const alreadyDeducted = deductedMap.get(obatId) || 0;
                const remainingRequired = Math.max(0, requiredQty - alreadyDeducted);
                const row = stockMap.get(obatId);
                const available = row ? Number(row.stock) : 0;
                if (!row || available < remainingRequired) {
                    insufficient.push({
                        obatId,
                        name: row?.name || `Obat ID ${obatId}`,
                        required: remainingRequired,
                        alreadyDeducted,
                        available
                    });
                }
            }

            if (insufficient.length > 0) {
                return { status: 400, code: 'STOCK', body: {
                    success: false,
                    message: `Stok tidak cukup untuk: ${insufficient.map(i => `${i.name} (butuh ${i.required}, tersedia ${i.available})`).join('; ')}`,
                    insufficient
                } };
            }
        }

        // Deduct stock per obat using FIFO. Compare the total billed quantity of
        // each obat (therapy items are appended, so one obat can sit on several
        // lines) with what is already deducted for this billing; a retry only
        // deducts what is still missing.
        // If any deduction fails, abort and keep billing in confirmed status.
        const obatNameById = new Map();
        for (const item of obatItemsRaw) {
            const obatId = Number(item.obat_id);
            if (!obatNameById.has(obatId)) {
                obatNameById.set(obatId, item.item_name || `Obat ID ${obatId}`);
            }
        }

        for (const [obatId, requiredQty] of requiredByObatId) {
            const itemName = obatNameById.get(obatId);
            try {
                const [[existingDeduction]] = await db.query(
                    `SELECT ABS(COALESCE(SUM(quantity), 0)) AS deducted_qty
                     FROM stock_movements
                     WHERE reference_type = 'sunday_clinic_billing'
                       AND reference_id = ?
                       AND movement_type = 'sale'
                       AND obat_id = ?`,
                    [billingLocked.id, obatId]
                );

                const alreadyDeducted = Number(existingDeduction?.deducted_qty || 0);
                const remainingQty = Math.max(0, requiredQty - alreadyDeducted);

                if (remainingQty <= 0) {
                    logger.info(`Skip stock deduction for ${itemName} because it is already fully deducted`, {
                        mrId: normalizedMrId,
                        billingId: billingLocked.id,
                        obatId,
                        requiredQty,
                        alreadyDeducted
                    });
                    continue;
                }

                await InventoryService.deductStockFIFO(
                    obatId,
                    remainingQty,
                    'sunday_clinic_billing',
                    billingLocked.id,
                    req.user?.name || 'system'
                );
                logger.info(`Stock deducted for ${itemName}: ${remainingQty} units`);
            } catch (stockError) {
                logger.error(`Stock deduction failed for obat ${obatId} (${itemName})`, {
                    mrId: normalizedMrId,
                    billingId: billingLocked.id,
                    error: stockError.message
                });
                return { status: 500, code: 'STOCK', body: {
                    success: false,
                    message: `Gagal mengurangi stok untuk ${itemName}: ${stockError.message}`
                } };
            }
        }

        // Update status to paid only after stock deduction succeeds.
        const paidBy = req.user.name || req.user.id || 'Staff';
        // Same transaction as the paid status: a rollback undoes both.
        const saldoUsed = saldoPlanned > 0
            ? await recordUsage(lockConnection, {
                billingId: billingLocked.id,
                patientId: billingLocked.patient_id,
                plan: saldoPlan,
                actor: paidBy
            })
            : 0;
        const [paidResult] = await lockConnection.query(
            `UPDATE sunday_clinic_billings
             SET status = 'paid',
                 paid_at = NOW(),
                 payment_method = ?,
                 paid_by = ?,
                 last_modified_by = ?,
                 last_modified_at = NOW()
              WHERE mr_id = ? AND status = 'confirmed'`,
            // System path: 'saldo' when the patient paid from her saldo in the portal, else 'online' (VA/QRIS).
            [requireFullSaldo ? (payment_method === 'saldo' ? 'saldo' : 'online') : 'cash', paidBy, paidBy, normalizedMrId]
        );
        if (paidResult.affectedRows !== 1) {
            return { status: 409, code: 'STATUS_CHANGED', body: { success: false, message: 'Status tagihan berubah saat pembayaran diproses.' } };
        }
        await lockConnection.commit();
        markPaidTransactionStarted = false;

        const afterSnapshot = await getBillingSnapshot(db, billingLocked.id);
        await writeBillingAudit(db, req, {
            billingId: billingLocked.id,
            mrId: normalizedMrId,
            action: 'billing_marked_paid',
            summary: `Tagihan ditandai lunas (${payment_method || 'metode tidak dicatat'})`
                + (saldoUsed > 0 ? ` · saldo Rp ${formatThousands(saldoUsed)}` : ''),
            beforeSnapshot,
            afterSnapshot
        });

        // Auto-finalize the medical record when billing is paid
        try {
            const userId = req.user.new_id || req.user.id || null;
            await db.query(
                `UPDATE sunday_clinic_records
                 SET status = 'finalized',
                     finalized_at = NOW(),
                     finalized_by = ?
                 WHERE mr_id = ? AND status = 'draft'`,
                [userId, normalizedMrId]
            );
            logger.info(`Medical record ${normalizedMrId} auto-finalized after payment by user ${userId}`);
        } catch (finalizeError) {
            logger.error('Auto-finalize error:', finalizeError);
            // Don't fail the payment, just log the error
        }

        // Get patient name for notification
        const [[record]] = await db.query(
            `SELECT r.mr_id, p.full_name as patient_name
             FROM sunday_clinic_records r
             JOIN patients p ON r.patient_id = p.id
             WHERE r.mr_id = ?`,
            [normalizedMrId]
        );

        const patientName = record?.patient_name || 'Pasien';

        // Broadcast notification
        if (realtimeSync && realtimeSync.broadcast) {
            realtimeSync.broadcast({
                type: 'billing_paid',
                mrId: normalizedMrId,
                patientName,
                paidBy: req.user.name || req.user.id || 'Staff',
                timestamp: new Date().toISOString()
            });
        }

        // Update queue status to lunas (klinik_private only - billing only exists for klinik_private)
        await updateQueueStatus(normalizedMrId, 'lunas');

        // Log activity (activity_logs.user_id is NOT NULL: the system actor has no user id;
        // its trail is the billing audit row written above).
        if (req.user?.role !== 'system') {
            await activityLogger.logFromRequest(req, activityLogger.ACTIONS.FINALIZE_VISIT,
                `Marked billing paid for ${patientName} (MR: ${normalizedMrId}), Total: Rp ${billingLocked.total}`);
        }

        return { status: 200, body: {
            success: true,
            message: 'Pembayaran berhasil dicatat.',
            patientName,
            prepay: {
                deduct_idr: saldoUsed,
                remaining_due_idr: Math.max(0, Math.round(((Number(billingLocked.total) || 0) - saldoUsed) * 100) / 100)
            }
        } };
    } catch (error) {
        logger.error('Failed to mark billing as paid', { error: error.message });
        throw error;
    } finally {
        if (markPaidTransactionStarted) {
            try { await lockConnection.rollback(); } catch (rollbackError) {
                logger.error('Failed to rollback mark-paid billing lock', { error: rollbackError.message });
            }
        }
        if (lockAcquired && lockName) {
            try {
                await lockConnection.query('SELECT RELEASE_LOCK(?)', [lockName]);
            } catch (releaseError) {
                logger.error('Failed to release mark-paid lock', {
                    mrId: normalizedMrId,
                    lockName,
                    error: releaseError.message
                });
            }
        }
        if (lockConnection) lockConnection.release();
    }
}

async function postBillingByMrIdRequestRevision(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const { message, requestedBy } = req.body;
    let connection;

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [[billing]] = await connection.query(
            'SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE',
            [normalizedMrId]
        );
        if (!billing) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: 'Tagihan tidak ditemukan.' });
        }
        if (billing.status === 'cancelled') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat direvisi.' });
        }
        if (billing.status === 'paid') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan lunas tidak dapat direvisi. Gunakan retur / pengembalian atau tagihan tambahan.' });
        }
        // Insert revision request
        const [result] = await connection.query(
            `INSERT INTO sunday_clinic_billing_revisions (mr_id, message, requested_by, created_at)
             VALUES (?, ?, ?, NOW())`,
            [normalizedMrId, message, requestedBy || req.user.name]
        );
        await connection.commit();
        connection.release();
        connection = null;

        // Get patient name for notification
        const [[record]] = await db.query(
            `SELECT r.mr_id, p.full_name as patient_name
             FROM sunday_clinic_records r
             JOIN patients p ON r.patient_id = p.id
             WHERE r.mr_id = ?`,
            [normalizedMrId]
        );

        const patientName = record?.patient_name || 'Pasien';

        // Broadcast notification to dokter
        logger.info('About to broadcast revision_requested', {
            hasRealtimeSync: !!realtimeSync,
            hasBroadcast: !!(realtimeSync && realtimeSync.broadcast),
            mrId: normalizedMrId,
            revisionId: result.insertId
        });

        if (realtimeSync && realtimeSync.broadcast) {
            const broadcastResult = realtimeSync.broadcast({
                type: 'revision_requested',
                mrId: normalizedMrId,
                patientName,
                message,
                requestedBy: requestedBy || req.user.name,
                revisionId: result.insertId,
                timestamp: new Date().toISOString()
            });
            logger.info('Broadcast result:', { success: broadcastResult });
        } else {
            logger.warn('realtimeSync not available for broadcasting');
        }

        res.json({
            success: true,
            message: 'Usulan revisi berhasil dikirim',
            revisionId: result.insertId
        });
    } catch (error) {
        if (connection) await connection.rollback();
        logger.error('Failed to request revision', { error: error.message });
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function getBillingRevisionsPending(req, res, next) {
    try {
        const [revisions] = await db.query(
            `SELECT r.*, p.full_name as patient_name
             FROM sunday_clinic_billing_revisions r
             JOIN sunday_clinic_records rec ON r.mr_id = rec.mr_id
             JOIN patients p ON rec.patient_id = p.id
             WHERE r.status = 'pending'
             ORDER BY r.created_at DESC`
        );

        res.json({
            success: true,
            data: revisions
        });
    } catch (error) {
        logger.error('Failed to get revisions', { error: error.message });
        next(error);
    }
}

async function postBillingRevisionsByIdApprove(req, res, next) {
    const revisionId = req.params.id;
    let connection;

    try {
        const isDokter = req.user.role === ROLE_NAMES.DOKTER || req.user.is_superadmin || isSuperadminRole(req.user.role_id);

        if (!isDokter) {
            return res.status(403).json({
                success: false,
                message: 'Hanya dokter yang dapat menyetujui usulan'
            });
        }

        // Resolve the MR first, then lock the billing before the revision.
        const [[revision]] = await db.query(
            `SELECT ${BILLING_REVISION_COLUMNS} FROM sunday_clinic_billing_revisions WHERE id = ?`,
            [revisionId]
        );

        if (!revision) {
            return res.status(404).json({
                success: false,
                message: 'Usulan tidak ditemukan'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        const [[billing]] = await connection.query(
            'SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE',
            [revision.mr_id]
        );
        const [[lockedRevision]] = await connection.query(
            `SELECT ${BILLING_REVISION_COLUMNS} FROM sunday_clinic_billing_revisions WHERE id = ? FOR UPDATE`,
            [revisionId]
        );
        if (!billing || billing.status === 'cancelled' || lockedRevision?.status !== 'pending') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Usulan tidak dapat disetujui karena tagihan sudah lunas / dibatalkan atau usulan sudah ditutup. Gunakan retur untuk pengembalian tagihan lunas.' });
        }
        // Update revision status and revert billing to draft
        await connection.query(
            `UPDATE sunday_clinic_billing_revisions SET status = 'approved' WHERE id = ?`,
            [revisionId]
        );

        // Resolve old pending requests without reopening an immutable paid invoice.
        if (billing.status !== 'paid') {
            await connection.query(
                `UPDATE sunday_clinic_billings
                 SET status = 'draft', confirmed_at = NULL, confirmed_by = NULL
                 WHERE mr_id = ? AND status NOT IN ('paid', 'cancelled')`,
                [revision.mr_id]
            );
        }
        await connection.commit();
        connection.release();
        connection = null;

        res.json({
            success: true,
            message: billing.status === 'paid' ? 'Usulan ditutup. Tagihan sudah lunas; gunakan retur / pengembalian atau tagihan tambahan.' : 'Usulan disetujui. Billing dikembalikan ke draft',
            mrId: revision.mr_id
        });
    } catch (error) {
        if (connection) await connection.rollback();
        logger.error('Failed to approve revision', { error: error.message });
        next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function withBillingPrintLock(mrId, work) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[parentBilling]] = await connection.query(
            `SELECT ${BILLING_COLUMNS} FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [mrId]
        );
        const payload = await work(connection, parentBilling || null);
        await connection.commit();
        return payload;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function postBillingByMrIdPrintEtiket(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        const payload = await withBillingPrintLock(normalizedMrId, async (connection, billing) => {

        if (!billing || !['confirmed', 'paid', 'cancelled'].includes(billing.status)) {
            throw createAdditionalBillingError('Billing belum dikonfirmasi atau dibayar', 400);
        }
        if (billing.status === 'cancelled') {
            if (!billing.etiket_url) {
                throw createAdditionalBillingError('Etiket asli tidak tersedia untuk tagihan yang dibatalkan.', 409);
            }
            const r2Storage = require('../r2Storage');
            const signedUrl = await r2Storage.getSignedDownloadUrl(billing.etiket_url, 3600);
            return {
                success: true,
                downloadUrl: signedUrl,
                filename: billing.etiket_url.split('/').pop()
            };
        }

        // Get billing items from sunday_clinic_billing_items
        const [items] = await connection.query(
            `SELECT ${BILLING_ITEM_COLUMNS} FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billing.id]
        );

        // Parse item_data JSON for each item
        billing.items = items.map(item => ({
            ...item,
            item_data: typeof item.item_data === 'string' ? JSON.parse(item.item_data || '{}') : (item.item_data || {})
        }));

        // Get patient and record data
        const [[record]] = await connection.query(
            `SELECT r.*, p.full_name, p.birth_date, p.phone
             FROM sunday_clinic_records r
             JOIN patients p ON r.patient_id = p.id
             WHERE r.mr_id = ?`,
            [normalizedMrId]
        );

        const pdfGenerator = require('../../utils/pdf-generator');
        const result = await pdfGenerator.generateEtiket(
            billing,
            { fullName: record.full_name, birthDate: record.birth_date, phone: record.phone },
            { mrId: normalizedMrId }
        );

        await connection.query(
            `UPDATE sunday_clinic_billings
             SET printed_at = NOW(), printed_by = ?, etiket_url = ?
             WHERE mr_id = ? AND status <> 'cancelled'`,
            [req.user.name || req.user.id, result.r2Key, normalizedMrId]
        );
        // Get signed URL for download (valid for 1 hour)
        const r2Storage = require('../r2Storage');
        const signedUrl = await r2Storage.getSignedDownloadUrl(result.r2Key, 3600);

        // Return JSON with download URL (frontend will handle the download)
        return {
            success: true,
            downloadUrl: signedUrl,
            filename: result.filename
        };
        });
        return res.json(payload);
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        logger.error('Failed to print etiket', { error: error.message });
        next(error);
    }
}

async function postBillingByMrIdPrintInvoice(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        const payload = await withBillingPrintLock(normalizedMrId, async (connection, billing) => {

        if (!billing || !['confirmed', 'paid', 'cancelled'].includes(billing.status)) {
            throw createAdditionalBillingError('Billing belum dikonfirmasi atau dibayar', 400);
        }

        // Get billing items from sunday_clinic_billing_items
        const [items] = await connection.query(
            `SELECT ${BILLING_ITEM_COLUMNS} FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billing.id]
        );

        // Parse item_data JSON for each item
        billing.items = items.map(item => ({
            ...item,
            item_data: typeof item.item_data === 'string' ? JSON.parse(item.item_data || '{}') : (item.item_data || {})
        }));

        // Get patient and record data
        const [[record]] = await connection.query(
            `SELECT r.*, p.full_name, p.birth_date, p.phone
             FROM sunday_clinic_records r
             JOIN patients p ON r.patient_id = p.id
             WHERE r.mr_id = ?`,
            [normalizedMrId]
        );

        // While a QRIS payment is open, the reprint carries the QR so the patient can scan or photograph it.
        const qris = await loadOpenQrisForInvoice(normalizedMrId, null, billing, connection);
        const pdfGenerator = require('../../utils/pdf-generator');
        const result = await pdfGenerator.generateInvoice(
            billing,
            { fullName: record.full_name, birthDate: record.birth_date, phone: record.phone },
            { mrId: normalizedMrId, status: billing.status,
                cancellation_reason: billing.cancellation_reason,
                cancelled_at: billing.cancelled_at,
                cancelled_by_name: billing.cancelled_by_name,
                prepay: await withOnlinePayment(await forBilling(connection, billing),
                    await loadOnlinePaymentForInvoice(normalizedMrId, billing, connection)),
                ...(qris ? { qris } : {}) }
        );

        // Update printed status and store R2 key
        if (billing.status !== 'cancelled') {
            await connection.query(
                `UPDATE sunday_clinic_billings
                 SET printed_at = NOW(), printed_by = ?, invoice_url = ?
                 WHERE mr_id = ? AND status <> 'cancelled'`,
                [req.user.name || req.user.id, result.r2Key, normalizedMrId]
            );
        }

        // The first invoice print of a confirmed bill shows it in the patient portal (once; reprints never
        // set it again). The etiket print also sets printed_at, so it cannot be used for this.
        let firstShown = false;
        if (billing.status === 'confirmed') {
            const [shown] = await connection.query(
                `UPDATE sunday_clinic_billings
                 SET portal_shown_at = NOW()
                 WHERE mr_id = ? AND portal_shown_at IS NULL AND status = 'confirmed'`,
                [normalizedMrId]
            );
            firstShown = Boolean(shown && shown.affectedRows === 1);
        }

        // Get signed URL for download (valid for 1 hour)
        const r2Storage = require('../r2Storage');
        const signedUrl = await r2Storage.getSignedDownloadUrl(result.r2Key, 3600);

        // Return JSON with download URL (frontend will handle the download)
        return {
            success: true,
            downloadUrl: signedUrl,
            filename: result.filename,
            firstShown
        };
        });
        const { firstShown, ...body } = payload;
        if (firstShown) notifyBillConfirmedSafely(normalizedMrId);
        await activityLogger.logFromRequest(req, 'Print Invoice',
            `Printed invoice for MR: ${normalizedMrId}`);
        return res.json({ ...body, portal_sent: firstShown });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        logger.error('Failed to print invoice', { error: error.message });
        next(error);
    }
}

async function getBillingByMrIdAdditional(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat mengakses tagihan tambahan.' });
    }

    try {
        const [[parentBilling]] = await db.query(
            'SELECT id, patient_id FROM sunday_clinic_billings WHERE mr_id = ?',
            [normalizedMrId]
        );
        if (!parentBilling) {
            return res.status(404).json({ success: false, message: 'Tagihan utama tidak ditemukan.' });
        }

        const [rows] = await db.query(
            `SELECT id, portal_shown_at, patient_cash_chosen_at
             FROM sunday_clinic_additional_billings
             WHERE parent_billing_id = ?
             ORDER BY sequence_number DESC, id DESC`,
            [parentBilling.id]
        );
        const portalById = new Map(rows.map(row => [Number(row.id), row]));
        // Each bill's own newest VA/QRIS order (patient choice on the card); a lookup failure only hides it.
        let visitOrders = null;
        try {
            visitOrders = rows.length > 0 ? await loadVisitBillOrders(normalizedMrId) : [];
        } catch (error) {
            logger.warn('Failed to load additional bill VA payments', { mrId: normalizedMrId, error: error.message });
        }

        const snapshots = await Promise.all(
            rows.map(row => getAdditionalBillingSnapshot(db, row.id))
        );
        // Saldo shown to the cashier ("Saldo pasien" method): live minus pending withdrawal hold,
        // plain reads (the mark-paid core re-checks it under the saldo lock).
        const saldoUsage = await getUsageForAdditionalBillings(db, rows.map(row => row.id));
        const additionalBillings = snapshots
            .filter(Boolean)
            .map(snapshot => {
                const portal = portalById.get(Number(snapshot.billing.id)) || {};
                return {
                    ...snapshot.billing,
                    items: snapshot.items,
                    saldo_used_idr: saldoUsage.get(String(snapshot.billing.id))?.used_idr || 0,
                    portal_shown_at: portal.portal_shown_at || null,
                    patient_cash_chosen_at: portal.patient_cash_chosen_at || null,
                    va_payment: visitOrders ? billVaPaymentView(visitOrders, Number(snapshot.billing.id), snapshot.billing) : null
                };
            });

        let saldoUsable = 0;
        if (parentBilling.patient_id) {
            const balances = await getLiveBalances(db, parentBilling.patient_id);
            const live = balances.reduce((sum, entry) => sum + Math.max(0, Math.trunc(Number(entry.balance_idr) || 0)), 0);
            const hold = live > 0 ? await getPendingRefundHold(db, parentBilling.patient_id) : 0;
            saldoUsable = Math.max(0, live - hold);
        }

        res.json({ success: true, data: additionalBillings, saldo_usable_idr: saldoUsable });
    } catch (error) {
        logger.error('Failed to load Sunday Clinic additional billings', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrIdAdditional(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    let connection;
    let transactionStarted = false;

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat membuat tagihan tambahan.' });
    }

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [[parentBilling]] = await connection.query(
            `SELECT id, patient_id, status
             FROM sunday_clinic_billings
             WHERE mr_id = ?
             FOR UPDATE`,
            [normalizedMrId]
        );
        if (!parentBilling) {
            throw createAdditionalBillingError('Tagihan utama tidak ditemukan.', 404);
        }
        if (parentBilling.status !== 'paid') {
            throw createAdditionalBillingError('Tagihan tambahan hanya dapat dibuat setelah tagihan utama lunas.');
        }

        const items = await normalizeAdditionalBillingItems(connection, req.body.items);
        const [[sequenceRow]] = await connection.query(
            `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_sequence
             FROM sunday_clinic_additional_billings
             WHERE parent_billing_id = ?`,
            [parentBilling.id]
        );
        const sequenceNumber = Number(sequenceRow.next_sequence || 1);
        const referenceNumber = `${normalizedMrId}-T${String(sequenceNumber).padStart(2, '0')}`;
        const total = items.reduce((sum, item) => sum + Number(item.total || 0), 0);
        const actor = getActorFromRequest(req);

        const [insertResult] = await connection.query(
            `INSERT INTO sunday_clinic_additional_billings
             (parent_billing_id, mr_id, patient_id, sequence_number, reference_number,
              subtotal, total, status, created_by, last_modified_by, last_modified_at, metadata)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, NOW(), ?)`,
            [
                parentBilling.id,
                normalizedMrId,
                parentBilling.patient_id,
                sequenceNumber,
                referenceNumber,
                total,
                total,
                actor.actorName,
                actor.actorName,
                JSON.stringify({ source: 'staff-panel' })
            ]
        );

        await insertAdditionalBillingItems(connection, insertResult.insertId, items);
        const afterSnapshot = await getAdditionalBillingSnapshot(connection, insertResult.insertId);
        await writeAdditionalBillingAudit(connection, req, {
            additionalBillingId: insertResult.insertId,
            mrId: normalizedMrId,
            action: 'additional_billing_created',
            summary: `Tagihan tambahan ${referenceNumber} dibuat dengan ${items.length} item.`,
            beforeSnapshot: null,
            afterSnapshot
        });

        await connection.commit();
        transactionStarted = false;

        res.status(201).json({
            success: true,
            message: 'Tagihan tambahan berhasil dibuat sebagai draft.',
            data: { ...afterSnapshot.billing, items: afterSnapshot.items }
        });
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback additional billing creation', { error: rollbackError.message });
            }
        }
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logger.error('Failed to create Sunday Clinic additional billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function putBillingByMrIdAdditionalByAdditionalBillingId(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    let connection;
    let transactionStarted = false;

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat mengubah tagihan tambahan.' });
    }

    try {
        const additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const additionalBilling = await getAdditionalBillingRecordForUpdate(
            connection,
            normalizedMrId,
            additionalBillingId
        );
        if (additionalBilling.status !== 'draft') {
            throw createAdditionalBillingError('Hanya tagihan tambahan draft yang dapat diubah.');
        }

        const beforeSnapshot = await getAdditionalBillingSnapshot(connection, additionalBillingId);
        const items = await normalizeAdditionalBillingItems(connection, req.body.items);
        const total = items.reduce((sum, item) => sum + Number(item.total || 0), 0);

        await connection.query(
            'DELETE FROM sunday_clinic_additional_billing_items WHERE additional_billing_id = ?',
            [additionalBillingId]
        );
        await insertAdditionalBillingItems(connection, additionalBillingId, items);

        const actor = getActorFromRequest(req);
        await connection.query(
            `UPDATE sunday_clinic_additional_billings
             SET subtotal = ?, total = ?, last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [total, total, actor.actorName, additionalBillingId]
        );

        const afterSnapshot = await getAdditionalBillingSnapshot(connection, additionalBillingId);
        await writeAdditionalBillingAudit(connection, req, {
            additionalBillingId,
            mrId: normalizedMrId,
            action: 'additional_billing_updated',
            summary: `Tagihan tambahan ${additionalBilling.reference_number} diperbarui.`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();
        transactionStarted = false;

        res.json({
            success: true,
            message: 'Tagihan tambahan draft berhasil diperbarui.',
            data: { ...afterSnapshot.billing, items: afterSnapshot.items }
        });
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback additional billing update', { error: rollbackError.message });
            }
        }
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logger.error('Failed to update Sunday Clinic additional billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdConfirm(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    let connection;
    let transactionStarted = false;

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat mengonfirmasi tagihan tambahan.' });
    }

    try {
        const additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const additionalBilling = await getAdditionalBillingRecordForUpdate(
            connection,
            normalizedMrId,
            additionalBillingId
        );
        if (additionalBilling.status !== 'draft') {
            throw createAdditionalBillingError('Tagihan tambahan ini bukan draft.');
        }

        const [[itemCount]] = await connection.query(
            `SELECT COUNT(*) AS count
             FROM sunday_clinic_additional_billing_items
             WHERE additional_billing_id = ?`,
            [additionalBillingId]
        );
        if (!Number(itemCount.count || 0)) {
            throw createAdditionalBillingError('Tagihan tambahan harus berisi minimal satu item.');
        }

        const beforeSnapshot = await getAdditionalBillingSnapshot(connection, additionalBillingId);
        const actor = getActorFromRequest(req);
        await connection.query(
            `UPDATE sunday_clinic_additional_billings
             SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = ?,
                 portal_shown_at = COALESCE(portal_shown_at, NOW()),
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [actor.actorName, actor.actorName, additionalBillingId]
        );

        const afterSnapshot = await getAdditionalBillingSnapshot(connection, additionalBillingId);
        await writeAdditionalBillingAudit(connection, req, {
            additionalBillingId,
            mrId: normalizedMrId,
            action: 'additional_billing_confirmed',
            summary: `Tagihan tambahan ${additionalBilling.reference_number} dikonfirmasi.`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();
        transactionStarted = false;
        // Confirm shows the bill in the portal; notify once, after commit.
        const portalSent = !additionalBilling.portal_shown_at;
        if (portalSent) notifyAdditionalBillConfirmedSafely(normalizedMrId, additionalBillingId);

        res.json({
            success: true,
            message: 'Tagihan tambahan berhasil dikonfirmasi.',
            portal_sent: portalSent,
            data: { ...afterSnapshot.billing, items: afterSnapshot.items }
        });
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback additional billing confirmation', { error: rollbackError.message });
            }
        }
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logger.error('Failed to confirm Sunday Clinic additional billing', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

const ADDITIONAL_SALDO_SHORT_MESSAGE = 'Saldo pasien tidak cukup untuk tagihan tambahan ini.';

function additionalRefusal(status, code, message) {
    const error = createAdditionalBillingError(message, status);
    error.code = code;
    return error;
}

/**
 * Mark a confirmed additional bill paid (cashier handler and system callers).
 * Returns { status, code?, body }; unexpected errors propagate.
 * payment_method 'saldo' (cashier "Saldo pasien") or requireFullSaldo (system auto-pay after a
 * VA paid into saldo): the patient's usable live saldo (live - pending withdrawal hold) must
 * cover the whole bill, which is then paid from saldo only (no split with cash).
 */
async function markAdditionalBillingPaid({ mrId, additionalBillingId: rawAdditionalBillingId, user, body, requireFullSaldo = false }) {
    const req = { user: user || {}, body: body || {}, params: { mrId, additionalBillingId: rawAdditionalBillingId } };
    const normalizedMrId = normalizeMrId(mrId);
    let lockName = null;
    let lockAcquired = false;
    let lockConnection = null;
    let markPaidTransactionStarted = false;

    try {
        const additionalBillingId = parseAdditionalBillingId(rawAdditionalBillingId);
        const requestedMethod = typeof req.body.payment_method === 'string'
            ? req.body.payment_method.trim().toLowerCase()
            : '';
        const paidFromSaldo = requireFullSaldo || requestedMethod === 'saldo';
        const paymentMethod = paidFromSaldo ? 'saldo' : requestedMethod;
        if (!ADDITIONAL_BILLING_PAYMENT_METHODS.has(paymentMethod)) {
            throw additionalRefusal(400, 'INVALID_METHOD',
                'Metode pembayaran tagihan tambahan harus tunai, debit, transfer, atau saldo pasien.');
        }
        const paymentNotes = normalizeAdditionalBillingText(req.body.notes, 'Catatan pembayaran', 2000);

        const [[existingBilling]] = await db.query(
            `SELECT id
             FROM sunday_clinic_additional_billings
             WHERE id = ? AND mr_id = ?`,
            [additionalBillingId, normalizedMrId]
        );
        if (!existingBilling) {
            throw additionalRefusal(404, 'NOT_FOUND', 'Tagihan tambahan tidak ditemukan.');
        }

        lockName = `sunday_additional_mark_paid_${additionalBillingId}`;
        lockConnection = await db.getConnection();
        const [[lockRow]] = await lockConnection.query('SELECT GET_LOCK(?, 5) AS acquired', [lockName]);
        lockAcquired = Number(lockRow?.acquired || 0) === 1;
        if (!lockAcquired) {
            throw additionalRefusal(409, 'LOCK_BUSY',
                'Tagihan tambahan sedang diproses oleh request lain. Silakan coba lagi.');
        }

        await lockConnection.beginTransaction();
        markPaidTransactionStarted = true;
        await lockConnection.query('SELECT id FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE', [normalizedMrId]);
        const [[additionalBilling]] = await lockConnection.query(
            `SELECT ab.*, parent.status AS parent_billing_status
             FROM sunday_clinic_additional_billings ab
             JOIN sunday_clinic_billings parent ON parent.id = ab.parent_billing_id
             WHERE ab.id = ? AND ab.mr_id = ? FOR UPDATE`,
            [additionalBillingId, normalizedMrId]
        );
        if (!additionalBilling) {
            throw additionalRefusal(404, 'NOT_FOUND', 'Tagihan tambahan tidak ditemukan.');
        }
        if (additionalBilling.parent_billing_status !== 'paid') {
            throw additionalRefusal(400, 'PARENT_NOT_PAID', 'Tagihan utama harus lunas sebelum pembayaran tambahan dicatat.');
        }
        if (additionalBilling.status === 'paid') {
            throw additionalRefusal(400, 'ALREADY_PAID', 'Tagihan tambahan sudah dibayar.');
        }
        if (additionalBilling.status !== 'confirmed') {
            throw additionalRefusal(400, 'NOT_CONFIRMED', 'Tagihan tambahan harus dikonfirmasi sebelum pembayaran.');
        }
        if (!requireFullSaldo && !additionalBilling.patient_cash_chosen_at) {
            throw additionalRefusal(409, 'CHOICE_REQUIRED', CHOICE_REQUIRED_MESSAGE);
        }

        // Saldo is planned under the patient's saldo lock BEFORE any stock movement (stock is
        // deducted on other connections, so refusing after it would leave stock out for a bill
        // that stays confirmed). Lock order: bill rows above -> lockLiveBalances -> hold rows.
        // Cash, debit and transfer never touch saldo.
        let saldoPlan = [];
        if (paidFromSaldo) {
            const saldoBalances = await lockLiveBalances(lockConnection, additionalBilling.patient_id);
            const saldoLive = saldoBalances.reduce((sum, entry) => sum + Math.max(0, Math.trunc(Number(entry.balance_idr) || 0)), 0);
            const saldoHold = saldoLive > 0
                ? await getPendingRefundHold(lockConnection, additionalBilling.patient_id, { forUpdate: true })
                : 0;
            const saldoUsable = Math.max(0, saldoLive - saldoHold);
            const amountDue = Math.max(0, Math.ceil(Number(additionalBilling.total) || 0));
            if (saldoUsable < amountDue) {
                throw additionalRefusal(409, 'INSUFFICIENT_SALDO', ADDITIONAL_SALDO_SHORT_MESSAGE);
            }
            const expected = req.body.expected_saldo_idr;
            if (expected !== undefined && expected !== null && expected !== '' && Number(expected) !== saldoUsable) {
                throw additionalRefusal(409, 'SALDO_CHANGED', SALDO_CHANGED_MESSAGE);
            }
            saldoPlan = planUsage(saldoBalances, Math.min(amountDue, saldoUsable), 'tagihan');
            const saldoPlanned = saldoPlan.reduce((sum, entry) => sum + entry.amount_idr, 0);
            if (saldoPlanned < amountDue) {
                throw additionalRefusal(409, 'INSUFFICIENT_SALDO', ADDITIONAL_SALDO_SHORT_MESSAGE);
            }
        }

        const beforeSnapshot = await getAdditionalBillingSnapshot(db, additionalBillingId);
        const [obatItems] = await db.query(
            `SELECT abi.item_code, abi.item_name, abi.quantity,
                    COALESCE(
                        NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(abi.item_data, '$.obatId')) AS UNSIGNED), 0),
                        (SELECT o.id FROM obat o
                         WHERE abi.item_code IS NOT NULL
                           AND o.code COLLATE utf8mb4_unicode_ci = abi.item_code COLLATE utf8mb4_unicode_ci
                         LIMIT 1),
                        (SELECT o.id FROM obat o
                         WHERE LOWER(TRIM(o.name)) COLLATE utf8mb4_unicode_ci = LOWER(TRIM(abi.item_name)) COLLATE utf8mb4_unicode_ci
                         ORDER BY o.is_active DESC, o.id ASC
                         LIMIT 1)
                    ) AS obat_id
             FROM sunday_clinic_additional_billing_items abi
             WHERE abi.additional_billing_id = ? AND abi.item_type = 'obat'`,
            [additionalBillingId]
        );

        const invalidObatItems = obatItems.filter(item => !item.obat_id);
        if (invalidObatItems.length > 0) {
            throw additionalRefusal(400, 'STOCK',
                `Data obat tidak valid: ${invalidObatItems.map(item => item.item_name || item.item_code || 'tanpa nama').join(', ')}.`
            );
        }

        const requiredByObatId = new Map();
        for (const item of obatItems) {
            const obatId = Number(item.obat_id);
            const quantity = Number(item.quantity || 0);
            requiredByObatId.set(obatId, (requiredByObatId.get(obatId) || 0) + quantity);
        }

        if (requiredByObatId.size > 0) {
            const obatIds = Array.from(requiredByObatId.keys());
            const placeholders = obatIds.map(() => '?').join(',');
            const [stocks] = await db.query(
                `SELECT id, name, stock FROM obat WHERE id IN (${placeholders})`,
                obatIds
            );
            const [deductionRows] = await db.query(
                `SELECT obat_id, ABS(SUM(quantity)) AS deducted_qty
                 FROM stock_movements
                 WHERE reference_type = 'sunday_clinic_additional_billing'
                   AND reference_id = ?
                   AND movement_type = 'sale'
                   AND obat_id IN (${placeholders})
                 GROUP BY obat_id`,
                [additionalBillingId, ...obatIds]
            );
            const stockByObatId = new Map(stocks.map(row => [Number(row.id), row]));
            const deductedByObatId = new Map(
                deductionRows.map(row => [Number(row.obat_id), Number(row.deducted_qty || 0)])
            );
            const insufficient = [];

            for (const obatId of obatIds) {
                const row = stockByObatId.get(obatId);
                const requiredQuantity = requiredByObatId.get(obatId) || 0;
                const alreadyDeducted = deductedByObatId.get(obatId) || 0;
                const remainingQuantity = Math.max(0, requiredQuantity - alreadyDeducted);
                const available = Number(row?.stock || 0);
                if (!row || available < remainingQuantity) {
                    insufficient.push({
                        obatId,
                        name: row?.name || `Obat ID ${obatId}`,
                        required: remainingQuantity,
                        available
                    });
                }
            }

            if (insufficient.length > 0) {
                throw additionalRefusal(400, 'STOCK',
                    `Stok tidak cukup untuk: ${insufficient.map(item => `${item.name} (butuh ${item.required}, tersedia ${item.available})`).join('; ')}`
                );
            }

            const InventoryService = require('../InventoryService');
            for (const obatId of obatIds) {
                const requiredQuantity = requiredByObatId.get(obatId) || 0;
                const alreadyDeducted = deductedByObatId.get(obatId) || 0;
                const remainingQuantity = Math.max(0, requiredQuantity - alreadyDeducted);
                if (!remainingQuantity) {
                    continue;
                }

                await InventoryService.deductStockFIFO(
                    obatId,
                    remainingQuantity,
                    'sunday_clinic_additional_billing',
                    additionalBillingId,
                    req.user?.name || req.user?.id || 'system'
                );
            }
        }

        const actor = getActorFromRequest(req);
        // Same transaction as the paid status: a rollback undoes both.
        const saldoUsed = saldoPlan.length > 0
            ? await recordAdditionalUsage(lockConnection, {
                additionalBillingId,
                patientId: additionalBilling.patient_id,
                plan: saldoPlan,
                actor: actor.actorName
            })
            : 0;
        const [updateResult] = await lockConnection.query(
            `UPDATE sunday_clinic_additional_billings
             SET status = 'paid', payment_method = ?, payment_notes = ?, paid_at = NOW(), paid_by = ?,
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ? AND status = 'confirmed'`,
            [paymentMethod, paymentNotes || null, actor.actorName, actor.actorName, additionalBillingId]
        );
        if (!updateResult.affectedRows) {
            throw additionalRefusal(409, 'STATUS_CHANGED', 'Status tagihan tambahan berubah. Muat ulang halaman dan coba lagi.');
        }
        await lockConnection.commit();
        markPaidTransactionStarted = false;

        const afterSnapshot = await getAdditionalBillingSnapshot(db, additionalBillingId);
        await writeAdditionalBillingAudit(db, req, {
            additionalBillingId,
            mrId: normalizedMrId,
            action: 'additional_billing_marked_paid',
            summary: `Tagihan tambahan ${additionalBilling.reference_number} ditandai lunas (${paymentMethod}).`
                + (saldoUsed > 0 ? ` Saldo Rp ${formatThousands(saldoUsed)}.` : ''),
            beforeSnapshot,
            afterSnapshot
        });

        // activity_logs.user_id is NOT NULL: the system actor has no user id; its trail is the
        // additional billing audit row written above.
        if (req.user?.role !== 'system') {
            await activityLogger.logFromRequest(
                req,
                'Additional Billing Paid',
                `Marked additional billing ${additionalBilling.reference_number} paid for MR: ${normalizedMrId}`
            );
        }

        return { status: 200, body: {
            success: true,
            message: 'Pembayaran tagihan tambahan berhasil dicatat.',
            data: { ...afterSnapshot.billing, items: afterSnapshot.items }
        } };
    } catch (error) {
        if (error.statusCode) {
            return {
                status: error.statusCode,
                code: error.code || 'INVALID_INPUT',
                body: { success: false, message: error.message }
            };
        }
        logger.error('Failed to mark Sunday Clinic additional billing as paid', {
            mrId: normalizedMrId,
            error: error.message
        });
        throw error;
    } finally {
        if (markPaidTransactionStarted) {
            try { await lockConnection.rollback(); } catch (rollbackError) {
                logger.error('Failed to rollback additional mark-paid lock', { error: rollbackError.message });
            }
        }
        if (lockAcquired && lockName) {
            try {
                await lockConnection.query('SELECT RELEASE_LOCK(?)', [lockName]);
            } catch (releaseError) {
                logger.error('Failed to release additional billing payment lock', {
                    mrId: normalizedMrId,
                    lockName,
                    error: releaseError.message
                });
            }
        }
        if (lockConnection) lockConnection.release();
    }
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdMarkPaid(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat menandai tagihan tambahan lunas.' });
    }

    try {
        const result = await markAdditionalBillingPaid({
            mrId: req.params.mrId,
            additionalBillingId: req.params.additionalBillingId,
            user: req.user,
            body: req.body || {}
        });
        res.status(result.status).json(result.body);
    } catch (error) {
        next(error);
    }
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat mencetak tagihan tambahan.' });
    }

    try {
        const additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
        const payload = await withBillingPrintLock(normalizedMrId, async (connection, parentBilling) => {
        if (!parentBilling) throw createAdditionalBillingError('Tagihan utama tidak ditemukan.', 404);
        const { billing, record } = await loadAdditionalBillingDocument(normalizedMrId, additionalBillingId, connection);
        const qris = await loadOpenQrisForInvoice(normalizedMrId, additionalBillingId, billing, connection);
        const pdfGenerator = require('../../utils/pdf-generator');
        const result = await pdfGenerator.generateInvoice(
            billing,
            { fullName: record.full_name, birthDate: record.birth_date, phone: record.phone },
            {
                mrId: normalizedMrId,
                invoiceReference: billing.reference_number,
                invoiceTitle: 'Invoice Tagihan Tambahan',
                status: billing.status,
                cancellation_reason: billing.cancellation_reason,
                cancelled_at: billing.cancelled_at,
                cancelled_by_name: billing.cancelled_by_name,
                ...(qris ? { qris } : {})
            }
        );

        const actor = getActorFromRequest(req);
        if (billing.status !== 'cancelled') {
            await connection.query(
                `UPDATE sunday_clinic_additional_billings
                 SET invoice_printed_at = NOW(), invoice_printed_by = ?, invoice_url = ?
                 WHERE id = ? AND status <> 'cancelled'`,
                [actor.actorName, result.r2Key, additionalBillingId]
            );
        }

        // The first invoice print of a confirmed additional bill shows it in the patient portal (once).
        let firstShown = false;
        if (billing.status === 'confirmed') {
            const [shown] = await connection.query(
                `UPDATE sunday_clinic_additional_billings
                 SET portal_shown_at = NOW()
                 WHERE id = ? AND portal_shown_at IS NULL AND status = 'confirmed'`,
                [additionalBillingId]
            );
            firstShown = Boolean(shown && shown.affectedRows === 1);
        }

        const r2Storage = require('../r2Storage');
        const signedUrl = await r2Storage.getSignedDownloadUrl(result.r2Key, 3600);
        return { success: true, downloadUrl: signedUrl, filename: result.filename, referenceNumber: billing.reference_number, firstShown };
        });
        if (payload.firstShown) notifyAdditionalBillConfirmedSafely(normalizedMrId, additionalBillingId);
        await activityLogger.logFromRequest(
            req,
            'Print Additional Billing Invoice',
            `Printed additional billing invoice ${payload.referenceNumber} for MR: ${normalizedMrId}`
        );

        res.json({ success: true, downloadUrl: payload.downloadUrl, filename: payload.filename, portal_sent: payload.firstShown });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logger.error('Failed to print Sunday Clinic additional billing invoice', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdPrintEtiket(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    if (!normalizedMrId) {
        return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    }
    if (isPatientUser(req)) {
        return res.status(403).json({ success: false, message: 'Pasien tidak dapat mencetak etiket tagihan tambahan.' });
    }

    try {
        const additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
        const payload = await withBillingPrintLock(normalizedMrId, async (connection, parentBilling) => {
        if (!parentBilling) throw createAdditionalBillingError('Tagihan utama tidak ditemukan.', 404);
        const { billing, record } = await loadAdditionalBillingDocument(normalizedMrId, additionalBillingId, connection);
        if (billing.status === 'cancelled') {
            if (!billing.etiket_url) {
                throw createAdditionalBillingError('Etiket asli tidak tersedia untuk tagihan yang dibatalkan.', 409);
            }
            const r2Storage = require('../r2Storage');
            const signedUrl = await r2Storage.getSignedDownloadUrl(billing.etiket_url, 3600);
            return {
                success: true,
                downloadUrl: signedUrl,
                filename: billing.etiket_url.split('/').pop(),
                original: true
            };
        }
        if (!billing.items.some(item => item.item_type === 'obat' && Number(item.quantity) > 0)) {
            throw createAdditionalBillingError('Tagihan tambahan ini tidak memiliki item obat untuk dicetak etikelnya.');
        }

        const pdfGenerator = require('../../utils/pdf-generator');
        const result = await pdfGenerator.generateEtiket(
            billing,
            { fullName: record.full_name, birthDate: record.birth_date, phone: record.phone },
            { mrId: normalizedMrId, invoiceReference: billing.reference_number }
        );

        const actor = getActorFromRequest(req);
        await connection.query(
            `UPDATE sunday_clinic_additional_billings
             SET etiket_printed_at = NOW(), etiket_printed_by = ?, etiket_url = ?
             WHERE id = ? AND status <> 'cancelled'`,
            [actor.actorName, result.r2Key, additionalBillingId]
        );

        const r2Storage = require('../r2Storage');
        const signedUrl = await r2Storage.getSignedDownloadUrl(result.r2Key, 3600);
        return { success: true, downloadUrl: signedUrl, filename: result.filename, referenceNumber: billing.reference_number };
        });
        if (payload.original) {
            return res.json({ success: true, downloadUrl: payload.downloadUrl, filename: payload.filename });
        }
        await activityLogger.logFromRequest(
            req,
            'Print Additional Billing Etiket',
            `Printed additional billing etiket ${payload.referenceNumber} for MR: ${normalizedMrId}`
        );

        res.json({ success: true, downloadUrl: payload.downloadUrl, filename: payload.filename });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logger.error('Failed to print Sunday Clinic additional billing etiket', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrIdPrint(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        await db.query(
            `UPDATE sunday_clinic_billings
             SET printed_at = NOW(), printed_by = ?
             WHERE mr_id = ? AND status <> 'cancelled'`,
            [req.user.name || req.user.id || 'Staff', normalizedMrId]
        );

        res.json({
            success: true,
            message: 'Invoice berhasil dicetak',
            cashierName: req.user.name || req.user.id || 'Staff'
        });
    } catch (error) {
        logger.error('Failed to record print', { error: error.message });
        next(error);
    }
}

async function deleteBillingByMrIdItemsByItemType(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const itemType = req.params.itemType;

    // Validate item type
    if (!['tindakan', 'obat', 'admin'].includes(itemType)) {
        return res.status(400).json({
            success: false,
            message: 'Tipe item tidak valid. Gunakan: tindakan, obat, atau admin'
        });
    }

    let connection;

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        // Get billing record
        const [billingRows] = await connection.query(
            `SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        if (billingRows.length === 0) {
            await connection.rollback();
            return res.json({
                success: true,
                message: `Tidak ada billing ditemukan. Tidak ada ${itemType} untuk dihapus.`
            });
        }

        const billing = billingRows[0];
        const billingId = billing.id;

        if (billing.status === 'cancelled') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
        }
        // Paid billing cannot be edited
        if (billing.status === 'paid') {
            await connection.rollback();
            return res.status(400).json({ success: false, message: 'Tagihan sudah dibayar, tidak dapat diubah.' });
        }

        // Block edit if pending payment exists
        if (billing.status === 'confirmed') {
            const [[pendingPay]] = await connection.query(
                `SELECT id FROM tagihan_payments WHERE billing_id = ? AND status = 'pending'`, [billingId]
            );
            if (pendingPay) {
                await connection.rollback();
                return res.status(400).json({ success: false, message: 'Ada pembayaran pending. Batalkan pembayaran terlebih dahulu.' });
            }
        }

        const beforeSnapshot = await getBillingSnapshot(connection, billingId);

        // Delete items of specified type
        const [deleteResult] = await connection.query(
            `DELETE FROM sunday_clinic_billing_items WHERE billing_id = ? AND item_type = ?`,
            [billingId, itemType]
        );

        // Recalculate billing totals
        const [[totals]] = await connection.query(
            `SELECT COALESCE(SUM(total), 0) AS subtotal FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billingId]
        );

        const actorName = getActorFromRequest(req).actorName;
        await connection.query(
            `UPDATE sunday_clinic_billings
             SET subtotal = ?, total = ?,
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [totals.subtotal, totals.subtotal, actorName, billingId]
        );

        const afterSnapshot = await getBillingSnapshot(connection, billingId);
        await writeBillingAudit(connection, req, {
            billingId,
            mrId: normalizedMrId,
            action: 'item_removed',
            summary: `${deleteResult.affectedRows || 0} item ${itemType} dihapus dari tagihan`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();

        res.json({
            success: true,
            message: `Semua ${itemType} berhasil dihapus`,
            data: {
                mrId: normalizedMrId,
                billingId,
                newSubtotal: totals.subtotal
            }
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback item deletion', { error: rollbackError.message });
            }
        }

        logger.error('Failed to delete billing items by type', {
            mrId: normalizedMrId,
            itemType,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function deleteBillingByMrIdItemsCodeByCode(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const itemCode = req.params.code;

    let connection;

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        // Get billing record
        const [billingRows] = await connection.query(
            `SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        if (billingRows.length === 0) {
            await connection.rollback();
            return res.json({
                success: true,
                message: `Tidak ada billing ditemukan.`
            });
        }

        const billing = billingRows[0];
        const billingId = billing.id;

        if (billing.status === 'cancelled') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
        }
        // Paid billing cannot be edited
        if (billing.status === 'paid') {
            await connection.rollback();
            return res.status(400).json({ success: false, message: 'Tagihan sudah dibayar, tidak dapat diubah.' });
        }

        // Block edit if pending payment exists
        if (billing.status === 'confirmed') {
            const [[pendingPay]] = await connection.query(
                `SELECT id FROM tagihan_payments WHERE billing_id = ? AND status = 'pending'`, [billingId]
            );
            if (pendingPay) {
                await connection.rollback();
                return res.status(400).json({ success: false, message: 'Ada pembayaran pending. Batalkan pembayaran terlebih dahulu.' });
            }
        }

        const beforeSnapshot = await getBillingSnapshot(connection, billingId);

        // Delete item by code
        const [deleteResult] = await connection.query(
            `DELETE FROM sunday_clinic_billing_items WHERE billing_id = ? AND item_code = ?`,
            [billingId, itemCode]
        );

        // Recalculate billing totals
        const [[totals]] = await connection.query(
            `SELECT COALESCE(SUM(total), 0) AS subtotal FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billingId]
        );

        const actorName = getActorFromRequest(req).actorName;
        await connection.query(
            `UPDATE sunday_clinic_billings
             SET subtotal = ?, total = ?,
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [totals.subtotal, totals.subtotal, actorName, billingId]
        );

        const afterSnapshot = await getBillingSnapshot(connection, billingId);
        await writeBillingAudit(connection, req, {
            billingId,
            mrId: normalizedMrId,
            action: 'item_removed',
            summary: `${deleteResult.affectedRows || 0} item kode ${itemCode} dihapus dari tagihan`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();

        res.json({
            success: true,
            message: `Item dengan kode ${itemCode} berhasil dihapus`,
            data: {
                mrId: normalizedMrId,
                billingId,
                deletedCount: deleteResult.affectedRows,
                newSubtotal: totals.subtotal
            }
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback item deletion by code', { error: rollbackError.message });
            }
        }

        logger.error('Failed to delete billing item by code', {
            mrId: normalizedMrId,
            itemCode,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function deleteBillingByMrIdItemsIdByItemId(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const itemId = parseInt(req.params.itemId, 10);

    if (!itemId || isNaN(itemId)) {
        return res.status(400).json({
            success: false,
            message: 'Item ID tidak valid'
        });
    }

    let connection;

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        // Get billing record and check status
        const [billingRows] = await connection.query(
            `SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE`,
            [normalizedMrId]
        );

        if (billingRows.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: 'Billing tidak ditemukan.'
            });
        }

        const billing = billingRows[0];

        if (billing.status === 'cancelled') {
            await connection.rollback();
            return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
        }
        // Paid billing cannot be edited by anyone
        if (billing.status === 'paid') {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: 'Tagihan sudah dibayar, tidak dapat diubah.'
            });
        }

        // Block edit if there's a pending payment
        if (billing.status === 'confirmed') {
            const [[pendingPayment]] = await connection.query(
                `SELECT id FROM tagihan_payments WHERE billing_id = ? AND status = 'pending'`,
                [billing.id]
            );
            if (pendingPayment) {
                await connection.rollback();
                return res.status(400).json({
                    success: false,
                    message: 'Ada pembayaran pending. Batalkan pembayaran terlebih dahulu.'
                });
            }
        }

        // Get item details before deletion (for response)
        const [itemRows] = await connection.query(
            `SELECT ${BILLING_ITEM_COLUMNS} FROM sunday_clinic_billing_items WHERE id = ? AND billing_id = ?`,
            [itemId, billing.id]
        );

        if (itemRows.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: 'Item tidak ditemukan.'
            });
        }

        const deletedItem = itemRows[0];
        const beforeSnapshot = await getBillingSnapshot(connection, billing.id);

        // Delete item by ID
        await connection.query(
            `DELETE FROM sunday_clinic_billing_items WHERE id = ? AND billing_id = ?`,
            [itemId, billing.id]
        );

        // Recalculate billing totals
        const [[totals]] = await connection.query(
            `SELECT COALESCE(SUM(total), 0) AS subtotal FROM sunday_clinic_billing_items WHERE billing_id = ?`,
            [billing.id]
        );

        const actorName = getActorFromRequest(req).actorName;
        await connection.query(
            `UPDATE sunday_clinic_billings
             SET subtotal = ?, total = ?,
                 last_modified_by = ?, last_modified_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [totals.subtotal, totals.subtotal, actorName, billing.id]
        );

        const afterSnapshot = await getBillingSnapshot(connection, billing.id);
        await writeBillingAudit(connection, req, {
            billingId: billing.id,
            mrId: normalizedMrId,
            action: 'item_removed',
            summary: `Item "${deletedItem.item_name}" dihapus dari tagihan`,
            beforeSnapshot,
            afterSnapshot
        });

        await connection.commit();

        res.json({
            success: true,
            message: `Item "${deletedItem.item_name}" berhasil dihapus`,
            data: {
                mrId: normalizedMrId,
                billingId: billing.id,
                deletedItem: {
                    id: deletedItem.id,
                    item_name: deletedItem.item_name,
                    item_type: deletedItem.item_type,
                    quantity: deletedItem.quantity,
                    price: deletedItem.price
                },
                newSubtotal: totals.subtotal
            }
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                logger.error('Failed to rollback item deletion by ID', { error: rollbackError.message });
            }
        }

        logger.error('Failed to delete billing item by ID', {
            mrId: normalizedMrId,
            itemId,
            error: error.message
        });
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
}

async function getBillingByMrIdAudit(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        if (isPatientUser(req)) {
            return res.status(403).json({
                success: false,
                message: 'Akses ditolak'
            });
        }

        const [rows] = await db.query(
            `SELECT id, billing_id, mr_id, action, actor_user_id, actor_name,
                    actor_role, summary, before_snapshot, after_snapshot, created_at
             FROM sunday_clinic_billing_audit_logs
             WHERE mr_id = ?
             ORDER BY created_at DESC, id DESC`,
            [normalizedMrId]
        );

        res.json({
            success: true,
            data: rows.map(row => ({
                ...row,
                before_snapshot: parseAuditSnapshot(row.before_snapshot),
                after_snapshot: parseAuditSnapshot(row.after_snapshot)
            }))
        });
    } catch (error) {
        logger.error('Failed to get billing audit history', {
            mrId: normalizedMrId,
            error: error.message
        });
        next(error);
    }
}

async function postBillingByMrIdRequestChange(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);
    const { items, changeNote } = req.body;

    try {
        const recordRow = await findRecordByMrId(normalizedMrId);
        if (!recordRow) {
            return res.status(404).json({
                success: false,
                message: 'Rekam medis Sunday Clinic tidak ditemukan.'
            });
        }

        // Update billing with new items and set pending_changes flag
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [[billing]] = await connection.query(
                'SELECT id, status, change_requests FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE',
                [normalizedMrId]
            );
            if (!billing) {
                await connection.rollback();
                return res.status(404).json({ success: false, message: 'Billing tidak ditemukan' });
            }
            if (billing.status === 'cancelled') {
                await connection.rollback();
                return res.status(409).json({ success: false, message: 'Tagihan telah dibatalkan dan tidak dapat diubah.' });
            }
            if (billing.status === 'paid') {
                await connection.rollback();
                return res.status(409).json({ success: false, message: 'Tagihan lunas tidak dapat diubah. Gunakan tagihan tambahan atau retur / pengembalian.' });
            }
            const changeRequests = Array.isArray(billing.change_requests)
                ? billing.change_requests
                : (billing.change_requests ? JSON.parse(billing.change_requests) : []);
            changeRequests.push({
                requestedBy: req.user.name || req.user.id || 'Staff',
                requestedAt: new Date().toISOString(),
                note: changeNote || 'Perubahan item tagihan',
                items
            });

            // Delete existing items
            await connection.query(
                `DELETE FROM sunday_clinic_billing_items WHERE billing_id = ?`,
                [billing.id]
            );

            // Insert new items with validated prices
            if (items && items.length > 0) {
                let subtotal = 0;
                for (const item of items) {
                    const quantity = item.quantity || 1;
                    const itemType = item.item_type || 'admin';
                    const itemName = item.item_name || '';
                    const itemCode = item.item_code || null;
                    let validatedPrice = 0;

                    // If price is provided in the request, use it (for preserving existing prices)
                    if (item.price != null && item.price !== '') {
                        const parsedPrice = parseFloat(item.price);
                        if (!isNaN(parsedPrice) && parsedPrice > 0) {
                            validatedPrice = parsedPrice;
                        }
                    }
                    // Otherwise validate price based on item type
                    else if (itemType === 'obat') {
                        // Look up obat price from database
                        let obatRow = null;

                        if (itemCode) {
                            const [rows] = await connection.query(
                                `SELECT id, code, name, price FROM obat WHERE code = ?`,
                                [itemCode]
                            );
                            if (rows.length > 0) {
                                obatRow = rows[0];
                            }
                        }

                        if (!obatRow && itemName) {
                            const [rows] = await connection.query(
                                `SELECT id, code, name, price FROM obat WHERE LOWER(name) = ? LIMIT 1`,
                                [itemName.toLowerCase()]
                            );
                            if (rows.length > 0) {
                                obatRow = rows[0];
                            }
                        }

                        if (obatRow) {
                            validatedPrice = parseFloat(obatRow.price || 0);
                        } else {
                            logger.warn('Obat not found for billing item', { itemName, itemCode });
                        }
                    } else if (itemType === 'tindakan') {
                        // Look up tindakan price from database
                        let tindakanRow = null;

                        if (itemCode) {
                            const [rows] = await connection.query(
                                `SELECT id, code, name, price FROM tindakan WHERE code = ?`,
                                [itemCode]
                            );
                            if (rows.length > 0) {
                                tindakanRow = rows[0];
                            }
                        }

                        if (!tindakanRow && itemName) {
                            const [rows] = await connection.query(
                                `SELECT id, code, name, price FROM tindakan WHERE LOWER(name) = ? LIMIT 1`,
                                [itemName.toLowerCase()]
                            );
                            if (rows.length > 0) {
                                tindakanRow = rows[0];
                            }
                        }

                        if (tindakanRow) {
                            validatedPrice = parseFloat(tindakanRow.price || 0);
                        } else {
                            logger.warn('Tindakan not found for billing item', { itemName, itemCode });
                        }
                    } else if (itemType === 'admin') {
                        // Look up admin fee from tindakan table
                        const [adminRows] = await connection.query(
                            `SELECT id, code, name, price FROM tindakan
                             WHERE LOWER(category) = 'administratif'
                             OR LOWER(name) LIKE '%admin%'
                             ORDER BY id ASC LIMIT 1`,
                            []
                        );

                        if (adminRows.length > 0) {
                            validatedPrice = parseFloat(adminRows[0].price || 0);
                        } else {
                            // Fall back to default admin fee if not found in database
                            validatedPrice = 5000;
                            logger.warn('Admin fee not found in database, using default: 5000');
                        }
                    }

                    const itemTotal = quantity * validatedPrice;
                    subtotal += itemTotal;

                    await connection.query(
                        `INSERT INTO sunday_clinic_billing_items
                         (billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            billing.id,
                            itemType,
                            itemCode,
                            itemName,
                            quantity,
                            validatedPrice,
                            itemTotal,
                            JSON.stringify(item.item_data || {})
                        ]
                    );
                }

                // Update billing totals and set pending_changes flag
                await connection.query(
                    `UPDATE sunday_clinic_billings
                     SET subtotal = ?, total = ?, pending_changes = TRUE,
                         change_requests = ?, last_modified_by = ?, last_modified_at = NOW()
                     WHERE id = ?`,
                    [subtotal, subtotal, JSON.stringify(changeRequests), req.user.name || req.user.id || 'Staff', billing.id]
                );
            }

            await connection.commit();

            res.json({
                success: true,
                message: 'Perubahan berhasil diajukan. Menunggu konfirmasi dokter.'
            });
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    } catch (error) {
        logger.error('Failed to request billing change', { error: error.message });
        next(error);
    }
}

async function postBillingByMrIdApproveChanges(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        const [result] = await db.query(
            `UPDATE sunday_clinic_billings
             SET pending_changes = FALSE, status = 'confirmed',
                 confirmed_at = NOW(), confirmed_by = ?
             WHERE mr_id = ? AND pending_changes = TRUE AND status NOT IN ('paid', 'cancelled')`,
            [req.user.name || req.user.id || 'Staff', normalizedMrId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: 'Tidak ada perubahan yang perlu dikonfirmasi'
            });
        }

        // Sent again only when the patient already sees this bill (the amount changed after she saw it);
        // a bill not yet shown is sent at its first invoice print.
        const [[shownRow]] = await db.query(
            `SELECT portal_shown_at FROM sunday_clinic_billings WHERE mr_id = ? LIMIT 1`,
            [normalizedMrId]
        );
        if (shownRow && shownRow.portal_shown_at) notifyBillConfirmedSafely(normalizedMrId);

        res.json({
            success: true,
            message: 'Perubahan berhasil dikonfirmasi'
        });
    } catch (error) {
        logger.error('Failed to approve changes', { error: error.message });
        next(error);
    }
}

async function getBillingByMrIdChanges(req, res, next) {
    const normalizedMrId = normalizeMrId(req.params.mrId);

    try {
        const [rows] = await db.query(
            `SELECT pending_changes, change_requests, last_modified_by, last_modified_at
             FROM sunday_clinic_billings
             WHERE mr_id = ?`,
            [normalizedMrId]
        );

        if (rows.length === 0) {
            return res.json({
                success: true,
                data: {
                    hasPendingChanges: false,
                    changeRequests: []
                }
            });
        }

        const billing = rows[0];
        res.json({
            success: true,
            data: {
                hasPendingChanges: billing.pending_changes || false,
                changeRequests: billing.change_requests ? JSON.parse(billing.change_requests) : [],
                lastModifiedBy: billing.last_modified_by,
                lastModifiedAt: billing.last_modified_at
            }
        });
    } catch (error) {
        logger.error('Failed to get change requests', { error: error.message });
        next(error);
    }
}

const cancellationDependencies = {
    db, getPaymentStatus: xenditPayment.getPaymentStatus,
    getCreditCardChargeStatus: xenditPayment.getCreditCardChargeStatus,
    getBillingSnapshot, getAdditionalBillingSnapshot,
    writeBillingAudit, writeAdditionalBillingAudit
};

// "Pasien mengganti pembayaran" (spec 2026-12-10): staff record that the patient pays at the
// cashier. Only cash is recorded here (saldo covering the bill is paid from cash too: the
// cashier's mark-paid takes the saldo first). It never opens or cancels a VA/QRIS: a VA paid
// later lands in saldo (ClinicBillAutoPay already_paid alert).
async function recordStaffCashChoice(req, res, next, { table, auditFor }) {
    if (isPatientUser(req.user)) {
        return res.status(403).json({ success: false, message: 'Akses ditolak.' });
    }
    if (req.body?.choice !== 'cash') {
        return res.status(400).json({ success: false, message: 'Pilihan pembayaran tidak valid.' });
    }
    let connection;
    let started = false;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        started = true;
        const target = await auditFor.load(connection);
        if (!target) {
            await connection.rollback();
            started = false;
            return res.status(404).json({ success: false, message: 'Tagihan tidak ditemukan.' });
        }
        if (target.status !== 'confirmed') {
            await connection.rollback();
            started = false;
            return res.status(409).json({ success: false, message: 'Tagihan tidak menunggu pembayaran.' });
        }
        const before = await auditFor.snapshot(connection, target.id);
        await connection.query(
            `UPDATE ${table} SET patient_cash_chosen_at = NOW() WHERE id = ? AND status = 'confirmed'`,
            [target.id]
        );
        const after = await auditFor.snapshot(connection, target.id);
        await auditFor.write(connection, target, before, after);
        const [[row]] = await connection.query(`SELECT patient_cash_chosen_at FROM ${table} WHERE id = ?`, [target.id]);
        await connection.commit();
        started = false;
        return res.json({ success: true, cash_chosen_at: row?.patient_cash_chosen_at || null });
    } catch (error) {
        if (started) {
            try { await connection.rollback(); } catch (rollbackError) {
                logger.error('Failed to rollback payment choice', { error: rollbackError.message });
            }
        }
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        return next(error);
    } finally {
        if (connection) connection.release();
    }
}

async function postBillingByMrIdPaymentChoice(req, res, next) {
    const mrId = normalizeMrId(req.params.mrId);
    if (!mrId) return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    return recordStaffCashChoice(req, res, next, {
        table: 'sunday_clinic_billings',
        auditFor: {
            load: async connection => {
                const [[row]] = await connection.query(
                    'SELECT id, status FROM sunday_clinic_billings WHERE mr_id = ? FOR UPDATE', [mrId]);
                return row || null;
            },
            snapshot: getBillingSnapshot,
            write: (connection, target, beforeSnapshot, afterSnapshot) => writeBillingAudit(connection, req, {
                billingId: target.id,
                mrId,
                action: 'payment_choice_cash',
                summary: 'Pasien mengganti pembayaran: bayar di kasir',
                beforeSnapshot,
                afterSnapshot
            })
        }
    });
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice(req, res, next) {
    const mrId = normalizeMrId(req.params.mrId);
    if (!mrId) return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    let additionalBillingId;
    try {
        additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    return recordStaffCashChoice(req, res, next, {
        table: 'sunday_clinic_additional_billings',
        auditFor: {
            load: async connection => {
                const [[row]] = await connection.query(
                    'SELECT id, status, reference_number FROM sunday_clinic_additional_billings WHERE id = ? AND mr_id = ? FOR UPDATE',
                    [additionalBillingId, mrId]);
                return row || null;
            },
            snapshot: getAdditionalBillingSnapshot,
            write: (connection, target, beforeSnapshot, afterSnapshot) => writeAdditionalBillingAudit(connection, req, {
                additionalBillingId: target.id,
                mrId,
                action: 'payment_choice_cash',
                summary: `Tagihan tambahan ${target.reference_number || target.id}: pasien mengganti pembayaran, bayar di kasir`,
                beforeSnapshot,
                afterSnapshot
            })
        }
    });
}

async function postBillingByMrIdCancel(req, res, next) {
    const mrId = normalizeMrId(req.params.mrId);
    if (!mrId) return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    try {
        const result = await cancelMainBilling(cancellationDependencies, {
            mrId, reason: req.body?.reason, req
        });
        return res.json({ success: true, data: result.billing, already_cancelled: result.already_cancelled });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        next(error);
    }
}

async function postBillingByMrIdAdditionalByAdditionalBillingIdCancel(req, res, next) {
    const mrId = normalizeMrId(req.params.mrId);
    if (!mrId) return res.status(400).json({ success: false, message: 'MR ID tidak valid.' });
    let additionalBillingId;
    try {
        additionalBillingId = parseAdditionalBillingId(req.params.additionalBillingId);
        const result = await cancelAdditionalBilling(cancellationDependencies, {
            mrId, additionalBillingId, reason: req.body?.reason, req
        });
        return res.json({ success: true, data: result.billing, already_cancelled: result.already_cancelled });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        next(error);
    }
}
module.exports = {
    postBillingByMrIdPaymentChoice,
    postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice,
    getBillingPending,
    getBillingByMrId,
    postBillingByMrIdCancel,
    postBillingByMrIdAdditionalByAdditionalBillingIdCancel,
    postBillingByMrId,
    postBillingByMrIdObat,
    postBillingByMrIdConfirm,
    postBillingByMrIdMarkPaid,
    markMainBillingPaid,
    postBillingByMrIdRequestRevision,
    getBillingRevisionsPending,
    postBillingRevisionsByIdApprove,
    postBillingByMrIdPrintEtiket,
    postBillingByMrIdPrintInvoice,
    getBillingByMrIdAdditional,
    postBillingByMrIdAdditional,
    putBillingByMrIdAdditionalByAdditionalBillingId,
    postBillingByMrIdAdditionalByAdditionalBillingIdConfirm,
    postBillingByMrIdAdditionalByAdditionalBillingIdMarkPaid,
    markAdditionalBillingPaid,
    postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice,
    postBillingByMrIdAdditionalByAdditionalBillingIdPrintEtiket,
    postBillingByMrIdPrint,
    deleteBillingByMrIdItemsByItemType,
    deleteBillingByMrIdItemsCodeByCode,
    deleteBillingByMrIdItemsIdByItemId,
    getBillingByMrIdAudit,
    postBillingByMrIdRequestChange,
    postBillingByMrIdApproveChanges,
    getBillingByMrIdChanges
};
