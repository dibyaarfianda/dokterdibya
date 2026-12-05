'use strict';

// Xendit is retired (the clinic uses Duitku). A create call used to record a
// pending tagihan_payments row before Xendit refused it; that row then blocked
// the day's closing forever (DRD1727, 2026-12-05). Creation must now be refused
// before anything is written.

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyToken: (req, res, next) => { req.user = { id: 'P1', name: 'Kasir' }; next(); },
    verifyPatientToken: (req, res, next) => { req.user = { id: 'P1' }; next(); }
}));
jest.mock('../../services/SundayClinicClosingService', () => ({
    acquireSundayClinicAccountingDateGuard: jest.fn(async () => ({ release: jest.fn() }))
}));
jest.mock('../../utils/xendit-payment', () => {
    const actual = jest.requireActual('../../utils/xendit-payment');
    return {
        ...actual,
        isConfigured: jest.fn(() => true),
        createQRISPayment: jest.fn(),
        createVAPayment: jest.fn(),
        createCreditCardCharge: jest.fn(),
        create3DSAuthentication: jest.fn()
    };
});

const express = require('express');
const request = require('supertest');
const db = require('../../db');
const xendit = require('../../utils/xendit-payment');

function app(router, withUser = false) {
    const a = express();
    a.use(express.json());
    if (withUser) a.use((req, res, next) => { req.user = { id: 'P1' }; next(); });
    a.use('/', router);
    return a;
}

describe('retired Xendit payment creation', () => {
    beforeEach(() => jest.clearAllMocks());

    test.each([
        ['/DRD1727/create-payment', { payment_method: 'qris' }],
        ['/DRD1727/create-card-charge', { token_id: 'tok' }],
        ['/DRD1727/create-3ds-auth', { token_id: 'tok' }]
    ])('staff %s is refused with 410 and writes nothing', async (url, body) => {
        const res = await request(app(require('../../routes/billing-payment'))).post(url).send(body);
        expect(res.status).toBe(410);
        expect(res.body.message).toBe(xendit.XENDIT_RETIRED_MESSAGE);
        expect(db.getConnection).not.toHaveBeenCalled();
        expect(db.query).not.toHaveBeenCalled();
        expect(xendit.createQRISPayment).not.toHaveBeenCalled();
        expect(xendit.createCreditCardCharge).not.toHaveBeenCalled();
        expect(xendit.create3DSAuthentication).not.toHaveBeenCalled();
    });

    test('patient create-payment is refused with 410 and writes nothing', async () => {
        const res = await request(app(require('../../routes/patient-billing'), true))
            .post('/1471/create-payment').send({ payment_method: 'qris' });
        expect(res.status).toBe(410);
        expect(res.body.message).toBe(xendit.XENDIT_RETIRED_MESSAGE);
        expect(db.getConnection).not.toHaveBeenCalled();
        expect(xendit.createQRISPayment).not.toHaveBeenCalled();
        expect(xendit.createVAPayment).not.toHaveBeenCalled();
    });
});
