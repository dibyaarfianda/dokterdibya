jest.mock('../../services/sundayClinicMedifySyncQueue', () => ({}));
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyPatientToken: (req, res, next) => next(),
    verifyStaffToken: (req, res, next) => next()
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn() }));
jest.mock('../../realtime-sync', () => ({
    broadcastNewBooking: jest.fn(),
    broadcastCancellation: jest.fn(),
    broadcastBookingUpdate: jest.fn(),
    broadcast: jest.fn()
}));
jest.mock('../../services/patientActivityLogger', () => ({
    EVENTS: { BOOKING: 'booking' },
    logActivity: jest.fn()
}));

const request = require('supertest');
const express = require('express');
const db = require('../../db');
const settings = require('../../services/booking-session-settings');

const app = express();
app.use(express.json());
app.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));

const SESSION_ROWS = [
    { session_number: 2, session_name: 'Weekend Clinic', day_of_week: 6, start_time: '09:00', end_time: '17:15', slot_duration: 15, max_slots: 25, is_active: 1 }
];

// Regression: 15 Dec 2026 a third auto-expiry reason was added, but the list
// query kept two placeholders, so the session filter received a reason text
// and every per-session list came back empty.
describe('Staff appointment list binds every parameter to its placeholder', () => {
    let listQuery;

    beforeEach(() => {
        jest.clearAllMocks();
        settings.invalidateSessionSettingsCache();
        listQuery = null;
        db.query.mockImplementation(async (sql, params = []) => {
            if (sql.includes('FROM booking_settings')) return [SESSION_ROWS];
            if (sql.includes('FROM sunday_appointments a')) {
                listQuery = { sql, params };
                return [[]];
            }
            return [[]];
        });
    });

    test.each([
        ['date + session', '?date=2026-12-19&session=2'],
        ['date + status + session', '?date=2026-12-19&status=confirmed&session=2'],
        ['walk-in', '?source=walk_in&from=2026-12-16']
    ])('%s', async (_label, query) => {
        await request(app).get(`/api/sunday-appointments/list${query}`).expect(200);

        const placeholders = (listQuery.sql.match(/\?/g) || []).length;
        expect(listQuery.params).toHaveLength(placeholders);
        if (query.includes('session=2')) {
            expect(listQuery.params[listQuery.params.length - 1]).toBe('2');
        }
    });
});
