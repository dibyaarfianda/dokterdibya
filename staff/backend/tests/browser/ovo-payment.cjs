// Isolated browser check of "Bayar dengan OVO" (spec 2026-12-21): bill modal -> pay page -> Duitku page (a local
// stand-in) -> back -> paid. Local static server, every API answer is made here, nothing reaches a real server.
//   CHROME_PATH=<chrome binary> node tests/browser/ovo-payment.cjs [output dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-'));
fs.mkdirSync(output, { recursive: true });
const PAY_PAGE = 'https://passport.duitku.com/ovo-test';
const METHODS = [{ key: 'qris', label: 'QRIS', type: 'qris' }, { key: 'ovo', label: 'OVO', type: 'ewallet' }, { key: 'va_bni', label: 'VA BNI', type: 'va' }];

let order = null;
let offered = METHODS;
const calls = [];
const bill = () => ({
    mr_id: 'DRD0001', status: order && order.status === 'paid' ? 'paid' : 'confirmed', total_idr: 155000,
    items: [{ name: 'Biaya Admin', quantity: 1, total_idr: 155000 }], saldo_used_idr: 0, amount_due_idr: 155000,
    va_allowed: !(order && order.status === 'paid'), va_reason: order && order.status === 'paid' ? 'paid' : null, open_order: order && order.status === 'pending' ? order : null, paid_order: null
});
function makeOrder(kind, method) {
    return {
        order_ref: 'DPK-1', kind, plan_code: 'kehamilan', mr_id: 'DRD0001', category_label: 'Tagihan', amount_idr: 155000, credit_idr: 155000,
        payment_method: method, method_label: 'OVO', method_type: 'ewallet', method_interbank: null, status: 'pending', va_number: null,
        qr_string: null, payment_url: PAY_PAGE, expires_at: new Date(Date.now() + 3600000).toISOString(), paid_at: null
    };
}

const app = express();
app.use(express.json());
const P = '/api/patient/checkup-prepay';
app.get(P + '/status', (req, res) => res.json({ success: true, availability: { available: true, mode: 'live' }, topup: { available: false }, estimates: [], balances: [], orders: [], payment_methods: offered }));
app.get(P + '/bill/DRD0001', (req, res) => res.json({ success: true, available: true, bill: bill(), methods: offered }));
app.post(P + '/bill/DRD0001/checkout', (req, res) => { calls.push(req.body); order = makeOrder('clinic_bill', req.body.payment_method); res.status(201).json({ success: true, order }); });
app.get(P + '/orders/DPK-1', (req, res) => res.json({ success: true, order }));
app.get('/api/patient/visits/DRD0001/bill', (req, res) => res.json({ success: true, mr_id: 'DRD0001', main: bill(), additional: [] }));
app.get('/api/patient/visits', (req, res) => res.json({ success: true, data: [], visits: [] }));
app.get('/api/patient/premium/plans', (req, res) => res.json({ success: true, plans: [{ code: 'kehamilan', name: 'Paket Kehamilan', price_idr: 155000, duration_days: 270 }], payment_methods: offered }));
app.get('/api/patient/premium/status', (req, res) => res.json({ success: true, package: { active: false }, orders: [] }));
app.post('/api/patient/premium/checkout', (req, res) => { calls.push(req.body); order = makeOrder('premium', req.body.payment_method); res.status(201).json({ success: true, order }); });
app.get('/api/patient/premium/orders/DPK-1', (req, res) => res.json({ success: true, order }));
app.use('/api', (req, res) => res.json({ success: true, data: [] }));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
        await context.route('**/*', route => {
            const url = route.request().url();
            if (url.startsWith(base)) return route.continue();
            if (url.startsWith(PAY_PAGE)) return route.fulfill({ contentType: 'text/html', body: '<h1>Duitku OVO</h1>' });
            return route.abort();
        });
        await context.addInitScript(() => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('patient_user', JSON.stringify({ id: 'P1', full_name: 'Ny. Contoh', intake_completed: true }));
        });
        const errors = [];
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        const closeTour = () => page.evaluate(() => { if (window.GuidedTour && window.GuidedTour.isOpen()) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

        // 1. Bill modal: OVO is a choice of its own and opens the pay page with that method.
        await page.goto(base + '/riwayat-kunjungan.html?tagihan=DRD0001');
        await page.waitForSelector('[data-cbm="pay"]', { timeout: 10000 });
        await page.waitForTimeout(700); await closeTour();
        await page.evaluate(() => document.querySelector('[data-cbm="pay"]').click());
        await page.waitForSelector('[data-cbm="ovo"]', { timeout: 10000 });
        await page.waitForTimeout(700); await closeTour();
        await page.screenshot({ path: path.join(output, '1-pilihan.png') });
        await page.evaluate(() => document.querySelector('[data-cbm="ovo"]').click());

        // 2. Pay page: one order, a button to the payment page.
        await page.waitForSelector('#pm-ewallet', { timeout: 10000 });
        assert.deepEqual(calls, [{ payment_method: 'ovo' }]);
        assert.equal(await page.getAttribute('#pm-ewallet', 'href'), PAY_PAGE);
        await page.waitForTimeout(700);
        await page.screenshot({ path: path.join(output, '2-tur.png') });
        await closeTour();
        const look = await page.$eval('#pm-ewallet', el => { const s = getComputedStyle(el); return { color: s.color, background: s.backgroundColor, decoration: s.textDecorationLine }; });
        console.log('button', look);
        assert.notEqual(look.color, look.background);
        assert.ok(!(await page.textContent('#prepay-app')).includes('virtual account'));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.screenshot({ path: path.join(output, '3-bayar.png'), fullPage: true });

        // 3. To the payment page, pay, browser back: the page notices by itself.
        await page.evaluate(() => document.getElementById('pm-ewallet').click());
        await page.waitForURL(PAY_PAGE + '**');
        order = { ...order, status: 'paid', payment_url: null, paid_at: new Date().toISOString() };
        await page.goBack();
        await page.waitForFunction(() => /lunas|berhasil/i.test(document.getElementById('prepay-app').textContent), null, { timeout: 15000 });

        // 4. Premium package.
        order = null;
        await page.goto(base + '/paket-premium.html');
        await page.waitForSelector('[data-action="method"][data-key="ovo"]');
        await page.evaluate(() => document.querySelector('[data-action="method"][data-key="ovo"]').click());
        await page.evaluate(() => document.querySelector('[data-action="checkout"]').click());
        await page.waitForSelector('#pm-ewallet', { timeout: 10000 });
        await page.screenshot({ path: path.join(output, '4-premium.png') });

        // 5. Closed: no trace of OVO.
        offered = METHODS.filter(method => method.key !== 'ovo');
        order = null;
        await page.goto(base + '/riwayat-kunjungan.html?tagihan=DRD0001');
        await page.waitForSelector('[data-cbm="pay"]', { timeout: 10000 });
        await page.evaluate(() => document.querySelector('[data-cbm="pay"]').click());
        await page.waitForSelector('[data-cbm="qris"]', { timeout: 10000 });
        assert.equal(await page.$('[data-cbm="ovo"]') === null, true);
        assert.deepEqual(errors, []);
        console.log('OK', output);
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
