'use strict';

jest.mock('../../realtime-sync', () => ({ broadcast: jest.fn() }));

const { MedicalRecordService, usgPatientId } = require('../../services/MedicalRecordService');

function fakePool() {
    const conn = {
        beginTransaction: jest.fn(async () => {}),
        commit: jest.fn(async () => {}),
        rollback: jest.fn(async () => {}),
        release: jest.fn()
    };
    return { conn, getConnection: jest.fn(async () => conn) };
}

describe('usgPatientId', () => {
    test('finds the patient of a USG create/patch, internal batch and reset', () => {
        expect(usgPatientId({ action: 'create', recordType: 'usg', data: { patient_id: 'P1' } })).toBe('P1');
        expect(usgPatientId({ action: 'patch', recordType: 'usg', data: { patient_id: 'P2' } })).toBe('P2');
        expect(usgPatientId({ action: 'internal_batch', recordType: 'multiple',
            data: [{ record_type: 'anamnesa', patient_id: 'P3' }, { record_type: 'usg', patient_id: 'P3' }] })).toBe('P3');
        expect(usgPatientId({ action: 'reset', recordType: 'usg', patientId: 'P4' })).toBe('P4');
    });
    test('null for any other section', () => {
        expect(usgPatientId({ action: 'create', recordType: 'anamnesa', data: { patient_id: 'P1' } })).toBeNull();
        expect(usgPatientId({ action: 'internal_batch', data: [{ record_type: 'lab', patient_id: 'P1' }] })).toBeNull();
    });
});

describe('MedicalRecordService post-commit USG hook', () => {
    test('runs after commit with the patient and actor', async () => {
        const pool = fakePool();
        const hook = jest.fn(async () => {});
        const svc = new MedicalRecordService(pool, { onUsgCommitted: hook });
        const actor = { id: '12' };
        const out = await svc.transaction(async () => ({ action: 'create', recordType: 'usg', data: { patient_id: 'P1' } }), { actor });
        expect(out.recordType).toBe('usg');
        expect(pool.conn.commit).toHaveBeenCalled();
        expect(hook).toHaveBeenCalledWith('P1', actor);
        expect(pool.conn.commit.mock.invocationCallOrder[0]).toBeLessThan(hook.mock.invocationCallOrder[0]);
    });

    test('a failing hook never fails the committed save', async () => {
        const svc = new MedicalRecordService(fakePool(), { onUsgCommitted: jest.fn(async () => { throw new Error('db down'); }) });
        await expect(svc.transaction(async () => ({ action: 'create', recordType: 'usg', data: { patient_id: 'P1' } })))
            .resolves.toMatchObject({ recordType: 'usg' });
    });

    test('not called for other sections, or when the save rolls back', async () => {
        const hook = jest.fn();
        const svc = new MedicalRecordService(fakePool(), { onUsgCommitted: hook });
        await svc.transaction(async () => ({ action: 'create', recordType: 'anamnesa', data: { patient_id: 'P1' } }));
        await expect(svc.transaction(async () => { throw new Error('conflict'); })).rejects.toThrow('conflict');
        expect(hook).not.toHaveBeenCalled();
    });
});
