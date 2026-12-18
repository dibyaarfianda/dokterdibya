(function installStaffMenuFamilies(global) {
    'use strict';

    // Related sidebar pages that show as one menu with a tab bar. Member ids are the
    // existing sidebar <li> ids; `tab` is the label on the tab bar. Table order = tab order.
    // nav-stock-opname and nav-whatsapp-inbox are injected by JS after login (permission-gated).
    const FAMILIES = Object.freeze([
        { key: 'rumah-sakit', label: 'Rumah Sakit', icon: 'fa-hospital', members: [
            { id: 'nav-rsia-melinda', tab: 'RSIA Melinda' },
            { id: 'nav-rsud-gambiran', tab: 'RSUD Gambiran' },
            { id: 'nav-rs-bhayangkara', tab: 'RS Bhayangkara' }
        ] },
        { key: 'jadwal', label: 'Jadwal & Booking', icon: 'fa-calendar-day', members: [
            { id: 'nav-jadwal-booking', tab: 'Jadwal' },
            { id: 'nav-booking-settings', tab: 'Pengaturan Booking' }
        ] },
        { key: 'pasien', label: 'Pasien', icon: 'fa-users', members: [
            { id: 'nav-kelola-pasien', tab: 'Kelola Pasien' },
            { id: 'nav-pasien-baru', tab: 'Pasien Baru' },
            { id: 'nav-perhatian-khusus', tab: 'Perhatian Khusus' }
        ] },
        { key: 'percakapan', label: 'Percakapan', icon: 'fa-comments', members: [
            { id: 'nav-tanya-dokter', tab: 'Tanya Dokter' },
            { id: 'nav-support-chat', tab: 'Chat Bantuan' },
            { id: 'nav-community-chat', tab: 'Chat Komunitas' },
            { id: 'nav-patient-inbox', tab: 'Inbox Pasien' },
            { id: 'nav-whatsapp-inbox', tab: 'Pesan WhatsApp' }
        ] },
        { key: 'konten', label: 'Konten Portal', icon: 'fa-newspaper', members: [
            { id: 'nav-artikel-kesehatan', tab: 'Artikel' },
            { id: 'nav-ruang-cerita', tab: 'Ruang Cerita' },
            { id: 'nav-birth-class', tab: 'Kelas Dr. Dibya' },
            { id: 'nav-voting', tab: 'Voting' }
        ] },
        { key: 'kelahiran', label: 'Kelahiran', icon: 'fa-baby', members: [
            { id: 'nav-birth-congrats', tab: 'Ucapan Kelahiran' },
            { id: 'nav-birth-testimonials', tab: 'Testimoni' }
        ] },
        { key: 'obat', label: 'Obat', icon: 'fa-capsules', members: [
            { id: 'management-nav-kelola-obat', tab: 'Daftar Obat' },
            { id: 'management-nav-kelola-supplier', tab: 'Supplier' },
            { id: 'nav-stock-opname', tab: 'Stok Opname' },
            { id: 'nav-template-resep', tab: 'Template Resep' }
        ] },
        { key: 'aktivitas', label: 'Aktivitas', icon: 'fa-user-check', members: [
            { id: 'nav-patient-activity', tab: 'Pasien' },
            { id: 'nav-staff-activity', tab: 'Staff' },
            { id: 'nav-guest-activity', tab: 'Demo' },
            { id: 'nav-patient-demo', tab: 'Portal Pasien Dummy' }
        ] }
    ].map(family => Object.freeze({
        ...family,
        members: Object.freeze(family.members.map(member => Object.freeze(member)))
    })));

    function familyOf(navId) {
        return FAMILIES.find(family => family.members.some(member => member.id === navId)) || null;
    }

    // Members the viewer may see, in table order.
    function visibleMembers(family, isVisible) {
        return family.members.filter(member => isVisible(member.id));
    }

    // The tab to open: the last one used if still visible, else the first visible, else none.
    function pickTab(family, visibleIds, lastId) {
        if (lastId && visibleIds.includes(lastId)) return lastId;
        const first = family.members.find(member => visibleIds.includes(member.id));
        return first ? first.id : null;
    }

    function familyMode(visibleCount) {
        if (visibleCount <= 0) return 'hidden';
        return visibleCount === 1 ? 'single' : 'tabs';
    }

    const api = { FAMILIES, familyOf, visibleMembers, pickTab, familyMode };
    global.staffMenuFamilies = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;

    if (typeof document !== 'undefined') installSidebarFamilies(global, api);

    // DOM part: each family becomes one sidebar <li> (no id) at the place of its first
    // member, holding the member <li>s (ids unchanged) in a hidden nested list.
    function installSidebarFamilies(win, familiesApi) {
        const doc = win.document;
        const nav = doc.querySelector('.main-sidebar .nav-sidebar');
        if (!nav) return;

        const STORAGE_PREFIX = 'staff_menu_family_tab_v1:';
        const SYNC_DELAY_MS = 50;
        const nodes = new Map(); // family key -> { item, link, icon, label, list }
        let signature = '';
        let syncTimer = null;

        function memberElement(id) {
            const element = doc.getElementById(id);
            return element && element.tagName === 'LI' ? element : null;
        }

        function isVisible(item) {
            return Boolean(item) && !item.hidden && !item.classList.contains('d-none') &&
                item.style.display !== 'none';
        }

        function textLabel(item) {
            const label = item.querySelector(':scope > .nav-link > p');
            if (!label) return '';
            return Array.from(label.childNodes)
                .filter(node => node.nodeType === 3)
                .map(node => node.textContent).join(' ').trim() || label.textContent.trim();
        }

        function visibleMemberIds(key) {
            const family = FAMILIES.find(entry => entry.key === key);
            if (!family) return [];
            return visibleMembers(family, id => isVisible(memberElement(id))).map(member => member.id);
        }

        function staffId() {
            const user = win.currentStaffUser || win.auth?.currentUser || null;
            return user && user.id != null ? String(user.id) : '';
        }

        function readLastTabs() {
            const id = staffId();
            if (!id) return {};
            try {
                const parsed = JSON.parse(win.localStorage.getItem(STORAGE_PREFIX + id) || '{}');
                return parsed && typeof parsed === 'object' ? parsed : {};
            } catch (error) {
                return {};
            }
        }

        function rememberTab(familyKey, navId) {
            const id = staffId();
            if (!id) return;
            try {
                const tabs = readLastTabs();
                if (tabs[familyKey] === navId) return;
                tabs[familyKey] = navId;
                win.localStorage.setItem(STORAGE_PREFIX + id, JSON.stringify(tabs));
            } catch (error) {
                // Storage may be full or blocked; the family then opens its first tab.
            }
        }

        function open(key) {
            const family = FAMILIES.find(entry => entry.key === key);
            if (!family) return false;
            const visibleIds = visibleMemberIds(key);
            const target = pickTab(family, visibleIds, readLastTabs()[key]);
            const link = target ? memberElement(target)?.querySelector(':scope > .nav-link') : null;
            if (!link) return false;
            link.click();
            return true;
        }

        function build(family) {
            const item = doc.createElement('li');
            item.className = 'nav-item staff-menu-family';
            item.dataset.family = family.key;
            const link = doc.createElement('a');
            link.href = '#';
            link.className = 'nav-link staff-menu-family-link';
            const icon = doc.createElement('i');
            const label = doc.createElement('p');
            const dot = doc.createElement('span');
            dot.className = 'staff-new-dot';
            dot.dataset.menuDot = `family:${family.key}`;
            dot.hidden = true;
            link.append(icon, label, dot);
            const list = doc.createElement('ul');
            list.className = 'nav nav-treeview staff-menu-family-members';
            item.append(link, list);
            link.addEventListener('click', event => {
                // Keep AdminLTE's treeview toggle away; the family opens a page, not a list.
                event.preventDefault();
                event.stopPropagation();
                open(family.key);
            });
            const entry = { item, link, icon, label, list };
            nodes.set(family.key, entry);
            return entry;
        }

        // Put every existing member into its family list in table order. Moves only what is out
        // of place, so the injected-item scripts (stock-opname-nav.js, whatsapp-inbox-nav.js),
        // which skip work while their item exists, never see a reason to re-insert.
        function placeMembers(family, entry) {
            let moved = false;
            const members = family.members.map(member => memberElement(member.id)).filter(Boolean);
            members.forEach((member, index) => {
                const current = entry.list.children[index] || null;
                if (current === member) return;
                entry.list.insertBefore(member, current);
                moved = true;
            });
            return moved;
        }

        function render(family, entry) {
            const visibleIds = visibleMemberIds(family.key);
            const mode = familyMode(visibleIds.length);
            entry.item.hidden = mode === 'hidden';
            entry.item.dataset.mode = mode;
            let iconClass = `nav-icon fas ${family.icon}`;
            let labelText = family.label;
            if (mode === 'single') {
                const member = memberElement(visibleIds[0]);
                const memberIcon = member?.querySelector(':scope > .nav-link > .nav-icon');
                if (memberIcon) iconClass = memberIcon.className;
                labelText = textLabel(member) || labelText;
            }
            if (entry.icon.className !== iconClass) entry.icon.className = iconClass;
            if (entry.label.textContent !== labelText) entry.label.textContent = labelText;
            return `${family.key}=${visibleIds.join(',')}`;
        }

        function sync() {
            if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
            }
            let moved = false;
            const parts = [];
            FAMILIES.forEach(family => {
                const entry = nodes.get(family.key);
                if (!entry) return;
                if (placeMembers(family, entry)) moved = true;
                parts.push(render(family, entry));
            });
            const next = parts.join('|');
            const changed = moved || next !== signature;
            signature = next;
            if (!changed) return false;
            win.staffCompactSidebar?.refresh?.();
            win.staffAccountAccess?.syncSidebarHeaders?.();
            win.dispatchEvent(new CustomEvent('staff:menu-families-changed'));
            return true;
        }

        function scheduleSync() {
            if (syncTimer) return;
            syncTimer = setTimeout(sync, SYNC_DELAY_MS);
        }

        function memberIdOf(node) {
            return node && node.nodeType === 1 && node.tagName === 'LI' && node.id && familyOf(node.id)
                ? node.id : '';
        }

        function onMutations(records) {
            let resync = false;
            records.forEach(record => {
                if (record.type === 'childList') {
                    // Only member <li>s arriving or leaving matter (late or removed injected items).
                    if ([...record.addedNodes, ...record.removedNodes].some(memberIdOf)) resync = true;
                    return;
                }
                const target = record.target;
                if (memberIdOf(target)) {
                    // Visibility is compared by signature in sync(), so compact filter toggles stay no-ops.
                    resync = true;
                    return;
                }
                if (record.attributeName === 'class' && target.classList?.contains('nav-link')) {
                    // Desktop shortcut proxies (compact-sidebar.js) only mirror a member's state.
                    if (target.closest('.staff-compact-shortcut-proxy')) return;
                    if (target.classList.contains('staff-menu-family-link')) {
                        // Our own marking; a page that strips every .active (Kelola Pasien) gets it back.
                        if (!target.classList.contains('active')) scheduleTabs();
                        return;
                    }
                    const navId = memberIdOf(target.parentElement);
                    if (!navId) {
                        // A page outside every family took over: forget the family.
                        if (target.classList.contains('active')) {
                            lastActiveId = '';
                            scheduleTabs();
                        }
                        return;
                    }
                    if (target.classList.contains('active')) {
                        rememberTab(familyOf(navId).key, navId);
                        lastActiveId = navId;
                    }
                    scheduleTabs();
                }
            });
            if (resync) scheduleSync();
        }

        // Tab bar over the pages of a family. Tabs click the member's own nav link, so routes,
        // access checks and red dots stay per page.
        let tabBar = null;
        let lastActiveId = '';
        let tabsTimer = null;

        function activeMemberId() {
            for (const family of FAMILIES) {
                for (const member of family.members) {
                    const link = memberElement(member.id)?.querySelector(':scope > .nav-link');
                    if (link && link.classList.contains('active')) return member.id;
                }
            }
            return '';
        }

        // page:changed carries a page key (main.js: mobile action, nav id or title; registry: its key).
        // Returns the family member of that page, '' for a page outside families, or null when the
        // key says nothing (main.js titles and mobile actions such as 'kelola-pasien').
        function navIdForPage(pageKey) {
            if (!pageKey) return null;
            const registryNavId = win.staffPageRegistry?.get?.(pageKey)?.navId;
            const navId = registryNavId || (nav.querySelector(`li.nav-item[id="${CSS.escape(pageKey)}"]`) ? pageKey : '');
            if (!navId) return familyOf(pageKey) ? pageKey : null;
            return familyOf(navId) ? navId : '';
        }

        function ensureTabBar() {
            if (tabBar && tabBar.isConnected) return tabBar;
            const wrapper = doc.querySelector('.content-wrapper');
            if (!wrapper) return null;
            tabBar = doc.getElementById('staff-family-tabs');
            if (!tabBar) {
                tabBar = doc.createElement('nav');
                tabBar.id = 'staff-family-tabs';
                tabBar.className = 'staff-family-tabs';
                tabBar.setAttribute('role', 'tablist');
                tabBar.hidden = true;
                tabBar.addEventListener('click', onTabClick);
            }
            if (wrapper.firstElementChild !== tabBar) wrapper.insertBefore(tabBar, wrapper.firstChild);
            return tabBar;
        }

        function onTabClick(event) {
            const button = event.target.closest('button.staff-family-tab');
            if (!button || button.getAttribute('aria-selected') === 'true') return;
            event.preventDefault();
            memberElement(button.dataset.navTarget)?.querySelector(':scope > .nav-link')?.click();
        }

        function buildTab(member) {
            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'staff-family-tab';
            button.setAttribute('role', 'tab');
            button.dataset.navTarget = member.id;
            const label = doc.createElement('span');
            label.className = 'staff-family-tab-label';
            label.textContent = member.tab;
            const dot = doc.createElement('span');
            dot.className = 'staff-new-dot';
            dot.dataset.menuDot = member.id;
            dot.hidden = true;
            button.append(label, dot);
            return button;
        }

        function setTabsHeight(bar) {
            const height = bar && !bar.hidden ? `${bar.offsetHeight}px` : '0px';
            const style = doc.documentElement.style;
            if (style.getPropertyValue('--staff-family-tabs-height') !== height) {
                style.setProperty('--staff-family-tabs-height', height);
                // Pages that size themselves in px (Chat Komunitas) measure again.
                win.dispatchEvent(new CustomEvent('staff:menu-family-tabs-resized'));
            }
        }

        // showNoAccessPage (main.js) clears every active link and shows this page without page:changed.
        function noAccessShown() {
            const page = doc.getElementById('content-no-access-page');
            return Boolean(page) && !page.classList.contains('d-none') && !page.hidden;
        }

        // The family is active while one of its pages is open (single mode too: it is that page's
        // own menu). Member links sit in a collapsed list, so this is the only visible highlight.
        function markFamilyActive(currentKey) {
            nodes.forEach((entry, key) => {
                const wanted = key === currentKey;
                if (entry.link.classList.contains('active') !== wanted) entry.link.classList.toggle('active', wanted);
            });
        }

        function renderTabs() {
            if (tabsTimer) {
                clearTimeout(tabsTimer);
                tabsTimer = null;
            }
            const bar = ensureTabBar();
            if (noAccessShown()) lastActiveId = '';
            const currentId = activeMemberId() || lastActiveId;
            const family = currentId ? familyOf(currentId) : null;
            const visibleIds = family ? visibleMemberIds(family.key) : [];
            const show = Boolean(family) && familyMode(visibleIds.length) === 'tabs';
            markFamilyActive(family ? family.key : '');
            if (!bar) {
                setTabsHeight(null);
                return;
            }
            if (show) {
                const wanted = visibleIds.join(',');
                if (bar.dataset.family !== family.key || bar.dataset.members !== wanted) {
                    bar.replaceChildren(...family.members
                        .filter(member => visibleIds.includes(member.id))
                        .map(buildTab));
                    bar.dataset.family = family.key;
                    bar.dataset.members = wanted;
                    // New buttons start with hidden dots; the dot module paints them.
                    win.dispatchEvent(new CustomEvent('staff:menu-family-tabs-rendered'));
                }
                bar.querySelectorAll('button.staff-family-tab').forEach(button => {
                    const selected = button.dataset.navTarget === currentId;
                    button.setAttribute('aria-selected', selected ? 'true' : 'false');
                });
            }
            bar.hidden = !show;
            setTabsHeight(bar);
        }

        function scheduleTabs() {
            if (tabsTimer) return;
            tabsTimer = setTimeout(renderTabs, 0);
        }

        function onPageChanged(event) {
            // Remembered because some pages (showManagePatientsPage) strip every .nav-link.active.
            // The page key wins: staffPageRegistry.activate() fires this before hideAllPages()
            // clears the previous page's link, so that link may still be active here.
            const fromKey = navIdForPage(event?.detail?.page);
            lastActiveId = fromKey !== null ? fromKey : activeMemberId();
            // Synchronous: pages that size themselves right after (community chat) measure with the bar.
            renderTabs();
        }

        // Wrap now, synchronously, before compact-sidebar.js captures the sidebar nodes.
        FAMILIES.forEach(family => {
            const first = family.members.map(member => memberElement(member.id)).find(Boolean);
            if (!first || !nav.contains(first)) return;
            const entry = build(family);
            first.parentNode.insertBefore(entry.item, first);
        });
        sync();

        new MutationObserver(onMutations).observe(nav, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden']
        });
        const noAccess = doc.getElementById('content-no-access-page');
        if (noAccess) {
            new MutationObserver(scheduleTabs).observe(noAccess, { attributes: true, attributeFilter: ['class', 'hidden'] });
        }
        win.addEventListener('staff:access-changed', scheduleSync);
        doc.addEventListener('page:changed', onPageChanged);
        win.addEventListener('staff:menu-families-changed', renderTabs);
        lastActiveId = activeMemberId();
        renderTabs();

        Object.assign(familiesApi, { visibleMemberIds, open, sync });
    }
})(typeof window !== 'undefined' ? window : globalThis);
