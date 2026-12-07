'use strict';

process.env.JWT_SECRET ||= 'walk-in-route-test';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    ...jest.requireActual('../../middleware/auth'),
    verifyStaffToken: (req, res, next) => {
        req.user = JSON.parse(req.headers['x-test-user'] || 'null');
        return req.user ? next() : res.status(401).end();
    }
}));
jest.mock('../../realtime-sync', () => ({
    broadcastNewBooking: jest.fn(),
    broadcast: jest.fn()
}));
jest.mock('../../services/SundayClinicClosingService', () => ({
    acquireSundayClinicAccountingDateGuard: jest.fn()
}));
jest.mock('../../services/WalkInBooking', () => ({
    ...jest.requireActual('../../services/WalkInBooking'),
    createWalkInBooking: jest.fn()
}));

const realtimeSync = require('../../realtime-sync');
const { acquireSundayClinicAccountingDateGuard } = require('../../services/SundayClinicClosingService');
const { createWalkInBooking, WalkInError } = require('../../services/WalkInBooking');
const { AppError } = require('../../middleware/errorHandler');
const { formatDateLocal } = require('../../utils/date');

const STAFF = JSON.stringify({ id: 12, name: 'Kasir', role: 'admin' });

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));
    return app;
}

describe('POST /api/sunday-appointments/walk-in', () => {
    let release;
    beforeEach(() => {
        jest.clearAllMocks();
        release = jest.fn(async () => {});
        acquireSundayClinicAccountingDateGuard.mockResolvedValue({ clinicDate: '2026-12-07', release });
        createWalkInBooking.mockResolvedValue({
            id: 77, patient_id: 'P1', patient_name: 'Siti', appointment_date: '2026-12-07',
            session: null, slot_number: null, status: 'confirmed', booking_source: 'walk_in'
        });
    });

    test('401 without a staff token', async () => {
        const res = await request(buildApp()).post('/api/sunday-appointments/walk-in').send({ patient_id: 'P1' });
        expect(res.status).toBe(401);
        expect(createWalkInBooking).not.toHaveBeenCalled();
    });

    test('400 when patient_id is missing', async () => {
        const res = await request(buildApp())
            .post('/api/sunday-appointments/walk-in').set('x-test-user', STAFF).send({});
        expect(res.status).toBe(400);
        expect(createWalkInBooking).not.toHaveBeenCalled();
    });

    test('409 when the accounting date is closed, and the booking is not created', async () => {
        acquireSundayClinicAccountingDateGuard.mockRejectedValue(
            new AppError('Transaksi Klinik Privat tanggal 2026-12-07 sudah di-closing dan tidak dapat diubah.', 409, true, 'SUNDAY_CLINIC_CLOSED')
        );
        const res = await request(buildApp())
            .post('/api/sunday-appointments/walk-in').set('x-test-user', STAFF)
            .send({ patient_id: 'P1', appointment_date: '2026-12-07' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SUNDAY_CLINIC_CLOSED');
        expect(createWalkInBooking).not.toHaveBeenCalled();
        expect(acquireSundayClinicAccountingDateGuard).toHaveBeenCalledWith(expect.anything(), { clinicDate: '2026-12-07' });
    });

    test('201, passes the staff id and defaults the date to today (WIB), broadcasts with the Walk-in label, releases the guard', async () => {
        const res = await request(buildApp())
            .post('/api/sunday-appointments/walk-in').set('x-test-user', STAFF)
            .send({ patient_id: 'P1', consultation_category: 'gyn_repro', chief_complaint: 'kontrol' });
        const today = formatDateLocal(new Date());

        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.appointment).toMatchObject({ id: 77, is_walk_in: true, sessionLabel: 'Walk-in', status: 'confirmed' });
        expect(createWalkInBooking).toHaveBeenCalledWith(expect.anything(), {
            patientId: 'P1', appointmentDate: today, category: 'gyn_repro',
            chiefComplaint: 'kontrol', staffId: '12', today
        });
        expect(acquireSundayClinicAccountingDateGuard).toHaveBeenCalledWith(expect.anything(), { clinicDate: today });
        expect(realtimeSync.broadcastNewBooking).toHaveBeenCalledWith(
            expect.objectContaining({ id: 77, session_label: 'Walk-in', session: null, slot_number: null, status: 'confirmed' })
        );
        expect(release).toHaveBeenCalled();
    });

    test('a WalkInError keeps its status and message, and the guard is released', async () => {
        createWalkInBooking.mockRejectedValue(new WalkInError(409, 'ALREADY_BOOKED', 'Pasien sudah memiliki booking pada 2026-12-07.'));
        const res = await request(buildApp())
            .post('/api/sunday-appointments/walk-in').set('x-test-user', STAFF).send({ patient_id: 'P1' });
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ success: false, code: 'ALREADY_BOOKED', message: 'Pasien sudah memiliki booking pada 2026-12-07.' });
        expect(release).toHaveBeenCalled();
        expect(realtimeSync.broadcastNewBooking).not.toHaveBeenCalled();
    });
});
