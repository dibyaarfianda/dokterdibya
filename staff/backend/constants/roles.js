/**
 * Role Constants
 * Single source of truth for role identification
 * Use these constants instead of hardcoded role names/IDs for consistency
 */

// Role IDs (from database roles.id)
const ROLE_IDS = {
    DOKTER: 1,
    MANAGERIAL: 7,
    BIDAN: 22,
    ADMIN: 24,
    FRONT_OFFICE: 25,
    FINANCE_MANAGER: 27
};

// Role Names (from database roles.name) - used in JWT tokens
const ROLE_NAMES = {
    DOKTER: 'dokter',
    MANAGERIAL: 'managerial',
    BIDAN: 'bidan',
    ADMIN: 'admin',           // Note: display_name is "Administrasi"
    FRONT_OFFICE: 'front_office',
    FINANCE_MANAGER: 'finance_manager'   // display: "Operational & Finance Manager"
};

// Map role_id to role_name
const ROLE_ID_TO_NAME = {
    [ROLE_IDS.DOKTER]: ROLE_NAMES.DOKTER,
    [ROLE_IDS.MANAGERIAL]: ROLE_NAMES.MANAGERIAL,
    [ROLE_IDS.BIDAN]: ROLE_NAMES.BIDAN,
    [ROLE_IDS.ADMIN]: ROLE_NAMES.ADMIN,
    [ROLE_IDS.FRONT_OFFICE]: ROLE_NAMES.FRONT_OFFICE,
    [ROLE_IDS.FINANCE_MANAGER]: ROLE_NAMES.FINANCE_MANAGER
};

// Map role_name to role_id
const ROLE_NAME_TO_ID = {
    [ROLE_NAMES.DOKTER]: ROLE_IDS.DOKTER,
    [ROLE_NAMES.MANAGERIAL]: ROLE_IDS.MANAGERIAL,
    [ROLE_NAMES.BIDAN]: ROLE_IDS.BIDAN,
    [ROLE_NAMES.ADMIN]: ROLE_IDS.ADMIN,
    [ROLE_NAMES.FRONT_OFFICE]: ROLE_IDS.FRONT_OFFICE,
    [ROLE_NAMES.FINANCE_MANAGER]: ROLE_IDS.FINANCE_MANAGER
};

// Helper to check if role_id is superadmin (dokter)
function isSuperadminRole(roleId) {
    return roleId === ROLE_IDS.DOKTER;
}

// Helper to check if role_id is admin level (dokter or admin)
function isAdminRole(roleId) {
    return [ROLE_IDS.DOKTER, ROLE_IDS.ADMIN].includes(roleId);
}

// Helper to check if role_id is management level
function isManagementRole(roleId) {
    return [ROLE_IDS.DOKTER, ROLE_IDS.ADMIN, ROLE_IDS.MANAGERIAL].includes(roleId);
}

// Operational & Finance Manager: a full-access account that is not a doctor.
// The role alone is not enough; the account must also carry is_superadmin, which
// cannot be set through Kelola Akses.
function isFinanceManager(user) {
    return Boolean(user) && Number(user.role_id) === ROLE_IDS.FINANCE_MANAGER && Boolean(Number(user.is_superadmin) || user.is_superadmin === true);
}

// Accounts allowed on the fixed "doctor only" management actions (drug audit,
// closing, payroll, demo portal): the doctor and the finance manager.
function isProtectedAccount(user) {
    return Boolean(user) && (Number(user.role_id) === ROLE_IDS.DOKTER || isFinanceManager(user));
}

// Clinical acts (start an examination, close a pregnancy, answer as a doctor)
// are for a doctor, never for the finance manager.
function isClinicalDoctor(user) {
    if (!user || Number(user.role_id) === ROLE_IDS.FINANCE_MANAGER) return false;
    return Boolean(user.is_superadmin) || Number(user.role_id) === ROLE_IDS.DOKTER || user.role === ROLE_NAMES.DOKTER;
}

module.exports = {
    isFinanceManager,
    isProtectedAccount,
    isClinicalDoctor,
    ROLE_IDS,
    ROLE_NAMES,
    ROLE_ID_TO_NAME,
    ROLE_NAME_TO_ID,
    isSuperadminRole,
    isAdminRole,
    isManagementRole
};
