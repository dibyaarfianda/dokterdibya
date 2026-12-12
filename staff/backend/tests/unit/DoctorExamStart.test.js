const fs = require('fs');
const path = require('path');

jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn().mockResolvedValue() }));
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

    test('the Periksa route starts the exam before it answers', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../routes/sunday-appointments.js'), 'utf8');
        const route = source.slice(source.indexOf("router.post('/:id/start-clinic-record'"));
        const start = route.indexOf('await startExamForDoctor({ user: req.user, appointment, record })');
        expect(start).toBeGreaterThan(-1);
        expect(start).toBeLessThan(route.indexOf('res.json({'));
    });
});
