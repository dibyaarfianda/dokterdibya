'use strict';

process.env.JWT_SECRET ||= 'pre-anamnesa-staff-api-test';

const mockService = {
    proposalForRecord: jest.fn(),
    markReviewed: jest.fn(),
    flagsForAppointments: jest.fn()
};

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/PreAnamnesaService', () => ({
    ...jest.requireActual('../../services/PreAnamnesaService'),
    createPreAnamnesaService: jest.fn(() => mockService)
}));
jest.mock('../../services/sunday-clinic/shared', () => ({
    db: { query: jest.fn() },
    logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
    normalizeMrId: (v) => String(v || '').trim().toUpperCase() || null,
    normalizePhone: (v) => v || null,
    findRecordByMrId: jest.fn(),
    getPatient: jest.fn(async () => ({ id: 'P1' })),
    getAppointment: jest.fn(async () => ({ id: 77 })),
    findLatestIntake: jest.fn(async () => null),
    formatRecord: jest.fn((r) => ({ mrId: r.mr_id, mr_category: r.mr_category, appointmentId: r.appointment_id, patientId: r.patient_id })),
    formatPatient: jest.fn((p) => p),
    formatIntakeRow: jest.fn(() => null),
    loadMedicalRecordsBundle: jest.fn(async () => ({})),
    buildAggregateSummary: jest.fn(() => ({}))
}));
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../services/sunday-clinic/billing-cancellation', () => ({ assertNoCancelledBillingEvidence: jest.fn() }));
jest.mock('../../services/PatientCreditLedger', () => ({ assertNoPrepaySaldoEvidence: jest.fn() }));
jest.mock('../../services/SurgeryService', () => ({}));

const shared = require('../../services/sunday-clinic/shared');
const handlers = require('../../services/sunday-clinic/records');

function mockRes() {
    const res = { statusCode: 200 };
    res.status = jest.fn((c) => { res.statusCode = c; return res; });
    res.json = jest.fn((b) => { res.body = b; return res; });
    return res;
}

describe('GET /records/:mrId preAnamnesa', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        shared.findRecordByMrId.mockResolvedValue({ mr_id: 'DRD1', mr_category: 'gyn_repro', appointment_id: 77, patient_id: 'P1' });
    });

    test('returns the proposal and passes appointment id, category and mr id', async () => {
        mockService.proposalForRecord.mockResolvedValue({ id: 5, keluhan: 'x' });
        const res = mockRes();
        await handlers.getRecordsByMrId({ params: { mrId: 'drd1' } }, res, jest.fn());
        expect(mockService.proposalForRecord).toHaveBeenCalledWith({ appointmentId: 77, visitCategory: 'gyn_repro', mrId: 'DRD1' });
        expect(res.body.data.preAnamnesa).toEqual({ id: 5, keluhan: 'x' });
    });

    test('answers with preAnamnesa null when the service throws', async () => {
        mockService.proposalForRecord.mockRejectedValue(new Error('boom'));
        const res = mockRes();
        const next = jest.fn();
        await handlers.getRecordsByMrId({ params: { mrId: 'DRD1' } }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.body.success).toBe(true);
        expect(res.body.data.preAnamnesa).toBeNull();
        expect(shared.logger.error).toHaveBeenCalled();
    });

    test('skips the lookup and returns null when the record has no appointment', async () => {
        shared.findRecordByMrId.mockResolvedValue({ mr_id: 'DRD1', mr_category: 'obstetri', appointment_id: null, patient_id: 'P1' });
        const res = mockRes();
        await handlers.getRecordsByMrId({ params: { mrId: 'DRD1' } }, res, jest.fn());
        expect(mockService.proposalForRecord).not.toHaveBeenCalled();
        expect(res.body.data.preAnamnesa).toBeNull();
    });
});

describe('POST /pre-anamnesa/:id/reviewed', () => {
    beforeEach(() => jest.clearAllMocks());

    test('marks reviewed with the staff name', async () => {
        mockService.markReviewed.mockResolvedValue(true);
        const res = mockRes();
        await handlers.postPreAnamnesaReviewed({ params: { id: '12' }, user: { id: 3, name: 'dr. Dibya' } }, res, jest.fn());
        expect(mockService.markReviewed).toHaveBeenCalledWith(12, 'dr. Dibya');
        expect(res.body).toEqual({ success: true });
    });

    test('rejects an invalid id', async () => {
        const res = mockRes();
        await handlers.postPreAnamnesaReviewed({ params: { id: 'abc' }, user: { name: 'x' } }, res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(mockService.markReviewed).not.toHaveBeenCalled();
    });
});

describe('route wiring', () => {
    test('reviewed route uses the same chain as POST /api/medical-records', () => {
        const router = require('../../routes/sunday-clinic/records');
        const layer = router.stack.find(l => l.route && l.route.path === '/pre-anamnesa/:id/reviewed' && l.route.methods.post);
        expect(layer).toBeTruthy();
        expect(layer.route.stack.length).toBeGreaterThanOrEqual(3);
    });
});
