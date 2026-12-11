'use strict';

process.env.JWT_SECRET ||= 'appointment-category-test';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    ...jest.requireActual('../../middleware/auth'),
    verifyStaffToken: (req, res, next) => {
        req.user = JSON.parse(req.headers['x-test-user'] || 'null');
        return req.user ? next() : res.status(401).end();
    },
    verifyPatientToken: (req, res) => res.status(401).end()
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn(async () => {}) }));
jest.mock('../../realtime-sync', () => ({
    broadcastNewBooking: jest.fn(),
    broadcast: jest.fn(),
    broadcastBookingCancel: jest.fn(),
    broadcastBookingUpdate: jest.fn()
}));
jest.mock('../../services/SundayClinicClosingService', () => ({
    acquireSundayClinicAccountingDateGuard: jest.fn()
}));
jest.mock('../../services/activityLogger', () => ({ log: jest.fn(async () => {}) }));

const db = require('../../db');
const realtimeSync = require('../../realtime-sync');
const activityLogger = require('../../services/activityLogger');

const STAFF = JSON.stringify({ id: 12, name: 'Bidan', role: 'bidan' });

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));
    return app;
}

function mockConnection({ appointment, records = [] }) {
    const conn = {
        beginTransaction: jest.fn(async () => {}),
        commit: jest.fn(async () => {}),
        rollback: jest.fn(async () => {}),
        release: jest.fn(),
        query: jest.fn(async (sql) => {
            if (sql.includes('FROM sunday_appointments')) return [appointment ? [appointment] : []];
            if (sql.includes('FROM sunday_clinic_records')) return [records];
            return [{ affectedRows: 1 }];
        })
    };
    db.getConnection.mockResolvedValue(conn);
    return conn;
}

const APPOINTMENT = {
    id: 5, patient_id: 'P1', patient_name: 'Siti', appointment_date: '2026-12-13',
    session: 1, status: 'confirmed', consultation_category: 'obstetri'
};

describe('PATCH /api/sunday-appointments/:id/category', () => {
    beforeEach(() => jest.clearAllMocks());

    test('401 without a staff token', async () => {
        const res = await request(buildApp()).patch('/api/sunday-appointments/5/category').send({ category: 'gyn_repro' });
        expect(res.status).toBe(401);
    });

    test('400 for an unknown category, before touching the database', async () => {
        const res = await request(buildApp())
            .patch('/api/sunday-appointments/5/category').set('x-test-user', STAFF).send({ category: 'umum' });
        expect(res.status).toBe(400);
        expect(db.getConnection).not.toHaveBeenCalled();
    });

    test('404 when the appointment does not exist', async () => {
        const conn = mockConnection({ appointment: null });
        const res = await request(buildApp())
            .patch('/api/sunday-appointments/99/category').set('x-test-user', STAFF).send({ category: 'gyn_repro' });
        expect(res.status).toBe(404);
        expect(conn.rollback).toHaveBeenCalled();
        expect(conn.commit).not.toHaveBeenCalled();
        expect(conn.release).toHaveBeenCalled();
    });

    test('changes only the booking when no DRD exists', async () => {
        const conn = mockConnection({ appointment: APPOINTMENT, records: [] });
        const res = await request(buildApp())
            .patch('/api/sunday-appointments/5/category').set('x-test-user', STAFF).send({ category: 'gyn_special' });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ old_category: 'obstetri', new_category: 'gyn_special', mr_ids: [] });
        const updates = conn.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE'));
        expect(updates).toHaveLength(1);
        expect(updates[0]).toEqual([expect.stringContaining('UPDATE sunday_appointments SET consultation_category'), ['gyn_special', 5]]);
        expect(conn.commit).toHaveBeenCalled();
        expect(realtimeSync.broadcastBookingUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: 5, status: 'confirmed' }));
        expect(activityLogger.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'update_appointment_category' }));
    });

    test('also changes the DRD category in the same transaction', async () => {
        const conn = mockConnection({
            appointment: APPOINTMENT,
            records: [{ id: 40, mr_id: 'DRD1800', mr_category: 'obstetri' }]
        });
        const res = await request(buildApp())
            .patch('/api/sunday-appointments/5/category').set('x-test-user', STAFF).send({ category: 'gyn_repro' });
        expect(res.status).toBe(200);
        expect(res.body.data.mr_ids).toEqual(['DRD1800']);
        expect(conn.query).toHaveBeenCalledWith(
            expect.stringContaining('UPDATE sunday_clinic_records SET mr_category'), ['gyn_repro', 40]
        );
        const commitOrder = conn.commit.mock.invocationCallOrder[0];
        const recordUpdate = conn.query.mock.calls.findIndex(([sql]) => sql.includes('UPDATE sunday_clinic_records'));
        expect(conn.query.mock.invocationCallOrder[recordUpdate]).toBeLessThan(commitOrder);
    });

    test('rolls back and answers 500 when an update fails', async () => {
        const conn = mockConnection({ appointment: APPOINTMENT, records: [{ id: 40, mr_id: 'DRD1800', mr_category: 'obstetri' }] });
        const base = conn.query.getMockImplementation();
        conn.query.mockImplementation(async (sql, params) => {
            if (sql.includes('UPDATE sunday_clinic_records')) throw new Error('boom');
            return base(sql, params);
        });
        const res = await request(buildApp())
            .patch('/api/sunday-appointments/5/category').set('x-test-user', STAFF).send({ category: 'gyn_repro' });
        expect(res.status).toBe(500);
        expect(conn.rollback).toHaveBeenCalled();
        expect(conn.commit).not.toHaveBeenCalled();
        expect(conn.release).toHaveBeenCalled();
    });
});
