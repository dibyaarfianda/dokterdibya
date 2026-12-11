'use strict';

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../realtime-sync', () => ({ broadcast: jest.fn() }));
jest.mock('../../services/SundayClinicClosingService', () => ({ createClosing: jest.fn() }));
jest.mock('../../services/LiveQueueAutoToggle', () => ({ closeForClosing: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const SundayClinicClosingService = require('../../services/SundayClinicClosingService');
const LiveQueueAutoToggle = require('../../services/LiveQueueAutoToggle');
const logger = require('../../utils/logger');
const handlers = require('../../services/sunday-clinic/closing');

function fakeRes() {
    const res = { statusCode: null, body: null };
    res.status = jest.fn(code => { res.statusCode = code; return res; });
    res.json = jest.fn(body => { res.body = body; return res; });
    return res;
}

const req = { body: { date: '2026-12-12', fingerprint: 'fp' }, user: { id: 1, name: 'dr' } };

describe('postClosing closes the live queue', () => {
    beforeEach(() => jest.clearAllMocks());

    test('created closing turns the queue off for its date', async () => {
        SundayClinicClosingService.createClosing.mockResolvedValue({ created: true, id: 5, clinic_date: '2026-12-12' });
        LiveQueueAutoToggle.closeForClosing.mockResolvedValue(true);
        const res = fakeRes();
        await handlers.postClosing(req, res);
        expect(LiveQueueAutoToggle.closeForClosing).toHaveBeenCalledWith('2026-12-12');
        expect(res.statusCode).toBe(201);
    });

    test('an already saved closing does not touch the queue', async () => {
        SundayClinicClosingService.createClosing.mockResolvedValue({ created: false, id: 5, clinic_date: '2026-12-12' });
        const res = fakeRes();
        await handlers.postClosing(req, res);
        expect(LiveQueueAutoToggle.closeForClosing).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
    });

    test('a failure in the queue hook is logged and closing still returns 201', async () => {
        SundayClinicClosingService.createClosing.mockResolvedValue({ created: true, id: 5, clinic_date: '2026-12-12' });
        LiveQueueAutoToggle.closeForClosing.mockRejectedValue(new Error('db down'));
        const res = fakeRes();
        await handlers.postClosing(req, res);
        expect(res.statusCode).toBe(201);
        expect(logger.error).toHaveBeenCalled();
    });
});
