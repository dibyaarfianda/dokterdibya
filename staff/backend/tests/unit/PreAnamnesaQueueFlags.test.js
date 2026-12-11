'use strict';

process.env.JWT_SECRET ||= 'pre-anamnesa-queue-flags-test';

const express = require('express');
const request = require('supertest');

const mockService = { flagsForAppointments: jest.fn() };

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    ...jest.requireActual('../../middleware/auth'),
    verifyStaffToken: (req, res, next) => {
        req.user = { id: 12, name: 'Kasir', role: 'admin' };
        next();
    }
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn(async () => {}) }));
jest.mock('../../services/booking-session-settings', () => ({
    ...jest.requireActual('../../services/booking-session-settings'),
    getSessionSettings: jest.fn(async () => []),
    getCachedSessionSettings: jest.fn(() => [])
}));
jest.mock('../../realtime-sync', () => ({ broadcast: jest.fn() }));
jest.mock('../../services/SundayClinicClosingService', () => ({ acquireSundayClinicAccountingDateGuard: jest.fn() }));
jest.mock('../../services/PreAnamnesaService', () => ({
    ...jest.requireActual('../../services/PreAnamnesaService'),
    createPreAnamnesaService: jest.fn(() => mockService)
}));

const db = require('../../db');

function app() {
    const a = express();
    a.use(express.json());
    a.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));
    return a;
}

const APTS = [
    { id: 1, patient_id: 'P1', appointment_date: '2026-12-13', session: 1, slot_number: 1, booking_source: 'portal', status: 'confirmed' },
    { id: 2, patient_id: 'P2', appointment_date: '2026-12-13', session: 1, slot_number: 2, booking_source: 'portal', status: 'confirmed' }
];

describe('GET /api/sunday-appointments/list pre-anamnesa flags', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        db.query.mockResolvedValueOnce([APTS]).mockResolvedValueOnce([[]]);
    });

    test('rows carry submitted and danger flags from one batch call', async () => {
        mockService.flagsForAppointments.mockResolvedValue(new Map([[1, { submitted: true, danger: true }]]));
        const res = await request(app()).get('/api/sunday-appointments/list?date=2026-12-13');
        expect(res.status).toBe(200);
        expect(mockService.flagsForAppointments).toHaveBeenCalledTimes(1);
        expect(mockService.flagsForAppointments).toHaveBeenCalledWith([1, 2]);
        expect(res.body.appointments[0]).toMatchObject({ pre_anamnesa_submitted: true, pre_anamnesa_danger: true });
        expect(res.body.appointments[1]).toMatchObject({ pre_anamnesa_submitted: false, pre_anamnesa_danger: false });
    });

    test('a failing lookup leaves both flags false and the list still answers', async () => {
        mockService.flagsForAppointments.mockRejectedValue(new Error('db down'));
        const res = await request(app()).get('/api/sunday-appointments/list?date=2026-12-13');
        expect(res.status).toBe(200);
        expect(res.body.appointments).toHaveLength(2);
        res.body.appointments.forEach(a => expect(a).toMatchObject({ pre_anamnesa_submitted: false, pre_anamnesa_danger: false }));
    });
});
