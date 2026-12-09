'use strict';

/**
 * Klinik Privat bills reach the patient portal only after the first invoice print (portal_shown_at).
 * Paid bills are always shown (history); confirmed/cancelled bills need the marker.
 */

const TITLE_MAIN = 'Tagihan Klinik Privat dr. Dibya';
const TITLE_ADDITIONAL = 'Tagihan Tambahan Klinik Privat dr. Dibya';

/** SQL predicate for "this bill row may be shown to the patient". `alias` prefixes the columns ('ab' -> 'ab.status'). */
function portalVisibleSql(alias) {
    const prefix = alias ? `${alias}.` : '';
    return `(${prefix}status = 'paid' OR (${prefix}status IN ('confirmed','cancelled') AND ${prefix}portal_shown_at IS NOT NULL))`;
}

const PORTAL_VISIBLE_SQL = portalVisibleSql();

/** The same rule in JS, for a bill row already read (needs status and portal_shown_at). */
function isPortalShown(row) {
    if (!row) return false;
    if (row.status === 'paid') return true;
    return (row.status === 'confirmed' || row.status === 'cancelled') && Boolean(row.portal_shown_at);
}

module.exports = { PORTAL_VISIBLE_SQL, portalVisibleSql, isPortalShown, TITLE_MAIN, TITLE_ADDITIONAL };
