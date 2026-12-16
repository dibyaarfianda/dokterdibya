export const ROLE_IDS = Object.freeze({
    DOKTER: 1,
    MANAGERIAL: 7,
    BIDAN: 22,
    ADMIN: 24,
    FRONT_OFFICE: 25,
    FINANCE_MANAGER: 27
});

export const ROLE_NAMES = Object.freeze({
    DOKTER: 'dokter',
    MANAGERIAL: 'managerial',
    BIDAN: 'bidan',
    ADMIN: 'admin',
    FRONT_OFFICE: 'front_office',
    FINANCE_MANAGER: 'finance_manager'
});

export function isSuperadminRoleId(roleId) {
    return Number(roleId) === ROLE_IDS.DOKTER;
}

export function isSuperadminUser(user) {
    return Boolean(user?.is_superadmin)
        || isSuperadminRoleId(user?.role_id)
        || user?.role === ROLE_NAMES.DOKTER;
}

// Operational & Finance Manager: full access, not a doctor. Mirrors
// isFinanceManager / isProtectedAccount / isClinicalDoctor in staff/backend/constants/roles.js.
export function isFinanceManagerUser(user) {
    return Number(user?.role_id) === ROLE_IDS.FINANCE_MANAGER && Boolean(user?.is_superadmin);
}

// Fixed management actions shared by the doctor and the finance manager
// (drug audit, closing, payroll, demo portal, prescription templates).
export function isProtectedAccountUser(user) {
    return Number(user?.role_id) === ROLE_IDS.DOKTER || isFinanceManagerUser(user);
}

// Clinical acts (start an examination, close a pregnancy) are never for the finance manager.
export function isClinicalDoctorUser(user) {
    if (!user || Number(user.role_id) === ROLE_IDS.FINANCE_MANAGER) return false;
    return isSuperadminUser(user);
}

// Closing a pregnancy (Sudah Lahir, Kehamilan Berakhir, completing history) is dokter/bidan only.
// Mirrors isCloser() in staff/backend/services/PregnancyEpisodeService.js, which enforces it.
export function isPregnancyCloserUser(user) {
    if (!user) return false;
    if (Number(user.role_id) === ROLE_IDS.FINANCE_MANAGER) return false;
    if (isSuperadminUser(user)) return true;
    return Number(user.role_id) === ROLE_IDS.BIDAN || user.role === ROLE_NAMES.BIDAN;
}

// Classic scripts (legacy/patient-tools.js) cannot import this module.
if (typeof window !== 'undefined') {
    window.isPregnancyCloserUser = isPregnancyCloserUser;
}
