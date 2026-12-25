// Browser check of "Buat Gambar" at phone size: local static server for public/, every API answer is
// made here, nothing reaches a real server or an AI.
//   BROWSER_CHANNEL=msedge|chrome node tests/browser/buat-gambar.cjs [output dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'buat-gambar-'));
fs.mkdirSync(output, { recursive: true });

const SUMMARY = 'Bayi berkostum beruang cokelat merangkak di taman bunga sambil tertawa.';
const items = [];
let available = true;
let failNext = false;
let uploaded = 0;

function server(picture) {
    const app = express();
    const api = express.Router();
    api.get('/status', (_req, res) => res.json(available
        ? { success: true, available: true, remaining: 5 - items.filter((i) => i.status === 'done').length, per_day: 5 }
        : { success: true, available: false }));
    api.post('/translate', multer().single('reference'), (req, res) => {
        if (req.file) uploaded += 1;
        const text = req.body.text;
        if (text.includes('jendela')) return res.json({ success: true, data: { status: 'ditolak', summary: 'Bagaimana kalau bayi duduk di pangkuan mama dekat jendela yang tertutup?', suggestion: 'Bayi duduk di pangkuan mama dekat jendela yang tertutup' } });
        if (text.includes('demam')) return res.json({ success: true, data: { status: 'ditolak', summary: 'Mohon maaf, gambar ini belum dapat kami buat.', suggestion: null } });
        if (text.includes('gangguan')) return res.status(503).json({ success: false, message: 'Belum bisa diproses. Silakan coba lagi.' });
        items.push({ id: items.length + 1, status: 'translated', summary: SUMMARY });
        return res.json({ success: true, data: { id: items.length, status: 'ok', summary: SUMMARY } });
    });
    api.get('/', (_req, res) => res.json({ success: true, data: items.filter((i) => ['generating', 'done'].includes(i.status)).reverse() }));
    api.get('/:id', (req, res) => res.json({ success: true, data: items[req.params.id - 1] }));
    api.post('/:id/generate', (req, res) => {
        const item = items[req.params.id - 1];
        item.status = 'generating';
        setTimeout(() => Object.assign(item, failNext
            ? { status: 'failed', message: 'Gambar gagal dibuat. Jatah gambar Anda tidak berkurang.' } : { status: 'done' }), 1500);
        res.status(202).json({ success: true, data: item });
    });
    api.get('/:id/file', (_req, res) => res.type('image/jpeg').send(picture));
    app.use('/api/patient/images', api);
    app.use('/api', (_req, res) => res.json({ success: true, data: [], notifications: [], count: 0, pending: null, available: false }));
    app.use(express.static(path.join(root, 'public')));
    return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

(async () => {
    const picture = await sharp({ create: { width: 864, height: 1152, channels: 3, background: '#e7c9a0' } }).jpeg().toBuffer();
    const s = await server(picture);
    const base = `http://127.0.0.1:${s.address().port}`;
    const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', acceptDownloads: true });
        await context.route((url) => url.hostname !== '127.0.0.1', (route) => (/fonts|cdnjs/.test(route.request().url()) ? route.continue() : route.abort()));
        const token = `x.${Buffer.from(JSON.stringify({ id: 'P1', exp: 4102444800 })).toString('base64url')}.x`;
        await context.addInitScript((t) => {
            localStorage.setItem('patient_token', t);
            localStorage.setItem('patient_user', JSON.stringify({ id: 'P1', name: 'Pasien Contoh' }));
        }, token);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const shot = (name) => page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
        const press = (name) => page.locator('#bg-app').getByRole('button', { name, exact: true }).click();
        const write = async (text) => { await page.locator('#bg-app textarea').fill(text); await press('Lanjut'); };
        const see = (text) => page.locator('#bg-app').getByText(text).first().waitFor();

        await page.goto(`${base}/buat-gambar.html`);
        await see('Ceritakan gambar bayi yang Anda inginkan');
        assert.equal(await page.locator('#bg-remaining').textContent(), '5 dari 5 gambar');
        assert.equal(await page.locator('#bg-app').getByRole('button', { name: 'Lanjut' }).isDisabled(), true);
        await shot('1-form');

        await write('bayi duduk di pinggir jendela');
        await see('Maaf, permintaan ini tidak bisa dibuat.');
        await shot('2-ditolak');
        await press('Pakai saran ini');
        assert.equal(await page.locator('#bg-app textarea').inputValue(), 'Bayi duduk di pangkuan mama dekat jendela yang tertutup');

        await write('bayi lagi demam tiduran');
        await see('Mohon maaf, gambar ini belum dapat kami buat.');
        assert.equal(await page.getByRole('button', { name: 'Pakai saran ini' }).count(), 0);
        await press('Tulis cerita lain');

        await write('ada gangguan server ya');
        await see('Belum bisa diproses. Silakan coba lagi.');
        assert.equal(await page.locator('#bg-app textarea').inputValue(), 'ada gangguan server ya');

        await press('Pakai contoh ini');
        await page.locator('#bg-app input[type=file]').setInputFiles({ name: 'baju.jpg', mimeType: 'image/jpeg', buffer: picture });
        await page.getByRole('button', { name: 'Hapus gambar' }).waitFor();
        await press('Lanjut');
        await see('Kami akan membuat:');
        assert.equal(uploaded, 1);
        await shot('3-ringkasan');
        await press('Buat gambar');
        await see('Gambar sedang dibuat.');
        await shot('4-menunggu');
        // Leaving and coming back must pick the picture up again.
        await page.reload();
        await page.getByRole('button', { name: 'Unduh gambar' }).waitFor({ timeout: 15000 });
        await see('Gambar saya');
        assert.equal(await page.locator('#bg-remaining').textContent(), '4 dari 5 gambar');
        await page.waitForFunction(() => [...document.querySelectorAll('#bg-app img')].every((i) => i.naturalWidth === 864));
        await shot('5-hasil');
        const [download] = await Promise.all([page.waitForEvent('download'), press('Unduh gambar')]);
        assert.equal(download.suggestedFilename(), 'gambar-sisiwanita-1.jpg');

        failNext = true;
        await press('Buat gambar lain');
        await write('bayi pakai baju kelinci');
        await press('Buat gambar');
        await page.getByText('Gambar gagal dibuat. Jatah gambar Anda tidak berkurang.').waitFor({ timeout: 15000 });
        assert.equal(await page.locator('#bg-app textarea').inputValue(), 'bayi pakai baju kelinci');

        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll');
        assert.doesNotMatch(await page.content(), /byteplus|seedream|hotapi|bytedance/i);

        available = false;
        await page.reload();
        await see('Halaman ini belum tersedia.');
        assert.equal(await page.locator('#bg-app textarea').count(), 0);
        await shot('6-tertutup');
        assert.deepEqual(errors, []);
        console.log('OK', output);
    } finally {
        await browser.close();
        s.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
