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
        await page.setContent(`<body class="sidebar-mini"><div id="content-drug-audit"></div>${sidebar}` +
            '<div class="content-wrapper"><div class="content-header d-none" id="content-header-wrapper"></div>' +
            '<section class="content"></section></div></body>');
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

    // Same steps as main.js hideAllPages + setTitleAndActive: clear the sidebar, mark the page, announce it.
    const openPage = (navId, pageKey) => page.evaluate((id, key) => {
        document.querySelectorAll('.nav-sidebar .nav-link').forEach(link => link.classList.remove('active'));
        if (id) document.querySelector(`#${id} > .nav-link`).classList.add('active');
        document.dispatchEvent(new CustomEvent('page:changed', { detail: { page: key, previousPage: null } }));
    }, navId, pageKey);

    const tabBar = () => page.evaluate(() => {
        const bar = document.getElementById('staff-family-tabs');
        const height = getComputedStyle(document.documentElement).getPropertyValue('--staff-family-tabs-height').trim();
        if (!bar) return { exists: false, height };
        return {
            exists: true,
            count: document.querySelectorAll('#staff-family-tabs').length,
            first: bar.parentElement.classList.contains('content-wrapper') && bar.parentElement.firstElementChild === bar,
            tag: bar.tagName,
            role: bar.getAttribute('role'),
            classes: bar.className,
            hidden: bar.hidden,
            offsetHeight: bar.offsetHeight,
            height,
            tabs: [...bar.querySelectorAll('button.staff-family-tab')].map(button => ({
                target: button.dataset.navTarget,
                label: button.textContent.trim(),
                role: button.getAttribute('role'),
                selected: button.getAttribute('aria-selected'),
                navLink: button.classList.contains('nav-link'),
                dot: button.querySelector('.staff-new-dot')?.dataset.menuDot,
                dotHidden: button.querySelector('.staff-new-dot')?.hidden
            }))
        };
    });

    test('tab bar lists visible members in table order and selects the open one', async () => {
        await asDoctor();
        await openPage('nav-community-chat', 'community-chat');
        const bar = await tabBar();
        expect(bar).toMatchObject({ exists: true, count: 1, first: true, tag: 'NAV', role: 'tablist', hidden: false });
        expect(bar.classes).toContain('staff-family-tabs');
        expect(bar.tabs).toEqual([
            { target: 'nav-tanya-dokter', label: 'Tanya Dokter', role: 'tab', selected: 'false', navLink: false, dot: 'nav-tanya-dokter', dotHidden: true },
            { target: 'nav-support-chat', label: 'Chat Bantuan', role: 'tab', selected: 'false', navLink: false, dot: 'nav-support-chat', dotHidden: true },
            { target: 'nav-community-chat', label: 'Chat Komunitas', role: 'tab', selected: 'true', navLink: false, dot: 'nav-community-chat', dotHidden: true },
            { target: 'nav-patient-inbox', label: 'Inbox Pasien', role: 'tab', selected: 'false', navLink: false, dot: 'nav-patient-inbox', dotHidden: true }
        ]);
        // A late member becomes a tab in table order; a hidden member leaves the bar.
        await startInjectedNav(whatsappNavSource, 'initWhatsAppInboxNav', 'whatsapp_inbox.view');
        await page.evaluate(() => document.getElementById('nav-support-chat').classList.add('d-none'));
        await settle();
        expect((await tabBar()).tabs.map(tab => tab.target)).toEqual([
            'nav-tanya-dokter', 'nav-community-chat', 'nav-patient-inbox', 'nav-whatsapp-inbox'
        ]);
        expect((await tabBar()).count).toBe(1);
    });

    test('clicking a tab clicks the member link', async () => {
        await asDoctor();
        await page.evaluate(() => {
            window.__calls = [];
            window.showPasienBaruPage = () => window.__calls.push('showPasienBaruPage');
            // shell/actions.js: delegated [data-staff-call] handler.
            document.addEventListener('click', event => {
                const target = event.target.closest('[data-staff-call]');
                if (!target || typeof window[target.dataset.staffCall] !== 'function') return;
                event.preventDefault();
                window[target.dataset.staffCall]();
            });
        });
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        await page.click('#staff-family-tabs [data-nav-target="nav-pasien-baru"]');
        expect(await page.evaluate(() => window.__calls)).toEqual(['showPasienBaruPage']);
        expect(await page.evaluate(() => window.__clicked)).toEqual(['nav-pasien-baru']);
        // The selected tab does nothing.
        await page.click('#staff-family-tabs [data-nav-target="nav-kelola-pasien"]');
        expect(await page.evaluate(() => window.__clicked)).toEqual(['nav-pasien-baru']);
    });

    test('every tab of a 3+ member family is keyboard reachable', async () => {
        await asDoctor();
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        const indexes = await page.evaluate(() => [...document.querySelectorAll('#staff-family-tabs button.staff-family-tab')]
            .map(button => button.tabIndex));
        expect(indexes).toHaveLength(3);
        indexes.forEach(index => expect(index).toBeGreaterThanOrEqual(0));
    });

    test('tab bar hides on a page outside any family and on a single-member family', async () => {
        await asDoctor();
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        expect((await tabBar()).hidden).toBe(false);
        await openPage('nav-dashboard', 'dashboard');
        await settle();
        expect((await tabBar()).hidden).toBe(true);
        await asLimitedStaff(['nav-dashboard', 'nav-perhatian-khusus']);
        await openPage('nav-perhatian-khusus', 'perhatian-khusus');
        await settle();
        expect((await tabBar()).hidden).toBe(true);
    });

    test('selected tab survives a page that clears every .nav-link.active', async () => {
        await asDoctor();
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        await page.evaluate(() => document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active')));
        await settle();
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('staff:menu-families-changed')));
        let bar = await tabBar();
        expect(bar.hidden).toBe(false);
        expect(bar.tabs.filter(tab => tab.selected === 'true').map(tab => tab.target)).toEqual(['nav-kelola-pasien']);
        // A page outside the family forgets it, even when nothing is marked active.
        await openPage(null, 'dashboard');
        await settle();
        bar = await tabBar();
        expect(bar.hidden).toBe(true);
    });

    test('tab bar hides on the no-access page', async () => {
        await asDoctor();
        await page.evaluate(() => {
            // main.js: <div id="content-no-access-page" class="d-none">, shown by showNoAccessPage().
            document.querySelector('.content-wrapper .content').insertAdjacentHTML('beforeend',
                '<div id="content-no-access-page" class="d-none">Akses Staff</div>');
        });
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        expect((await tabBar()).hidden).toBe(false);
        // showNoAccessPage: hideAllPages (clears every active link), shows the page, fires no page:changed.
        await page.evaluate(() => {
            document.querySelectorAll('.nav-sidebar .nav-link').forEach(link => link.classList.remove('active'));
            document.getElementById('content-no-access-page').classList.remove('d-none');
        });
        await settle();
        expect((await tabBar()).hidden).toBe(true);
        expect((await tabBar()).height).toBe('0px');
    });

    test('a non-family sidebar link becoming active hides the tab bar', async () => {
        await asDoctor();
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        expect((await tabBar()).hidden).toBe(false);
        await page.evaluate(() => {
            document.querySelectorAll('.nav-sidebar .nav-link').forEach(link => link.classList.remove('active'));
            document.querySelector('#nav-dashboard > .nav-link').classList.add('active');
        });
        await settle();
        expect((await tabBar()).hidden).toBe(true);
    });

    test('a shortcut proxy turning active keeps the tab bar on a family page', async () => {
        await page.evaluate(() => {
            window.staffRoleConstants = { isSuperadminUser: user => Number(user?.role_id) === 1 };
        });
        await page.addScriptTag({ path: path.join(shellDir, 'compact-sidebar.js') });
        await asDoctor();
        await page.evaluate(() => window.staffCompactSidebar.init(window.currentStaffUser));
        await openPage('nav-tanya-dokter', 'nav-tanya-dokter');
        await settle();
        expect((await tabBar()).hidden).toBe(false);
        // A page that clears every active link (Kelola Pasien style) keeps the remembered tab;
        // the proxy then turning active must not count as a page outside the family.
        await page.evaluate(() => {
            document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
            document.querySelector('.staff-compact-shortcut-proxy[data-shortcut-for="nav-tanya-dokter"] > .nav-link')
                .classList.add('active');
        });
        await settle();
        const bar = await tabBar();
        expect(bar.hidden).toBe(false);
        expect(bar.tabs.filter(tab => tab.selected === 'true').map(tab => tab.target)).toEqual(['nav-tanya-dokter']);
    });

    const activeFamilyLinks = () => page.evaluate(() => [...document.querySelectorAll('a.staff-menu-family-link.active')]
        .map(link => link.parentElement.dataset.family));

    test('family link is active while a member page is open, including after Kelola Pasien strips every active', async () => {
        await asDoctor();
        await openPage('nav-tanya-dokter', 'tanya-dokter');
        await settle();
        expect(await activeFamilyLinks()).toEqual(['percakapan']);
        await openPage('nav-kelola-pasien', 'kelola-pasien');
        await settle();
        expect(await activeFamilyLinks()).toEqual(['pasien']);
        // showManagePatientsPage removes .active from every .nav-link in the document.
        await page.evaluate(() => document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active')));
        await settle();
        expect(await activeFamilyLinks()).toEqual(['pasien']);
        // A one-page family is that page's own menu: still marked.
        await asLimitedStaff(['nav-dashboard', 'nav-perhatian-khusus']);
        await openPage('nav-perhatian-khusus', 'perhatian-khusus');
        await settle();
        expect(await activeFamilyLinks()).toEqual(['pasien']);
    });

    test('family link is not active on a page outside families', async () => {
        await asDoctor();
        await openPage('nav-artikel-kesehatan', 'artikel-kesehatan');
        await settle();
        expect(await activeFamilyLinks()).toEqual(['konten']);
        await openPage('nav-dashboard', 'dashboard');
        await settle();
        expect(await activeFamilyLinks()).toEqual([]);
        await openPage('nav-artikel-kesehatan', 'artikel-kesehatan');
        await settle();
        await openPage(null, 'patients');
        await settle();
        expect(await activeFamilyLinks()).toEqual([]);
    });

    test('a page:changed fired before the old link is cleared follows the page key', async () => {
        await asDoctor();
        await page.evaluate(() => {
            // shell/page-descriptors.js: the registry knows 'patients' as nav-patient (no family).
            const descriptors = { patients: { key: 'patients', navId: 'nav-patient' }, 'tanya-dokter': { key: 'tanya-dokter', navId: 'nav-tanya-dokter' } };
            window.staffPageRegistry = { get: key => descriptors[key] || null };
        });
        await openPage('nav-tanya-dokter', 'tanya-dokter');
        await settle();
        expect((await tabBar()).hidden).toBe(false);
        // registry.activate('patients') fires page:changed while Tanya Dokter is still active;
        // hideAllPages then clears every link and Data Pasien has no sidebar link to mark.
        await page.evaluate(() => {
            document.dispatchEvent(new CustomEvent('page:changed', { detail: { page: 'patients', previousPage: 'tanya-dokter' } }));
            document.querySelectorAll('.nav-sidebar .nav-link').forEach(link => link.classList.remove('active'));
        });
        await settle();
        expect((await tabBar()).hidden).toBe(true);
        expect(await activeFamilyLinks()).toEqual([]);
        // A registry page inside a family, fired before its link is set, still shows its family.
        await page.evaluate(() => {
            document.dispatchEvent(new CustomEvent('page:changed', { detail: { page: 'tanya-dokter', previousPage: 'patients' } }));
        });
        await settle();
        expect((await tabBar()).hidden).toBe(false);
        expect(await activeFamilyLinks()).toEqual(['percakapan']);
    });

    test('height variable is 0px when hidden', async () => {
        await asDoctor();
        expect((await tabBar()).height).toBe('0px');
        await openPage('nav-artikel-kesehatan', 'artikel-kesehatan');
        let bar = await tabBar();
        expect(bar.offsetHeight).toBeGreaterThan(0);
        expect(bar.height).toBe(`${bar.offsetHeight}px`);
        await openPage('nav-dashboard', 'dashboard');
        bar = await tabBar();
        expect(bar.hidden).toBe(true);
        expect(bar.height).toBe('0px');
    });

    test('a change of the tab bar height is announced (Chat Komunitas measures itself again)', async () => {
        await asDoctor();
        await page.evaluate(() => {
            window.__resized = [];
            window.addEventListener('staff:menu-family-tabs-resized', () => window.__resized.push(
                getComputedStyle(document.documentElement).getPropertyValue('--staff-family-tabs-height').trim()));
        });
        await openPage('nav-community-chat', 'community-chat');
        await openPage('nav-support-chat', 'support-chat');
        await openPage('nav-dashboard', 'dashboard');
        const resized = await page.evaluate(() => window.__resized);
        expect(resized).toHaveLength(2);
        expect(resized[0]).not.toBe('0px');
        expect(resized[1]).toBe('0px');
    });

    test('the tab bar style: horizontal scroll, 13px, full-height pages subtract it', () => {
        expect(shellCss).toMatch(/\.staff-family-tabs\s*\{[^}]*overflow-x:\s*auto/);
        expect(shellCss).toMatch(/\.staff-family-tab\s*\{[^}]*font-size:\s*13px/);
        expect(shellCss).toMatch(/body\.community-chat-active #community-chat-page\s*\{[^}]*var\(--staff-family-tabs-height/);
        expect(shellCss).toMatch(/#content-support-chat \.sc-staff-layout\s*\{[^}]*var\(--staff-family-tabs-height/);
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
