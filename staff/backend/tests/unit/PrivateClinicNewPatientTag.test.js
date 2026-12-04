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

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const express = require('express');
const db = require('../../db');
const settings = require('../../services/booking-session-settings');

const app = express();
app.use(express.json());
app.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));

const SESSION_ROWS = [
    { session_number: 1, session_name: 'Sunday Clinic', day_of_week: 0, start_time: '09:00', end_time: '17:15', slot_duration: 15, max_slots: 25, is_active: 1 }
];

function appointment(id, patientId) {
    return { id, patient_id: patientId, patient_name: `Simulasi ${id}`, appointment_date: new Date(2026, 9, 11), session: 1, slot_number: id, status: 'confirmed' };
}

describe('Private Clinic list marks new patients', () => {
    let visitQuery;

    beforeEach(() => {
        jest.clearAllMocks();
        settings.invalidateSessionSettingsCache();
        visitQuery = null;
    });

    function install(appointments, visitRows) {
        db.query.mockImplementation(async (sql, params = []) => {
            if (sql.includes('FROM booking_settings')) return [SESSION_ROWS];
            if (sql.includes('FROM sunday_appointments a')) return [appointments];
            if (sql.includes('FROM sunday_clinic_records')) {
                visitQuery = { sql, params };
                return [visitRows];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        });
    }

    async function list() {
        const response = await request(app).get('/api/sunday-appointments/list?date=2026-10-11&session=1').expect(200);
        return Object.fromEntries(response.body.appointments.map(a => [a.id, a.is_new_patient]));
    }

    test('no earlier Private Clinic visit means new; an earlier one means not new', async () => {
        install(
            [appointment(1, 'P001'), appointment(2, 'P002'), appointment(3, 'P003'), appointment(4, null)],
            [
                { patient_id: 'P002', first_visit_date: '2026-09-01' },
                // Visit record created on the appointment day itself: still the first visit
                { patient_id: 'P003', first_visit_date: '2026-10-11' }
            ]
        );

        expect(await list()).toEqual({ 1: true, 2: false, 3: true, 4: false });
    });

    test('only Private Clinic visits are counted, with one query for all patients', async () => {
        install([appointment(1, 'P001'), appointment(2, 'P001'), appointment(3, 'P002')], []);

        await list();

        expect(visitQuery.sql).toContain('visit_location = ?');
        expect(visitQuery.params).toEqual([['P001', 'P002'], 'klinik_private']);
        expect(db.query.mock.calls.filter(c => c[0].includes('FROM sunday_clinic_records'))).toHaveLength(1);
    });

    test('skips the visit query when the list is empty', async () => {
        install([], []);

        expect(await list()).toEqual({});
        expect(visitQuery).toBeNull();
    });

    test('the staff list shows a "Baru" badge only for new patients', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/klinik-private.js'), 'utf8');
        expect(source).toMatch(/appointment\.is_new_patient\s*\?\s*' <span class="badge badge-success klinik-new-patient-badge[^']*">Baru<\/span>'\s*:\s*''/);
        expect(source).toContain('${escapeHtml(appointment.patient_name || \'-\')}${newPatientBadge}');
    });
});
