const fs = require('fs');
const path = require('path');

const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');

test('booking: refused with 400 NIK_REQUIRED (409 means "slot taken" on the page) before any slot work; a failed check lets it through', () => {
    const source = read('routes/sunday-appointments.js');
    const book = source.slice(source.indexOf("router.post('/book'"));
    const at = book.indexOf('await nikMissing(req.user.id)');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(book.indexOf('getSessionSettings()'));
    expect(book.slice(at, at + 200)).toContain('res.status(400).json({ code: NIK_REQUIRED');
    const helper = source.slice(source.indexOf('async function nikMissing'), source.indexOf('// Another live booking'));
    expect(helper).toMatch(/catch \(error\)[\s\S]*return false/);
});

test('registration: the NIK is checked before the registration code and saved before the profile is completed', () => {
    const source = read('routes/patients-auth.js');
    const route = source.slice(source.indexOf("router.post('/complete-profile',"), source.indexOf("router.post('/complete-profile-full'"));
    const order = ['checkRegistration(', 'FROM registration_codes', 'saveAtRegistration(', 'profile_completed = 1'].map(text => route.indexOf(text));
    expect(order.every(index => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test('registration: a database failure of the NIK is logged by code only and does not stop the registration', () => {
    const source = read('routes/patients-auth.js');
    const route = source.slice(source.indexOf("router.post('/complete-profile',"), source.indexOf("router.post('/complete-profile-full'"));
    for (const text of ['NIK check skipped', 'NIK not saved']) {
        expect(route).toContain(`console.error('Complete profile: ${text}', error.code || error.name);`);
    }
});

test('the old Android registration no longer stores a NIK in the intake form', () => {
    const source = read('routes/patients-auth.js');
    const start = source.indexOf("router.post('/complete-profile-full'");
    expect(source.slice(start, source.indexOf('\nrouter.', start + 10))).not.toMatch(/\bnik\b/i);
});

test('deleting, merging and the AI scrub know the new table', () => {
    expect(read('services/patientDeletion.js')).toContain('DELETE FROM patient_identities WHERE patient_id = ?');
    expect(read('services/PatientMergeService.js')).toContain('await this.preferIdentityWithNik(');
    expect(read('services/EmergencyCard.js')).toContain('SELECT nik FROM patient_identities WHERE patient_id = ?');
});
