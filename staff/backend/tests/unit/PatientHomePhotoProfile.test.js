const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

// The Beranda reads the home photo only from GET /api/patients/profile after a reload
// (localStorage keeps the crop, not the URL), so the profile must return home_photo_url.
describe('patient home photo survives a reload', () => {
    test('GET /profile selects home_photo_url', () => {
        const route = read('staff', 'backend', 'routes', 'patients-auth.js');
        const start = route.indexOf("router.get('/profile'");
        const end = route.indexOf('router.get(', start + 10);
        const handler = route.slice(start, end);
        const select = handler.slice(handler.indexOf('SELECT'), handler.indexOf('FROM patients'));
        expect(select).toMatch(/\bhome_photo_url\b/);
        expect(handler).toContain('...patient');
    });

    test('Beranda takes the home photo URL from the profile', () => {
        const shell = read('public', 'scripts', 'patient-menu-shell.js');
        expect(shell).toContain("_homePhotoServerUrl = currentProfile.home_photo_url || '';");
    });
});
