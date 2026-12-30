const fs = require('fs');
const path = require('path');

jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn().mockResolvedValue() }));

const roles = require('../../constants/roles');
const { ROLE_IDS, ROLE_NAMES, isFinanceManager, isProtectedAccount, isClinicalDoctor } = roles;
const { requireDoctorRole, requireDoctorRoleOnly, requireSuperadmin } = require('../../middleware/auth');
const { startExamForDoctor } = require('../../services/DoctorExamStart');
const { updateQueueStatus } = require('../../services/sunday-clinic/queue');
const { assertCanClose } = require('../../services/PregnancyEpisodeService');

const doctor = { id: 'D1', role_id: ROLE_IDS.DOKTER, role: ROLE_NAMES.DOKTER, is_superadmin: true };
const finance = { id: 'F1', role_id: ROLE_IDS.FINANCE_MANAGER, role: ROLE_NAMES.FINANCE_MANAGER, is_superadmin: true };
const roleOnly = { id: 'F2', role_id: ROLE_IDS.FINANCE_MANAGER, role: ROLE_NAMES.FINANCE_MANAGER, is_superadmin: false };
const manager = { id: 'M1', role_id: ROLE_IDS.MANAGERIAL, role: ROLE_NAMES.MANAGERIAL, is_superadmin: false };

function runGuard(guard, user) {
    const req = { user, context: {}, path: '/x' };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    let passed = false;
    guard(req, res, () => { passed = true; });
    return { passed, status: res.statusCode };
}

describe('Operational & Finance Manager role', () => {
    test('constants', () => {
        expect(ROLE_IDS.FINANCE_MANAGER).toBe(27);
        expect(ROLE_NAMES.FINANCE_MANAGER).toBe('finance_manager');
        expect(roles.ROLE_ID_TO_NAME[27]).toBe('finance_manager');
        expect(roles.isSuperadminRole(27)).toBe(false);
    });

    test('the role needs the superadmin flag', () => {
        expect(isFinanceManager(finance)).toBe(true);
        expect(isFinanceManager({ ...finance, is_superadmin: 1 })).toBe(true);
        expect(isFinanceManager(roleOnly)).toBe(false);
        expect(isFinanceManager(doctor)).toBe(false);
        expect(isFinanceManager(null)).toBe(false);
    });

    test('protected account = doctor or finance manager', () => {
        expect(isProtectedAccount(doctor)).toBe(true);
        expect(isProtectedAccount(finance)).toBe(true);
        expect(isProtectedAccount(roleOnly)).toBe(false);
        expect(isProtectedAccount(manager)).toBe(false);
        expect(isProtectedAccount({ ...manager, is_superadmin: true })).toBe(false);
    });

    test('clinical doctor never includes the finance manager', () => {
        expect(isClinicalDoctor(doctor)).toBe(true);
        expect(isClinicalDoctor({ role_id: ROLE_IDS.MANAGERIAL, is_superadmin: true })).toBe(true);
        expect(isClinicalDoctor(finance)).toBe(false);
        expect(isClinicalDoctor({ ...finance, role: ROLE_NAMES.DOKTER })).toBe(false);
        expect(isClinicalDoctor(manager)).toBe(false);
    });

    test.each([['requireDoctorRole', requireDoctorRole], ['requireDoctorRoleOnly', requireDoctorRoleOnly], ['requireSuperadmin', requireSuperadmin]])(
        '%s lets the finance manager through', (_name, guard) => {
            expect(runGuard(guard, finance).passed).toBe(true);
            expect(runGuard(guard, doctor).passed).toBe(true);
        });

    test.each([['requireDoctorRole', requireDoctorRole], ['requireDoctorRoleOnly', requireDoctorRoleOnly]])(
        '%s refuses the role without the flag and other staff', (_name, guard) => {
            expect(runGuard(guard, roleOnly)).toEqual({ passed: false, status: 403 });
            expect(runGuard(guard, manager)).toEqual({ passed: false, status: 403 });
            expect(runGuard(guard, { ...manager, is_superadmin: true })).toEqual({ passed: false, status: 403 });
        });

    test('Periksa by the finance manager does not start the examination', async () => {
        const now = new Date('2026-12-17T09:00:00+07:00');
        const args = { appointment: { appointment_date: new Date('2026-12-17T00:00:00+07:00') }, record: { mr_id: 'DRD1', queue_status: 'menunggu' }, now };
        expect(await startExamForDoctor({ user: finance, ...args })).toBe(false);
        expect(updateQueueStatus).not.toHaveBeenCalled();
        expect(await startExamForDoctor({ user: doctor, ...args })).toBe(true);
    });

    test('the finance manager cannot close a pregnancy', () => {
        expect(() => assertCanClose(finance)).toThrow();
        expect(() => assertCanClose({ ...finance, role: ROLE_NAMES.DOKTER })).toThrow();
        expect(() => assertCanClose(doctor)).not.toThrow();
    });

    test('login keeps the finance manager role name in the token', () => {
        const src = fs.readFileSync(path.join(__dirname, '../../services/StaffTokenClaims.js'), 'utf8');
        expect(src).toMatch(/Number\(row\.role_id\) === ROLE_IDS\.FINANCE_MANAGER \? ROLE_NAMES\.FINANCE_MANAGER :\s*row\.is_superadmin \? ROLE_NAMES\.DOKTER/);
    });

    test('migration creates the role with id 27 and can run twice', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261217_finance_manager_role.sql'), 'utf8');
        expect(sql).toMatch(/SELECT 27, 'finance_manager', 'Operational & Finance Manager'/);
        expect(sql).toMatch(/WHERE NOT EXISTS \(SELECT 1 FROM roles WHERE name = 'finance_manager' OR id = 27\)/);
        expect(sql).not.toMatch(/CREATE TABLE|ALTER TABLE|DROP /i);
    });

    test('panel helpers mirror the backend', () => {
        const src = fs.readFileSync(path.join(__dirname, '../../../public/scripts/role-constants.js'), 'utf8');
        expect(src).toMatch(/FINANCE_MANAGER: 27/);
        expect(src).toMatch(/export function isFinanceManagerUser/);
        expect(src).toMatch(/export function isProtectedAccountUser/);
        expect(src).toMatch(/export function isClinicalDoctorUser/);
        const closer = src.slice(src.indexOf('export function isPregnancyCloserUser'));
        expect(closer.indexOf('ROLE_IDS.FINANCE_MANAGER) return false')).toBeGreaterThan(-1);
        expect(closer.indexOf('ROLE_IDS.FINANCE_MANAGER) return false')).toBeLessThan(closer.indexOf('isSuperadminUser(user)) return true'));
        const pages = ['pages/template-resep-page.js', 'patient-demo-manager.js', 'shell/actions.js', 'sunday-clinic/components/shared/closing.js', 'sunday-clinic/utils/planning-helpers.js', 'main.js'];
        for (const file of pages) {
            const page = fs.readFileSync(path.join(__dirname, '../../../public/scripts', file), 'utf8');
            expect(page).toMatch(/isProtectedAccountUser/);
            expect(page).not.toMatch(/role_id\)? *[!=]== *(window\.staffRoleConstants\?\.)?ROLE_IDS\.DOKTER/);
        }
        const sidebar = fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic/components/patient-history-sidebar.js'), 'utf8');
        expect(sidebar).toMatch(/const isDoctor = isClinicalDoctorUser\(window\.currentStaffIdentity\)/);
    });
});
