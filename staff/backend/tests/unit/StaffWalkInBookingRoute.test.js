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
    },
    verifyPatientToken: (req, res, next) => {
        req.user = JSON.parse(req.headers['x-test-patient'] || 'null');
        return req.user ? next() : res.status(401).end();
    }
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn(async () => {}) }));
jest.mock('../../services/booking-session-settings', () => ({
    ...jest.requireActual('../../services/booking-session-settings'),
    getSessionSettings: jest.fn(),
    getCachedSessionSettings: jest.fn(() => [])
}));
jest.mock('../../realtime-sync', () => ({
    broadcastNewBooking: jest.fn(),
    broadcast: jest.fn(),
    broadcastBookingCancel: jest.fn(),
    broadcastBookingUpdate: jest.fn()
}));
jest.mock('../../services/SundayClinicClosingService', () => ({
    acquireSundayClinicAccountingDateGuard: jest.fn()
}));
jest.mock('../../services/WalkInBooking', () => ({
    ...jest.requireActual('../../services/WalkInBooking'),
    createWalkInBooking: jest.fn()
}));

const db = require('../../db');
const { getSessionSettings } = require('../../services/booking-session-settings');
const { createPatientNotification } = require('../../routes/patient-notifications');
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

    test('400 for a malformed appointment_date before the closing guard is touched', async () => {
        const res = await request(buildApp())
            .post('/api/sunday-appointments/walk-in').set('x-test-user', STAFF)
            .send({ patient_id: 'P1', appointment_date: 'bukan-tanggal' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_DATE');
        expect(res.body.message).toBe('Tanggal walk-in tidak valid. Pilih hari ini atau tanggal berikutnya.');
        expect(acquireSundayClinicAccountingDateGuard).not.toHaveBeenCalled();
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

const PATIENT = JSON.stringify({ id: 'P1' });
const SESSION_SETTINGS = [{
    session: 1, dayOfWeek: 0, dayName: 'Minggu', maxSlots: 10, startTime: '08:00', endTime: '10:30',
    slotDuration: 15, label: '08:00 - 10:30 (Pagi)'
}];
const WALK_IN_ROW = {
    id: 77, patient_id: 'P1', patient_name: 'Siti', appointment_date: '2026-12-07', session: null,
    slot_number: null, chief_complaint: '-', consultation_category: 'obstetri', status: 'confirmed',
    booking_source: 'walk_in', notes: null, created_at: '2026-12-07 08:00:00'
};
const PORTAL_ROW = { ...WALK_IN_ROW, id: 5, session: 1, slot_number: 2, booking_source: 'portal' };
const sqls = () => db.query.mock.calls.map(c => c[0]);

describe('walk-in aware booking routes', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        getSessionSettings.mockResolvedValue(SESSION_SETTINGS);
        require('../../services/booking-session-settings').getCachedSessionSettings.mockReturnValue(SESSION_SETTINGS);
    });

    describe('GET /list', () => {
        test('source=walk_in filters by source and from, orders by date then id, and labels rows', async () => {
            db.query.mockImplementation(async (sql) => {
                if (/FROM sunday_appointments a/.test(sql)) return [[{ ...WALK_IN_ROW, full_name: 'Siti' }]];
                return [[]];
            });
            const res = await request(buildApp()).get('/api/sunday-appointments/list?source=walk_in&from=2026-12-07')
                .set('x-test-user', STAFF);
            expect(res.status).toBe(200);
            const [sql, params] = db.query.mock.calls[0];
            expect(sql).toContain('a.booking_source = ?');
            expect(sql).toContain('a.appointment_date >= ?');
            expect(sql).toContain('ORDER BY a.appointment_date ASC, a.id ASC');
            expect(params).toEqual(expect.arrayContaining(['walk_in', '2026-12-07']));
            expect(res.body.appointments[0]).toMatchObject({ is_walk_in: true, sessionLabel: 'Walk-in', time: null });
        });

        test('source=walk_in without a valid from uses today (WIB)', async () => {
            db.query.mockResolvedValue([[]]);
            await request(buildApp()).get('/api/sunday-appointments/list?source=walk_in&from=bogus').set('x-test-user', STAFF);
            expect(db.query.mock.calls[0][1]).toContain(formatDateLocal(new Date()));
        });

        test('without source the default order puts walk-ins (no session) after sessions', async () => {
            db.query.mockResolvedValue([[]]);
            await request(buildApp()).get('/api/sunday-appointments/list?date=2026-12-07&session=1').set('x-test-user', STAFF);
            const [sql, params] = db.query.mock.calls[0];
            expect(sql).toContain('ORDER BY a.appointment_date DESC, a.session IS NULL, a.session ASC, a.slot_number ASC, a.id ASC');
            expect(sql).not.toContain('booking_source');
            expect(params).toEqual(expect.arrayContaining(['2026-12-07', '1']));
        });
    });

    describe('POST /book', () => {
        const body = { appointment_date: '2030-01-06', session: 1, slot_number: 3, chief_complaint: 'kontrol' };
        function mockBookDb({ walkIn = [] } = {}) {
            db.query.mockImplementation(async (sql) => {
                if (/disabled_practice_dates/.test(sql)) return [[]];
                if (/FROM patients/.test(sql)) return [[{ id: 'P1', full_name: 'Siti', phone: '08' }]];
                if (/slot_number = \?\s+AND status NOT IN/.test(sql)) return [[]];
                if (/booking_source = 'walk_in'/.test(sql)) return [walkIn];
                if (/appointment_date >= CURDATE\(\)/.test(sql)) return [[]];
                if (/^\s*INSERT/.test(sql)) return [{ affectedRows: 1, insertId: 9 }];
                return [{ affectedRows: 0 }];
            });
        }

        test('only the patient own portal bookings count as the one upcoming booking', async () => {
            mockBookDb();
            await request(buildApp()).post('/api/sunday-appointments/book').set('x-test-patient', PATIENT).send(body);
            const upcoming = sqls().find(q => /appointment_date >= CURDATE\(\)/.test(q));
            expect(upcoming).toContain("AND booking_source = 'portal'");
        });

        test('409 when the patient already has a walk-in on the chosen date, nothing is inserted', async () => {
            mockBookDb({ walkIn: [{ id: 77 }] });
            const res = await request(buildApp()).post('/api/sunday-appointments/book').set('x-test-patient', PATIENT).send(body);
            expect(res.status).toBe(409);
            expect(res.body.message).toBe('Anda sudah terdaftar walk-in di Klinik Privat pada tanggal tersebut.');
            const walkInSql = sqls().find(q => /booking_source = 'walk_in'/.test(q));
            expect(walkInSql).toContain("status NOT IN ('cancelled', 'no_show')");
            expect(sqls().some(q => /^\s*INSERT/.test(q))).toBe(false);
        });

        test('booking still succeeds when there is no walk-in', async () => {
            mockBookDb();
            const res = await request(buildApp()).post('/api/sunday-appointments/book').set('x-test-patient', PATIENT).send(body);
            expect(res.status).toBe(201);
        });
    });

    describe('PUT /:id/cancel (patient)', () => {
        test('403 for a walk-in and no UPDATE is issued', async () => {
            db.query.mockResolvedValue([[WALK_IN_ROW]]);
            const res = await request(buildApp()).put('/api/sunday-appointments/77/cancel')
                .set('x-test-patient', PATIENT).send({ reason: 'alasan panjang sekali' });
            expect(res.status).toBe(403);
            expect(res.body.message).toBe('Booking walk-in hanya dapat dibatalkan oleh klinik.');
            expect(sqls().some(q => /UPDATE/.test(q))).toBe(false);
        });

        test('a portal booking is still cancelled', async () => {
            db.query.mockResolvedValue([[{ ...PORTAL_ROW, appointment_date: '2099-01-04' }]]);
            const res = await request(buildApp()).put('/api/sunday-appointments/5/cancel')
                .set('x-test-patient', PATIENT).send({ reason: 'alasan panjang sekali' });
            expect(res.status).toBe(200);
            expect(sqls().some(q => /UPDATE sunday_appointments/.test(q))).toBe(true);
        });
    });

    describe('PUT /:id/status (staff)', () => {
        const put = (status) => request(buildApp()).put('/api/sunday-appointments/77/status')
            .set('x-test-user', STAFF).send({ status, cancellationReason: 'klinik tutup' });

        test.each(['pending', 'pending_confirmation'])('400 for a walk-in set to %s, no UPDATE', async (status) => {
            db.query.mockResolvedValue([[{ ...WALK_IN_ROW }]]);
            const res = await put(status);
            expect(res.status).toBe(400);
            expect(sqls().some(q => /UPDATE/.test(q))).toBe(false);
        });

        test('a portal booking can still go back to pending_confirmation', async () => {
            db.query.mockResolvedValue([[{ ...PORTAL_ROW }]]);
            const res = await put('pending_confirmation');
            expect(res.status).toBe(200);
        });

        test('cancelling a walk-in works and the notification reads Walk-in without null/undefined/Unknown', async () => {
            db.query.mockResolvedValue([[{ ...WALK_IN_ROW }]]);
            const res = await put('cancelled');
            expect(res.status).toBe(200);
            const note = createPatientNotification.mock.calls[0][0];
            expect(note.message).toContain('Walk-in');
            expect(note.message).not.toMatch(/null|undefined|Unknown/);
        });

        test.each(['confirmed', 'no_show'])('notification for a walk-in set to %s has no null/undefined/Unknown', async (status) => {
            db.query.mockResolvedValue([[{ ...WALK_IN_ROW }]]);
            await put(status);
            const note = createPatientNotification.mock.calls[0][0];
            expect(note.message).toContain('Walk-in');
            expect(note.message).not.toMatch(/null|undefined|Unknown/);
        });
    });

    describe('re-activation keeps one active booking per patient per date', () => {
        const MSG = 'Pasien sudah memiliki booking aktif pada tanggal tersebut.';
        const mockRows = (row, other) => db.query.mockImplementation(async (sql) => {
            if (/FROM sunday_appointments sa/.test(sql) || /WHERE id = \?/.test(sql)) return [[row]];
            if (/patient_id = \? AND appointment_date = \?/.test(sql) || /id <> \?/.test(sql)) return [other];
            return [{ affectedRows: 1 }];
        });
        const otherQuery = () => sqls().find(q => /id <> \?/.test(q));

        test.each(['cancelled', 'no_show'])('PUT status: %s -> confirmed is refused when another active row exists', async (old) => {
            mockRows({ ...PORTAL_ROW, status: old }, [{ id: 99 }]);
            const res = await request(buildApp()).put('/api/sunday-appointments/5/status')
                .set('x-test-user', STAFF).send({ status: 'confirmed' });
            expect(res.status).toBe(409);
            expect(res.body.message).toBe(MSG);
            expect(sqls().some(q => /UPDATE sunday_appointments/.test(q))).toBe(false);
            expect(otherQuery()).toContain("'pending','pending_confirmation','confirmed','completed'");
        });

        test('PUT status: reactivation passes when there is no other active row', async () => {
            mockRows({ ...PORTAL_ROW, status: 'cancelled' }, []);
            const res = await request(buildApp()).put('/api/sunday-appointments/5/status')
                .set('x-test-user', STAFF).send({ status: 'pending' });
            expect(res.status).toBe(200);
            expect(sqls().some(q => /UPDATE sunday_appointments/.test(q))).toBe(true);
        });

        test('PUT status: an active row changing between active statuses is not checked', async () => {
            mockRows({ ...PORTAL_ROW, status: 'confirmed' }, [{ id: 99 }]);
            const res = await request(buildApp()).put('/api/sunday-appointments/5/status')
                .set('x-test-user', STAFF).send({ status: 'pending_confirmation' });
            expect(res.status).toBe(200);
            expect(otherQuery()).toBeUndefined();
        });

        test('PUT status: cancelling is never checked', async () => {
            mockRows({ ...PORTAL_ROW, status: 'confirmed' }, [{ id: 99 }]);
            const res = await request(buildApp()).put('/api/sunday-appointments/5/status')
                .set('x-test-user', STAFF).send({ status: 'no_show' });
            expect(res.status).toBe(200);
            expect(otherQuery()).toBeUndefined();
        });

        test('manual-confirm: an expired (auto-cancelled) row is refused when another active row exists', async () => {
            const expired = { ...PORTAL_ROW, status: 'cancelled', cancelled_by: 'system',
                cancellation_reason: 'Tidak konfirmasi kehadiran sebelum jam 09.00 WIB' };
            mockRows(expired, [{ id: 99 }]);
            const res = await request(buildApp()).post('/api/sunday-appointments/5/manual-confirm').set('x-test-user', STAFF);
            expect(res.status).toBe(409);
            expect(res.body.message).toBe(MSG);
            expect(sqls().some(q => /UPDATE sunday_appointments/.test(q))).toBe(false);
        });

        test('manual-confirm: a pending row is not checked', async () => {
            mockRows({ ...PORTAL_ROW, status: 'pending_confirmation' }, [{ id: 99 }]);
            const res = await request(buildApp()).post('/api/sunday-appointments/5/manual-confirm').set('x-test-user', STAFF);
            expect(res.status).toBe(200);
            expect(otherQuery()).toBeUndefined();
        });
    });

    describe('patient listings', () => {
        test('/my-bookings marks a walk-in', async () => {
            db.query.mockResolvedValue([[WALK_IN_ROW]]);
            const res = await request(buildApp()).get('/api/sunday-appointments/my-bookings').set('x-test-patient', PATIENT);
            expect(sqls()[0]).toContain('booking_source');
            expect(res.body.bookings[0]).toMatchObject({ is_walk_in: true, sessionLabel: 'Walk-in', slot_time: null });
        });

        test('/my-bookings portal row is not a walk-in', async () => {
            db.query.mockResolvedValue([[PORTAL_ROW]]);
            const res = await request(buildApp()).get('/api/sunday-appointments/my-bookings').set('x-test-patient', PATIENT);
            expect(res.body.bookings[0]).toMatchObject({ is_walk_in: false, sessionLabel: '08:00 - 10:30 (Pagi)' });
        });

        test('/patient marks a walk-in, and a walk-in today is not past, an earlier date is', async () => {
            const today = formatDateLocal(new Date());
            db.query.mockResolvedValue([[
                { ...WALK_IN_ROW, id: 1, appointment_date: today },
                { ...WALK_IN_ROW, id: 2, appointment_date: '2020-01-01' }
            ]]);
            const res = await request(buildApp()).get('/api/sunday-appointments/patient').set('x-test-patient', PATIENT);
            expect(sqls()[0]).toContain('booking_source');
            const [todayRow, oldRow] = res.body.appointments;
            expect(todayRow).toMatchObject({ is_walk_in: true, sessionLabel: 'Walk-in', time: null, startDateTime: null, isPast: false });
            expect(oldRow.isPast).toBe(true);
        });
    });
});
