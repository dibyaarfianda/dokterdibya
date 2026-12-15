const fs = require('fs');
const path = require('path');
const { resolveBookingConfirmation } = require('../../services/ClinicStartBookingRules');
const policy = require('../../../../public/scripts/clinic-booking-policy');

const at = (iso) => new Date(iso);

test('same day before start needs confirmation, popup on', () => {
    expect(resolveBookingConfirmation({ requiresConfirmation: true, appointmentDate: '2026-12-20',
        clinicStart: '09:00', now: at('2026-12-20T01:00:00Z') }))
        .toEqual({ status: 'pending_confirmation', enablePopupNow: true });
});

test('same day at or after start is confirmed directly', () => {
    expect(resolveBookingConfirmation({ requiresConfirmation: true, appointmentDate: '2026-12-20',
        clinicStart: '09:00', now: at('2026-12-20T02:00:00Z') }))
        .toEqual({ status: 'confirmed', enablePopupNow: false });
});

test('next day after 18:00 enables the popup, before 18:00 does not', () => {
    const base = { requiresConfirmation: true, appointmentDate: '2026-12-20', clinicStart: '09:00' };
    expect(resolveBookingConfirmation({ ...base, now: at('2026-12-19T11:00:00Z') }).enablePopupNow).toBe(true);
    expect(resolveBookingConfirmation({ ...base, now: at('2026-12-19T10:59:00Z') }).enablePopupNow).toBe(false);
});

test('a session that needs no confirmation is confirmed with no popup', () => {
    expect(resolveBookingConfirmation({ requiresConfirmation: false, appointmentDate: '2026-12-20',
        clinicStart: '09:00', now: at('2026-12-20T01:00:00Z') }))
        .toEqual({ status: 'confirmed', enablePopupNow: false });
});

test('a later date stays pending without a popup', () => {
    expect(resolveBookingConfirmation({ requiresConfirmation: true, appointmentDate: '2026-12-27',
        clinicStart: '09:00', now: at('2026-12-20T01:00:00Z') }))
        .toEqual({ status: 'pending_confirmation', enablePopupNow: false });
});

test('booking route has no fixed 14:00 rule', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../routes/sunday-appointments.js'), 'utf8');
    expect(src).not.toContain("'14:00:00'");
    expect(src).not.toContain('14 * 60');
});

test('policy module follows the clinic start and has a new version', () => {
    expect(policy.deadline).not.toContain('14');
    expect(policy.deadline).toContain('sebelum klinik mulai');
    expect(policy.version).toBe('20261215-confirmation-v2');
});
