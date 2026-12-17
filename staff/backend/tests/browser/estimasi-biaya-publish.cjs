// Isolated UI test of "Terbitkan ke Portal": never calls a production API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const puppeteer = require('puppeteer');
const { normalizeDraft, buildPreview } = require('../../services/EstimasiBiayaDraft');
const root = path.resolve(__dirname, '../../../..');
const output = path.join(root, 'tmp/estimate-qa');
fs.mkdirSync(output, { recursive: true });
const app = express(); app.use(express.json());
const meds = [{ id: 7, name: 'SECRET MEDICINE', price: 1500, unit: 'tablet', is_active: 1 }];
const services = [{ id: 9, name: 'Konsultasi', price: 100000, category: 'LAYANAN', is_active: 1 }];
services.push({id:1,name:'Biaya Admin',price:15000,is_active:1},{id:4,name:'Buku Panduan Lengkap & ANC',price:25000,is_active:1},{id:59,name:'Buku Kontrol Ginekologi',price:25000,is_active:1});
const templates = [{ id: 1, name: 'SECRET TEMPLATE', items: [{ obatId: 7, name: 'SECRET MEDICINE', quantity: 30, unit: 'tablet', caraPakai: 'SECRET DIRECTIONS' }] }];
let saved = normalizeDraft(), failPreview = false, failSave = false, saveDelay = 0;
let published = null, failPublish = null;
const publication = () => ({ published_at: published?.at || null, up_to_date: !!published && published.version === saved.updated_at });
app.get('/staff/public/scripts/vps-auth-v2.js', (req, res) => res.type('js').send('export async function getIdToken(){return "test-only";}'));
app.get('/api/obat', (req, res) => res.json({ success: true, data: meds }));
app.get('/api/tindakan', (req, res) => res.json({ success: true, data: services }));
app.get('/api/sunday-clinic/prescription-templates', (req, res) => res.json({ success: true, data: templates }));
app.get('/api/estimasi-biaya/draft', (req, res) => res.json({ success: true, draft: saved, publication: publication() }));
app.post('/api/estimasi-biaya/publish', (req, res) => {
    if (failPublish) return res.status(400).json({ success: false, message: failPublish });
    assert.equal(req.body.updated_at, saved.updated_at);
    published = { at: new Date().toISOString(), version: saved.updated_at };
    res.json({ success: true, publication: publication(), message: 'Sudah diterbitkan.' });
});
app.put('/api/estimasi-biaya/draft', async (req, res) => {
    if (failSave) return res.status(500).json({ success: false });
    if (saveDelay) await new Promise(resolve => setTimeout(resolve, saveDelay));
    saved = normalizeDraft(req.body); saved.updated_at = new Date().toISOString();
    res.json({ success: true, draft: saved, publication: publication(), message: 'Draft tersimpan.' });
});
app.post('/api/estimasi-biaya/preview', (req, res) => {
    if (failPreview) return res.status(500).json({ success: false });
    res.json({ success: true, preview: buildPreview(req.body, { medications: meds, services, templates }) });
});
app.get('/qa', (req, res) => res.send('<!doctype html><html><head><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/admin-lte@3.2/dist/css/adminlte.min.css"></head><body><main id="estimasi-biaya-page" style="padding:24px">' +
    fs.readFileSync(path.join(root, 'staff/public/fragments/pages/estimasi-biaya-page.html'), 'utf8') +
    '</main><script src="/staff/public/scripts/date-time-format.js"></script><script>window.activateRegisteredStaffPage=async()=>{};</script><script type="module">import {showEstimasiBiayaPage} from "/staff/public/scripts/pages/estimasi-biaya-page.js";showEstimasiBiayaPage();</script></body></html>'));
app.use('/staff/public', express.static(path.join(root, 'staff/public')));
app.use(express.static(path.join(root, 'public')));
(async () => {
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const executablePath = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
    const browser = await puppeteer.launch({ headless: true, executablePath }).catch(error => { server.close(); throw error; });
    const failures = [], requests = [];
    try {
        const page = await browser.newPage(); await page.setViewport({ width: 1400, height: 1000 });
        page.on('dialog', dialog => dialog.accept());
        page.on('pageerror', e => failures.push(e.message));
        page.on('request', req => { if (req.url().includes('/api/')) requests.push(req.url()); });
        await page.goto('http://127.0.0.1:' + server.address().port + '/qa', { waitUntil: 'networkidle0' });
        await page.waitForSelector('[data-field="template"]');
        assert.equal(await page.$eval('[data-action="publish-estimasi-biaya"]', n => n.disabled), true, 'nothing saved yet');
        await page.click('[data-action="save-estimasi-biaya"]');
        await page.waitForFunction(() => document.getElementById('estimasi-config-status').textContent === 'Draft tersimpan.');
        // Publish: only a saved draft, with the server's reason on refusal, and a status that follows edits.
        const publishButton = '[data-action="publish-estimasi-biaya"]';
        const disabled = () => page.$eval(publishButton, n => n.disabled);
        const publicationText = () => page.$eval('#estimate-publication-status', n => n.textContent);
        assert.equal(await publicationText(), 'Belum diterbitkan ke portal pasien.');
        assert.equal(await disabled(), false);
        failPublish = 'Belum bisa diterbitkan. Trimester 2: Trimester ini belum dikonfigurasi.';
        await page.click(publishButton);
        await page.waitForFunction(text => document.getElementById('estimasi-config-status').textContent === text, {}, failPublish);
        failPublish = null;
        await page.click(publishButton);
        await page.waitForFunction(() => document.getElementById('estimasi-config-status').textContent === 'Sudah diterbitkan.');
        assert.match(await publicationText(), /^Terakhir diterbitkan: .+ WIB\. Portal pasien sudah memakai versi ini\.$/);
        assert.equal(await disabled(), true);
        await page.screenshot({ path: path.join(output, 'published.png') });
        await page.$eval('[data-field="repeat"][data-key="t1"]', n => { n.value = '4'; n.dispatchEvent(new Event('input', { bubbles: true })); });
        assert.match(await publicationText(), /Ada perubahan yang belum diterbitkan/);
        assert.equal(await disabled(), true, 'unsaved changes cannot be published');
        await page.click('[data-action="save-estimasi-biaya"]');
        await page.waitForFunction(() => document.getElementById('estimasi-config-status').textContent === 'Draft tersimpan.');
        assert.equal(await disabled(), false);
        // "Pakai satuan master" shows only while the unit differs, and changes the unit but never the quantity.
        const mismatch = '[data-unit-mismatch="t1-0"]', unitField = '[data-field="med-unit"][data-key="t1"]';
        const type = (selector, value) => page.$eval(selector, (n, v) => { n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); }, value);
        await page.select('[data-field="template"][data-key="t1"]', '1');
        assert.equal(await page.$eval(mismatch, n => n.hidden), true);
        await type(unitField, 'strip');
        assert.equal(await page.$eval(mismatch, n => n.hidden), false);
        await (await page.$(mismatch)).evaluate(n => n.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: path.join(output, 'unit.png') });
        await page.click('[data-action="estimate-use-master-unit"][data-key="t1"]');
        assert.equal(await page.$eval(unitField, n => n.value), 'tablet');
        assert.equal(await page.$eval('[data-field="med-qty"][data-key="t1"]', n => n.value), '30');
        assert.equal(await page.$eval(mismatch, n => n.hidden), true);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.field), 'med-qty');
        await page.click('[data-action="save-estimasi-biaya"]');
        await page.waitForFunction(() => document.getElementById('estimasi-config-status').textContent === 'Draft tersimpan.');
        assert.equal(saved.trimesters.t1.medications[0].unit, 'tablet');
        await page.evaluate(() => { window.hasAccountPermission = permission => permission !== 'cost_estimates.publish'; });
        await page.click('[data-action="reload-estimasi-biaya"]');
        await page.waitForFunction(() => document.getElementById('estimasi-config-status').textContent.startsWith('Draft tersimpan:'));
        assert.equal(await page.$eval(publishButton, n => getComputedStyle(n).display), 'none');
        assert.equal(requests.some(url => /patient-notifications|patients\/profile|portal-settings/.test(url)), false);
        assert.deepEqual(failures, []);
        console.log('PASS: publish button, refusal reason, publication status, unsaved changes and permission; screenshot:', output);
    } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
