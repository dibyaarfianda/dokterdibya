const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const repoRoot = path.resolve(__dirname, '../../../..');
const shellDir = path.join(repoRoot, 'staff/public/scripts/shell');
const html = fs.readFileSync(path.join(repoRoot, 'staff/public/index-adminlte.html'), 'utf8');
const sidebar = html.match(/<aside class="main-sidebar[\s\S]*?<\/aside>/)?.[0];
const shellCss = fs.readFileSync(path.join(repoRoot, 'staff/public/styles/staff-shell.css'), 'utf8');
const groupsPath = path.join(shellDir, 'menu-groups.js');
const familiesPath = path.join(shellDir, 'menu-families.js');
const accountAccessSource = fs.readFileSync(path.join(shellDir, 'account-access.js'), 'utf8');
const stockOpnameNavSource = fs.readFileSync(path.join(shellDir, 'stock-opname-nav.js'), 'utf8');
const whatsappNavSource = fs.readFileSync(path.join(shellDir, 'whatsapp-inbox-nav.js'), 'utf8');

const SETTLE_MS = 200;

describe('staff menu families in the sidebar', () => {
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
        await page.setContent(`<body class="sidebar-mini"><div id="content-drug-audit"></div>${sidebar}</body>`);
        await page.addStyleTag({ content: '.d-none,[hidden]{display:none!important}' });
        await page.addStyleTag({ content: shellCss });
        await page.evaluate(() => {
            // about:blank has no usable localStorage; stand in with an in-memory one.
            const store = new Map();
            const stub = {
                getItem: key => (store.has(key) ? store.get(key) : null),
                setItem: (key, value) => store.set(key, String(value)),
                removeItem: key => store.delete(key)
            };
            Object.defineProperty(window, 'localStorage', { configurable: true, value: stub });
            window.__clicked = [];
            window.__familyEvents = 0;
            window.addEventListener('staff:menu-families-changed', () => { window.__familyEvents += 1; });
            // AdminLTE's treeview: a delegated document click toggles the parent of a link with a nested list.
            document.addEventListener('click', event => {
                const link = event.target.closest('[data-widget="treeview"] .nav-link');
                if (!link) return;
                const parent = link.parentElement;
                if (parent.querySelector(':scope > .nav-treeview')) parent.classList.toggle('menu-open');
            });
        });
        await page.addScriptTag({
            type: 'module',
            content: `${accountAccessSource}\nwindow.staffAccountAccess = { applyAccountAccess, syncSidebarHeaders, hasNoGrantedAccess, isAccountMode };`
        });
        await page.waitForFunction(() => Boolean(window.staffAccountAccess));
        await page.addScriptTag({ path: groupsPath });
        await page.addScriptTag({ path: familiesPath });
        await page.evaluate(() => {
            // Record which member link a family click opens (and keep the click from navigating).
            document.addEventListener('click', event => {
                const link = event.target.closest('li.nav-item[id] > .nav-link');
                if (!link) return;
                event.preventDefault();
                window.__clicked.push(link.parentElement.id);
            });
        });
    });

    afterEach(async () => {
        await page?.close();
    });

    const settle = () => new Promise(resolve => setTimeout(resolve, SETTLE_MS));

    async function asDoctor() {
        await page.evaluate(() => {
            window.currentStaffUser = { id: 7, role_id: 1, is_doctor_protected: true };
            document.querySelectorAll('.dokter-only,.doctor-role-only').forEach(item => {
                item.classList.remove('d-none');
                item.removeAttribute('hidden');
            });
        });
        await settle();
    }

    async function asLimitedStaff(navigation) {
        await page.evaluate(nav => {
            window.currentStaffUser = { id: 21, role_id: 25, permissions: ['x.view'], navigation: nav };
            window.staffAccountAccess.applyAccountAccess(window.currentStaffUser);
        }, navigation);
        await settle();
    }

    const familyState = key => page.evaluate(familyKey => {
        const family = document.querySelector(`li.staff-menu-family[data-family="${familyKey}"]`);
        if (!family) return null;
        return {
            hidden: family.hidden,
            id: family.id,
            label: family.querySelector(':scope > .staff-menu-family-link > p')?.textContent.trim(),
            icon: family.querySelector(':scope > .staff-menu-family-link > .nav-icon')?.className,
            dot: family.querySelector(':scope > .staff-menu-family-link > .staff-new-dot')?.dataset.menuDot,
            members: [...family.querySelectorAll(':scope > ul.staff-menu-family-members > li')].map(li => li.id),
            visible: window.staffMenuFamilies.visibleMemberIds(familyKey)
        };
    }, key);

    const visibleHeaders = () => page.evaluate(() => [...document.querySelectorAll('.nav-sidebar > .nav-header')]
        .filter(header => getComputedStyle(header).display !== 'none')
        .map(header => header.textContent.trim()));

    test('members keep their ids and are nested under their family', async () => {
        const before = await page.evaluate(() => [...document.querySelectorAll('.nav-sidebar .nav-item[id]')].map(li => li.id).sort());
        await asDoctor();
        const result = await page.evaluate(() => ({
            ids: [...document.querySelectorAll('.nav-sidebar .nav-item[id]')].map(li => li.id).sort(),
            families: [...document.querySelectorAll('.nav-sidebar > li.nav-item.staff-menu-family')].map(li => li.dataset.family),
            familyIds: [...document.querySelectorAll('.staff-menu-family')].map(li => li.id),
            pasienAfter: document.querySelector('[data-family="pasien"]').previousElementSibling.textContent.trim(),
            api: Object.keys(window.staffMenuFamilies).sort()
        }));
        expect(result.ids).toEqual(before);
        expect(result.families).toEqual(['rumah-sakit', 'jadwal', 'pasien', 'percakapan', 'konten', 'kelahiran', 'obat', 'aktivitas']);
        expect(result.familyIds.every(id => id === '')).toBe(true);
        expect(result.pasienAfter).toBe('PASIEN');
        expect(result.api).toEqual(expect.arrayContaining(['FAMILIES', 'familyOf', 'visibleMemberIds', 'open', 'sync']));
        expect(await familyState('percakapan')).toEqual({
            hidden: false,
            id: '',
            label: 'Percakapan',
            icon: 'nav-icon fas fa-comments',
            dot: 'family:percakapan',
            members: ['nav-tanya-dokter', 'nav-support-chat', 'nav-community-chat', 'nav-patient-inbox'],
            visible: ['nav-tanya-dokter', 'nav-support-chat', 'nav-community-chat', 'nav-patient-inbox']
        });
        expect((await familyState('obat')).members).toEqual(['management-nav-kelola-obat', 'management-nav-kelola-supplier', 'nav-template-resep']);
        expect((await familyState('rumah-sakit')).members).toEqual(['nav-rsia-melinda', 'nav-rsud-gambiran', 'nav-rs-bhayangkara']);
    });

    test('limited staff: one visible member collapses to that page', async () => {
        await asLimitedStaff(['nav-dashboard', 'nav-perhatian-khusus']);
        const pasien = await familyState('pasien');
        expect(pasien.hidden).toBe(false);
        expect(pasien.label).toBe('Perhatian Khusus');
        expect(pasien.icon).toContain('fa-exclamation-circle');
        expect(pasien.visible).toEqual(['nav-perhatian-khusus']);
        await page.click('[data-family="pasien"] > .staff-menu-family-link');
        expect(await page.evaluate(() => window.__clicked)).toEqual(['nav-perhatian-khusus']);
    });

    test('no visible member hides the family and empty headers', async () => {
        await asLimitedStaff(['nav-kelola-pasien', 'nav-pasien-baru']);
        const pasien = await familyState('pasien');
        expect(pasien.hidden).toBe(false);
        expect(pasien.label).toBe('Pasien');
        expect(pasien.visible).toEqual(['nav-kelola-pasien', 'nav-pasien-baru']);
        for (const key of ['rumah-sakit', 'jadwal', 'percakapan', 'konten', 'kelahiran', 'obat', 'aktivitas']) {
            expect((await familyState(key)).hidden).toBe(true);
        }
        expect(await visibleHeaders()).toEqual(['PASIEN']);
    });

    test('access change re-syncs', async () => {
        await asLimitedStaff(['nav-tanya-dokter']);
        expect((await familyState('percakapan')).label).toBe('Tanya Dokter');
        await page.evaluate(() => {
            const detail = { permissions: ['x.view'], navigation: ['nav-tanya-dokter', 'nav-support-chat'], mode: 'account' };
            window.staffAccountAccess.applyAccountAccess(window.currentStaffUser, detail);
            window.dispatchEvent(new CustomEvent('staff:access-changed', { detail }));
        });
        await settle();
        const percakapan = await familyState('percakapan');
        expect(percakapan.label).toBe('Percakapan');
        expect(percakapan.icon).toBe('nav-icon fas fa-comments');
        expect(percakapan.visible).toEqual(['nav-tanya-dokter', 'nav-support-chat']);
        expect(await visibleHeaders()).toEqual(['PERCAKAPAN']);
    });

    test('family click opens the last used tab, else the first', async () => {
        await asDoctor();
        await page.click('[data-family="percakapan"] > .staff-menu-family-link');
        await page.evaluate(() => {
            const link = document.querySelector('#nav-community-chat > .nav-link');
            link.classList.add('active');
        });
        await settle();
        const stored = await page.evaluate(() => window.localStorage.getItem('staff_menu_family_tab_v1:7'));
        expect(JSON.parse(stored)).toEqual({ percakapan: 'nav-community-chat' });
        await page.evaluate(() => document.querySelector('#nav-community-chat > .nav-link').classList.remove('active'));
        await page.click('[data-family="percakapan"] > .staff-menu-family-link');
        // A stored tab that is no longer visible falls back to the first visible one.
        await page.evaluate(() => {
            window.localStorage.setItem('staff_menu_family_tab_v1:7', JSON.stringify({ obat: 'nav-template-resep' }));
            document.getElementById('nav-template-resep').classList.add('d-none');
        });
        await settle();
        await page.click('[data-family="obat"] > .staff-menu-family-link');
        // Broken storage is ignored.
        await page.evaluate(() => {
            window.localStorage.getItem = () => { throw new Error('denied'); };
            window.staffMenuFamilies.open('kelahiran');
        });
        expect(await page.evaluate(() => window.__clicked)).toEqual([
            'nav-tanya-dokter', 'nav-community-chat', 'management-nav-kelola-obat', 'nav-birth-congrats'
        ]);
    });

    test('family click does not toggle the treeview', async () => {
        await asDoctor();
        await page.click('[data-family="konten"] > .staff-menu-family-link');
        const result = await page.evaluate(() => {
            const family = document.querySelector('[data-family="konten"]');
            return {
                open: family.classList.contains('menu-open'),
                listShown: getComputedStyle(family.querySelector(':scope > .staff-menu-family-members')).display !== 'none'
            };
        });
        expect(result).toEqual({ open: false, listShown: false });
        expect(await page.evaluate(() => window.__clicked)).toEqual(['nav-artikel-kesehatan']);
    });

    test('compact filter toggles on members do not re-sync', async () => {
        await asDoctor();
        const before = await page.evaluate(() => window.__familyEvents);
        await page.evaluate(() => {
            document.querySelectorAll('.staff-menu-family-members > li').forEach(li => li.classList.toggle('staff-compact-filtered'));
        });
        await settle();
        expect(await page.evaluate(() => window.__familyEvents)).toBe(before);
    });

    test('with the compact sidebar attached the families settle', async () => {
        await page.evaluate(() => {
            window.staffRoleConstants = { isSuperadminUser: user => Number(user?.role_id) === 1 };
        });
        await page.addScriptTag({ path: path.join(shellDir, 'compact-sidebar.js') });
        await asDoctor();
        await page.evaluate(() => window.staffCompactSidebar.init(window.currentStaffUser));
        await settle();
        const before = await page.evaluate(() => window.__familyEvents);
        await page.evaluate(() => {
            document.querySelector('#nav-support-chat > .nav-link').classList.add('active');
            window.staffCompactSidebar.refresh();
        });
        await settle();
        const result = await page.evaluate(() => ({
            events: window.__familyEvents,
            group: document.querySelector('[data-family="percakapan"]').closest('.staff-compact-group')?.dataset.group,
            members: [...document.querySelectorAll('[data-family="percakapan"] > ul > li')].map(li => li.id)
        }));
        expect(result.events).toBe(before);
        expect(result.group).toBe('percakapan');
        expect(result.members).toEqual(['nav-tanya-dokter', 'nav-support-chat', 'nav-community-chat', 'nav-patient-inbox']);
    });

    async function startInjectedNav(source, exportName, permission) {
        await page.evaluate(perm => {
            window.__granted = new Set([perm]);
            window.hasAccountPermission = key => window.__granted.has(key);
        }, permission);
        await page.addScriptTag({ type: 'module', content: `${source}\nwindow.__startNav = ${exportName};` });
        await page.waitForFunction(() => typeof window.__startNav === 'function');
        await page.evaluate(() => window.__startNav());
        await settle();
    }

    test('late Stok Opname becomes the third Obat member', async () => {
        await asDoctor();
        await startInjectedNav(stockOpnameNavSource, 'initStockOpnameNav', 'stock_opname.count');
        const events = await page.evaluate(() => window.__familyEvents);
        await settle();
        expect(await page.evaluate(() => document.querySelectorAll('#nav-stock-opname').length)).toBe(1);
        expect((await familyState('obat')).members).toEqual([
            'management-nav-kelola-obat', 'management-nav-kelola-supplier', 'nav-stock-opname', 'nav-template-resep'
        ]);
        // Settled: no move/re-insert loop between the observers.
        expect(await page.evaluate(() => window.__familyEvents)).toBe(events);
    });

    test('late Pesan WhatsApp becomes the fifth Percakapan member', async () => {
        await asDoctor();
        await startInjectedNav(whatsappNavSource, 'initWhatsAppInboxNav', 'whatsapp_inbox.view');
        const events = await page.evaluate(() => window.__familyEvents);
        await settle();
        expect(await page.evaluate(() => document.querySelectorAll('#nav-whatsapp-inbox').length)).toBe(1);
        const percakapan = await familyState('percakapan');
        expect(percakapan.members).toEqual([
            'nav-tanya-dokter', 'nav-support-chat', 'nav-community-chat', 'nav-patient-inbox', 'nav-whatsapp-inbox'
        ]);
        expect(percakapan.visible).toHaveLength(5);
        expect(await page.evaluate(() => window.__familyEvents)).toBe(events);
    });

    test('removing Pesan WhatsApp re-syncs the family', async () => {
        await asLimitedStaff(['nav-tanya-dokter']);
        await startInjectedNav(whatsappNavSource, 'initWhatsAppInboxNav', 'whatsapp_inbox.view');
        let percakapan = await familyState('percakapan');
        expect(percakapan.label).toBe('Percakapan');
        expect(percakapan.visible).toEqual(['nav-tanya-dokter', 'nav-whatsapp-inbox']);
        await page.evaluate(() => {
            window.__granted.clear();
            window.dispatchEvent(new CustomEvent('staff:access-changed', { detail: null }));
        });
        await settle();
        percakapan = await familyState('percakapan');
        expect(await page.evaluate(() => document.querySelectorAll('#nav-whatsapp-inbox').length)).toBe(0);
        expect(percakapan.label).toBe('Tanya Dokter');
        expect(percakapan.visible).toEqual(['nav-tanya-dokter']);
        await page.click('[data-family="percakapan"] > .staff-menu-family-link');
        expect(await page.evaluate(() => window.__clicked)).toEqual(['nav-tanya-dokter']);
    });

    test('account-access exports syncSidebarHeaders for the family sync', () => {
        expect(accountAccessSource).toMatch(/export\s*\{[^}]*\bsyncSidebarHeaders\b[^}]*\}/);
    });

    test('the sidebar loads the families script after the groups and before the compact sidebar', () => {
        const groups = html.indexOf('scripts/shell/menu-groups.js');
        const families = html.indexOf('<script defer src="scripts/shell/menu-families.js?v=');
        const compact = html.indexOf('scripts/shell/compact-sidebar.js');
        expect(families).toBeGreaterThan(groups);
        expect(families).toBeLessThan(compact);
        expect(shellCss).toMatch(/\.staff-menu-family:not\(\.menu-open\)\s*>\s*\.staff-menu-family-members\s*\{\s*display:\s*none\s*!important;?\s*\}/);
    });
});
