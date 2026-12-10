const fs = require('fs');
const path = require('path');

const connection = {
    beginTransaction: jest.fn(),
    query: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn()
};

jest.mock('../../db', () => ({
    query: jest.fn(),
    getConnection: jest.fn()
}));
jest.mock('../../middleware/auth', () => ({
    verifyToken: (req, res, next) => { req.user = { id: 'staff-1', name: 'Staff Satu' }; next(); },
    requirePermission: () => (req, res, next) => next(),
    requireSuperadminOrAccountPermission: () => (req, res, next) => next()
}));
jest.mock('../../routes/patient-notifications', () => ({
    createPatientNotification: jest.fn()
}));
jest.mock('../../routes/sunday-appointments', () => ({}));
jest.mock('../../services/booking-session-settings', () => ({
    invalidateSessionSettingsCache: jest.fn(),
    getSlotTimeFromBookingRow: jest.fn(() => '09:15')
}));
jest.mock('../../utils/cache', () => ({ delPattern: jest.fn(), del: jest.fn() }));

const express = require('express');
const request = require('supertest');
const db = require('../../db');
const { createPatientNotification } = require('../../routes/patient-notifications');

const app = express();
app.use(express.json());
app.use('/api/booking-settings', require('../../routes/booking-settings'));

beforeEach(() => {
    jest.clearAllMocks();
    db.getConnection.mockResolvedValue(connection);
});

test('cancel-date blocks the date, cancels active bookings and notifies each booked patient with a popup', async () => {
    connection.query
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[
            { id: 11, patient_id: 'p-1', session: 1, slot_number: 2 },
            { id: 12, patient_id: 'p-2', session: 1, slot_number: 3 }
        ]])
        .mockResolvedValueOnce([{ affectedRows: 2 }]);
    createPatientNotification.mockResolvedValue({ success: true, id: 1 });

    const response = await request(app)
        .post('/api/booking-settings/cancel-date')
        .send({ date: '2026-11-07', reason: 'Dokter ada keperluan mendadak' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, cancelled: 2, notified: 2, failed: 0 });

    const [insertSql, insertParams] = connection.query.mock.calls[0];
    expect(insertSql).toContain('INSERT IGNORE INTO disabled_practice_dates');
    expect(insertSql).toContain("'klinik_privat'");
    expect(insertParams).toEqual(['2026-11-07', 'Dokter ada keperluan mendadak', 'Staff Satu']);

    const [selectSql, selectParams] = connection.query.mock.calls[1];
    expect(selectSql).toContain("status NOT IN ('cancelled', 'no_show', 'completed')");
    expect(selectParams).toEqual(['2026-11-07']);

    const [updateSql, updateParams] = connection.query.mock.calls[2];
    expect(updateSql).toContain("status = 'cancelled'");
    expect(updateParams).toEqual(['Dokter ada keperluan mendadak', [11, 12]]);
    expect(connection.commit).toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalled();

    expect(createPatientNotification).toHaveBeenCalledTimes(2);
    expect(createPatientNotification.mock.calls.map(c => c[0].patient_id)).toEqual(['p-1', 'p-2']);
    expect(createPatientNotification.mock.calls[0][0]).toMatchObject({
        popup_on_open: true,
        send_push: true,
        link: '/booking-klinik.html'
    });
});

test('cancel-date with no bookings still closes the date and notifies nobody', async () => {
    connection.query
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]]);

    const response = await request(app)
        .post('/api/booking-settings/cancel-date')
        .send({ date: '2026-11-07', reason: 'Dokter ada keperluan mendadak' });

    expect(response.body).toMatchObject({ success: true, cancelled: 0, notified: 0 });
    expect(connection.query).toHaveBeenCalledTimes(2);
    expect(createPatientNotification).not.toHaveBeenCalled();
});

test('cancel-date rolls back and notifies nobody when the update fails', async () => {
    connection.query
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[{ id: 11, patient_id: 'p-1' }]])
        .mockRejectedValueOnce(new Error('db down'));

    const response = await request(app)
        .post('/api/booking-settings/cancel-date')
        .send({ date: '2026-11-07', reason: 'Dokter ada keperluan mendadak' });

    expect(response.status).toBe(500);
    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalled();
    expect(createPatientNotification).not.toHaveBeenCalled();
});

test('cancel-date rejects a bad date or a short reason', async () => {
    const badDate = await request(app).post('/api/booking-settings/cancel-date').send({ date: '7/11/2026', reason: 'Dokter ada keperluan mendadak' });
    const shortReason = await request(app).post('/api/booking-settings/cancel-date').send({ date: '2026-11-07', reason: 'libur' });

    expect(badDate.status).toBe(400);
    expect(shortReason.status).toBe(400);
    expect(db.getConnection).not.toHaveBeenCalled();
});

test('confirmation popup, expiry and H-1 reminder skip closed klinik privat dates', () => {
    const scheduler = fs.readFileSync(path.join(__dirname, '../../services/appointmentScheduler.js'), 'utf8');
    const reminder = fs.readFileSync(path.join(__dirname, '../../services/appointmentReminder.js'), 'utf8');

    expect(scheduler).toContain('FROM disabled_practice_dates dpd');
    // popup sender + expiry job
    expect(scheduler.match(/AND \$\{NOT_DISABLED_PRACTICE_DATE_SQL\}/g)).toHaveLength(2);
    expect(reminder).toContain('FROM disabled_practice_dates dpd');
});

describe('walk-in bookings', () => {
    const walkInRow = {
        id: 77, patient_id: 'p-9', patient_name: 'Wulan', patient_phone: '0812',
        appointment_date: '2026-11-07', session: null, slot_number: null, booking_source: 'walk_in',
        status: 'confirmed', session_name: null, start_time: null
    };

    test('cancel-date selects portal bookings only, so a walk-in stays confirmed and is not notified', async () => {
        connection.query
            .mockResolvedValueOnce([{ affectedRows: 1 }])
            .mockResolvedValueOnce([[{ id: 11, patient_id: 'p-1', session: 1, slot_number: 2 }]])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);
        createPatientNotification.mockResolvedValue({ success: true, id: 1 });

        await request(app).post('/api/booking-settings/cancel-date')
            .send({ date: '2026-11-07', reason: 'Dokter ada keperluan mendadak' });

        const [selectSql] = connection.query.mock.calls[1];
        expect(selectSql).toContain("sa.booking_source = 'portal'");
        const [updateSql, updateParams] = connection.query.mock.calls[2];
        expect(updateParams[1]).toEqual([11]);
        expect(updateSql).not.toContain('walk_in');
        expect(createPatientNotification).toHaveBeenCalledTimes(1);
        expect(createPatientNotification.mock.calls[0][0].message).not.toMatch(/null|undefined/);
    });

    test('bookings list labels a walk-in "Walk-in" (never "Sesi null") and sorts walk-ins after sessions', async () => {
        db.query.mockResolvedValueOnce([[walkInRow]]);

        const response = await request(app).get('/api/booking-settings/bookings');

        expect(response.status).toBe(200);
        const [booking] = response.body.bookings;
        expect(booking).toMatchObject({ id: 77, is_walk_in: true, session_label: 'Walk-in', slot_time: 'Walk-in' });
        expect(JSON.stringify(booking)).not.toMatch(/Sesi null/);
        const [sql] = db.query.mock.calls[0];
        expect(sql).toMatch(/ORDER BY sa\.appointment_date ASC, \(sa\.session IS NULL\) ASC, sa\.session ASC/);
    });

    test('bookings list keeps the portal label and slot time unchanged', async () => {
        db.query.mockResolvedValueOnce([[{
            id: 5, session: 1, slot_number: 2, booking_source: 'portal',
            session_name: 'Pagi', start_time: '09:00:00', end_time: '11:00:00'
        }]]);

        const response = await request(app).get('/api/booking-settings/bookings');

        expect(response.body.bookings[0]).toMatchObject({
            is_walk_in: false, slot_time: '09:15', session_label: '09:00 - 11:00 (Pagi)'
        });
    });

    test('force-cancel of a walk-in says "Walk-in" in the WhatsApp and in-app text, never null', async () => {
        db.query
            .mockResolvedValueOnce([[{ ...walkInRow, patient_email: null }]])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);
        createPatientNotification.mockResolvedValue({ success: true, id: 1 });
        const realFetch = global.fetch;
        global.fetch = jest.fn(async () => ({ ok: true }));
        try {
            const response = await request(app).post('/api/booking-settings/force-cancel/77')
                .send({ reason: 'Dokter berhalangan', notify_patient: true });
            expect(response.status).toBe(200);
            const waMessage = JSON.parse(global.fetch.mock.calls[0][1].body).message;
            expect(waMessage).toContain('Walk-in');
            expect(waMessage).not.toMatch(/null|undefined/);
        } finally {
            global.fetch = realFetch;
        }
        const inApp = createPatientNotification.mock.calls[0][0].message;
        expect(inApp).toContain('walk-in');
        expect(inApp).not.toMatch(/pukul|null|undefined/);
    });

    test('force-cancel of a portal booking keeps its time text', async () => {
        db.query
            .mockResolvedValueOnce([[{ id: 5, patient_id: 'p-1', patient_name: 'Ani', patient_phone: null,
                appointment_date: '2026-11-07', session: 1, slot_number: 2, status: 'confirmed', session_name: 'Pagi' }]])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);
        createPatientNotification.mockResolvedValue({ success: true, id: 1 });

        await request(app).post('/api/booking-settings/force-cancel/5').send({ reason: 'Dokter berhalangan' });

        expect(createPatientNotification.mock.calls[0][0].message).toContain('pukul 09:15');
    });
});

test('popup activation and the 14:00 expiry only read pending_confirmation rows; only the past-date no_show job may touch a confirmed walk-in', () => {
    const scheduler = fs.readFileSync(path.join(__dirname, '../../services/appointmentScheduler.js'), 'utf8');
    const candidateSelects = scheduler.match(/SELECT[^`]*?FROM sunday_appointments[^`]*?`/g) || [];
    expect(candidateSelects).toHaveLength(1);
    for (const sql of candidateSelects) {
        expect(sql).toMatch(/status = 'pending_confirmation'/);
    }
    const allUpdates = scheduler.match(/UPDATE sunday_appointments[^`]*?`/g) || [];
    // The nightly no_show job (spec 2026-12-10 section 1) touches only PAST bookings without a visit.
    const noShow = allUpdates.filter(sql => /status = 'no_show'/.test(sql));
    expect(noShow).toHaveLength(1);
    expect(noShow[0]).toMatch(/appointment_date < CURDATE\(\)/);
    expect(noShow[0]).toMatch(/NOT EXISTS[\s\S]*sunday_clinic_records/);
    const updates = allUpdates.filter(sql => !noShow.includes(sql));
    expect(updates.length).toBeGreaterThanOrEqual(2);
    for (const sql of updates) {
        expect(sql).toMatch(/status = 'pending_confirmation'/);
    }
});
