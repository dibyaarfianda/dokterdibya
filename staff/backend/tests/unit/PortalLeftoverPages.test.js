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

    test('the Gallery Kenangan gate asks to log in, not to subscribe (the gallery is free for patients)', () => {
        const gallery = page('gallery-kenangan.html');
        expect(gallery).not.toMatch(/href="\/subscription\.html"/);
        expect(gallery).not.toMatch(/Berlangganan Sekarang/);
        expect(gallery).toMatch(/class="gate-cta"[^>]*href="\/index\.html#masuk"|href="\/index\.html#masuk"[^>]*class="gate-cta"/);
    });

    test.each([
        ['subscription.html', '/gallery-kenangan.html'],
        ['subscription-success.html', '/gallery-kenangan.html'],
        ['identitas-awal.html', '/complete-profile.html']
    ])('%s only forwards to %s', (name, target) => {
        const html = page(name);
        expect(html).toContain(`location.replace('${target}')`);
        expect(html).toContain(`href="${target}"`);
        expect(html).not.toMatch(/\/api\//);
        expect(html).toMatch(/maximum-scale=1\.0, user-scalable=no/);
    });
});
