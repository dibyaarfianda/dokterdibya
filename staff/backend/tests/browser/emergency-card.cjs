// Isolated browser check of Kartu Darurat: local static server for public/, every API answer is
// made here, nothing reaches a real server. Run: node tests/browser/emergency-card.cjs [output dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'emergency-card-'));
fs.mkdirSync(output, { recursive: true });

const TOKEN = 'A'.repeat(43);
const line = (key, label, value, extra = {}) => ({ key, label, value, empty: false, source: null, old: false, wide: false, ...extra });
const pregnant = {
    patient: { id: 'P2026000', name: 'Ny. Contoh Pasien', birth_date: '1996-03-14', age_years: 30 },
    headline: {
        state: 'Sedang hamil, usia kehamilan hari ini', big: '31 minggu 4 hari', old: false,
        pairs: [{ label: 'HPL', value: '15 Feb 2027' }, { label: 'Gravida, para, abortus', value: 'G2 P1 A0' }]
    },
    warnings: [
        line('drug_allergy', 'Alergi obat', 'Amoksisilin, ruam kulit', { source: 'Anamnesa 12 Des 2026' }),
        line('operations', 'Riwayat operasi', 'SC 1 kali, 2024, letak sungsang', { source: 'Riwayat kehamilan, dicatat 3 Jul 2026' })
    ],
    fields: [
        line('fetus_count', 'Jumlah janin', 'Tunggal', { source: 'USG 12 Des 2026' }),
        line('presentation', 'Letak janin', 'Kepala', { source: 'USG 12 Des 2026' }),
        line('placenta', 'Plasenta', 'Korpus belakang, tidak menutupi jalan lahir', { source: 'USG 12 Des 2026', wide: true }),
        line('amniotic_fluid', 'Air ketuban', 'Cukup', { source: 'USG 12 Des 2026' }),
        line('blood_pressure', 'Tensi terakhir', '118/76 mmHg', { source: '12 Des 2026' }),
        line('blood_group', 'Golongan darah', 'O, rhesus positif', { source: 'Anamnesa 3 Jul 2026' }),
        line('weight', 'Berat terakhir', '64 kg', { source: '12 Des 2026' }),
        line('medicines', 'Obat dari kunjungan terakhir', 'Tablet tambah darah, kalsium', { source: 'Terapi 12 Des 2026', wide: true }),
        line('history', 'Riwayat penyakit', 'Asma, terkontrol', { source: 'Anamnesa 3 Jul 2026', wide: true })
    ],
    footer: { visit_date: '2026-12-12', doctor: 'dr. Dibya' },
    timeline: {
        condition: {
            text: 'Kunjungan terakhir 12 Des 2026. Diagnosis: G2P1A0 31 1/7 minggu T/H; Hipertensi gestasional. Keluhan: pusing, bengkak kaki, tidak ada nyeri ulu hati. Terapi: Metildopa 250 mg (3x1). Rencana: Rujuk RSIA Melinda bila tensi >160/110.\nTensi naik dari 110/70 pada 3 Jul 2026 menjadi 145/95 pada 12 Des 2026.\n14 Nov 2026, Rencana: Cek protein urine.',
            until: '2026-12-12', old: false
        },
        first_date: '2026-07-03', last_date: '2026-12-12', ai: true,
        visits: [
            { date: '2026-07-03', ga: '8 minggu', bp: '110/70', diagnosis: 'G2P1A0 8 minggu T/H', text: 'Keluhan: mual, muntah 2x sehari. Terapi: Ondansetron 4 mg (2x1); Asam folat' },
            { date: '2026-11-14', ga: '27 minggu 1 hari', bp: '140/90', diagnosis: 'G2P1A0 27 1/7 minggu T/H; Hipertensi gestasional', text: 'Keluhan: pusing kadang-kadang, tidak ada pandangan kabur. Rencana: Cek protein urine' },
            { date: '2026-12-12', ga: '31 minggu 1 hari', bp: '145/95', diagnosis: 'G2P1A0 31 1/7 minggu T/H; Hipertensi gestasional', text: 'Keluhan: pusing, bengkak kaki, tidak ada nyeri ulu hati. Terapi: Metildopa 250 mg (3x1). Rencana: Rujuk RSIA Melinda bila tensi >160/110' }
        ]
    }
};
const promil = {
    patient: { id: 'P2026001', name: 'Ny. Contoh Kedua', birth_date: '1994-09-02', age_years: 32 },
    headline: {
        state: 'Tidak ada kehamilan berjalan yang tercatat di klinik, diagnosis terakhir', big: 'Infertilitas primer 3 tahun, sindrom ovarium polikistik', old: false,
        pairs: [{ label: 'Haid terakhir', value: '7 Des 2026' }, { label: 'Hari siklus', value: 'Hari ke-12' }]
    },
    warnings: [
        line('drug_allergy', 'Alergi obat', 'Belum tercatat', { empty: true, source: 'Tanyakan langsung ke pasien' }),
        line('operations', 'Riwayat operasi', 'Laparoskopi kistektomi, 14 Agu 2026', { source: 'Menurut jadwal operasi 14 Agu 2026' })
    ],
    fields: [
        line('medicines', 'Obat dari kunjungan terakhir', 'Letrozole 2,5 mg, 1 kali sehari, hari ke-3 sampai ke-7', { source: 'Terapi 9 Des 2026', wide: true }),
        line('blood_group', 'Golongan darah', 'Belum tercatat', { empty: true }),
        line('blood_pressure', 'Tensi terakhir', '110/70 mmHg', { source: '3 Mar 2026', old: true })
    ],
    footer: { visit_date: '2026-12-09', doctor: 'dr. Dibya' }
};

const app = express();
app.use(express.json());
let link = null;
const calls = [];
app.use('/api', (req, res, next) => { calls.push(`${req.method} ${req.path}`); next(); });
app.get('/api/patient/emergency-card', (req, res) => res.json({ success: true, available: true, can_share: true, card: pregnant, link }));
app.post('/api/patient/emergency-card/link', async (req, res) => {
    const url = `https://sisiwanita.id/kartu.html#${TOKEN}`;
    link = { expires_at: new Date(Date.now() + 6 * 3600 * 1000).toISOString(), open_count: 0, last_opened_at: null };
    res.json({ success: true, url, qr_svg: await QRCode.toString(url, { type: 'svg', margin: 0 }), expires_at: link.expires_at });
});
app.delete('/api/patient/emergency-card/link', (req, res) => { link = null; res.json({ success: true }); });
app.post('/api/emergency-card/open', (req, res) => {
    if (req.body.token !== TOKEN) return res.status(404).json({ success: false, message: 'Kode tidak berlaku.' });
    return res.json({ success: true, card: promil, expires_at: new Date(Date.now() + 5 * 3600 * 1000).toISOString() });
});
app.use('/api', (req, res) => res.json({ success: false, data: [], notifications: [], counts: {} }));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    // CHROME_PATH: a Chrome/Chromium binary, for machines without the browser Playwright downloads.
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const errors = [];
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
        await context.addInitScript(() => {
            if (location.pathname !== '/kartu.html') {
                localStorage.setItem('vps_auth_token', 'test-only');
                localStorage.setItem('patient_user', JSON.stringify({ id: 'P2026000', name: 'Ny. Contoh Pasien' }));
            }
        });
        const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

        // 1. Patient page
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(`patient page: ${error.message}`));
        await page.goto(`${base}/kartu-darurat.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#emergency-card .doc-title');
        assert.equal(await page.textContent('#emergency-card .doc-title'), 'Kartu darurat.');
        assert.equal(await page.textContent('#emergency-card .big'), '31 minggu 4 hari');
        assert.deepEqual(await page.$$eval('#emergency-card .no', (els) => els.map((e) => e.textContent)),
            ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
        assert.equal(await page.$$eval('#emergency-card .visit', (els) => els.length), 3);
        assert.match(await page.textContent('#emergency-card .now'), /Kondisi saat ini[\s\S]*Dipilih otomatis/);
        assert.equal(await page.$$eval('#emergency-card .now-line', (els) => els.length), 3);
        assert.equal(await page.$eval('#emergency-card .now-line + .now-line', (e) => getComputedStyle(e).marginTop), '10px');
        assert.doesNotMatch(await page.textContent('#emergency-card'), /\bAI\b/);
        assert.equal(await page.$eval('#emergency-card .now-text', (e) => getComputedStyle(e).fontSize), '18px');
        assert.ok(await overflow(page) <= 0, 'patient card overflows horizontally');
        const paper = await page.$eval('#emergency-card .doc', (e) => getComputedStyle(e).backgroundColor);
        assert.equal(paper, 'rgb(255, 255, 255)');
        const valueFont = await page.$eval('#emergency-card .field .val', (e) => getComputedStyle(e).fontFamily);
        assert.match(valueFont, /Barlow Semi Condensed/);
        const titleSize = await page.$eval('#emergency-card .doc-title', (e) => getComputedStyle(e).fontSize);
        assert.equal(titleSize, '34px');
        for (const selector of ['.doc-title', '.who-name', '.big']) {
            assert.match(await page.$eval(`#emergency-card ${selector}`, (e) => getComputedStyle(e).fontFamily), /Barlow Semi Condensed/, selector);
        }
        assert.equal(await page.$eval('#emergency-card .big', (e) => getComputedStyle(e).fontSize), '44px');
        assert.equal(await page.$eval('#emergency-card .who-name', (e) => getComputedStyle(e).fontSize), '22px');
        await page.screenshot({ path: path.join(output, '1-patient-card.png'), fullPage: true });

        // 2. Code sheet opens, shows a real QR, and closes
        await page.click('text=Tunjukkan ke bidan/dokter jaga');
        await page.waitForSelector('#emergency-card .qr svg');
        assert.equal(await page.textContent('#emergency-card .doc-title'), 'Kode untuk bidan/dokter jaga.');
        const place = await page.evaluate(() => ({
            title: document.querySelector('#emergency-card .doc-title').getBoundingClientRect().top,
            bar: document.getElementById('home-topbar').getBoundingClientRect().bottom
        }));
        assert.ok(place.title >= place.bar, 'the code sheet title is hidden behind the top bar');
        assert.match(await page.textContent('#emergency-card .facts'), /Berlaku sampai.*pukul \d\d\.\d\d WIB/);
        assert.ok(await overflow(page) <= 0, 'code sheet overflows horizontally');
        await page.screenshot({ path: path.join(output, '2-code-sheet.png'), fullPage: true });
        await page.click('text=Kembali ke kartu');
        await page.waitForSelector('#emergency-card .active-code');
        assert.match(await page.textContent('#emergency-card .active-code'), /Kode Anda masih aktif/);
        await page.screenshot({ path: path.join(output, '3-card-with-active-code.png'), fullPage: true });
        await page.click('#emergency-card .active-code .link-btn');
        await page.waitForFunction(() => !document.querySelector('#emergency-card .active-code'));
        assert.ok(calls.includes('DELETE /patient/emergency-card/link'));
        assert.match(await page.textContent('#emergency-card .page-note'), /Akses dicabut/);

        // 3. Saved picture: a real PNG, 1080 px wide
        const downloadPromise = page.waitForEvent('download');
        await page.click('text=Simpan sebagai gambar');
        const download = await downloadPromise;
        assert.match(download.suggestedFilename(), /^kartu-darurat-\d{4}-\d{2}-\d{2}\.png$/);
        const pngPath = path.join(output, '4-saved-picture.png');
        await download.saveAs(pngPath);
        const png = fs.readFileSync(pngPath);
        assert.equal(png.subarray(1, 4).toString(), 'PNG');
        assert.equal(png.readUInt32BE(16), 1080);

        // 4. Page opened with the code: renders, and the code leaves the address
        const reader = await (await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })).newPage();
        reader.on('pageerror', (error) => errors.push(`public page: ${error.message}`));
        const requested = [];
        reader.on('request', (request) => requested.push(request.url()));
        await reader.goto(`${base}/kartu.html#${TOKEN}`, { waitUntil: 'networkidle' });
        await reader.waitForSelector('#emergency-card .doc-title');
        assert.equal(reader.url(), `${base}/kartu.html`);
        assert.equal(await reader.evaluate(() => location.hash), '');
        assert.ok(requested.every((url) => !url.includes(TOKEN)), 'the code appeared in a request address');
        assert.match(await reader.textContent('#emergency-card .notice'), /Dibuka dengan kode dari pasien.*Berlaku sampai/);
        assert.match(await reader.textContent('#emergency-card .doc-sub'), /Klinik Privat dr\. Dibya, Kediri/);
        assert.equal(await reader.$$eval('#emergency-card button', (els) => els.length), 0);
        assert.equal(await reader.$eval('#emergency-card .val.empty', (e) => e.textContent), 'Belum tercatat');
        assert.match(await reader.textContent('#emergency-card .grid'), /Data lama\./);
        assert.ok(await overflow(reader) <= 0, 'public card overflows horizontally');
        assert.equal(await reader.evaluate(() => localStorage.length + sessionStorage.length), 0);
        await reader.screenshot({ path: path.join(output, '5-public-card.png'), fullPage: true });

        // 5. A wrong or missing code
        await reader.goto(`${base}/kartu.html#${'B'.repeat(43)}`, { waitUntil: 'networkidle' });
        await reader.reload({ waitUntil: 'networkidle' });
        await reader.goto(`${base}/kartu.html#${'B'.repeat(43)}`, { waitUntil: 'networkidle' });
        await reader.waitForSelector('#emergency-card .message-title');
        assert.match(await reader.textContent('#emergency-card'), /Kode tidak berlaku\. Minta pasien membuat kode baru\./);
        await reader.screenshot({ path: path.join(output, '6-public-invalid.png'), fullPage: true });

        assert.deepEqual(errors, []);
        console.log(`emergency-card browser check: OK (screenshots in ${output})`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((error) => { console.error(error); process.exit(1); });
