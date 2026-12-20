// Isolated browser check of "Wajib Lapor Persalinan" (birth-details-prompt.js opened by pregnancy-report-prompt.js)
// on the real patient page /album-usg.html, 390x844:
//   1. unknown outcome: no close control, Escape and the overlay do nothing, "Sudah melahirkan", form, summary,
//      "Ya, benar", thanks; the page reloads and asks nothing more;
//   2. known birth: only place and method, no outcome or date question;
//   3. the server answers 409: the stale message with "OK";
//   the floating chat tab (#patient-community-launcher) is hidden and cannot be tapped while the pop up is open.
// Local static server for public/, every API answer is made here, nothing reaches a real server.
//   CHROME_PATH=<chrome binary> node tests/browser/birth-details.cjs [output dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const output = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'birth-details-'));
fs.mkdirSync(output, { recursive: true });

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
function daysAgo(days) {
    const now = new Date();
    return ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
}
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
const STALE = 'Data kehamilan sudah berubah. Muat ulang halaman.';
const HPHT = daysAgo(300);
const BORN = daysAgo(25);

const UNKNOWN = {
    success: true, ask: true, kind: 'complete', hpht: HPHT, reason: null, pregnancy_id: 77,
    need: { outcome: true, ended_on: true, place: true, method: true },
    known: { ended_on: null, hpht: HPHT },
    label: 'Kehamilan dengan perkiraan lahir Oktober 2026'
};
const KNOWN_BIRTH = {
    success: true, ask: true, kind: 'complete', hpht: HPHT, reason: null, pregnancy_id: 78,
    need: { outcome: false, ended_on: false, place: true, method: true },
    known: { ended_on: BORN, hpht: HPHT },
    label: 'Kehamilan dengan perkiraan lahir Oktober 2026'
};
const NOTHING = { success: true, ask: false, kind: null, hpht: null, reason: null };

let statusAnswer = NOTHING;
let submitMode = 'ok';
const posts = [];
let statusCalls = 0;

const app = express();
app.use(express.json());
app.get('/api/patient/pregnancy-report/status', (req, res) => {
    statusCalls += 1;
    res.set('Cache-Control', 'no-store');
    res.json(statusAnswer);
});
app.post('/api/patient/pregnancy-report', (req, res) => {
    posts.push({ body: req.body, auth: req.get('authorization') });
    if (submitMode === '409') return res.status(409).json({ success: false, message: STALE });
    statusAnswer = NOTHING; // answered: the next status asks nothing
    return res.json({ success: true, completed: true });
});
// Shared page boot answers
app.get('/api/patients/portal-settings', (req, res) => res.json({
    success: true,
    settings: { nickname: 'Contoh', notification_sound: 'default' },
    data: { nickname: 'Contoh', notification_sound: 'default' }
}));
app.get('/api/patients/profile', (req, res) => res.json({ success: true, user: PROFILE }));
app.use('/api', (req, res) => res.json({ success: false, data: [], notifications: [], announcements: [], sessions: [], bookings: [], counts: {}, count: 0 }));
app.use(express.static(path.join(root, 'public')));

(async () => {
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const errors = [];
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
        // The page loads the socket.io client from a CDN; give it an inert stand-in (no network, no events).
        const SOCKET_STUB = 'window.io = function () { var s = { connected: false, active: false, auth: null,'
            + ' on: function () { return s; }, off: function () { return s; }, emit: function () { return s; },'
            + ' connect: function () { return s; }, disconnect: function () { return s; } }; return s; };';
        await context.route('**/*', (route) => {
            const url = route.request().url();
            if (url.startsWith(base)) return route.continue();
            if (/^https:\/\/cdn\.socket\.io\//.test(url)) return route.fulfill({ contentType: 'application/javascript', body: SOCKET_STUB });
            return route.abort();
        });
        await context.addInitScript((profile) => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('patient_user', JSON.stringify(profile));
            localStorage.setItem('patient_portal_settings', JSON.stringify({ nickname: 'Contoh', notification_sound: 'default' }));
        }, PROFILE);
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(error.message));
        const card = '[data-bdp="card"]';
        const cardText = () => page.textContent(card);
        const buttons = () => page.$$eval(`${card} button`, (list) => list.map((b) => b.textContent.trim()));
        const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        async function stillOpenAfterEscapeAndOverlay(label) {
            await page.keyboard.press('Escape');
            await page.mouse.click(4, 4); // the overlay covers the whole page; the card is centred
            await page.mouse.click(386, 840);
            await page.waitForTimeout(200);
            assert.ok(await page.$(card), `${label}: Escape / overlay click closed the prompt`);
        }
        // The floating chat tab of the portal (z-index 1040) must not be reachable around the mandatory pop up.
        async function chatLauncherBlocked(label) {
            const result = await page.evaluate(async () => {
                if (!document.getElementById('patient-community-launcher')) {
                    const link = document.createElement('link');
                    link.rel = 'stylesheet';
                    link.href = '/styles/patient-community-chat.css';
                    await new Promise((resolve) => { link.onload = resolve; link.onerror = resolve; document.head.appendChild(link); });
                    const tab = document.createElement('button');
                    tab.id = 'patient-community-launcher';
                    tab.type = 'button';
                    tab.textContent = 'Chat';
                    document.body.appendChild(tab);
                }
                const tab = document.getElementById('patient-community-launcher');
                const x = window.innerWidth - 8;
                const y = Math.round(window.innerHeight / 2);
                const hit = () => { const el = document.elementFromPoint(x, y); return Boolean(el && (el === tab || tab.contains(el))); };
                const open = { display: getComputedStyle(tab).display, hit: hit() };
                // Fixture check: without the pop up the same point is the chat tab.
                const overlay = document.querySelector('.ppr-overlay');
                overlay.classList.remove('ppr-overlay');
                const closed = { display: getComputedStyle(tab).display, hit: hit() };
                overlay.classList.add('ppr-overlay');
                return { open, closed };
            });
            assert.equal(result.closed.display, 'flex', `${label}: fixture launcher not shown without the pop up`);
            assert.equal(result.closed.hit, true, `${label}: fixture launcher not at the tested point`);
            assert.equal(result.open.display, 'none', `${label}: chat tab visible over the pop up`);
            assert.equal(result.open.hit, false, `${label}: chat tab can be tapped while the pop up is open`);
        }
        const noCloseControl = async (label) => {
            const list = await buttons();
            assert.ok(!list.some((t) => /tutup|lewati|nanti|batal|×|^x$/i.test(t)), `${label}: close-like button ${JSON.stringify(list)}`);
            assert.equal(await page.$(`${card} [aria-label*="utup"], ${card} .close, ${card} [data-dismiss]`), null, `${label}: close control`);
        };

        // ===== 1. Unknown outcome =====
        statusAnswer = UNKNOWN;
        await page.goto(`${base}/album-usg.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector(card);
        const t1 = await cardText();
        assert.ok(t1.includes('Lengkapi data persalinan'), 'title');
        assert.ok(t1.includes('Kehamilan dengan perkiraan lahir Oktober 2026'), 'label');
        assert.deepEqual(await buttons(), ['Sudah melahirkan', 'Keguguran', 'Hamil di luar kandungan']);
        assert.ok(!/unknown|lahir_hidup|tidak diketahui|data ini tidak sesuai/i.test(t1), `stored outcome or "tidak sesuai" shown: ${t1}`);
        await noCloseControl('choose');
        assert.ok(await overflow() <= 0, 'page overflows horizontally');
        await page.screenshot({ path: path.join(output, '1-unknown-choose.png') });
        await stillOpenAfterEscapeAndOverlay('choose');
        await chatLauncherBlocked('choose');

        await page.click('[data-bdp="answer-lahir"]');
        await page.waitForSelector(`${card} [data-bdp="ended_on"]`);
        assert.equal(await page.getAttribute('[data-bdp="ended_on"]', 'min'), HPHT, 'date min = HPHT');
        assert.equal(await page.getAttribute('[data-bdp="ended_on"]', 'max'), daysAgo(0), 'date max = today');
        await page.click('[data-bdp="next"]');
        assert.equal((await page.textContent('[data-bdp="error"]')).trim(), 'Tanggal lahir wajib diisi.');
        assert.equal(posts.length, 0, 'an incomplete form must not call the API');
        await page.fill('[data-bdp="ended_on"]', BORN);
        await page.fill('[data-bdp="place"]', 'RSIA Contoh');
        await page.click('[data-bdp="next"]');
        assert.equal((await page.textContent('[data-bdp="error"]')).trim(), 'Pilih cara persalinan.');
        await page.click('[data-bdp="delivery-sc"]');
        assert.equal(await page.getAttribute('[data-bdp="delivery-sc"]', 'aria-pressed'), 'true');
        assert.equal(await page.inputValue('[data-bdp="place"]'), 'RSIA Contoh', 'place kept after choosing a method');
        await noCloseControl('form');
        await page.screenshot({ path: path.join(output, '2-unknown-form.png') });
        await stillOpenAfterEscapeAndOverlay('form');
        await page.click('[data-bdp="next"]');
        await page.waitForSelector('[data-bdp="summary"]');
        const summary1 = await page.textContent('[data-bdp="summary"]');
        for (const expected of ['Sudah melahirkan', 'RSIA Contoh', 'SC (Caesar)']) assert.ok(summary1.includes(expected), `summary misses ${expected}: ${summary1}`);
        await noCloseControl('summary');
        await page.screenshot({ path: path.join(output, '3-unknown-summary.png') });
        await stillOpenAfterEscapeAndOverlay('summary');
        await page.click('[data-bdp="confirm"]');
        await page.waitForSelector('[data-bdp="done"]');
        assert.equal((await page.textContent('[data-bdp="done"]')).trim(), 'Terima kasih, Ibu. Data sudah kami terima.');
        assert.equal(posts.length, 1, 'exactly one POST');
        assert.deepEqual(posts[0].body, { kind: 'complete', pregnancy_id: 77, answer: 'lahir', ended_on: BORN, place: 'RSIA Contoh', delivery: 'sc' });
        assert.equal(posts[0].auth, 'Bearer test-only');
        await page.screenshot({ path: path.join(output, '4-unknown-thanks.png') });
        const statusBefore = statusCalls;
        await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click('[data-bdp="close"]')]);
        await until(page, () => document.readyState === 'complete');
        await page.waitForTimeout(500);
        assert.ok(statusCalls > statusBefore, 'status asked again after the reload');
        assert.equal(await page.$(card), null, 'nothing asked after the answer');
        assert.equal(await page.$('.ppr-overlay'), null, 'no overlay left');

        // ===== 2. Known birth: only place and method =====
        statusAnswer = KNOWN_BIRTH;
        await page.goto(`${base}/album-usg.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector(card);
        const t2 = await cardText();
        assert.ok(t2.includes('Tempat dan cara persalinan'), 'section title for a known outcome');
        assert.equal(await page.$('[data-bdp^="answer-"]'), null, 'no outcome question');
        assert.equal(await page.$('[data-bdp="ended_on"]'), null, 'no date question');
        assert.equal(await page.$('[data-bdp="back"]'), null, 'no Kembali without a choose step');
        assert.ok(!/lahir_hidup|Sudah melahirkan|Keguguran/.test(t2), `outcome named: ${t2}`);
        await noCloseControl('known');
        await page.click('[data-bdp="next"]');
        assert.equal((await page.textContent('[data-bdp="error"]')).trim(), 'Tempat bersalin wajib diisi.');
        await page.fill('[data-bdp="place"]', 'Bidan Sari');
        await page.click('[data-bdp="delivery-normal"]');
        await page.screenshot({ path: path.join(output, '5-known-form.png') });
        await stillOpenAfterEscapeAndOverlay('known');
        await chatLauncherBlocked('known');
        await page.click('[data-bdp="next"]');
        await page.waitForSelector('[data-bdp="summary"]');
        const summary2 = await page.textContent('[data-bdp="summary"]');
        assert.ok(summary2.includes('Bidan Sari') && summary2.includes('Normal') && !summary2.includes('Jawaban'), summary2);
        await page.click('[data-bdp="confirm"]');
        await page.waitForSelector('[data-bdp="done"]');
        assert.equal(posts.length, 2);
        assert.deepEqual(posts[1].body, { kind: 'complete', pregnancy_id: 78, place: 'Bidan Sari', delivery: 'normal' });
        await page.screenshot({ path: path.join(output, '6-known-thanks.png') });

        // ===== 3. Server answers 409 =====
        statusAnswer = KNOWN_BIRTH;
        submitMode = '409';
        await page.goto(`${base}/album-usg.html`, { waitUntil: 'networkidle' });
        await page.waitForSelector(card);
        await page.fill('[data-bdp="place"]', 'RS Lain');
        await page.click('[data-bdp="delivery-vakum"]');
        await page.click('[data-bdp="next"]');
        await page.waitForSelector('[data-bdp="summary"]');
        await page.click('[data-bdp="confirm"]');
        await page.waitForSelector('[data-bdp="done"]');
        assert.equal((await page.textContent('[data-bdp="done"]')).trim(), STALE);
        assert.deepEqual(await buttons(), ['OK']);
        assert.ok(await page.$('[data-bdp="reload"]'), 'OK reloads the page');
        assert.equal(posts.length, 3);
        assert.deepEqual(posts[2].body, { kind: 'complete', pregnancy_id: 78, place: 'RS Lain', delivery: 'vakum' });
        await stillOpenAfterEscapeAndOverlay('409');
        await page.screenshot({ path: path.join(output, '7-stale-409.png') });

        assert.deepEqual(errors, []);
        console.log(`birth-details browser check: OK (screenshots in ${output})`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((error) => { console.error(error); process.exit(1); });
