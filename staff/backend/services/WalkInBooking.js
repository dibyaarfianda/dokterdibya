'use strict';

/**
 * Walk-in bookings: created by staff for patients who come without an online
 * booking. They have no session and no slot.
 */

const WALK_IN_SOURCE = 'walk_in';
const PORTAL_SOURCE = 'portal';
const WALK_IN_LABEL = 'Walk-in';
// A walk-in is confirmed on creation; it never waits for patient confirmation.
const WALK_IN_FORBIDDEN_STATUSES = ['pending', 'pending_confirmation'];

function isWalkIn(row) {
    if (!row) return false;
    return row.booking_source === WALK_IN_SOURCE || row.session == null;
}

module.exports = {
    WALK_IN_SOURCE,
    PORTAL_SOURCE,
    WALK_IN_LABEL,
    WALK_IN_FORBIDDEN_STATUSES,
    isWalkIn
};
