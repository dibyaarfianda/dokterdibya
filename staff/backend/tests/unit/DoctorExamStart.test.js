jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn().mockResolvedValue() }));
jest.mock('../../db', () => ({
    query: jest.fn(async (sql) => (/FROM sunday_appointments a/.test(sql)
        ? [[{ id: 7, patient_db_id: 'P1', appointment_date: new Date(), consultation_category: 'obstetri' }]]
        : [[]]))
}));
jest.mock('../../middleware/auth', () => new Proxy({}, {
    get: (_t, name) => (name === '__esModule' ? undefined : (req, res, next) => { req.user = req.testUser; next(); })
}));
jest.mock('../../services/sundayClinicService', () => ({
    createSundayClinicRecord: jest.fn(async () => ({ created: true, record: { mr_id: 'DRD0001', queue_status: 'menunggu' } }))
}));
jest.mock('../../services/SundayClinicClosingService', () => ({
    acquireSundayClinicAccountingDateGuard: jest.fn(async () => ({ release: async () => {} }))
}));
jest.mock('../../services/PreAnamnesaRecorder', () => ({
    getPreAnamnesaRecorder: () => ({ recordVisit: async () => null })
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn() }));
const { updateQueueStatus } = require('../../services/sunday-clinic/queue');
const { startExamForDoctor } = require('../../services/DoctorExamStart');
const { ROLE_IDS, ROLE_NAMES } = require('../../constants/roles');

const now = new Date('2026-12-13T09:00:00+07:00');
const today = new Date('2026-12-13T00:00:00+07:00');
const doctor = { role_id: ROLE_IDS.DOKTER, role: ROLE_NAMES.DOKTER };
const run = (over = {}) => startExamForDoctor({
    user: doctor, appointment: { appointment_date: today },
    record: { mr_id: 'DRD0001', queue_status: 'menunggu' }, now, ...over
});

describe('Periksa by the doctor starts the examination', () => {
    beforeEach(() => updateQueueStatus.mockClear());

    test.each(['menunggu', 'anamnesa', null])('doctor + today + %s becomes diperiksa', async (queueStatus) => {
        expect(await run({ record: { mr_id: 'DRD0001', queue_status: queueStatus } })).toBe(true);
        expect(updateQueueStatus).toHaveBeenCalledWith('DRD0001', 'diperiksa');
    });

    test.each(['diperiksa', 'selesai_periksa', 'lunas'])('a %s visit is left alone', async (queueStatus) => {
        expect(await run({ record: { mr_id: 'DRD0001', queue_status: queueStatus } })).toBe(false);
        expect(updateQueueStatus).not.toHaveBeenCalled();
    });

    test.each([ROLE_IDS.BIDAN, ROLE_IDS.ADMIN, ROLE_IDS.FRONT_OFFICE])('staff role %s only opens the record', async (roleId) => {
        expect(await run({ user: { role_id: roleId } })).toBe(false);
        expect(updateQueueStatus).not.toHaveBeenCalled();
    });

    test.each(['2026-12-12', '2026-12-14'])('a booking on %s is not started', async (day) => {
        expect(await run({ appointment: { appointment_date: new Date(`${day}T00:00:00+07:00`) } })).toBe(false);
        expect(updateQueueStatus).not.toHaveBeenCalled();
    });
});

describe('POST /:id/start-clinic-record', () => {
    const request = require('supertest');
    const express = require('express');
    let user;

    function app() {
        const instance = express();
        instance.use(express.json());
        instance.use((req, res, next) => { req.testUser = user; next(); });
        instance.use('/api/sunday-appointments', require('../../routes/sunday-appointments'));
        return instance;
    }

    beforeEach(() => updateQueueStatus.mockClear());

    test.each([
        ['doctor', { id: 1, role_id: ROLE_IDS.DOKTER }, 1],
        ['front office', { id: 2, role_id: ROLE_IDS.FRONT_OFFICE }, 0]
    ])('%s pressing Periksa opens the record', async (_label, who, starts) => {
        user = who;
        const res = await request(app()).post('/api/sunday-appointments/7/start-clinic-record').send({ category: 'obstetri' });
        expect(res.status).toBe(200);
        expect(res.body.record.mrId).toBe('DRD0001');
        expect(updateQueueStatus).toHaveBeenCalledTimes(starts);
        if (starts) expect(updateQueueStatus).toHaveBeenCalledWith('DRD0001', 'diperiksa');
    });
});
