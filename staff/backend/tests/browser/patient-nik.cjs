// Isolated browser check of the NIK form: registration, Profil, before a booking, and the staff row.
// The pages and the NIK service and routes are the real ones; the database is the in-memory store of the
// unit tests and every other API answer is made here.
//   CHROME_PATH=<chrome binary> node tests/browser/patient-nik.cjs [output dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
// The routes pull in the auth middleware, which opens the database: an empty one stands in for it.
const dbPath = require.resolve('../../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => [[]] } };
const { createPatientIdentity, PatientIdentityError } = require('../../services/PatientIdentity');
const { createPatientIdentityRouter } = require('../../routes/patient-identity');
const { createPatientIdentitiesRouter } = require('../../routes/patient-identities');
const { fakeDb } = require('../fixtures/patient-identity-store');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'patient-nik-'));
fs.mkdirSync(output, { recursive: true });

const NIK = '3506014507900001'; // invented: woman born 5 July 1990
const store = fakeDb();
const env = { PATIENT_NIK_LIVE: 'true', PATIENT_NIK_BOOKING_LIVE: 'true', PATIENT_NIK_BPJS_LIVE: 'true', PATIENT_NIK_BPJS_SECRET: 's'.repeat(40) };
const service = createPatientIdentity({ db: store, env, reviewAccounts: { findReviewRow: async () => null } });
const bookings = [];
const registrations = [];
const viewed = [];

const app = express();
app.use(express.json());
const asPatient = (req, _res, next) => { req.patient = { id: 'P1' }; next(); };
const asStaff = (req, _res, next) => { req.user = { id: 'S1', name: 'Bidan Contoh' }; next(); };
app.use('/api/patient/identity', createPatientIdentityRouter({ service, verifyPatientToken: asPatient }));
app.use('/api/patient-identities', createPatientIdentitiesRouter({
    service, verifyStaffToken: asStaff, activityLogger: { log: async (...args) => { viewed.push(args); return { id: 1 }; } }
}));
app.post('/api/patients/complete-profile', async (req, res) => {
    try {
        const value = await service.checkRegistration('P1', { nik: req.body.nik, owner: req.body.nik_owner, no_nik_reason: req.body.no_nik_reason, bpjs_consent: req.body.nik_bpjs_consent }, req.body.birth_date);
        await service.saveAtRegistration('P1', value);
        registrations.push(req.body);
        res.json({ success: true });
    } catch (error) {
        if (!(error instanceof PatientIdentityError)) throw error;
        res.status(error.status).json({ message: error.message, code: error.code, field: error.field });
    }
});
app.get('/api/patients/profile', (_req, res) => res.json({ user: { id: 'P1', fullname: 'Ny. Contoh', email: 'contoh@example.test', phone: '6281200000000', birth_date: store.patients.P1.birth_date, intake_completed: true } }));
app.get('/api/sunday-appointments/sundays', (_req, res) => res.json({ sundays: [{ date: '2027-01-03', formatted: 'Minggu, 3 Januari 2027', dayName: 'Minggu' }] }));
app.get('/api/sunday-appointments/available', (_req, res) => res.json({ sessions: [{ session: 1, label: 'Pagi', slots: [{ number: 1, time: '09:00', available: true }, { number: 2, time: '09:15', available: true }] }] }));
app.post('/api/sunday-appointments/book', async (req, res) => {
    if (await service.bookingBlocked('P1')) return res.status(400).json({ code: 'NIK_REQUIRED', message: 'Lengkapi NIK di sisiwanita.id sebelum booking.' });
    bookings.push(req.body);
    return res.status(201).json({ message: 'ok', appointmentId: 1, status: 'confirmed', details: { date: 'Minggu, 3 Januari 2027', time: '09:00' } });
});
app.use('/api', (_req, res) => res.json({ success: true, data: null, enabled: false, items: [] }));
app.get('/staff-fixture', (_req, res) => res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/admin-lte@3.2/dist/css/adminlte.min.css"></head><body class="p-3">
    <table class="table table-bordered"><tr><th width="40%">Usia</th><td>36 tahun</td></tr>
    <tr data-identity-row hidden><th>NIK</th><td id="patient-identity-host"></td></tr></table>
    <table class="table table-sm"><tbody id="manage-patients-tbody"></tbody></table>
    <script>window.getAuthToken = () => 'test-only';</script>
    <script>window.DibyaDateTime = { date: () => '30-12-2026' }; window.hasAccountPermission = () => true;</script>
    <script src="/staff/public/scripts/legacy/patient-tools.js"></script>
    <script>document.getElementById('manage-patients-tbody').innerHTML = [['P1', 'Ny. Contoh', 'kosong'], ['P2', 'Ny. Kedua', 'kosong'], ['P3', 'Ny. Ketiga', 'dicek']]
        .map(([id, full_name, nik_status]) => renderManagePatientRow({ id, full_name, status: 'active', nik_status })).join('');</script>
    <script src="/staff/public/scripts/shared/patient-identity-panel.js"></script>
    <script>window.PatientIdentityPanel.mount(document.getElementById('patient-identity-host'), 'P1');</script></body></html>`));
app.use('/staff/public', express.static(path.join(root, 'staff/public')));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    const errors = [];
    const dialogs = [];
    let acceptDialogs = true;
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
        await context.addInitScript(() => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('auth_provider', 'google');
            localStorage.setItem('patient_user', JSON.stringify({ id: 'P1', full_name: 'Ny. Contoh', intake_completed: true }));
        });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(`${page.url()} ${error.message}`));
        page.on('dialog', dialog => { dialogs.push(dialog.message()); return acceptDialogs ? dialog.accept() : dialog.dismiss(); });
        const shot = name => page.screenshot({ path: path.join(output, `${name}.png`) });
        const tap = selector => page.evaluate(s => document.querySelector(s).click(), selector);
        const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

        // 1. Registration: missing, mismatching, then right.
        store.patients.P1 = { full_name: 'Ny. Contoh', birth_date: null };
        await page.goto(`${base}/complete-profile.html`);
        await page.waitForSelector('#nik-group #nik-input');
        await page.fill('#fullname', 'Sari Contoh Dewi');
        await page.fill('#phone', '081234567890');
        await page.evaluate(() => { const i = document.getElementById('birthdate'); i.value = '1990-07-06'; i.dispatchEvent(new Event('change', { bubbles: true })); });
        await page.evaluate(() => { document.getElementById('data_consent').checked = true; });
        await page.waitForSelector('#nik-bpjs-consent');
        assert.equal(await page.isChecked('#nik-bpjs-consent'), false);
        await tap('#submit-btn');
        assert.match(dialogs.pop(), /NIK wajib diisi/);
        await page.fill('#nik-input', '3506 0145 0790 0001');
        assert.match(await page.textContent('#nik-group .nik-warning'), /Tanggal lahir di NIK berbeda/);
        await page.locator('#nik-group').scrollIntoViewIfNeeded();
        await shot('1-pendaftaran');
        await fits();
        acceptDialogs = false;
        await tap('#submit-btn');
        assert.match(dialogs.pop(), /Tetap simpan NIK ini/);
        assert.equal(registrations.length, 0);
        await page.evaluate(() => { const i = document.getElementById('birthdate'); i.value = '1990-07-05'; i.dispatchEvent(new Event('change', { bubbles: true })); });
        assert.equal(await page.textContent('#nik-group .nik-warning'), '');
        await page.check('#nik-bpjs-consent');
        await page.locator('#nik-bpjs-consent').scrollIntoViewIfNeeded();
        await shot('1b-persetujuan');
        await tap('#submit-btn');
        await page.waitForURL('**/patient-intake.html');
        assert.equal(registrations[0].nik, NIK);
        assert.equal(store.identities.P1.nik, NIK);
        assert.ok(store.identities.P1.bpjs_consent_at);

        // 2. Profil: masked, survives a new visit, and can be changed.
        store.patients.P1.birth_date = '1990-07-05';
        await page.goto(`${base}/profil.html`);
        await page.waitForSelector('#nik-row:not([hidden])');
        assert.equal(await page.textContent('#info-nik'), '3506********0001');
        assert.ok(!(await page.content()).includes(NIK));
        await page.locator('#nik-row').scrollIntoViewIfNeeded();
        assert.equal(await page.isChecked('#nik-consent input'), true);
        await fits();
        await shot('2-profil');
        await page.click('#nik-consent input');
        await page.waitForFunction(() => document.querySelector('#nik-consent input:not(:checked):not(:disabled)'));
        assert.equal(store.identities.P1.bpjs_consent_at, null);
        await page.reload();
        await page.waitForSelector('#nik-consent input');
        assert.equal(await page.isChecked('#nik-consent input'), false);
        await page.click('#nik-consent input');
        await page.waitForFunction(() => document.querySelector('#nik-consent input:checked:not(:disabled)'));
        assert.ok(store.identities.P1.bpjs_consent_at);

        // 2b. The Profil window of Beranda and of the other pages: the same NIK, change and consent.
        for (const [name, address] of [['beranda', '/patient-menu.html'], ['halaman-lain', '/contraction-timer.html']]) {
            const open = async () => {
                await page.goto(base + address);
                await page.waitForSelector('#user-avatar', { state: 'attached', timeout: 8000 });
                await page.waitForTimeout(800);
                await page.evaluate(() => document.querySelector('#user-avatar').click());
                await page.waitForSelector('[data-profile-nik="consent"] input');
                await page.waitForTimeout(400);
            };
            const agreed = () => page.isChecked('[data-profile-nik="consent"] input');
            await open();
            assert.match(await page.textContent('[data-profile-nik="number"]'), /3506\*{8}0001/);
            assert.equal(await page.locator('[data-profile-nik]').count(), 2);
            assert.equal(await agreed(), true);
            await page.locator('[data-profile-nik="consent"] input').scrollIntoViewIfNeeded();
            await shot(`2b-${name}`);
            await page.locator('[data-profile-nik="consent"] input').click();
            await page.waitForFunction(() => document.querySelector('[data-profile-nik="consent"] input:not(:checked):not(:disabled)'));
            assert.equal(store.identities.P1.bpjs_consent_at, null);
            await open();
            assert.equal(await agreed(), false);
            await page.locator('[data-profile-nik="consent"] input').click();
            await page.waitForFunction(() => document.querySelector('[data-profile-nik="consent"] input:checked:not(:disabled)'));
            assert.ok(store.identities.P1.bpjs_consent_at);
            await page.locator('[data-profile-nik="number"] button').click();
            await page.waitForSelector('#nik-overlay');
            await page.waitForTimeout(300);
            await page.locator('#nik-input').click(); // fails when the window behind covers the form
            await shot(`2b-${name}-ubah`);
            await page.locator('.nik-close').click();
            await page.waitForSelector('#nik-overlay', { state: 'detached' });
        }
        await page.goto(`${base}/profil.html`);
        await page.waitForSelector('#nik-row:not([hidden])');
        await tap('#nik-edit-btn');
        await page.waitForSelector('#nik-overlay');
        assert.equal(await page.inputValue('#nik-input'), '');
        await page.click('#nik-overlay label.nik-choice:has-text("tidak punya NIK")');
        await page.selectOption('#nik-reason', 'wna');
        await shot('3-tidak-punya-nik');
        await page.click('.nik-save');
        await page.waitForSelector('#nik-overlay', { state: 'detached' });
        assert.equal(await page.textContent('#info-nik'), 'Tidak punya NIK');
        assert.equal(await page.$('#nik-consent input'), null);

        // 3. Booking of a patient without NIK and birth date: asked first, closed, refused, asked again, booked.
        delete store.identities.P1;
        store.patients.P1.birth_date = null;
        await page.goto(`${base}/booking-klinik.html`);
        await page.waitForSelector('#nik-overlay #nik-birth-date');
        await shot('4-sebelum-booking');
        await fits();
        await page.click('.nik-close');
        await tap('.date-card');
        await tap('#btn-next');
        await page.waitForSelector('.slot-btn');
        await tap('.slot-btn');
        await tap('#btn-next');
        await tap('.category-card');
        await tap('#btn-next');
        await tap('#booking-policy-acknowledgement');
        await page.waitForSelector('#btn-submit:not([disabled])');
        await tap('#btn-submit');
        await page.waitForSelector('#nik-overlay');
        assert.equal(bookings.length, 0);
        assert.ok(!(await page.textContent('#alert-container')).includes('Slot'));
        await page.click('.nik-save');
        assert.match(await page.textContent('.nik-error'), /tanggal lahir/i);
        await page.evaluate(() => { const i = document.getElementById('nik-birth-date'); i.value = '1990-07-05'; i.dispatchEvent(new Event('change', { bubbles: true })); });
        await page.fill('#nik-input', '123');
        await page.click('.nik-save');
        assert.match(await page.textContent('.nik-error'), /16 angka/);
        await shot('5-nik-salah');
        await page.fill('#nik-input', NIK);
        await page.click('.nik-save');
        await page.waitForFunction(() => /Booking Berhasil/.test(document.getElementById('alert-container').textContent));
        assert.equal(bookings.length, 1);
        assert.equal(store.patients.P1.birth_date, '1990-07-05');

        // 4. Staff row: masked, shown on request, checked with the KTP, cancelled, changed.
        await page.setViewportSize({ width: 1000, height: 620 });
        await page.goto(`${base}/staff-fixture`);
        await page.waitForSelector('[data-identity-row]:not([hidden])');
        const cell = () => page.textContent('#patient-identity-host');
        assert.match(await cell(), /3506\*{8}0001.*Belum dicek/);
        const waiting = await cell();
        assert.ok(!waiting.includes('BPJS'));
        const mark = id => page.textContent(`[data-nik-status="${id}"]`);
        assert.equal(await mark('P1'), 'NIK belum dicek');
        await page.click('text=Lihat NIK');
        await page.waitForFunction(nik => document.getElementById('patient-identity-host').textContent.includes(nik), NIK);
        assert.equal(viewed[0][2], 'Lihat NIK Pasien');
        assert.ok(!JSON.stringify(viewed).includes(NIK));
        await page.click('text=Sudah dicek: KTP');
        await page.waitForSelector('text=Batalkan cek');
        assert.match(await cell(), /Sudah dicek staf.*KTP oleh Bidan Contoh/);
        assert.ok(!(await cell()).includes(NIK));
        assert.deepEqual([await mark('P1'), await mark('P2'), await mark('P3')], ['NIK ✓', 'NIK kosong', 'NIK ✓']);
        await shot('6-staf');
        await page.click('text=Batalkan cek');
        await page.waitForSelector('text=Sudah dicek: KTP');
        assert.equal(await mark('P1'), 'NIK belum dicek');
        await page.click('#patient-identity-host >> text=/^Ubah$/');
        await page.fill('#patient-identity-host input', '35');
        await page.click('text=Simpan');
        await page.waitForFunction(() => /16 angka/.test(document.getElementById('patient-identity-host').textContent));
        await shot('7-staf-ubah');

        // 4b. Results of the BPJS check.
        await service.saveByStaff('P1', { nik: NIK }, 'Admin');
        for (const [outcome, label, text] of [['match', 'NIK cocok BPJS', /cocok dengan BPJS/], ['mismatch', 'Data berbeda, cek KTP', /berbeda dengan data BPJS/], ['not_found', 'NIK belum dicek', /Tidak ditemukan di BPJS/]]) {
            await service.saveBpjsConsent('P1', false);
            await service.saveBpjsConsent('P1', true);
            store.identities.P1.bpjs_next_at = new Date(0);
            const [item] = await service.claimBpjs();
            await service.saveBpjsResult(item.ref, outcome);
            await page.goto(`${base}/staff-fixture`);
            await page.waitForSelector('[data-identity-row]:not([hidden])');
            assert.equal(await mark('P1'), label);
            assert.match(await cell(), text);
            await shot(`8-bpjs-${outcome}`);
        }

        // 5. Closed: no trace on any page.
        env.PATIENT_NIK_LIVE = 'false';
        delete store.identities.P1;
        for (const [url, selector] of [['/complete-profile.html', '#nik-group'], ['/profil.html', '#nik-row'], ['/staff-fixture', '[data-identity-row]']]) {
            await page.goto(base + url);
            await page.waitForTimeout(500);
            assert.equal(await page.$eval(selector, el => el.getClientRects().length), 0, url);
        }
        await page.goto(`${base}/booking-klinik.html`);
        await page.waitForTimeout(500);
        assert.equal(await page.$('#nik-overlay'), null);

        assert.deepEqual(errors, []);
        console.log('OK', output);
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
