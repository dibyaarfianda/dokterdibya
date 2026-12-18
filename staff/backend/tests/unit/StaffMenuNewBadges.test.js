const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const repoRoot = path.resolve(__dirname, '../../../..');
const html = fs.readFileSync(path.join(repoRoot, 'staff/public/index-adminlte.html'), 'utf8');
const sidebar = html.match(/<aside class="main-sidebar[\s\S]*?<\/aside>/)?.[0];
const shellCss = fs.readFileSync(path.join(repoRoot, 'staff/public/styles/staff-shell.css'), 'utf8');
const moduleSource = fs.readFileSync(path.join(repoRoot, 'staff/public/scripts/shell/menu-new-badges.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '');

describe('global sidebar "new" red dots', () => {
    let browser;
    let page;

    beforeAll(async () => {
        browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    });

    afterAll(async () => {
        await browser?.close();
    });

    beforeEach(async () => {
        page = await browser.newPage();
        await page.setViewport({ width: 1440, height: 900 });
        await page.setContent(`<body class="sidebar-mini">${sidebar}
            <div id="mobile-action-bar"><button id="mobile-btn-more"><span class="icon-wrapper"><span class="staff-new-dot" data-menu-dot="more" hidden></span></span></button></div>
        </body>`);
        await page.addStyleTag({ content: '.d-none,[hidden]{display:none!important}' });
        await page.addStyleTag({ content: shellCss });
        await page.evaluate(() => {
            document.querySelectorAll('.d-none').forEach(el => el.classList.remove('d-none'));
            window.__requests = [];
            window.__badges = { 'nav-tanya-dokter': true, 'nav-staff-payroll': true, 'nav-dashboard': false, 'nav-voting': true };
            window.staffApiRequest = async (url, options = {}) => {
                window.__requests.push({ url, method: options.method || 'GET', body: options.body || null });
                if (url.startsWith('/api/staff-menu-badges/seen')) return { success: true };
                return { success: true, badges: { ...window.__badges } };
            };
            window.currentStaffUser = { id: 'staff-1' };
            window.__jobs = new Map();
            window.staffPollingCoordinator = {
                register: (key, options) => window.__jobs.set(key, options),
                trigger: key => window.__jobs.get(key)?.run({})
            };
            window.staffMobileQuickMenu = { moreItems: () => [{ navId: 'nav-voting' }] };
        });
        await page.addScriptTag({ content: `(function(){ const staffApiRequest = (...a) => window.staffApiRequest(...a);\n${moduleSource}\n})();` });
    });

    afterEach(async () => {
        await page?.close();
    });

    const dotVisible = id => page.evaluate(key => {
        const dot = document.querySelector(`#${key} > .nav-link > .staff-new-dot`);
        return Boolean(dot) && !dot.hidden && getComputedStyle(dot).display !== 'none';
    }, id);

    test('every sidebar menu gets a dot slot; new menus light up after refresh', async () => {
        const counts = await page.evaluate(async () => {
            window.staffMenuNewBadges.init();
            await window.__jobs.get('staff-menu-new-dots').run({});
            const items = [...document.querySelectorAll('.nav-sidebar li.nav-item[id]')];
            return {
                items: items.length,
                withDot: items.filter(item => item.querySelector(':scope > .nav-link > .staff-new-dot')).length
            };
        });
        expect(counts.items).toBeGreaterThan(40);
        expect(counts.withDot).toBe(counts.items);
        expect(await dotVisible('nav-tanya-dokter')).toBe(true);
        expect(await dotVisible('nav-dashboard')).toBe(false);
        // Gajian is a plain menu now (no Private treeview parent).
        expect(await dotVisible('nav-staff-payroll')).toBe(true);
        // Old numeric badges are gone from the sidebar.
        expect(await page.$('#badge-tanya-dokter, #support-chat-badge, #badge-klinik-private, [data-conversation-badge]')).toBeNull();
    });

    test('opening a page hides its dot and records it as seen for this staff', async () => {
        await page.evaluate(async () => {
            window.staffMenuNewBadges.init();
            await window.__jobs.get('staff-menu-new-dots').run({});
            document.querySelector('#nav-tanya-dokter > .nav-link').classList.add('active');
        });
        await page.waitForFunction(() => window.__requests.some(r => r.url === '/api/staff-menu-badges/seen'));
        expect(await dotVisible('nav-tanya-dokter')).toBe(false);
        const seen = await page.evaluate(() => window.__requests.filter(r => r.method === 'POST').map(r => JSON.parse(r.body).navKey));
        expect(seen).toEqual(['nav-tanya-dokter']);

        // Server still reports "new" on the next poll while the page is open: stays hidden.
        await page.evaluate(async () => { await window.__jobs.get('staff-menu-new-dots').run({}); });
        expect(await dotVisible('nav-tanya-dokter')).toBe(false);
    });

    test('the mobile "Lainnya" button shows a dot when a hidden menu has one', async () => {
        const hidden = await page.evaluate(async () => {
            window.staffMenuNewBadges.init();
            await window.__jobs.get('staff-menu-new-dots').run({});
            return document.querySelector('[data-menu-dot="more"]').hidden;
        });
        expect(hidden).toBe(false);
    });

    describe('families and tabs', () => {
        const familiesPath = path.join(repoRoot, 'staff/public/scripts/shell/menu-families.js');

        beforeEach(async () => {
            await page.addScriptTag({ path: familiesPath });
            await page.evaluate(() => {
                // Tab bar buttons are plain mirrors of the member id.
                document.body.insertAdjacentHTML('beforeend',
                    '<nav id="staff-family-tabs"><button><span class="staff-new-dot" data-menu-dot="nav-support-chat" hidden></span></button></nav>');
                window.staffMenuNewBadges.init();
            });
        });

        const refreshWith = badges => page.evaluate(async value => {
            window.__badges = value;
            await window.__jobs.get('staff-menu-new-dots').run({});
        }, badges);

        const mirrors = () => page.evaluate(() => ({
            family: document.querySelector('[data-menu-dot="family:percakapan"]').hidden,
            tab: document.querySelector('#staff-family-tabs [data-menu-dot="nav-support-chat"]').hidden
        }));

        test('family dot follows any visible member', async () => {
            await refreshWith({ 'nav-support-chat': true });
            expect(await mirrors()).toEqual({ family: false, tab: false });
        });

        test('opening the tab clears tab and family dot', async () => {
            await refreshWith({ 'nav-support-chat': true });
            await page.evaluate(() => document.querySelector('#nav-support-chat > .nav-link').classList.add('active'));
            await page.waitForFunction(() => document.querySelector('[data-menu-dot="family:percakapan"]').hidden);
            expect(await mirrors()).toEqual({ family: true, tab: true });
        });

        test("a hidden member's dot never lights its family", async () => {
            await page.evaluate(() => document.getElementById('nav-support-chat').classList.add('d-none'));
            await refreshWith({ 'nav-support-chat': true });
            expect((await mirrors()).family).toBe(true);
        });

        test('Lainnya reads navIds of a grouped entry', async () => {
            await page.evaluate(() => {
                window.staffMobileQuickMenu = { moreItems: () => [{ navIds: ['nav-support-chat', 'nav-voting'] }] };
            });
            await refreshWith({ 'nav-support-chat': true });
            expect(await page.evaluate(() => document.querySelector('[data-menu-dot="more"]').hidden)).toBe(false);
        });

        test('tab dots appear when the tab bar is built after moving into the family', async () => {
            await page.evaluate(() => {
                document.getElementById('staff-family-tabs').remove();
                document.body.insertAdjacentHTML('beforeend', '<div class="content-wrapper"></div>');
            });
            await refreshWith({ 'nav-support-chat': true });
            await page.evaluate(() => {
                document.querySelector('#nav-tanya-dokter > .nav-link').classList.add('active');
            });
            // The nav-link class change runs apply() first; the families observer builds the bar a tick later.
            await page.waitForFunction(() => {
                const dot = document.querySelector('#staff-family-tabs [data-menu-dot="nav-support-chat"]');
                return dot && !dot.hidden;
            });
        });

        test('families changing re-applies the dots', async () => {
            await refreshWith({ 'nav-support-chat': true });
            await page.evaluate(() => {
                document.getElementById('nav-support-chat').classList.add('d-none');
                window.dispatchEvent(new CustomEvent('staff:menu-families-changed'));
            });
            expect((await mirrors()).family).toBe(true);
        });
    });
});
