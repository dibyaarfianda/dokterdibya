'use strict';

/**
 * Duitku payment callback for every Duitku order (premium packages and checkup prepayments;
 * PremiumPaymentService.applyPaidOrder dispatches on payment_orders.order_type).
 * POST /api/webhooks/duitku/callback  (application/x-www-form-urlencoded)
 *
 * Duitku retries until it gets HTTP 200 (up to 5 times):
 *  - bad signature          -> 400, nothing is touched
 *    (signature V2 or V1, see utils/duitku-payment.js; the matched version goes to the service)
 *  - handled, or an order we cannot act on (unknown order, amount mismatch) -> 200 so it stops retrying
 *  - temporary failure (database down, status not confirmed yet) -> 500 so it retries
 */

const express = require('express');
const defaultLogger = require('../utils/logger');

const isFilled = value => typeof value === 'string' && value.length > 0;

/** 0 = invalid, 1 or 2 = signature version. Gateways without callbackSignatureVersion (test fakes) count as V1. */
function matchedSignatureVersion(gateway, body) {
    if (typeof gateway.callbackSignatureVersion === 'function') return gateway.callbackSignatureVersion(body);
    return gateway.verifyCallbackSignature(body) ? 1 : 0;
}

function createDuitkuWebhookRouter({ duitku, service, logger = defaultLogger } = {}) {
    const router = express.Router();
    const gateway = () => duitku || require('../utils/duitku-payment');
    const premium = () => service || require('../services/PremiumPaymentService').getPremiumPaymentService();

    router.post('/callback', express.urlencoded({ extended: false, limit: '100kb' }), async (req, res) => {
        const body = req.body || {};

        const orderRef = typeof body.merchantOrderId === 'string' ? body.merchantOrderId.substring(0, 60) : null;

        const signatureVersion = matchedSignatureVersion(gateway(), body);
        if (!signatureVersion) {
            // Only which fields arrived, never their values or the signature.
            logger.warn('[DuitkuWebhook] Rejected callback with invalid signature', {
                ip: req.ip,
                orderRef,
                hasReference: isFilled(body.reference),
                hasPaymentCode: isFilled(body.paymentCode),
                hasResultCode: isFilled(body.resultCode),
                hasPublisherOrderId: isFilled(body.publisherOrderId)
            });
            return res.status(400).json({ success: false, message: 'Invalid signature' });
        }
        logger.info('[DuitkuWebhook] Callback signature accepted', { orderRef, signatureVersion });

        try {
            const result = await premium().handleGatewayCallback(body, { signatureVersion });
            return res.status(200).json({ success: true, action: result.action });
        } catch (error) {
            logger.error('[DuitkuWebhook] Callback processing failed, asking Duitku to retry', {
                orderRef: String(body.merchantOrderId || '').substring(0, 60),
                code: error.code || null,
                message: error.message
            });
            return res.status(500).json({ success: false, message: 'Temporary failure, please retry' });
        }
    });

    return router;
}

module.exports = { createDuitkuWebhookRouter };
