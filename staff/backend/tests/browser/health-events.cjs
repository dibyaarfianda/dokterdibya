// Isolated browser check of Kesehatan Saya stage 2 (Skrining, KB & Vaksin HPV):
//   1. patient page /kesehatan-saya.html: the three cards, a month-only entry, edit and delete of own entries;
//   2. staff card health-events-card.js on a small fixture page: lists, a bill suggestion (Catat), Konfirmasi.
// Local static server for public/ and staff/public/, every API answer is made here, nothing reaches a real server.
//   CHROME_PATH=<chrome binary> node tests/browser/health-events.cjs [output dir]
// The staff page normally loads SweetAlert2 from a CDN; the fixture uses a small stand-in with the calls
// the card makes (fire with html/didOpen/preConfirm, getPopup, showValidationMessage).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'health-events-'));
fs.mkdirSync(output, { recursive: true });

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const today = ymd(new Date());
// Polls with page.evaluate (plain booleans; a failing assert on an ElementHandle runs out of memory printing it).
async function until(page, predicate, timeout = 10000) {
    const end = Date.now() + timeout;
    for (;;) {
        if (await page.evaluate(predicate)) return;
        if (Date.now() > end) throw new Error('timed out waiting for ' + predicate);
        await page.waitForTimeout(100);
    }
}

const PROFILE = { id: 'P2026000', full_name: 'Ny. Contoh Pasien', intake_completed: true };

// ---- Patient page state ------------------------------------------------------------------------
function freshPatientState() {
    return {
        screening: {
            latest: { id: 11, kind: 'skrining_serviks', date: '2025-06-10', date_precision: 'day', source: 'staff', place: null, mr_id: 'DRD1600', method: 'pap', method_label: 'Pap smear', result: 'normal', result_label: 'Normal' },
            next: null, advice: null, empty: false
        },
        kb: {
            device: { id: 21, kind: 'kb_pasang', date: '2024-02-01', date_precision: 'day', source: 'patient', place: 'Bidan Desa', mr_id: null, device: 'iud_tembaga', device_label: 'IUD tembaga' },
            removed: null, family: 'iud', check: null, life: null, missing_date: false
        },
        hpv: {
            doses: [{ id: 31, kind: 'hpv_dosis', date: '2023-04-01', date_precision: 'month', source: 'patient', place: 'Sekolah', mr_id: null, dose_no: 1 }],
            planned: 3, next: null, complete: false, empty: false
        }
    };
}
let patient = freshPatientState();
function cardsAnswer() {
    return {
        success: true, available: true, age_group: '20_39',
        kontrol: null,
        cycle: { source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: 'page' },
        usg: { latest: null, history: [] },
        ...patient
    };
}
let failNextCardsGet = false;
const patientCalls = [];

// ---- Staff card state --------------------------------------------------------------------------
function freshStaffState() {
    return {
        events: [
            { id: 51, kind: 'skrining_serviks', event_date: '2025-06-10', date_precision: 'day', source: 'staff', mr_id: 'DRD1600', place: null, detail: { method: 'pap', result: 'normal', note: 'Catatan QA' } },
            { id: 52, kind: 'skrining_serviks', event_date: '2026-11-03', date_precision: 'day', source: 'patient', mr_id: null, place: 'Puskesmas', detail: { method: 'iva', result: 'tidak_tahu' } },
            { id: 53, kind: 'hpv_dosis', event_date: '2023-04-01', date_precision: 'month', source: 'patient', mr_id: null, place: null, detail: { dose_no: 1, planned_doses: 3 } }
        ],
        suggestions: [
            { item_table: 'main', item_id: 7, mr_id: 'DRD1700', date: '2026-12-01', item_name: 'Pasang IUD', suggestion: { kind: 'kb_pasang', detail: { device_family: 'iud' } } }
        ]
    };
}
let staff = freshStaffState();
const staffCalls = [];
let nextId = 100;

const app = express();
app.use(express.json());

// Patient API
app.get('/api/patient/gyn-cards', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (failNextCardsGet) { failNextCardsGet = false; return res.status(500).json({ success: false }); }
    return res.json(cardsAnswer());
});
app.post('/api/patient/health-events', (req, res) => {
    patientCalls.push({ method: 'POST', path: req.path, body: req.body, auth: req.get('authorization') });
    const b = req.body || {};
    const id = nextId++;
    if (b.kind === 'skrining_serviks') {
        const date = b.event_month ? `${b.event_month}-01` : b.event_date;
        patient.screening = {
            latest: { id, kind: b.kind, date, date_precision: b.event_month ? 'month' : 'day', source: 'patient', place: b.place || null, mr_id: null, method: b.detail.method, method_label: { pap: 'Pap smear', iva: 'IVA', hpv_dna: 'Tes HPV DNA' }[b.detail.method], result: b.detail.result, result_label: { normal: 'Normal', tidak_normal: 'Tidak normal', tidak_tahu: 'Tidak tahu' }[b.detail.result] },
            next: null, advice: null, empty: false
        };
    }
    if (b.kind === 'kb_pasang') {
        patient.kb = {
            device: { id, kind: b.kind, date: b.event_date, date_precision: 'day', source: 'patient', place: b.place || null, mr_id: null, device: b.detail.device, device_label: 'IUD hormonal (lainnya)', life_years: b.detail.life_years },
            removed: null, family: 'iud', check: null, life: null, missing_date: false
        };
    }
    res.status(201).json({ success: true, data: { id } });
});
app.put('/api/patient/health-events/:id', (req, res) => {
    patientCalls.push({ method: 'PUT', path: req.path, body: req.body });
    if (req.params.id === '31') {
        const b = req.body;
        patient.hpv.doses = [{ id: 31, kind: 'hpv_dosis', date: b.event_month ? `${b.event_month}-01` : b.event_date, date_precision: b.event_month ? 'month' : 'day', source: 'patient', place: b.place || null, mr_id: null, dose_no: b.detail.dose_no }];
        patient.hpv.planned = b.detail.planned_doses;
    }
    res.json({ success: true, data: { id: Number(req.params.id) } });
});
app.delete('/api/patient/health-events/:id', (req, res) => {
    patientCalls.push({ method: 'DELETE', path: req.path });
    if (req.params.id === '21') patient.kb = null;
    res.json({ success: true });
});

// Staff API
app.get('/api/health-events/patient/:patientId', (req, res) => {
    staffCalls.push({ method: 'GET', path: req.path });
    res.json({ success: true, data: { events: staff.events, age: 34 } });
});
app.get('/api/health-events/patient/:patientId/bill-suggestions', (req, res) => {
    res.json({ success: true, data: staff.suggestions });
});
app.post('/api/health-events/patient/:patientId/bill-suggestions/dismiss', (req, res) => {
    staffCalls.push({ method: 'POST', path: req.path, body: req.body });
    res.json({ success: true });
});
app.post('/api/health-events/patient/:patientId', (req, res) => {
    staffCalls.push({ method: 'POST', path: req.path, body: req.body, auth: req.get('authorization') });
    const b = req.body;
    staff.events.push({ id: nextId++, kind: b.kind, event_date: b.event_date, date_precision: 'day', source: 'staff', mr_id: b.mr_id, place: null, detail: b.detail });
    if (b.kind === 'kb_pasang') staff.suggestions = [];
    res.status(201).json({ success: true, data: {} });
});
app.post('/api/health-events/:id/confirm', (req, res) => {
    staffCalls.push({ method: 'POST', path: req.path, body: req.body });
    const id = Number(req.params.id);
    const row = staff.events.find((e) => e.id === id);
    staff.events = staff.events.filter((e) => e.id !== id);
    staff.events.push({ ...row, id: nextId++, source: 'staff', mr_id: req.body.mr_id, place: null, event_date: req.body.event_date, detail: req.body.detail });
    res.json({ success: true, data: {} });
});

// Shared page boot answers (same as gyn-cards.cjs)
app.get('/api/patients/portal-settings', (req, res) => res.json({
    success: true,
    settings: { nickname: 'Contoh', notification_sound: 'default' },
    data: { nickname: 'Contoh', notification_sound: 'default' }
}));
app.get('/api/patients/profile', (req, res) => res.json({ success: true, user: PROFILE }));
app.use('/api', (req, res) => res.json({ success: false, data: [], notifications: [], announcements: [], sessions: [], bookings: [], counts: {}, count: 0 }));

// Staff fixture page: the card module from staff/public, a SweetAlert2 stand-in, mount with a visit state.
const STAFF_FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body { font-family: sans-serif; margin: 8px; }
#swal-stub { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: flex-start; justify-content: center; padding-top: 30px; }
#swal-stub .box { background: #fff; width: 360px; padding: 12px; border-radius: 6px; }
.form-control { display: block; width: 100%; margin: 2px 0 8px; } .d-flex { display: flex; } .justify-content-between { justify-content: space-between; }
</style>
<script>
window.getAuthToken = () => 'staff-test-only';
window.__toasts = [];
window.showToast = (type, message) => window.__toasts.push(type + ': ' + message);
window.Swal = {
    _box: null,
    getPopup() { return document.querySelector('#swal-stub .box'); },
    showValidationMessage(text) { document.getElementById('swal-validation').textContent = text; },
    fire(opts) {
        return new Promise((resolve) => {
            const wrap = document.createElement('div');
            wrap.id = 'swal-stub';
            wrap.innerHTML = '<div class="box"><h3 id="swal-title"></h3><div id="swal-html"></div>'
                + (opts.input === 'text' ? '<input id="swal-input" class="form-control">' : '')
                + '<div id="swal-validation" style="color:#b00"></div>'
                + '<button type="button" id="swal-confirm">' + (opts.confirmButtonText || 'OK') + '</button> '
                + '<button type="button" id="swal-cancel">' + (opts.cancelButtonText || 'Batal') + '</button></div>';
            document.body.appendChild(wrap);
            wrap.querySelector('#swal-title').textContent = opts.title || '';
            wrap.querySelector('#swal-html').innerHTML = opts.html || '';
            const box = wrap.querySelector('.box');
            if (opts.didOpen) opts.didOpen(box);
            const close = (value) => { wrap.remove(); resolve(value); };
            wrap.querySelector('#swal-cancel').onclick = () => close({ isConfirmed: false });
            wrap.querySelector('#swal-confirm').onclick = () => {
                document.getElementById('swal-validation').textContent = '';
                if (opts.preConfirm) {
                    const value = opts.preConfirm();
                    if (value === false) return;
                    close({ isConfirmed: true, value });
                } else {
                    const input = wrap.querySelector('#swal-input');
                    close({ isConfirmed: true, value: input ? input.value : true });
                }
            };
        });
    }
};
</script></head><body>
<div id="health-events-card"></div>
<script type="module">
import Card from '/staff/public/scripts/sunday-clinic/components/shared/health-events-card.js';
window.__card = Card;
window.__mounted = Card.mount({
    currentMrId: 'DRD1800',
    recordData: { patientId: 'P2026000', mrId: 'DRD1800' },
    appointmentData: { appointment_date: '${today}' }
}).then(() => { window.__ready = true; });
</script></body></html>`;
app.get('/__fixture/staff-health-events.html', (req, res) => res.type('html').send(STAFF_FIXTURE));
app.use('/staff/public', express.static(path.join(root, 'staff/public')));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const errors = [];
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
        await context.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
        await context.addInitScript((profile) => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('patient_user', JSON.stringify(profile));
            localStorage.setItem('patient_portal_settings', JSON.stringify({ nickname: 'Contoh', notification_sound: 'default' }));
        }, PROFILE);
        const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const cardText = (page, group) => page.textContent(`#gyn-cards-root [data-health-card="${group}"]`);

        // ===== 1. Patient page =====
        const page = await context.newPage();
        page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
        page.on('pageerror', (error) => errors.push(`patient: ${error.message}`));
        await page.goto(`${base}/kesehatan-saya.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#gyn-cards-root [data-health-card="hpv_dosis"]');
        assert.ok((await cardText(page, 'skrining_serviks')).includes('Pap smear'), 'screening card');
        assert.ok((await cardText(page, 'skrining_serviks')).includes('Klinik Privat, DRD1600'), 'staff source line');
        assert.equal(await page.$('[data-health-card="skrining_serviks"] [data-health-edit]') === null, true, 'a staff row has no Ubah');
        assert.ok((await cardText(page, 'kb')).includes('IUD tembaga'), 'KB card');
        assert.ok((await page.$('[data-health-card="kb"] [data-health-edit="21"]')) !== null, 'own KB row has Ubah');
        assert.ok((await page.$('[data-health-card="kb"] [data-health-delete="21"]')) !== null, 'own KB row has Hapus');
        assert.ok((await cardText(page, 'hpv_dosis')).includes('Dosis 1'), 'HPV card');
        assert.ok(!/berikutnya|masa pakai sampai/i.test(await page.textContent('#gyn-cards-root')), 'no next date while the schedule is unapproved');
        assert.ok(await overflow(page) <= 0, 'patient page overflows horizontally');
        await page.screenshot({ path: path.join(output, '1-patient-cards.png'), fullPage: true });

        // Add a month-only screening entry.
        await page.click('[data-health-add="skrining_serviks"]');
        await page.waitForSelector('[data-health-card="skrining_serviks"] [data-health-form]');
        const form = '[data-health-card="skrining_serviks"] [data-health-form]';
        assert.equal(await page.isVisible(`${form} [data-show-for="month"]`), false, 'month fields hidden before the tick');
        await page.check(`${form} [name="month_only"]`);
        assert.equal(await page.isVisible(`${form} [data-show-for="month"]`), true, 'month fields shown after the tick');
        assert.equal(await page.isVisible(`${form} [name="event_date"]`), false, 'day field hidden after the tick');
        await page.click(`${form} [data-health-save]`);
        assert.match(await page.textContent(`${form} [data-health-message]`), /Pilih bulan dan tahun/);
        assert.equal(patientCalls.length, 0, 'an incomplete form must not call the API');
        await page.selectOption(`${form} [name="event_month_m"]`, '03');
        await page.selectOption(`${form} [name="event_month_y"]`, '2025');
        await page.selectOption(`${form} [name="method"]`, 'iva');
        await page.selectOption(`${form} [name="result"]`, 'normal');
        await page.fill(`${form} [name="place"]`, 'Puskesmas Kota');
        await page.screenshot({ path: path.join(output, '2-patient-month-form.png'), fullPage: true });
        await page.click(`${form} [data-health-save]`);
        await until(page, () => !document.querySelector('[data-health-form]') && /IVA · Maret 2025/.test(document.querySelector('[data-health-card="skrining_serviks"]').textContent));
        assert.equal(patientCalls.length, 1);
        assert.deepEqual(patientCalls[0].body, {
            event_month: '2025-03', date_precision: 'month', kind: 'skrining_serviks',
            detail: { method: 'iva', result: 'normal' }, place: 'Puskesmas Kota'
        });
        assert.equal(patientCalls[0].auth, 'Bearer test-only');
        assert.equal(await page.$('[data-health-form]') === null, true, 'the form closes after the save and redraw');
        const screeningAfter = await cardText(page, 'skrining_serviks');
        assert.ok(screeningAfter.includes('Maret 2025'), `month-only date shown as month: ${screeningAfter}`);
        assert.ok(screeningAfter.includes('Menurut pasien, Puskesmas Kota'));

        // Edit own HPV dose (month-only prefilled).
        await page.click('[data-health-edit="31"]');
        const hpvForm = '[data-health-card="hpv_dosis"] [data-health-form]';
        await page.waitForSelector(hpvForm);
        assert.equal(await page.isChecked(`${hpvForm} [name="month_only"]`), true, 'month-only entry opens month-only');
        assert.equal(await page.inputValue(`${hpvForm} [name="event_month_m"]`), '04');
        assert.equal(await page.inputValue(`${hpvForm} [name="event_month_y"]`), '2023');
        assert.equal(await page.inputValue(`${hpvForm} [name="dose_no"]`), '1');
        await page.selectOption(`${hpvForm} [name="planned_doses"]`, '2');
        await page.fill(`${hpvForm} [name="place"]`, 'Puskesmas Kota');
        await page.click(`${hpvForm} [data-health-save]`);
        await until(page, () => !document.querySelector('[data-health-card="hpv_dosis"] [data-health-form]'));
        const put = patientCalls.find((c) => c.method === 'PUT');
        assert.ok(put && put.path === '/api/patient/health-events/31', 'edit sends PUT /api/patient/health-events/31');
        assert.deepEqual(put.body, { event_month: '2023-04', date_precision: 'month', kind: 'hpv_dosis', detail: { dose_no: 1, planned_doses: 2 }, place: 'Puskesmas Kota' });
        assert.ok((await cardText(page, 'hpv_dosis')).includes('Puskesmas Kota'), 'edited place shown');

        // Delete own KB entry (window.confirm accepted).
        await page.click('[data-health-delete="21"]');
        await until(page, () => !document.querySelector('[data-health-card="kb"]'));
        assert.ok(patientCalls.some((c) => c.method === 'DELETE' && c.path === '/api/patient/health-events/21'), 'delete sends DELETE /api/patient/health-events/21');
        await page.screenshot({ path: path.join(output, '3-patient-after-add-edit-delete.png'), fullPage: true });

        // KB card is now null: the "Tambah riwayat KB" row lets the patient record anyway.
        const addRow = '#gyn-cards-root [data-health-card="tambah"]';
        await page.waitForSelector(`${addRow} [data-health-add="kb"]`);
        assert.equal((await page.textContent(`${addRow} [data-health-add="kb"]`)).trim(), 'Tambah riwayat KB');
        assert.equal(await page.$(`${addRow} [data-health-add="skrining_serviks"]`) === null, true, 'no row button for a card that is shown');
        assert.equal(await page.$(`${addRow} [data-health-add="hpv_dosis"]`) === null, true, 'no row button for a card that is shown');
        await page.screenshot({ path: path.join(output, '3b-patient-add-row.png'), fullPage: true });
        await page.click(`${addRow} [data-health-add="kb"]`);
        const kbForm = `${addRow} [data-health-form]`;
        await page.waitForSelector(kbForm);
        assert.equal(await page.inputValue(`${kbForm} [name="kb_action"]`), 'kb_pasang');
        await page.fill(`${kbForm} [name="event_date"]`, '2026-05-01');
        await page.selectOption(`${kbForm} [name="device"]`, 'iud_hormonal_lain');
        assert.equal(await page.isVisible(`${kbForm} [name="life_years"]`), true, 'life years asked for IUD hormonal (lainnya)');
        await page.fill(`${kbForm} [name="life_years"]`, '6');
        const kbPostsBefore = patientCalls.filter((c) => c.method === 'POST').length;
        await page.click(`${kbForm} [data-health-save]`);
        await until(page, () => Boolean(document.querySelector('#gyn-cards-root [data-health-card="kb"]')) && !document.querySelector('#gyn-cards-root [data-health-card="tambah"]'));
        const kbPost = patientCalls.filter((c) => c.method === 'POST').slice(kbPostsBefore);
        assert.equal(kbPost.length, 1, 'exactly one POST from the row form');
        assert.deepEqual(kbPost[0].body, { event_date: '2026-05-01', date_precision: 'day', kind: 'kb_pasang', detail: { device: 'iud_hormonal_lain', life_years: 6 }, place: '' });
        // Ubah on that row opens with its own life years.
        const newKbId = await page.getAttribute('[data-health-card="kb"] [data-health-edit]', 'data-health-edit');
        await page.click(`[data-health-edit="${newKbId}"]`);
        const kbEdit = '[data-health-card="kb"] [data-health-form]';
        await page.waitForSelector(kbEdit);
        assert.equal(await page.inputValue(`${kbEdit} [name="life_years"]`), '6', 'edit form prefills life_years from the row');
        assert.equal(await page.isVisible(`${kbEdit} [name="life_years"]`), true);
        await page.click(`${kbEdit} [data-health-cancel]`);
        await until(page, () => !document.querySelector('[data-health-form]'));

        // Saved, but the redraw GET fails: the form must still close (no second POST possible).
        const postsBefore = patientCalls.filter((c) => c.method === 'POST').length;
        await page.click('[data-health-add="skrining_serviks"]');
        await page.waitForSelector(form);
        await page.fill(`${form} [name="event_date"]`, '2026-01-05');
        await page.selectOption(`${form} [name="method"]`, 'pap');
        await page.selectOption(`${form} [name="result"]`, 'tidak_tahu');
        failNextCardsGet = true;
        await page.click(`${form} [data-health-save]`);
        await page.waitForSelector('[data-health-card="skrining_serviks"] [data-health-saved]');
        assert.equal(await page.$(`${form}`) === null, true, 'the form is gone although the redraw failed');
        assert.equal(await page.$('[data-health-card="skrining_serviks"] [data-health-save]') === null, true, 'no Simpan left to press again');
        assert.equal(patientCalls.filter((c) => c.method === 'POST').length, postsBefore + 1, 'exactly one POST');
        assert.equal(failNextCardsGet, false, 'the redraw GET was attempted');
        await page.screenshot({ path: path.join(output, '4-patient-saved-redraw-failed.png'), fullPage: true });
        await page.close();

        // ===== 2. Staff card =====
        const sp = await context.newPage();
        sp.on('pageerror', (error) => errors.push(`staff: ${error.message}`));
        await sp.goto(`${base}/__fixture/staff-health-events.html`, { waitUntil: 'networkidle' });
        await until(sp, () => window.__ready === true);
        const staffText = () => sp.textContent('#health-events-card');
        const t1 = await staffText();
        for (const expected of ['Skrining, KB & Vaksin HPV', 'Skrining leher rahim', 'KB (IUD/implan)', 'Vaksin HPV',
            'Pap smear: Normal', 'Catatan staf: Catatan QA', 'IVA: Tidak tahu', 'Menurut pasien, Puskesmas', 'Dosis 1 dari 3',
            'Dari tagihan DRD1700', 'Pasang IUD']) {
            assert.ok(t1.includes(expected), `staff card misses "${expected}"`);
        }
        assert.ok((await sp.$('[data-he-action="confirm"][data-he-id="52"]')) !== null, 'patient row has Konfirmasi');
        assert.ok((await sp.$('[data-he-action="edit"][data-he-id="51"]')) !== null, 'staff row has Ubah');
        assert.equal(await sp.$('[data-he-action="edit"][data-he-id="52"]') === null, true, 'patient row has no Ubah');
        assert.ok(await overflow(sp) <= 0, 'staff fixture overflows horizontally');
        await sp.screenshot({ path: path.join(output, '5-staff-card.png'), fullPage: true });

        // Catat from the bill: date and visit of the bill, device family IUD only.
        await sp.click('[data-he-action="catat"][data-he-index="0"]');
        await sp.waitForSelector('#swal-stub #he-form');
        assert.equal(await sp.inputValue('#he-date'), '2026-12-01', 'Catat prefills the bill date');
        assert.equal(await sp.inputValue('#he-action'), 'pasang');
        const devices = await sp.$$eval('#he-device option', (opts) => opts.map((o) => o.value).filter(Boolean));
        assert.deepEqual(devices, ['iud_tembaga', 'iud_hormonal_52', 'iud_hormonal_lain'], 'only IUD devices for a "Pasang IUD" bill');
        await sp.click('#swal-confirm');
        assert.match(await sp.textContent('#swal-validation'), /Pilih jenis alat/);
        await sp.selectOption('#he-device', 'iud_tembaga');
        await sp.screenshot({ path: path.join(output, '6-staff-catat-form.png'), fullPage: true });
        await sp.click('#swal-confirm');
        await until(sp, () => !document.querySelector('[data-he-action="catat"]'));
        const catat = staffCalls.find((c) => c.method === 'POST' && c.path === '/api/health-events/patient/P2026000');
        assert.ok(catat, 'Catat posts the event');
        assert.deepEqual(catat.body, { mr_id: 'DRD1700', kind: 'kb_pasang', event_date: '2026-12-01', detail: { device: 'iud_tembaga', life_years: 10 } });
        assert.equal(catat.auth, 'Bearer staff-test-only');

        // Konfirmasi of the patient's "Tidak tahu" row: staff must pick a result.
        await sp.click('[data-he-action="confirm"][data-he-id="52"]');
        await sp.waitForSelector('#swal-stub #he-form');
        assert.equal(await sp.inputValue('#he-method'), 'iva');
        assert.equal(await sp.inputValue('#he-result'), '', 'a "Tidak tahu" result is left for staff to pick');
        await sp.click('#swal-confirm');
        assert.match(await sp.textContent('#swal-validation'), /Pilih hasil skrining/);
        assert.equal(staffCalls.filter((c) => c.path === '/api/health-events/52/confirm').length, 0, 'no confirm before a result is picked');
        await sp.selectOption('#he-result', 'normal');
        await sp.click('#swal-confirm');
        await until(sp, () => !document.querySelector('[data-he-action="confirm"][data-he-id="52"]'));
        const confirmCall = staffCalls.find((c) => c.path === '/api/health-events/52/confirm');
        assert.deepEqual(confirmCall.body, {
            patient_id: 'P2026000', mr_id: 'DRD1800', kind: 'skrining_serviks', event_date: '2026-11-03',
            detail: { method: 'iva', result: 'normal' }
        });
        assert.ok((await staffText()).includes('IVA: Normal'));

        // Konfirmasi of a month-only patient row: the day is left empty for staff to fill.
        await sp.click('[data-he-action="confirm"][data-he-id="53"]');
        await sp.waitForSelector('#swal-stub #he-form');
        assert.equal(await sp.inputValue('#he-date'), '', 'a month-only date is never turned into a day');
        assert.ok((await sp.textContent('#he-date-hint')).includes('Menurut pasien'));
        await sp.screenshot({ path: path.join(output, '7-staff-confirm-month.png'), fullPage: true });
        await sp.click('#swal-cancel');
        await until(sp, () => !document.getElementById('swal-stub'));
        assert.equal(staffCalls.filter((c) => c.path === '/api/health-events/53/confirm').length, 0, 'cancel sends nothing');
        const toasts = await sp.evaluate(() => window.__toasts);
        assert.deepEqual(toasts, ['success: Catatan tersimpan', 'success: Catatan dikonfirmasi']);
        await sp.screenshot({ path: path.join(output, '8-staff-card-after.png'), fullPage: true });
        await sp.close();

        assert.deepEqual(errors, []);
        console.log(`health-events browser check: OK (screenshots in ${output})`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((error) => { console.error(error); process.exit(1); });
