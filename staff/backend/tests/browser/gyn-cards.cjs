// Isolated browser check of "Kesehatan saya" (gyn cards): local static server for public/, every API
// answer is made here, nothing reaches a real server.
//   CHROME_PATH=<chrome binary> node tests/browser/gyn-cards.cjs [output dir]
// NOT RUN at build time (no Chrome on the build machine). The Beranda part boots the whole
// patient-menu.html with mocked answers; if that page asks for something this script does not mock,
// adjust the fixtures here, not the page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'gyn-cards-'));
fs.mkdirSync(output, { recursive: true });

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();

const PROFILE = { id: 'P2026000', full_name: 'Ny. Contoh Pasien', intake_completed: true };

// A patient aged 20 or more: three cards, the cycle card links to Kalender Kesuburan.
const FULL = {
    success: true,
    available: true,
    age_group: '20_39',
    kontrol: { date: '2027-01-09', state: 'upcoming', days: 5, booking_date: null },
    cycle: {
        source: 'patient', source_date: '2026-12-07', last_period: '2026-12-07', cycle_day: 13,
        next_period: '2027-01-04', average_days: 28, predict: true, can_log: 'page'
    },
    usg: {
        latest: {
            mr_id: 'DRD1700', date: '2026-12-01', location_label: 'Klinik Privat', kesan: 'Mioma uteri',
            lines: [
                { key: 'mioma', label: 'Mioma', value: 'Ada (Intramural), ukuran 4 x 3 cm', previous: { value: 'Ada (Intramural), ukuran 3 x 2 cm', date: '2026-03-01', mr_id: 'DRD1500' } },
                { key: 'massa', label: 'Massa', value: 'Ada, ukuran 3 x 2 cm, Kista sederhana', previous: null }
            ]
        },
        history: [
            {
                mr_id: 'DRD1500', date: '2026-03-01', location_label: 'RSIA Melinda', kesan: null,
                lines: [{ key: 'mioma', label: 'Mioma', value: 'Ada (Intramural), ukuran 3 x 2 cm', previous: null }]
            }
        ]
    }
};
// A patient under 20 with no period recorded yet: she logs it on the page itself.
const UNDER_20 = {
    success: true,
    available: true,
    age_group: '10_19',
    kontrol: null,
    cycle: { source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: 'inline' },
    usg: { latest: null, history: [] }
};
const UNDER_20_LOGGED = {
    ...UNDER_20,
    cycle: { source: 'patient', source_date: yesterday, last_period: yesterday, cycle_day: 2, next_period: null, average_days: null, predict: false, can_log: 'inline' }
};

// After an operation, on the pill (20 Dec 2026): the kontrol card names the reason, the KB card offers the alarm.
const AFTER_OPERATION = {
    success: true, available: true, age_group: '20_39',
    kontrol: { date: '2027-01-12', state: 'upcoming', days: 6, booking_date: null, reason: 'pasca_operasi' },
    cycle: null, usg: { latest: null, history: [] }, screening: null, hpv: null,
    kb: { device: null, removed: null, family: 'pil', check: null, life: null, missing_date: false, pill_alarm: true }
};

const app = express();
app.use(express.json());
let mode = 'full'; // full | under20 | under20_logged | unavailable | fail_once | error
let failures = 0;
const calls = [];
const saved = [];
app.use('/api', (req, res, next) => { calls.push(`${req.method} ${req.path}`); next(); });
app.get('/api/patient/gyn-cards', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (mode === 'error') return res.status(500).json({ success: false, message: 'Gagal memuat kartu kesehatan' });
    if (mode === 'fail_once') {
        if (failures === 0) { failures += 1; return res.status(500).json({ success: false, message: 'Gagal memuat kartu kesehatan' }); }
        return res.json(FULL);
    }
    if (mode === 'unavailable') return res.json({ success: true, available: false });
    if (mode === 'after_operation') return res.json(AFTER_OPERATION);
    if (mode === 'under20') return res.json(UNDER_20);
    if (mode === 'under20_logged') return res.json(UNDER_20_LOGGED);
    return res.json(FULL);
});
app.post('/api/fertility-calendar', (req, res) => {
    saved.push({ body: req.body, authorization: req.get('authorization') });
    mode = 'under20_logged'; // the next read returns what was saved
    res.json({ success: true });
});
// The Beranda shell asks for a nickname with window.prompt when none is stored, which would stop the boot.
app.get('/api/patients/portal-settings', (req, res) => res.json({
    success: true,
    settings: { nickname: 'Contoh', notification_sound: 'default' },
    data: { nickname: 'Contoh', notification_sound: 'default' }
}));
app.get('/api/patients/profile', (req, res) => res.json({ success: true, user: PROFILE }));
app.get('/api/patient/visits', (req, res) => res.json({
    success: true,
    data: [{ mr_id: 'DRD1700', visit_date: '2026-12-01', location_short: 'Klinik Privat', unpaid_bill: null }]
}));
app.use('/api', (req, res) => res.json({ success: false, data: [], notifications: [], announcements: [], sessions: [], bookings: [], counts: {}, count: 0 }));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    // CHROME_PATH: a Chrome/Chromium binary, for machines without the browser Playwright downloads.
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const errors = [];
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
        // Only the local server is reachable (fonts and icon CDNs are cut so no page waits for them).
        await context.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
        await context.addInitScript((profile) => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('patient_user', JSON.stringify(profile));
            localStorage.setItem('patient_portal_settings', JSON.stringify({ nickname: 'Contoh', notification_sound: 'default' }));
        }, PROFILE);
        const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const rootText = (page) => page.textContent('#gyn-cards-root');
        const open = async (mockMode) => {
            mode = mockMode;
            const page = await context.newPage();
            page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
            page.on('pageerror', (error) => errors.push(`${mockMode}: ${error.message}`));
            await page.goto(`${base}/kesehatan-saya.html`, { waitUntil: 'networkidle' });
            return page;
        };

        // 1. The page with all three cards (patient aged 20 or more)
        const full = await open('full');
        await full.waitForSelector('#gyn-cards-root .gyn-card');
        const text = await rootText(full);
        for (const expected of [
            'Kontrol berikutnya', 'Sabtu, 9 Januari 2027', '5 hari lagi',
            'Siklus haid', 'Hari ke-13', 'Haid terakhir 7 Desember 2026', 'Perkiraan haid berikutnya', '4 Januari 2027', 'Rata-rata siklus 28 hari',
            'Hasil USG terakhir', 'DRD1700', 'Klinik Privat', 'Mioma uteri', 'Ada (Intramural), ukuran 4 x 3 cm',
            'Sebelumnya: Ada (Intramural), ukuran 3 x 2 cm', 'DRD1500', 'RSIA Melinda'
        ]) {
            assert.ok(text.includes(expected), `full page misses "${expected}"`);
        }
        assert.equal(await full.$$eval('#gyn-cards-root .gyn-kicker', (els) => els.length), 3, 'the latest USG, the kontrol and the cycle card carry a title');
        assert.ok(!/echo|septa|dinding/i.test(text), 'a word of the mass details is on the page');
        assert.ok(await full.$('#gyn-cards-root a[href="/booking-klinik.html"]'), 'upcoming kontrol has a Booking link');
        assert.ok(await full.$('#gyn-cards-root a[href="/fertility-calendar.html"]'), 'an adult patient gets the Catat haid link');
        assert.equal(await full.$('#gyn-period-date'), null, 'an adult patient has no inline period input');
        assert.ok(await full.$('#gyn-cards-root a[href="/album-usg.html"]'), 'the USG card links to the album');
        assert.ok(await overflow(full) <= 0, 'full page overflows horizontally');
        await full.screenshot({ path: path.join(output, '1-page-full.png'), fullPage: true });
        await full.close();

        // 1b. Kontrol after an operation and the pill alarm
        const op = await open('after_operation');
        await op.waitForSelector('#gyn-cards-root .gyn-card');
        const opText = await rootText(op);
        for (const expected of ['Kontrol pasca operasi', 'Selasa, 12 Januari 2027', '6 hari lagi', 'Disarankan paling lambat tanggal ini', 'Pil KB', 'Atur alarm minum pil']) {
            assert.ok(opText.includes(expected), `after-operation page misses "${expected}"`);
        }
        assert.ok(await overflow(op) <= 0, 'after-operation page overflows horizontally');
        await op.screenshot({ path: path.join(output, '1b-after-operation-pill.png'), fullPage: true });
        await Promise.all([
            op.waitForURL(/jadwal-vitamin\.html\?tambah=pil-kb/),
            op.click('#gyn-cards-root a[href="/jadwal-vitamin.html?tambah=pil-kb"]')
        ]);
        await op.waitForSelector('#add-modal.show');
        assert.equal(await op.inputValue('#med-name'), 'Pil KB', 'the alarm form is not filled in for the pill');
        assert.equal(await op.inputValue('#time-1'), '21:00', 'the alarm time is not 21.00');
        assert.equal(await op.textContent('#add-modal-title'), 'Alarm Pil KB');
        await op.screenshot({ path: path.join(output, '1c-pill-alarm-form.png') });
        await op.close();

        // 2. Under 20: inline logging, no link to Kalender Kesuburan, save then reload
        const young = await open('under20');
        await young.waitForSelector('#gyn-period-date');
        assert.ok((await rootText(young)).includes('Catat hari pertama haid terakhir Anda'));
        assert.equal(await young.$('#gyn-cards-root a[href="/fertility-calendar.html"]'), null, 'a patient under 20 must not see the Kalender Kesuburan link');
        assert.ok(!(await young.content()).includes('/fertility-calendar.html'), 'the Kalender Kesuburan address is in the page of a patient under 20');
        assert.equal(await young.getAttribute('#gyn-period-date', 'max'), ymd(new Date()), 'the date input must not accept a future day');
        await young.screenshot({ path: path.join(output, '2-under-20-empty.png'), fullPage: true });
        await young.click('[data-gyn-save]');
        assert.match(await young.textContent('[data-gyn-message]'), /Pilih tanggal dulu/);
        assert.equal(saved.length, 0, 'saving without a date must not call the API');
        await young.fill('#gyn-period-date', yesterday);
        await young.click('[data-gyn-save]');
        await young.waitForFunction(() => /Haid terakhir/.test(document.getElementById('gyn-cards-root').textContent));
        assert.equal(saved.length, 1);
        assert.deepEqual(saved[0].body, { period_start_date: yesterday });
        assert.equal(saved[0].authorization, 'Bearer test-only');
        assert.ok(calls.filter((c) => c === 'GET /patient/gyn-cards').length >= 2, 'the page must reload the cards after saving');
        assert.match(await rootText(young), /Haid terakhir \d+ \w+ \d{4}/);
        assert.match(await rootText(young), /Hari ke-2/);
        await young.screenshot({ path: path.join(output, '3-under-20-saved.png'), fullPage: true });
        // A fresh page: what was saved is still there.
        await young.reload({ waitUntil: 'networkidle' });
        await young.waitForSelector('#gyn-cards-root .gyn-card');
        assert.match(await rootText(young), /Haid terakhir \d+ \w+ \d{4}/);
        await young.close();

        // 3. Not available: a calm sentence, no cards
        const none = await open('unavailable');
        await none.waitForFunction(() => /Belum ada data kesehatan untuk ditampilkan\./.test(document.getElementById('gyn-cards-root').textContent));
        assert.equal(await none.$('#gyn-cards-root .gyn-kicker'), null);
        assert.equal(await none.$('#gyn-cards-root a'), null);
        await none.screenshot({ path: path.join(output, '4-page-unavailable.png'), fullPage: true });
        await none.close();

        // 4. Failed load: message and retry, retry works
        failures = 0;
        const broken = await open('fail_once');
        await broken.waitForFunction(() => /Data belum dapat dimuat\. Coba lagi\./.test(document.getElementById('gyn-cards-root').textContent));
        assert.equal(await broken.$('#gyn-cards-root .gyn-kicker'), null, 'a failed load must not show cards');
        await broken.screenshot({ path: path.join(output, '5-page-failed.png'), fullPage: true });
        await broken.click('#gyn-cards-root button:has-text("Coba lagi")');
        await broken.waitForSelector('#gyn-cards-root .gyn-kicker');
        assert.ok((await rootText(broken)).includes('Kontrol berikutnya'));
        await broken.close();

        // 5. Beranda: the section "Kesehatan saya" sits under the visit panel
        const beranda = async (mockMode) => {
            mode = mockMode;
            calls.length = 0;
            const page = await context.newPage();
            page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
            page.on('pageerror', (error) => errors.push(`beranda ${mockMode}: ${error.message}`));
            await page.goto(`${base}/patient-menu.html`, { waitUntil: 'networkidle' });
            return page;
        };
        const home = await beranda('full');
        await home.waitForSelector('#home-gyn-cards-section');
        const placed = await home.evaluate(() => {
            const visit = document.getElementById('home-visit-section');
            const section = document.getElementById('home-gyn-cards-section');
            return {
                after: Boolean(visit.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING),
                title: section.firstElementChild.textContent,
                panels: Array.from(section.querySelectorAll('.status-panel')).map((p) => p.id),
                text: section.textContent,
                booking: section.querySelector('#home-gyn-kontrol-panel a').getAttribute('href'),
                calendar: section.querySelector('#home-gyn-cycle-panel a').getAttribute('href'),
                calendarLabel: section.querySelector('#home-gyn-cycle-panel a').textContent,
                cycleText: section.querySelector('#home-gyn-cycle-panel').textContent
            };
        });
        assert.ok(placed.after, 'the section must come after the visit panel');
        assert.equal(placed.title, 'Kesehatan saya');
        assert.deepEqual(placed.panels, ['home-gyn-kontrol-panel', 'home-gyn-cycle-panel', 'home-gyn-usg-panel']);
        for (const expected of ['Kontrol berikutnya', 'Siklus haid', 'Hasil USG terakhir', 'Hari ke-13', 'DRD1700']) {
            assert.ok(placed.text.includes(expected), `Beranda section misses "${expected}"`);
        }
        assert.ok(!/echo|septa|dinding/i.test(placed.text));
        assert.equal(placed.booking, '/booking-klinik.html');
        // The cycle is its own card on Beranda, tied to Kalender Kesuburan (user decision 19 Dec 2026).
        assert.equal(placed.calendar, '/fertility-calendar.html');
        assert.equal(placed.calendarLabel, 'Kalender Kesuburan');
        assert.match(placed.cycleText, /Haid terakhir \d+ \w+ \d{4}/);
        assert.ok(await overflow(home) <= 0, 'Beranda overflows horizontally');
        await home.screenshot({ path: path.join(output, '6-beranda-with-section.png'), fullPage: true });
        await home.waitForTimeout(800); // let the Beranda intro animation finish before the close-up
        await (await home.$('#home-gyn-cards-section')).screenshot({ path: path.join(output, '6a-beranda-section.png') });
        await home.close();

        // Under 20 on Beranda: date field and Simpan on the card, no calendar link; saving redraws the card.
        saved.length = 0;
        const homeYoung = await beranda('under20');
        await homeYoung.waitForSelector('#home-gyn-cycle-panel #home-gyn-period-date');
        assert.equal(await homeYoung.$('#home-gyn-cycle-panel a[href="/fertility-calendar.html"]'), null);
        await homeYoung.waitForTimeout(800);
        await (await homeYoung.$('#home-gyn-cards-section')).screenshot({ path: path.join(output, '6b-beranda-under-20.png') });
        await homeYoung.fill('#home-gyn-period-date', yesterday);
        await homeYoung.click('#home-gyn-cycle-panel [data-gyn-save]');
        await homeYoung.waitForFunction(() => /Hari ke-2/.test((document.getElementById('home-gyn-cycle-panel') || {}).textContent || ''));
        assert.equal(saved.length, 1);
        assert.deepEqual(saved[0].body, { period_start_date: yesterday });
        assert.equal(saved[0].authorization, 'Bearer test-only');
        assert.ok(await overflow(homeYoung) <= 0, 'Beranda (under 20) overflows horizontally');
        await homeYoung.waitForTimeout(800);
        await (await homeYoung.$('#home-gyn-cards-section')).screenshot({ path: path.join(output, '6c-beranda-under-20-saved.png') });
        await homeYoung.close();

        const homeNone = await beranda('unavailable');
        await homeNone.waitForFunction(() => document.getElementById('home-visit-section'));
        assert.ok(calls.includes('GET /patient/gyn-cards'), 'Beranda never asked for the cards');
        await homeNone.waitForTimeout(500);
        assert.equal(await homeNone.$('#home-gyn-cards-section'), null, 'an unavailable patient must see no section');
        await homeNone.screenshot({ path: path.join(output, '7-beranda-without-section.png'), fullPage: true });
        await homeNone.close();

        const homeError = await beranda('error');
        await homeError.waitForTimeout(800);
        assert.equal(await homeError.$('#home-gyn-cards-section'), null, 'a server error must show no section');
        await homeError.close();

        assert.deepEqual(errors, []);
        console.log(`gyn-cards browser check: OK (screenshots in ${output})`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((error) => { console.error(error); process.exit(1); });
