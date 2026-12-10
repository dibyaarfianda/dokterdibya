jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyPatientToken: (req, res, next) => { req.patient = { patientId: 'owner-1' }; next(); }
}));
jest.mock('../../realtime-sync', () => ({ broadcastPatientNotification: jest.fn() }));
jest.mock('../../services/pushNotificationService', () => ({
    sendToPatient: jest.fn().mockResolvedValue({ success: true, sent: 1, failed: 0 })
}));

const express = require('express');
const request = require('supertest');
const db = require('../../db');
const notifications = require('../../routes/patient-notifications');

const app = express();
app.use(express.json());
app.use('/api/patient-notifications', notifications);

beforeEach(() => db.query.mockReset());

test('pending popup is selected only for the authenticated patient', async () => {
    db.query.mockResolvedValueOnce([[{ id: 42, title: 'Jadwal Berubah', message: 'Booking ulang', link: '/booking-klinik.html' }]]);
    const response = await request(app).get('/api/patient-notifications/popup-pending');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.notification.id).toBe(42);
    expect(db.query.mock.calls[0][0]).toContain('popup_dismissed_at IS NULL');
    expect(db.query.mock.calls[0][1]).toEqual(['owner-1']);
});

test('popup acknowledgement is scoped to the authenticated patient', async () => {
    db.query.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const response = await request(app).post('/api/patient-notifications/42/dismiss-popup');
    expect(response.body).toEqual({ success: true, dismissed: true });
    expect(db.query.mock.calls[0][1]).toEqual(['42', 'owner-1']);
});

test('special notification is stored with popup flag and patient push', async () => {
    db.query.mockResolvedValueOnce([{ insertId: 43 }]);
    const result = await notifications.createPatientNotification({
        patient_id: 'owner-1', type: 'appointment', title: 'Jadwal Berubah',
        message: 'Silakan booking ulang', link: '/booking-klinik.html', popup_on_open: true
    });
    expect(result).toEqual({ success: true, id: 43 });
    expect(db.query.mock.calls[0][0]).toContain('popup_on_open');
    expect(db.query.mock.calls[0][1][0]).toBe('owner-1');
    expect(require('../../realtime-sync').broadcastPatientNotification).toHaveBeenCalledWith(
        expect.objectContaining({ id: 43, patient_id: 'owner-1' })
    );
    expect(require('../../services/pushNotificationService').sendToPatient).toHaveBeenCalledWith(
        'owner-1', 'Jadwal Berubah', 'Silakan booking ulang', expect.any(Object)
    );
});

test('push_body replaces only the push text; the stored message stays as given (empty)', async () => {
    const push = require('../../services/pushNotificationService');
    push.sendToPatient.mockClear();
    db.query.mockResolvedValueOnce([{ insertId: 44 }]);
    const result = await notifications.createPatientNotification({
        patient_id: 'owner-1', type: 'system', title: 'Tagihan Klinik Privat dr. Dibya',
        message: '', push_body: 'Tagihan Klinik Privat dr. Dibya', link: '/riwayat-kunjungan.html?tagihan=DRD1', popup_on_open: true
    });
    expect(result).toEqual({ success: true, id: 44 });
    expect(db.query.mock.calls[0][1][3]).toBe('');
    expect(push.sendToPatient).toHaveBeenCalledWith(
        'owner-1', 'Tagihan Klinik Privat dr. Dibya', 'Tagihan Klinik Privat dr. Dibya', expect.any(Object)
    );
});

describe('stale pop ups are skipped', () => {
    beforeEach(() => db.query.mockReset());

    test('only pop ups from the last 7 days are candidates', async () => {
        db.query.mockResolvedValueOnce([[]]);
        const response = await request(app).get('/api/patient-notifications/popup-pending');
        expect(response.body).toEqual({ success: true, notification: null });
        expect(db.query.mock.calls[0][0]).toContain('INTERVAL 7 DAY');
        expect(db.query.mock.calls[0][1]).toEqual(['owner-1']);
    });

    test('a bill pop up whose bill is no longer awaiting payment is dismissed and the next one is shown', async () => {
        db.query
            .mockResolvedValueOnce([[
                { id: 50, title: 'Tagihan Klinik Privat dr. Dibya', message: '', link: '/riwayat-kunjungan.html?tagihan=DRD1780' },
                { id: 51, title: 'Tagihan Tambahan Klinik Privat dr. Dibya', message: '', link: '/riwayat-kunjungan.html?tagihan=DRD1780&tambahan=28' }
            ]])
            .mockResolvedValueOnce([[{ status: 'paid' }]])       // main bill DRD1780
            .mockResolvedValueOnce([{ affectedRows: 1 }])        // auto-dismiss 50
            .mockResolvedValueOnce([[{ status: 'confirmed' }]]); // additional 28
        const response = await request(app).get('/api/patient-notifications/popup-pending');
        expect(response.body.notification.id).toBe(51);
        expect(db.query.mock.calls[1][0]).toContain('sunday_clinic_billings');
        expect(db.query.mock.calls[1][1]).toEqual(['DRD1780', 'owner-1']);
        expect(db.query.mock.calls[2][0]).toContain('popup_dismissed_at = NOW()');
        expect(db.query.mock.calls[2][1]).toEqual([50, 'owner-1']);
        expect(db.query.mock.calls[3][0]).toContain('sunday_clinic_additional_billings');
        expect(db.query.mock.calls[3][1]).toEqual(['28', 'DRD1780', 'owner-1']);
    });

    test('a bill pop up for a missing or cancelled bill is dismissed', async () => {
        db.query
            .mockResolvedValueOnce([[{ id: 60, title: 'Tagihan Klinik Privat dr. Dibya', message: '', link: '/riwayat-kunjungan.html?tagihan=DRD0001' }]])
            .mockResolvedValueOnce([[]])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);
        const response = await request(app).get('/api/patient-notifications/popup-pending');
        expect(response.body).toEqual({ success: true, notification: null });
        expect(db.query.mock.calls[2][1]).toEqual([60, 'owner-1']);
    });

    test('a non-bill pop up is returned without a bill lookup', async () => {
        db.query.mockResolvedValueOnce([[{ id: 70, title: 'Jadwal Berubah', message: 'x', link: '/booking-klinik.html' }]]);
        const response = await request(app).get('/api/patient-notifications/popup-pending');
        expect(response.body.notification.id).toBe(70);
        expect(db.query).toHaveBeenCalledTimes(1);
    });
});
