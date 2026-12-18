const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const repoRoot = path.resolve(__dirname, '../../../..');
const html = fs.readFileSync(path.join(repoRoot, 'staff/public/index-adminlte.html'), 'utf8');
const sidebar = html.match(/<aside class="main-sidebar[\s\S]*?<\/aside>/)?.[0];
const scriptPath = path.join(repoRoot, 'staff/public/scripts/shell/compact-sidebar.js');
const groupsPath = path.join(repoRoot, 'staff/public/scripts/shell/menu-groups.js');
const familiesPath = path.join(repoRoot, 'staff/public/scripts/shell/menu-families.js');
const shellCss = fs.readFileSync(path.join(repoRoot, 'staff/public/styles/staff-shell.css'), 'utf8');
const accountAccessSource = fs.readFileSync(path.join(repoRoot, 'staff/public/scripts/shell/account-access.js'), 'utf8');

const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

// Headless Linux Chromium reports no hover/fine pointer, and neither CDP nor launch flags can
// emulate one. Stand in for a small desktop window with a mouse: answer the module's pointer
// query as a mouse would and apply the shell CSS that the same query gates.
async function useMousePointer(page) {
    await page.evaluate(query => {
        const nativeMatchMedia = window.matchMedia.bind(window);
        window.matchMedia = media => (media === query
            ? { matches: true, media, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }
            : nativeMatchMedia(media));
    }, FINE_POINTER_QUERY);
    await page.addStyleTag({ content: shellCss.split(`(min-width: 992px), ${FINE_POINTER_QUERY}`).join('all') });
}

describe('compact desktop staff sidebar', () => {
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
        await page.setContent(`<body class="sidebar-mini">${sidebar}</body>`);
        await page.addStyleTag({ content: '.d-none,[hidden]{display:none!important}' });
        // AdminLTE moves its sidebar offscreen below the tablet breakpoint.
        await page.addStyleTag({ content: '@media(max-width:767.98px){.main-sidebar{margin-left:-250px}}' });
        await page.addStyleTag({ content: shellCss });
        await page.evaluate(() => {
            window.staffRoleConstants = {
                ROLE_IDS: { DOKTER: 1 },
                isSuperadminUser: user => Number(user?.role_id) === 1
            };
        });
        await page.addScriptTag({ path: groupsPath });
        await page.addScriptTag({ path: familiesPath });
        if (fs.existsSync(scriptPath)) {
            await page.addScriptTag({ path: scriptPath });
        }
    });

    afterEach(async () => {
        await page?.close();
    });

    test('doctor shortcuts retain original menu nodes and all menu paths', async () => {
        const result = await page.evaluate(() => {
            const nav = document.querySelector('.nav-sidebar');
            const originalIds = [...nav.querySelectorAll('.nav-item[id]')].map(item => item.id);
            const seededDot = document.createElement('span');
            seededDot.className = 'staff-new-dot';
            seededDot.dataset.menuDot = 'nav-klinik-private';
            document.querySelector('#nav-klinik-private > .nav-link').appendChild(seededDot);
            const initialized = window.staffCompactSidebar?.init({ role_id: 1 });
            return {
                initialized: Boolean(initialized),
                originalIds,
                currentIds: [...nav.querySelectorAll('.nav-item[id]')].map(item => item.id),
                shortcuts: [...document.querySelectorAll('#staff-compact-shortcuts > .nav-item')].map(item => item.id || item.dataset.shortcutFor),
                groups: [...document.querySelectorAll('.staff-compact-group')].map(item => item.dataset.group),
                badgeStillOnOriginalLink: Boolean(document.querySelector('#nav-klinik-private > .nav-link > .staff-new-dot')),
                actionStillOnOriginalLink: document.querySelector('#nav-kelola-pasien .nav-link')?.dataset.shellAction
            };
        });
        expect(result.initialized).toBe(true);
        expect(result.shortcuts).toEqual([
            'nav-dashboard', 'nav-klinik-private', 'nav-antrian-online', 'nav-docboard', 'nav-tanya-dokter'
        ]);
        expect(result.groups).toEqual([
            'klinik', 'pasien', 'percakapan', 'konten', 'obat', 'keuangan', 'tim', 'sistem'
        ]);
        expect(result.currentIds.sort()).toEqual(result.originalIds.sort());
        expect(result.badgeStillOnOriginalLink).toBe(true);
        expect(result.actionStillOnOriginalLink).toBe('show-manage-patients');
    });

    test('menus sit in the group of their sidebar header', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only,.doctor-role-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            return Object.fromEntries([
                'nav-estimasi-biaya', 'nav-bulk-upload-usg', 'management-nav-block-list', 'nav-staff-activity', 'nav-staff-briefing'
            ].map(id => {
                const item = document.getElementById(id);
                return [id, {
                    group: item.closest('.staff-compact-group')?.dataset.group,
                    action: item.querySelector('.nav-link')?.dataset.staffCall
                }];
            }));
        });
        expect(result).toEqual({
            'nav-estimasi-biaya': { group: 'obat', action: 'showEstimasiBiayaPage' },
            'nav-bulk-upload-usg': { group: 'klinik', action: 'showBulkUploadUSGPage' },
            'management-nav-block-list': { group: 'pasien', action: 'showPatientBlockListPage' },
            'nav-staff-activity': { group: 'sistem', action: 'showStaffActivityPage' },
            'nav-staff-briefing': { group: 'tim', action: 'showStaffBriefingPage' }
        });
    });

    test('non-doctor search never reveals denied items and finds allowed group menus', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only,.doctor-role-only').forEach(item => item.classList.add('d-none'));
            document.getElementById('nav-klinik-private').style.display = 'none';
            window.staffCompactSidebar?.init({ role_id: 25 });
            window.staffCompactSidebar?.refresh();
            const shortcuts = [...document.querySelectorAll('#staff-compact-shortcuts > .nav-item')]
                .filter(item => getComputedStyle(item).display !== 'none').map(item => item.id || item.dataset.shortcutFor);
            const search = document.getElementById('staff-compact-search');
            search.value = 'Tanya Dokter';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const deniedSearchVisible = [...document.querySelectorAll('.staff-compact-group')]
                .some(group => getComputedStyle(group).display !== 'none');
            search.value = 'Upload USG';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const upload = document.getElementById('nav-bulk-upload-usg');
            return {
                shortcuts,
                deniedSearchVisible,
                uploadGroupOpen: upload.closest('.staff-compact-group')?.classList.contains('menu-open'),
                uploadVisible: getComputedStyle(upload).display !== 'none',
                doctorGroupHidden: getComputedStyle(document.querySelector('[data-group="sistem"]')).display === 'none'
            };
        });
        expect(result.shortcuts).toEqual([
            'nav-dashboard', 'nav-antrian-online', 'nav-docboard', 'nav-pasien-baru', 'nav-kantor-saya'
        ]);
        expect(result.deniedSearchVisible).toBe(false);
        expect(result.uploadGroupOpen).toBe(true);
        expect(result.uploadVisible).toBe(true);
        expect(result.doctorGroupHidden).toBe(true);
    });

    test('staff with Klinik Privat visibility can see its sidebar shortcut', async () => {
        const result = await page.evaluate(() => {
            document.getElementById('nav-klinik-private').style.display = '';
            window.staffCompactSidebar?.init({ role_id: 7, role: 'managerial' });
            window.staffCompactSidebar?.refresh();
            const item = document.getElementById('nav-klinik-private');
            return {
                inShortcuts: item.parentElement?.id === 'staff-compact-shortcuts',
                visible: getComputedStyle(item).display !== 'none'
            };
        });
        expect(result).toEqual({ inShortcuts: true, visible: true });
    });

    test('groups open for active pages, preserve badges, and collapse to an icon rail', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            const chat = document.getElementById('nav-support-chat');
            chat.querySelector('.nav-link').classList.add('active');
            const dot = document.createElement('span');
            dot.className = 'staff-new-dot';
            dot.dataset.menuDot = 'nav-support-chat';
            chat.querySelector('.nav-link').appendChild(dot);
            window.dispatchEvent(new CustomEvent('staff:menu-dots-changed'));
            window.staffCompactSidebar?.refresh();
            const group = chat.closest('.staff-compact-group');
            const open = group.classList.contains('menu-open');
            const groupBadgeEl = group.querySelector('.staff-compact-group-badge');
            const groupBadge = groupBadgeEl && !groupBadgeEl.hidden ? 'dot' : 'none';
            document.getElementById('staff-compact-collapse').click();
            const groupButtonBox = group.querySelector('.staff-compact-group-button').getBoundingClientRect();
            const groupBadgeBox = group.querySelector('.staff-compact-group-badge').getBoundingClientRect();
            return {
                open,
                groupBadge,
                collapsed: document.body.classList.contains('sidebar-collapse'),
                searchControl: Boolean(document.getElementById('staff-compact-search-toggle')),
                badgeWithinIcon: groupBadgeBox.left >= groupButtonBox.left &&
                    groupBadgeBox.right <= groupButtonBox.right
            };
        });
        expect(result.open).toBe(true);
        expect(result.groupBadge).toBe('dot');
        expect(result.collapsed).toBe(true);
        expect(result.searchControl).toBe(true);
        expect(result.badgeWithinIcon).toBe(true);
    });

    test('collapsed rail hides an open group list until its icon is hovered', async () => {
        await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            document.getElementById('staff-compact-group-konten').click();
            document.getElementById('staff-compact-collapse').click();
        });
        const list = '#staff-compact-list-konten';
        expect(await page.$eval(list, el => getComputedStyle(el).display)).toBe('none');
        expect(await page.$eval('.main-sidebar .sidebar > nav', el => getComputedStyle(el).overflowX)).toBe('hidden');
        await page.hover('[data-group="konten"] > .staff-compact-group-button');
        expect(await page.$eval(list, el => ({
            display: getComputedStyle(el).display,
            position: getComputedStyle(el).position
        }))).toEqual({ display: 'block', position: 'fixed' });
        await page.mouse.move(900, 500);
        expect(await page.$eval(list, el => getComputedStyle(el).display)).toBe('none');
    });

    test('a group can close and reopen while it contains the active page', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            document.querySelector('#nav-staff-activity .nav-link').classList.add('active');
            window.staffCompactSidebar?.refresh();
            const group = document.querySelector('[data-group="sistem"]');
            const button = group.querySelector('.staff-compact-group-button');
            const initiallyOpen = group.classList.contains('menu-open');
            button.click();
            const manuallyClosed = !group.classList.contains('menu-open') && button.getAttribute('aria-expanded') === 'false';
            button.click();
            return { initiallyOpen, manuallyClosed, reopened: group.classList.contains('menu-open') };
        });
        expect(result).toEqual({ initiallyOpen: true, manuallyClosed: true, reopened: true });
    });

    test('clinic group is shown and searchable', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            const clinic = document.querySelector('[data-group="klinik"]');
            const initialClinicShown = getComputedStyle(clinic).display !== 'none';
            const search = document.getElementById('staff-compact-search');
            search.value = 'RSIA Melinda';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const melinda = document.getElementById('nav-rsia-melinda');
            return {
                melindaGroup: melinda.closest('.staff-compact-group')?.dataset.group,
                melindaVisible: getComputedStyle(melinda).display !== 'none',
                initialClinicShown,
                searchShowsEmpty: !document.getElementById('staff-compact-empty').hidden
            };
        });
        expect(result).toEqual({
            melindaGroup: 'klinik',
            melindaVisible: true,
            initialClinicShown: true,
            searchShowsEmpty: false
        });
    });

    test.each([1, 25])('manage patients is in the Patient group for role %s', async roleId => {
        const result = await page.evaluate(role_id => {
            window.staffCompactSidebar?.init({ role_id });
            const item = document.getElementById('nav-kelola-pasien');
            return {
                group: item.closest('.staff-compact-group')?.dataset.group,
                action: item.querySelector('.nav-link')?.dataset.shellAction,
                inShortcuts: Boolean(item.closest('#staff-compact-shortcuts'))
            };
        }, roleId);
        expect(result).toEqual({ group: 'pasien', action: 'show-manage-patients', inShortcuts: false });
    });

    test('phone layout retains the original sidebar structure', async () => {
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        // Changing touch emulation reloads Chromium; rebuild the real sidebar fixture.
        await page.setContent(`<body class="sidebar-mini">${sidebar}</body>`);
        await page.addStyleTag({ content: '.d-none,[hidden]{display:none!important}' });
        await page.addStyleTag({ content: shellCss });
        await page.addScriptTag({ path: groupsPath });
        await page.addScriptTag({ path: familiesPath });
        await page.addScriptTag({ path: scriptPath });
        const result = await page.evaluate(() => {
            const nav = document.querySelector('.nav-sidebar');
            const before = [...nav.children].map(item => item.id || item.textContent.trim());
            window.staffCompactSidebar?.init({ role_id: 25 });
            return {
                before,
                after: [...nav.children].map(item => item.id || item.textContent.trim()),
                searchAdded: Boolean(document.getElementById('staff-compact-search'))
            };
        });
        expect(result.after).toEqual(result.before);
        expect(result.searchAdded).toBe(false);
    });

    test('desktop hides the legacy menu until the compact menu is ready', async () => {
        expect(html.indexOf("document.documentElement.classList.add('staff-compact-pending')"))
            .toBeLessThan(html.indexOf('<body'));
        await page.evaluate(() => document.documentElement.classList.add('staff-compact-pending'));
        const before = await page.$eval('.main-sidebar .nav-sidebar', element => ({
            visibility: getComputedStyle(element).visibility,
            pending: document.documentElement.classList.contains('staff-compact-pending')
        }));
        const after = await page.evaluate(() => {
            window.staffCompactSidebar.init({ role_id: 1 });
            const nav = document.querySelector('.main-sidebar .nav-sidebar');
            return {
                visibility: getComputedStyle(nav).visibility,
                pending: document.documentElement.classList.contains('staff-compact-pending'),
                compact: document.querySelector('.main-sidebar').classList.contains('staff-compact-enabled')
            };
        });

        expect(before).toEqual({ visibility: 'hidden', pending: true });
        expect(after).toEqual({ visibility: 'visible', pending: false, compact: true });
    });

    test('mobile app mode never hides the original sidebar behind the desktop pending guard', async () => {
        const result = await page.evaluate(() => {
            document.documentElement.classList.add('mobile-app-mode', 'staff-compact-pending');
            const nav = document.querySelector('.main-sidebar .nav-sidebar');
            return {
                visibility: getComputedStyle(nav).visibility,
                initialized: window.staffCompactSidebar.init({ role_id: 1 }),
                pending: document.documentElement.classList.contains('staff-compact-pending')
            };
        });

        expect(result).toEqual({ visibility: 'visible', initialized: false, pending: false });
    });

    test('a zero-grant account receives its compact menu immediately when access is granted', async () => {
        const encodedAccountAccess = Buffer.from(accountAccessSource).toString('base64');
        const result = await page.evaluate(async encoded => {
            const accountAccess = await import(`data:text/javascript;base64,${encoded}`);
            const auth = {
                currentUser: {
                    id: 'STAFF-ZERO',
                    user_type: 'staff',
                    access_mode: 'account',
                    access_version: 1,
                    is_doctor_protected: false,
                    permissions: [],
                    navigation: []
                }
            };
            window.currentStaffUser = auth.currentUser;
            window.__currentPage = 'no-access';
            window.dashboardVisits = 0;
            window.showNoAccessPage = () => { window.__currentPage = 'no-access'; };
            window.showDashboardPage = () => {
                window.__currentPage = 'dashboard';
                window.dashboardVisits += 1;
            };
            accountAccess.applyAccountAccess(auth.currentUser);
            document.documentElement.classList.add('staff-compact-pending');
            accountAccess.installAccountAccessListener(auth);

            window.dispatchEvent(new CustomEvent('staff:access-changed', {
                detail: {
                    mode: 'account',
                    access_version: 2,
                    is_doctor_protected: false,
                    permissions: ['navigation.dashboard'],
                    navigation: ['nav-dashboard']
                }
            }));
            await Promise.resolve();

            return {
                pending: document.documentElement.classList.contains('staff-compact-pending'),
                compact: document.querySelector('.main-sidebar').classList.contains('staff-compact-enabled'),
                dashboardVisits: window.dashboardVisits,
                currentPage: window.__currentPage,
                dashboardVisible: getComputedStyle(document.getElementById('nav-dashboard')).display !== 'none'
            };
        }, encodedAccountAccess);

        expect(result).toEqual({
            pending: false,
            compact: true,
            dashboardVisits: 1,
            currentPage: 'dashboard',
            dashboardVisible: true
        });
    });

    test('a non-dashboard grant opens its first allowed page without requesting Dashboard', async () => {
        const encodedAccountAccess = Buffer.from(accountAccessSource).toString('base64');
        const result = await page.evaluate(async encoded => {
            const accountAccess = await import(`data:text/javascript;base64,${encoded}`);
            const auth = {
                currentUser: {
                    id: 'STAFF-PATIENTS', user_type: 'staff', access_mode: 'account', access_version: 1,
                    is_doctor_protected: false, permissions: [], navigation: []
                }
            };
            window.currentStaffUser = auth.currentUser;
            window.__currentPage = 'no-access';
            window.dashboardVisits = 0;
            window.patientVisits = 0;
            window.showNoAccessPage = () => { window.__currentPage = 'no-access'; };
            window.showDashboardPage = () => {
                window.__currentPage = 'dashboard';
                window.dashboardVisits += 1;
            };
            document.querySelector('#nav-kelola-pasien .nav-link').addEventListener('click', event => {
                event.preventDefault();
                window.__currentPage = 'patients';
                window.patientVisits += 1;
            });
            accountAccess.applyAccountAccess(auth.currentUser);
            accountAccess.installAccountAccessListener(auth);
            window.dispatchEvent(new CustomEvent('staff:access-changed', {
                detail: {
                    mode: 'account', access_version: 2, is_doctor_protected: false,
                    permissions: ['patients.view'], navigation: ['nav-kelola-pasien']
                }
            }));
            await Promise.resolve();
            return {
                currentPage: window.__currentPage,
                dashboardVisits: window.dashboardVisits,
                patientVisits: window.patientVisits
            };
        }, encodedAccountAccess);

        expect(result).toEqual({ currentPage: 'patients', dashboardVisits: 0, patientVisits: 1 });
    });

    test('mobile zero-grant access refresh shows only granted quick navigation', async () => {
        const encodedAccountAccess = Buffer.from(accountAccessSource).toString('base64');
        const result = await page.evaluate(async encoded => {
            const bar = document.createElement('div');
            bar.id = 'mobile-action-bar';
            bar.innerHTML = [
                ['mobile-btn-dashboard', 'dashboard'], ['mobile-btn-klinik', 'klinik'],
                ['mobile-btn-docboard', 'docboard'], ['mobile-btn-pasien', 'pasien'],
                ['mobile-btn-tanya', 'tanya'], ['mobile-btn-more', 'more']
            ].map(([id, nav]) => `<button id="${id}" data-mobile-nav="${nav}">${nav}</button>`).join('');
            document.body.appendChild(bar);
            document.documentElement.classList.add('mobile-app-mode', 'staff-compact-pending');
            const accountAccess = await import(`data:text/javascript;base64,${encoded}`);
            const auth = {
                currentUser: {
                    id: 'STAFF-MOBILE', user_type: 'staff', access_mode: 'account', access_version: 1,
                    is_doctor_protected: false, permissions: [], navigation: []
                }
            };
            window.currentStaffUser = auth.currentUser;
            window.__currentPage = 'no-access';
            window.showNoAccessPage = () => { window.__currentPage = 'no-access'; };
            document.querySelector('#nav-kelola-pasien .nav-link').addEventListener('click', event => {
                event.preventDefault();
                window.__currentPage = 'patients';
            });
            accountAccess.applyAccountAccess(auth.currentUser);
            const hiddenBeforeGrant = bar.hidden && bar.style.display === 'none';
            accountAccess.installAccountAccessListener(auth);
            window.dispatchEvent(new CustomEvent('staff:access-changed', {
                detail: {
                    mode: 'account', access_version: 2, is_doctor_protected: false,
                    permissions: ['patients.view'], navigation: ['nav-kelola-pasien']
                }
            }));
            await Promise.resolve();
            const visible = id => {
                const button = document.getElementById(id);
                return !button.hidden && button.style.display !== 'none' && !button.classList.contains('d-none');
            };
            return {
                hiddenBeforeGrant,
                barVisible: !bar.hidden && bar.style.display !== 'none' && !bar.classList.contains('d-none'),
                dashboardVisible: visible('mobile-btn-dashboard'),
                patientVisible: visible('mobile-btn-pasien'),
                moreVisible: visible('mobile-btn-more'),
                currentPage: window.__currentPage,
                pending: document.documentElement.classList.contains('staff-compact-pending')
            };
        }, encodedAccountAccess);

        expect(result).toEqual({
            hiddenBeforeGrant: true,
            barVisible: true,
            dashboardVisible: false,
            patientVisible: true,
            moreVisible: false,
            currentPage: 'patients',
            pending: false
        });
    });

    test.each([854, 640, 390])('small desktop starts with compact navigation at %s pixels', async width => {
        await page.setViewport({ width, height: 844 });
        await useMousePointer(page);
        const result = await page.evaluate(() => {
            const initialized = window.staffCompactSidebar.init({ role_id: 1 });
            return {
                initialized,
                enabled: document.querySelector('.main-sidebar').classList.contains('staff-compact-enabled'),
                searchVisible: Boolean(document.getElementById('staff-compact-search')),
                layout: getComputedStyle(document.querySelector('.main-sidebar .sidebar')).display,
                sidebarMargin: getComputedStyle(document.querySelector('.main-sidebar')).marginLeft
            };
        });
        expect(result).toEqual({ initialized: true, enabled: true, searchVisible: true, layout: 'flex', sidebarMargin: '0px' });
    });

    test('desktop resize preserves the menu, open group, search, and collapsed rail', async () => {
        await useMousePointer(page);
        await page.evaluate(() => {
            window.staffCompactSidebar.init({ role_id: 1 });
            window.sidebarSearchBeforeResize = document.getElementById('staff-compact-search');
            window.sidebarIdsBeforeResize = [...document.querySelectorAll('.nav-sidebar .nav-item[id]')].map(item => item.id).sort();
            document.getElementById('staff-compact-group-pasien').click();
            document.getElementById('staff-compact-collapse').click();
        });
        for (const width of [854, 640, 390, 1440]) {
            await page.setViewport({ width, height: 844 });
            // Wait for the real resize listener before examining the resulting navigation.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const result = await page.evaluate(() => ({
                sameSearch: document.getElementById('staff-compact-search') === window.sidebarSearchBeforeResize,
                sameMenus: JSON.stringify([...document.querySelectorAll('.nav-sidebar .nav-item[id]')].map(item => item.id).sort()) === JSON.stringify(window.sidebarIdsBeforeResize),
                groupOpen: document.querySelector('[data-group="pasien"]')?.classList.contains('menu-open') || false,
                collapsed: document.body.classList.contains('sidebar-collapse'),
                searchToggleDisplay: getComputedStyle(document.getElementById('staff-compact-search-toggle') || document.body).display
            }));
            expect(result).toEqual({ sameSearch: true, sameMenus: true, groupOpen: true, collapsed: true, searchToggleDisplay: 'flex' });
        }
    });

    test('mobile app mode retains original navigation even with a desktop pointer and wide viewport', async () => {
        const result = await page.evaluate(() => {
            document.documentElement.classList.add('mobile-app-mode');
            const nav = document.querySelector('.nav-sidebar');
            const before = nav.innerHTML;
            const initialized = window.staffCompactSidebar.init({ role_id: 1 });
            return { initialized, unchanged: nav.innerHTML === before, searchAdded: Boolean(document.getElementById('staff-compact-search')) };
        });
        expect(result).toEqual({ initialized: false, unchanged: true, searchAdded: false });
    });

    test('desktop search, closed groups, and collapsed rail remain readable', async () => {
        await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
        });
        const result = await page.evaluate(() => {
            const group = document.querySelector('[data-group="percakapan"]');
            const button = group.querySelector('.staff-compact-group-button');
            const before = getComputedStyle(group.querySelector('.nav-treeview')).display;
            button.click();
            const after = getComputedStyle(group.querySelector('.nav-treeview')).display;
            const search = document.getElementById('staff-compact-search');
            search.value = 'Chat Komunitas';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const unrelated = getComputedStyle(document.getElementById('nav-support-chat')).display;
            const matching = getComputedStyle(document.getElementById('nav-community-chat')).display;
            document.getElementById('staff-compact-collapse').click();
            return {
                before, after, unrelated, matching,
                width: Math.round(document.querySelector('.main-sidebar').getBoundingClientRect().width),
                searchToggleVisible: getComputedStyle(document.getElementById('staff-compact-search-toggle')).display !== 'none'
            };
        });
        expect(result.before).toBe('none');
        expect(result.after).not.toBe('none');
        expect(result.unrelated).toBe('none');
        expect(result.matching).not.toBe('none');
        expect(result.width).toBeGreaterThanOrEqual(70);
        expect(result.width).toBeLessThanOrEqual(76);
        expect(result.searchToggleVisible).toBe(true);
    });

    test('search finds Gajian in Keuangan', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only,.doctor-role-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar?.init({ role_id: 1 });
            const search = document.getElementById('staff-compact-search');
            search.value = 'Gajian';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const finance = document.querySelector('[data-group="keuangan"]');
            const payroll = document.getElementById('nav-staff-payroll');
            return {
                payrollGroup: payroll.closest('.staff-compact-group')?.dataset.group,
                financeOpen: finance.classList.contains('menu-open'),
                payrollVisible: getComputedStyle(payroll).display !== 'none',
                emptyHidden: document.getElementById('staff-compact-empty').hidden
            };
        });
        expect(result).toEqual({
            payrollGroup: 'keuangan',
            financeOpen: true,
            payrollVisible: true,
            emptyHidden: true
        });
    });

    test('doctor keeps Tanya Dokter as a shortcut and as a Percakapan tab', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar.init({ role_id: 1 });
            const proxy = document.querySelector('#staff-compact-shortcuts > .staff-compact-shortcut-proxy[data-shortcut-for="nav-tanya-dokter"]');
            const member = document.getElementById('nav-tanya-dokter');
            const memberLabel = member.querySelector(':scope > .nav-link > p').childNodes[0].textContent.trim();
            let clicked = 0;
            member.querySelector(':scope > .nav-link').addEventListener('click', event => {
                event.preventDefault();
                clicked += 1;
            });
            proxy?.querySelector('.nav-link')?.click();
            return {
                proxyId: proxy?.id,
                proxyLabel: proxy?.querySelector('.nav-link > p')?.textContent.trim(),
                memberLabel,
                proxyIcon: proxy?.querySelector('.nav-link > .nav-icon')?.className,
                memberIcon: member.querySelector(':scope > .nav-link > .nav-icon')?.className,
                proxyDot: Boolean(proxy?.querySelector('.staff-new-dot[data-menu-dot="nav-tanya-dokter"][hidden]')),
                proxyRailBadge: Boolean(proxy?.querySelector('.staff-compact-rail-badge')),
                memberFamily: member.closest('.staff-menu-family')?.dataset.family,
                proxyVisible: proxy ? getComputedStyle(proxy).display !== 'none' : false,
                clicked
            };
        });
        expect(result.proxyId).toBe('');
        expect(result.proxyLabel).toBe(result.memberLabel);
        expect(result.proxyIcon).toBe(result.memberIcon);
        expect(result.proxyDot).toBe(true);
        expect(result.proxyRailBadge).toBe(true);
        expect(result.memberFamily).toBe('percakapan');
        expect(result.proxyVisible).toBe(true);
        expect(result.clicked).toBe(1);
    });

    test('staff keeps Pasien Baru as a shortcut', async () => {
        const result = await page.evaluate(() => {
            window.staffCompactSidebar.init({ role_id: 25 });
            const proxies = [...document.querySelectorAll('.staff-compact-shortcut-proxy')].map(item => item.dataset.shortcutFor);
            const proxy = document.querySelector('.staff-compact-shortcut-proxy[data-shortcut-for="nav-pasien-baru"]');
            return {
                proxies,
                visible: proxy ? getComputedStyle(proxy).display !== 'none' : false,
                inShortcuts: proxy?.parentElement?.id,
                memberFamily: document.getElementById('nav-pasien-baru').closest('.staff-menu-family')?.dataset.family
            };
        });
        expect(result).toEqual({
            proxies: ['nav-pasien-baru'],
            visible: true,
            inShortcuts: 'staff-compact-shortcuts',
            memberFamily: 'pasien'
        });
    });

    test('shortcut proxy follows access and active state', async () => {
        const result = await page.evaluate(async () => {
            window.staffCompactSidebar.init({ role_id: 25 });
            const member = document.getElementById('nav-pasien-baru');
            const memberLink = member.querySelector(':scope > .nav-link');
            const proxy = document.querySelector('.staff-compact-shortcut-proxy[data-shortcut-for="nav-pasien-baru"]');
            const proxyLink = proxy.querySelector('.nav-link');
            const shown = () => getComputedStyle(proxy).display !== 'none';
            const tick = () => new Promise(resolve => setTimeout(resolve, 0));
            member.classList.add('d-none');
            window.staffCompactSidebar.refresh();
            const deniedHidden = proxy.hidden && !shown();
            member.classList.remove('d-none');
            window.staffCompactSidebar.refresh();
            const grantedShown = !proxy.hidden && shown();
            memberLink.classList.add('active');
            await tick();
            const activeMirrored = proxyLink.classList.contains('active');
            memberLink.classList.remove('active');
            await tick();
            const inactiveMirrored = !proxyLink.classList.contains('active');
            const memberDot = document.createElement('span');
            memberDot.className = 'staff-new-dot';
            memberDot.dataset.menuDot = 'nav-pasien-baru';
            memberLink.appendChild(memberDot);
            window.dispatchEvent(new CustomEvent('staff:menu-dots-changed'));
            const railBadge = proxy.querySelector('.staff-compact-rail-badge');
            return { deniedHidden, grantedShown, activeMirrored, inactiveMirrored, railBadgeShown: !railBadge.hidden };
        });
        expect(result).toEqual({
            deniedHidden: true, grantedShown: true, activeMirrored: true, inactiveMirrored: true, railBadgeShown: true
        });
    });

    test('resize to phone and back keeps families, proxies and Stok Opname', async () => {
        await useMousePointer(page);
        const snapshot = () => page.evaluate(() => {
            const nav = document.querySelector('.nav-sidebar');
            return {
                compact: document.querySelector('.main-sidebar').classList.contains('staff-compact-enabled'),
                families: [...nav.querySelectorAll('li.staff-menu-family')].map(item => item.dataset.family),
                proxies: [...document.querySelectorAll('.staff-compact-shortcut-proxy')].map(item => item.dataset.shortcutFor),
                stockOpname: nav.querySelectorAll('#nav-stock-opname').length,
                stockOpnameFamily: document.getElementById('nav-stock-opname')?.closest('.staff-menu-family')?.dataset.family,
                tanyaFamily: document.getElementById('nav-tanya-dokter')?.closest('.staff-menu-family')?.dataset.family,
                ids: [...nav.querySelectorAll('.nav-item[id]')].map(item => item.id).sort().join(',')
            };
        });
        const setPhone = phone => page.evaluate(isPhone => {
            document.documentElement.classList.toggle('mobile-app-mode', isPhone);
            window.dispatchEvent(new Event('resize'));
        }, phone);
        await page.evaluate(() => {
            document.querySelectorAll('.dokter-only,.doctor-role-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar.init({ role_id: 1 });
            // Stok Opname arrives after login, appended to the end of the sidebar.
            const item = document.createElement('li');
            item.className = 'nav-item';
            item.id = 'nav-stock-opname';
            item.innerHTML = '<a href="#" class="nav-link"><i class="nav-icon fas fa-clipboard-check"></i><p>Stok Opname</p></a>';
            document.querySelector('.nav-sidebar').appendChild(item);
            window.staffMenuFamilies.sync();
        });
        const desktop = await snapshot();
        expect(desktop.compact).toBe(true);
        expect(desktop.proxies).toEqual(['nav-tanya-dokter']);
        expect(desktop.stockOpname).toBe(1);
        expect(desktop.stockOpnameFamily).toBe('obat');
        expect(desktop.families).toHaveLength(8);

        await setPhone(true);
        const phone = await snapshot();
        expect(phone.compact).toBe(false);
        expect(phone.proxies).toEqual([]);
        expect(phone.families).toEqual(desktop.families);
        expect(phone.stockOpname).toBe(1);
        expect(phone.stockOpnameFamily).toBe('obat');
        expect(phone.tanyaFamily).toBe('percakapan');
        expect(phone.ids).toBe(desktop.ids);

        await setPhone(false);
        const back = await snapshot();
        expect(back).toEqual(desktop);
    });

    test('switching between two pages of one family reopens a closed group', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar.init({ role_id: 1 });
            const group = document.querySelector('[data-group="percakapan"]');
            document.querySelector('#nav-support-chat > .nav-link').classList.add('active');
            window.staffCompactSidebar.refresh();
            group.querySelector('.staff-compact-group-button').click();
            const closed = !group.classList.contains('menu-open');
            document.querySelector('#nav-support-chat > .nav-link').classList.remove('active');
            document.querySelector('#nav-community-chat > .nav-link').classList.add('active');
            window.staffCompactSidebar.refresh();
            return { closed, reopened: group.classList.contains('menu-open') };
        });
        expect(result).toEqual({ closed: true, reopened: true });
    });

    test('a family left with one page takes that page name as its tooltip', async () => {
        const result = await page.evaluate(() => {
            document.querySelectorAll('.dokter-only').forEach(item => item.classList.remove('d-none'));
            window.staffCompactSidebar.init({ role_id: 1 });
            const link = document.querySelector('[data-family="kelahiran"] > .nav-link');
            const before = link.title;
            document.getElementById('nav-birth-testimonials').classList.add('d-none');
            window.staffMenuFamilies.sync();
            window.staffCompactSidebar.refresh();
            return { before, after: link.title, label: link.querySelector('p').textContent.trim() };
        });
        expect(result.before).toBe('Kelahiran');
        expect(result.after).toBe(result.label);
        expect(result.after).not.toBe('Kelahiran');
    });

    test('production shell loads the feature with the current cache version', () => {
        const version = html.match(/window\.STAFF_CACHE_VERSION = '([^']+)'/)?.[1];
        const sw = fs.readFileSync(path.join(repoRoot, 'staff/public/sw.js'), 'utf8');
        expect(html).toContain(`scripts/shell/compact-sidebar.js?v=${version}`);
        expect(html).toContain(`scripts/shell/menu-groups.js?v=${version}`);
        expect(sw).toContain("'/staff/public/scripts/shell/compact-sidebar.js'");
    });
});
