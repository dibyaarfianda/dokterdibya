// A patient who never closes the portal: she leaves a page open, a new version is released, she comes back.
// Real pages, invented API answers.   CHROME_PATH=<chrome binary> node tests/browser/portal-fresh.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../../public');
const PAGES = fs.readFileSync(path.join(__dirname, '../unit/PortalFresh.test.js'), 'utf8')
    .match(/const PAGES = \[([\s\S]*?)\]/)[1].match(/'([^']+)'/g).map(name => name.slice(1, -1));
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const profile = { id: 'P1', fullname: 'Ny. Contoh', email: 'contoh@example.test', phone: '6281200000000', birth_date: '1990-07-05', intake_completed: true };

(async () => {
    let released = null; // the version on the server, when newer than the page
    const app = express();
    app.get('/sw.js', (_req, res) => res.type('js').send(released ? sw.replace(/CACHE_VERSION = '[^']+'/, `CACHE_VERSION = '${released}'`) : sw));
    app.get('/api/patients/profile', (_req, res) => res.json({ user: profile }));
    app.use('/api', (_req, res) => res.json({ success: true, data: null, enabled: false, items: [] }));
    app.use(express.static(root));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });

    const visit = async (name) => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
        await context.addInitScript((user) => {
            localStorage.setItem('vps_auth_token', 'test-only');
            localStorage.setItem('patient_user', JSON.stringify(user));
            let away = false;
            Object.defineProperty(document, 'hidden', { get: () => away });
            Object.defineProperty(document, 'visibilityState', { get: () => (away ? 'hidden' : 'visible') });
            window.__leave = (value) => { away = value; document.dispatchEvent(new Event('visibilitychange')); };
        }, profile);
        const page = await context.newPage();
        page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
        let loads = 0;
        page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads += 1; });
        await page.goto(`${base}/${name}.html`);
        await page.waitForTimeout(1500);
        assert.ok(page.url().includes(`/${name}.html`), `${name} went to ${page.url()}`);
        const comeBack = async () => {
            const before = loads;
            await page.evaluate(() => { window.__leave(true); window.__leave(false); });
            await page.waitForTimeout(1200);
            return loads - before;
        };
        return { page, comeBack, loads: () => loads, close: () => context.close() };
    };

    const cases = {
        'nothing new: the page is left alone': async () => {
            const { comeBack, close } = await visit('riwayat-kunjungan');
            assert.equal(await comeBack(), 0);
            await close();
        }
    };
    const later = {
        'no loop while the server still hands out the old page': async () => {
            const { comeBack, close } = await visit('hasil-lab');
            assert.equal(await comeBack(), 1);
            assert.equal(await comeBack(), 0);
            await close();
        },
        'open Profil window: not taken away, the new version arrives once she closes it': async () => {
            const { page, comeBack, loads, close } = await visit('patient-menu');
            await page.evaluate(() => document.querySelector('#user-avatar').click());
            await page.waitForTimeout(700);
            assert.equal(await comeBack(), 0);
            await page.evaluate(() => document.querySelector('.shell-profile-grid').click());
            await page.waitForTimeout(2000);
            assert.equal(loads(), 1);
            await page.evaluate(() => document.querySelector('.shell-modal-actions [data-shell-action="close-modal"]').click());
            await page.waitForTimeout(2800);
            assert.equal(loads(), 2);
            await close();
        },
        'typed text: not lost': async () => {
            const { page, comeBack, close } = await visit('riwayat-kunjungan');
            await page.evaluate(() => { const box = document.createElement('textarea'); document.body.prepend(box); box.value = 'Keluhan saya'; });
            assert.equal(await comeBack(), 0);
            await close();
        },
        'camera for a photo: not lost': async () => {
            const { page, comeBack, close } = await visit('patient-menu');
            await page.evaluate(() => { const box = document.createElement('input'); box.type = 'file'; document.body.append(box); box.click(); });
            assert.equal(await comeBack(), 0);
            await close();
        }
    };
    for (const name of PAGES) {
        later[`${name}: the new version arrives`] = async () => {
            const { page, comeBack, close } = await visit(name);
            const loads = await comeBack();
            if (loads !== 1) {
                console.log(name, await page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[class*="modal"].active,[class*="sheet"].active')]
                    .filter(n => n.getClientRects().length).map(n => `${n.id}.${n.className} ${JSON.stringify(n.getBoundingClientRect())}`)));
            }
            assert.equal(loads, 1);
            await close();
        };
    }

    let failed = 0;
    const run = async (list) => {
        const waiting = Object.entries(list);
        await Promise.all(Array.from({ length: 6 }, async () => {
            for (let next = waiting.shift(); next; next = waiting.shift()) {
                try { await next[1](); console.log('ok  ', next[0]); } catch (error) { failed += 1; console.log('FAIL', next[0], error.message.split('\n')[0]); }
            }
        }));
    };
    try {
        await run(cases);
        released = 'newer-version';
        await run(later);
    } finally {
        await browser.close();
        server.close();
    }
    if (failed) process.exit(1);
    console.log('OK');
})().catch((error) => { console.error(error); process.exit(1); });
