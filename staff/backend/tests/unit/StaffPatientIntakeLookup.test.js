const { findIntakeForPatient } = require('../../services/StaffPatientIntakeLookup');

const INTAKE_ROW = {
    submission_id: 'S1',
    quick_id: 'Q1',
    payload: '{"full_name":"X"}',
    status: 'verified',
    high_risk: 0,
    created_at: '2026-12-01',
    updated_at: '2026-12-01'
};

function fakeDb({ linked = [], ownerCount = 1, unlinked = [] } = {}) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            if (/WHERE patient_id = \?/.test(sql)) return [linked];
            if (/FROM patients/.test(sql)) return [[{ n: ownerCount }]];
            if (/patient_id IS NULL/.test(sql)) return [unlinked];
            throw new Error('unexpected query: ' + sql);
        }
    };
}

describe('StaffPatientIntakeLookup.findIntakeForPatient', () => {
    test('returns the intake linked to the patient id first', async () => {
        const db = fakeDb({ linked: [INTAKE_ROW] });
        const intake = await findIntakeForPatient(db, { id: 'P1', phone: '0812-3456-7890' });
        expect(intake).toMatchObject({ submissionId: 'S1', payload: { full_name: 'X' } });
        expect(db.calls).toHaveLength(1);
    });

    test('phone fallback only reads intakes not linked to any patient', async () => {
        const db = fakeDb({ unlinked: [INTAKE_ROW] });
        const intake = await findIntakeForPatient(db, { id: 'P1', phone: '0812-3456-7890' });
        expect(intake.submissionId).toBe('S1');
        const fallback = db.calls[2];
        expect(fallback.sql).toMatch(/patient_id IS NULL/);
        expect(fallback.params).toEqual(['1234567890']);
    });

    test('no phone fallback when another patient shares the phone number', async () => {
        const db = fakeDb({ ownerCount: 2, unlinked: [INTAKE_ROW] });
        const intake = await findIntakeForPatient(db, { id: 'P1', phone: '081234567890' });
        expect(intake).toBeNull();
        expect(db.calls.some(c => /patient_id IS NULL/.test(c.sql))).toBe(false);
    });

    test('no phone fallback for a missing or short phone number', async () => {
        for (const phone of [null, '', '12345']) {
            const db = fakeDb({ unlinked: [INTAKE_ROW] });
            expect(await findIntakeForPatient(db, { id: 'P1', phone })).toBeNull();
            expect(db.calls).toHaveLength(1);
        }
    });

    test('returns null when nothing matches', async () => {
        const db = fakeDb();
        expect(await findIntakeForPatient(db, { id: 'P1', phone: '081234567890' })).toBeNull();
    });
});
