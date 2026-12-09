'use strict';

const fs = require('fs');
const path = require('path');
const { PORTAL_VISIBLE_SQL, portalVisibleSql, isPortalShown, TITLE_MAIN, TITLE_ADDITIONAL } = require('../../constants/clinicBillPortal');

const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261210_clinic_bill_portal_shown.sql'), 'utf8');

describe('clinic bill portal migration', () => {
    test.each([
        "('sunday_clinic_billings', 'portal_shown_at'",
        "('sunday_clinic_billings', 'patient_cash_chosen_at'",
        "('sunday_clinic_billings', 'payment_method'",
        "('sunday_clinic_additional_billings', 'portal_shown_at'",
        "('sunday_clinic_additional_billings', 'patient_cash_chosen_at'"
    ])('adds the column %s idempotently', fragment => {
        expect(sql).toContain(fragment);
        expect(sql).toMatch(/INFORMATION_SCHEMA\.COLUMNS/);
    });

    test('backfills both tables for confirmed, paid and cancelled rows', () => {
        for (const table of ['sunday_clinic_billings', 'sunday_clinic_additional_billings']) {
            const pattern = new RegExp(String.raw`UPDATE ${table}\s+SET portal_shown_at = COALESCE\(confirmed_at, NOW\(\)\)\s+WHERE portal_shown_at IS NULL AND status IN \('confirmed','paid','cancelled'\)`);
            expect(sql).toMatch(pattern);
        }
    });

    test('header says the backfill runs once before the code and is never re-run after deploy', () => {
        expect(sql).toMatch(/run once, never re-run after deploy/i);
        expect(sql).not.toMatch(/Additive and re-runnable/);
    });

    test('never drops anything', () => {
        expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|DATABASE)\b/i);
        expect(sql.replace(/DROP PROCEDURE IF EXISTS \w+\$\$/g, '')).not.toMatch(/\bDROP\b/i);
    });
});

describe('clinicBillPortal constants', () => {
    test('visibility predicate', () => {
        expect(PORTAL_VISIBLE_SQL).toBe("(status = 'paid' OR (status IN ('confirmed','cancelled') AND portal_shown_at IS NOT NULL))");
        expect(portalVisibleSql('ab')).toBe("(ab.status = 'paid' OR (ab.status IN ('confirmed','cancelled') AND ab.portal_shown_at IS NOT NULL))");
    });

    test('isPortalShown matches the SQL rule', () => {
        expect(isPortalShown({ status: 'paid', portal_shown_at: null })).toBe(true);
        expect(isPortalShown({ status: 'confirmed', portal_shown_at: null })).toBe(false);
        expect(isPortalShown({ status: 'confirmed', portal_shown_at: new Date() })).toBe(true);
        expect(isPortalShown({ status: 'cancelled', portal_shown_at: '2026-12-10 10:00:00' })).toBe(true);
        expect(isPortalShown({ status: 'draft', portal_shown_at: new Date() })).toBe(false);
        expect(isPortalShown(null)).toBe(false);
    });

    test('titles', () => {
        expect(TITLE_MAIN).toBe('Tagihan Klinik Privat dr. Dibya');
        expect(TITLE_ADDITIONAL).toBe('Tagihan Tambahan Klinik Privat dr. Dibya');
    });
});
