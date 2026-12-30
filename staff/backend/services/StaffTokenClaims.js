// The claims of a staff login token: one definition, so every login path issues the same token.
const { ROLE_IDS, ROLE_NAMES } = require('../constants/roles');

// `row` holds the columns of the login query (users joined with roles).
function staffTokenClaims(row) {
    // Preserve the actual job label for identity and chat badges.
    const role = Number(row.role_id) === ROLE_IDS.FINANCE_MANAGER ? ROLE_NAMES.FINANCE_MANAGER :
                 row.is_superadmin ? ROLE_NAMES.DOKTER :
                 row.role || row.resolved_role_name || 'viewer';

    return {
        id: row.new_id,
        name: row.name || 'Staff',
        email: row.email,
        role,
        role_id: row.role_id || null,
        user_type: row.user_type || 'patient',
        is_superadmin: row.is_superadmin || false
    };
}

module.exports = { staffTokenClaims };
