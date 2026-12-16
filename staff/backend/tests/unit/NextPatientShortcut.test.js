const fs = require('fs');
const path = require('path');
const scripts = path.join(__dirname, '../../../public/scripts');
const read = (file) => fs.readFileSync(path.join(scripts, file), 'utf8');

const patientToExamine = new Function(`${read('sunday-clinic/utils/next-patient.js').replace('export function', 'function')}; return patientToExamine;`)();

const done = { id: 1, mr_id: 'DRD0001', queue_status: 'selesai_periksa', visit_location: 'klinik_private' };
const waiting = { id: 2, mr_id: null, queue_status: 'menunggu', consultation_category: 'gyn_repro' };
const noted = { id: 3, mr_id: 'DRD0003', queue_status: 'anamnesa', visit_location: 'klinik_private' };
const pick = (over = {}) => patientToExamine({ isDoctor: true, queue: [done, waiting, noted], currentMrId: 'drd0001', appointmentId: '2', ...over });

describe('patientToExamine', () => {
    test('doctor + finished patient on screen: the clicked patient is examined, with or without a DRD', () => {
        expect(pick()).toBe(waiting);
        expect(pick({ appointmentId: '3' })).toBe(noted);
        expect(pick({ queue: [{ ...done, queue_status: 'lunas' }, waiting] })).toBe(waiting);
    });

    test('only opens when the patient on screen is unfinished or not in the queue, or for staff', () => {
        expect(pick({ queue: [{ ...done, queue_status: 'diperiksa' }, waiting] })).toBeNull();
        expect(pick({ currentMrId: 'DRD0999' })).toBeNull();
        expect(pick({ currentMrId: null })).toBeNull();
        expect(pick({ isDoctor: false })).toBeNull();
    });

    test.each(['diperiksa', 'selesai_periksa', 'lunas'])('a clicked patient already %s is only opened', (status) => {
        expect(pick({ appointmentId: '3', queue: [done, { ...noted, queue_status: status }] })).toBeNull();
    });

    test('a visit at another hospital is never started', () => {
        expect(pick({ appointmentId: '3', queue: [done, { ...noted, visit_location: 'rsud_gambiran' }] })).toBeNull();
    });
});

describe('queue shortcut click', () => {
    function sidebar(queue, { doctor = true, putFails = false } = {}) {
        const api = { put: jest.fn(async () => { if (putFails) throw new Error('offline'); return { success: true }; }) };
        const window = { currentStaffIdentity: { doctor }, klinikPrivate: { startVisit: jest.fn() }, showToast: jest.fn() };
        const source = read('sunday-clinic/components/patient-history-sidebar.js')
            .replace(/^import .*$/gm, '').replace(/^export .*$/gm, '');
        const Sidebar = new Function('apiClient', 'stateManager', 'patientToExamine', 'isSuperadminUser', 'isClinicalDoctorUser', 'importWithVersion', 'window', 'document', 'console',
            `${source}; return PatientHistorySidebar;`)(
            api, { get: () => false, set: jest.fn() }, patientToExamine, (user) => user.doctor, (user) => user.doctor, async () => ({}), window, {}, { log() {}, error() {}, warn() {} });
        const instance = new Sidebar();
        instance.currentMrId = 'DRD0001';
        instance.loadTodayQueue = jest.fn(async () => { instance.todayQueue = queue; });
        instance.openMedicalRecord = jest.fn();
        instance.openDirectory = jest.fn();
        return { instance, api, window };
    }

    test('existing DRD: status first, then the record opens', async () => {
        const { instance, api } = sidebar([done, noted]);
        await instance.switchToPatient('P3', 'DRD0003', '3');
        expect(api.put).toHaveBeenCalledWith('/api/sunday-clinic/records/DRD0003/queue-status', { status: 'diperiksa' });
        expect(instance.openMedicalRecord).toHaveBeenCalledTimes(1);
        expect(api.put.mock.invocationCallOrder[0]).toBeLessThan(instance.openMedicalRecord.mock.invocationCallOrder[0]);
    });

    test('no DRD: goes through the Periksa path, not the directory', async () => {
        const { instance, window } = sidebar([done, waiting]);
        await instance.switchToPatient('P2', '', '2');
        expect(window.klinikPrivate.startVisit).toHaveBeenCalledWith(waiting);
        expect(instance.openDirectory).not.toHaveBeenCalled();
    });

    test('unfinished patient on screen: opens as before, nothing is started', async () => {
        const { instance, api, window } = sidebar([{ ...done, queue_status: 'diperiksa' }, waiting, noted]);
        await instance.switchToPatient('P3', 'DRD0003', '3');
        await instance.switchToPatient('P2', '', '2');
        expect(instance.openMedicalRecord).toHaveBeenCalledWith('DRD0003');
        expect(instance.openDirectory).toHaveBeenCalledWith('P2');
        expect(api.put).not.toHaveBeenCalled();
        expect(window.klinikPrivate.startVisit).not.toHaveBeenCalled();
    });

    test('a failed status update still opens the record and says so', async () => {
        const { instance, window } = sidebar([done, noted], { putFails: true });
        await instance.switchToPatient('P3', 'DRD0003', '3');
        expect(instance.openMedicalRecord).toHaveBeenCalledWith('DRD0003');
        expect(window.showToast).toHaveBeenCalledWith('error', expect.any(String));
    });

    test('startVisit uses the booking category and asks only when there is none', () => {
        const source = read('klinik-private.js');
        const body = source.slice(source.indexOf('startVisit: ') + 'startVisit: '.length, source.lastIndexOf('};'));
        const start = jest.fn(); const ask = jest.fn();
        const startVisit = new Function('startClinicRecord', 'showCategoryModal', `return ${body.trim()}`)(start, ask);
        startVisit(waiting);
        expect(start).toHaveBeenCalledWith(waiting, 'gyn_repro');
        startVisit({ ...waiting, consultation_category: null });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledTimes(1);
    });
});
