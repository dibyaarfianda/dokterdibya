const { staffTokenClaims } = require('../../services/StaffTokenClaims');
const { ROLE_IDS, ROLE_NAMES } = require('../../constants/roles');

const row = (overrides = {}) => ({
    new_id: 'STAFF0001',
    name: 'Sari',
    email: 'sari@example.test',
    role: ROLE_NAMES.BIDAN,
    role_id: ROLE_IDS.BIDAN,
    user_type: 'staff',
    is_superadmin: 0,
    resolved_role_name: ROLE_NAMES.BIDAN,
    ...overrides
});

describe('staffTokenClaims', () => {
    test('gives the claims of the login token', () => {
        expect(staffTokenClaims(row())).toEqual({
            id: 'STAFF0001',
            name: 'Sari',
            email: 'sari@example.test',
            role: ROLE_NAMES.BIDAN,
            role_id: ROLE_IDS.BIDAN,
            user_type: 'staff',
            is_superadmin: false
        });
    });

    test('keeps the finance manager role name', () => {
        const claims = staffTokenClaims(row({ role: ROLE_NAMES.DOKTER, role_id: ROLE_IDS.FINANCE_MANAGER, is_superadmin: 1 }));
        expect(claims.role).toBe(ROLE_NAMES.FINANCE_MANAGER);
        expect(claims.is_superadmin).toBe(1);
    });

    test('gives dokter to a superadmin', () => {
        expect(staffTokenClaims(row({ is_superadmin: 1 })).role).toBe(ROLE_NAMES.DOKTER);
    });

    test('uses the resolved role when the role is empty, else viewer', () => {
        expect(staffTokenClaims(row({ role: '' })).role).toBe(ROLE_NAMES.BIDAN);
        expect(staffTokenClaims(row({ role: null, resolved_role_name: null })).role).toBe('viewer');
    });

    test('fills the same defaults as the login did', () => {
        expect(staffTokenClaims(row({ name: '', role_id: 0, user_type: null, is_superadmin: null }))).toMatchObject({
            name: 'Staff',
            role_id: null,
            user_type: 'patient',
            is_superadmin: false
        });
    });
});
