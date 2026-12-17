'use strict';

const fs = require('fs');
const path = require('path');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');

const publicRoot = path.resolve(__dirname, '../../../../public');
const page = name => fs.readFileSync(path.join(publicRoot, name), 'utf8');

describe('portal pages that called addresses a patient may not use', () => {
    test('complete-birthdate can save the birth date with the patient login', () => {
        expect(isPatientAllowedRoute('POST', '/api/patients/update-birthdate')).toBe(true);
        expect(isPatientAllowedRoute('GET', '/api/patients/update-birthdate')).toBe(false);
    });

    test('feedback does not load the staff login module', () => {
        expect(page('feedback.html')).not.toMatch(/vps-auth-v2\.js/);
    });

    test.each(['gallery-kenangan.html', 'subscription.html', 'subscription-success.html', 'identitas-awal.html'])(
        'removed page %s is gone and nothing links to it', name => {
            expect(fs.existsSync(path.join(publicRoot, name))).toBe(false);
            expect(fs.readFileSync(path.join(publicRoot, 'js/patient-tracker.js'), 'utf8')).not.toContain('/' + name);
        });
});
