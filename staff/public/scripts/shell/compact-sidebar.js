(function installStaffCompactSidebar() {
    'use strict';

    const SHORTCUTS = {
        dokter: ['nav-dashboard', 'nav-docboard', 'nav-klinik-private', 'nav-antrian-online', 'nav-tanya-dokter'],
        staff: ['nav-dashboard', 'nav-docboard', 'nav-klinik-private', 'nav-kantor-saya', 'nav-antrian-online', 'nav-pasien-baru']
    };
    function revealSidebar() {
        document.documentElement.classList.remove('staff-compact-pending');
    }

    // One grouping for every menu surface: shell/menu-groups.js. Without it the
    // original sidebar stays as it is, so the panel keeps working.
    const menuGroups = window.staffMenuGroups;
    if (!menuGroups || !Array.isArray(menuGroups.GROUPS) || typeof menuGroups.groupKeyForHeader !== 'function') {
        revealSidebar();
        return;
    }
    const GROUPS = menuGroups.GROUPS;

    const nav = document.querySelector('.main-sidebar .nav-sidebar');
    const sidebar = document.querySelector('.main-sidebar .sidebar');
    const aside = document.querySelector('.main-sidebar');
    if (!nav || !sidebar || !aside) {
        revealSidebar();
        return;
    }

    const originalNodes = Array.from(nav.children);
    const originalItems = originalNodes.filter(node => node.classList?.contains('nav-item'));
    const groups = new Map();
    const openGroups = new Set();
    const closedGroups = new Set();
    const searchOpenedItems = new Set();
    // Shortcut members nested in a family (shell/menu-families.js) stay in their family;
    // the shortcut list shows a proxy that opens the member's own nav link.
    const proxies = new Map(); // member id -> { member, item, link, dot }
    let activeMenuIds = '';
    let attached = false;
    let currentUser = null;
    let searchInput = null;
    let onlineObserver = null;
    let badgeObserver = null;
    let activeObserver = null;
    let searchWrap = null;
    let collapseButton = null;
    let searchToggle = null;
    let onlineButton = null;

    function isDesktop() {
        // A small desktop window still uses the desktop navigation. Keep the
        // original sidebar for touch/mobile shells, rather than using width alone.
        return !document.documentElement.classList.contains('mobile-app-mode') &&
            !document.body.classList.contains('mobile-app-mode') &&
            (window.matchMedia('(min-width: 992px)').matches ||
                window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    }

    function isDoctor() {
        return Boolean(window.staffRoleConstants?.isSuperadminUser?.(currentUser));
    }

    function isAllowed(item) {
        return !item.hidden && !item.classList.contains('d-none') &&
            item.style.display !== 'none' && item.getAttribute('aria-hidden') !== 'true';
    }

    function menuLabel(item) {
        const label = item.querySelector(':scope > .nav-link > p');
        if (!label) return item.textContent.trim();
        return Array.from(label.childNodes)
            .filter(node => node.nodeType === Node.TEXT_NODE)
            .map(node => node.textContent).join(' ').trim() || label.textContent.trim();
    }

    function groupFor(header) {
        // Only Dashboard sits before the first header; it is always a shortcut,
        // but if it is not, it goes to the first group.
        return menuGroups.groupKeyForHeader(header) || GROUPS[0].key;
    }

    function makeButton(id, label, icon) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = id;
        button.setAttribute('aria-label', label);
        button.title = label;
        button.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
        return button;
    }

    function makeGroup(definition) {
        const item = document.createElement('li');
        item.className = 'nav-item staff-compact-group';
        item.dataset.group = definition.key;
        const button = makeButton(`staff-compact-group-${definition.key}`, definition.label, definition.icon);
        button.className = 'staff-compact-group-button';
        button.innerHTML += `<span class="staff-compact-label">${definition.label}</span>` +
            '<span class="staff-compact-group-badge" hidden></span>' +
            '<i class="fas fa-chevron-down staff-compact-chevron" aria-hidden="true"></i>';
        button.setAttribute('aria-expanded', 'false');
        const list = document.createElement('ul');
        list.className = 'nav nav-treeview';
        list.id = `staff-compact-list-${definition.key}`;
        button.setAttribute('aria-controls', list.id);
        item.append(button, list);
        const positionFlyout = () => {
            const top = Math.max(8, Math.min(item.getBoundingClientRect().top, window.innerHeight - 320));
            list.style.top = `${top}px`;
        };
        item.addEventListener('mouseenter', positionFlyout);
        item.addEventListener('focusin', positionFlyout);
        button.addEventListener('click', () => {
            if (item.classList.contains('menu-open')) {
                openGroups.delete(definition.key);
                closedGroups.add(definition.key);
            } else {
                closedGroups.delete(definition.key);
                openGroups.add(definition.key);
            }
            refresh();
        });
        groups.set(definition.key, { item, button, list });
        return item;
    }

    function makeControls() {
        searchWrap = document.createElement('div');
        searchWrap.className = 'staff-compact-search-wrap';
        searchWrap.innerHTML = '<i class="fas fa-search" aria-hidden="true"></i>';
        searchInput = document.createElement('input');
        searchInput.id = 'staff-compact-search';
        searchInput.type = 'search';
        searchInput.placeholder = 'Cari menu...';
        searchInput.setAttribute('aria-label', 'Cari menu staff');
        searchInput.autocomplete = 'off';
        searchWrap.appendChild(searchInput);
        searchInput.addEventListener('input', () => {
            closedGroups.clear();
            refresh();
        });
        sidebar.insertBefore(searchWrap, sidebar.querySelector('nav'));

        collapseButton = makeButton('staff-compact-collapse', 'Ciutkan sidebar', 'fa-angle-double-left');
        collapseButton.className = 'staff-compact-collapse';
        collapseButton.addEventListener('click', () => {
            document.body.classList.toggle('sidebar-collapse');
            const collapsed = document.body.classList.contains('sidebar-collapse');
            collapseButton.setAttribute('aria-label', collapsed ? 'Bentangkan sidebar' : 'Ciutkan sidebar');
            collapseButton.title = collapsed ? 'Bentangkan sidebar' : 'Ciutkan sidebar';
        });
        sidebar.querySelector('.sidebar-logo')?.appendChild(collapseButton);

        searchToggle = makeButton('staff-compact-search-toggle', 'Cari menu', 'fa-search');
        searchToggle.className = 'staff-compact-search-toggle';
        searchToggle.addEventListener('click', () => {
            document.body.classList.remove('sidebar-collapse');
            searchInput.focus();
        });
        sidebar.insertBefore(searchToggle, searchWrap);

        onlineButton = makeButton('staff-compact-online', 'Tampilkan pengguna online', 'fa-circle');
        onlineButton.className = 'staff-compact-online';
        onlineButton.innerHTML += '<span>Online <strong id="staff-compact-online-count">0</strong></span>';
        onlineButton.addEventListener('click', () => {
            const open = sidebar.classList.toggle('staff-compact-online-open');
            onlineButton.setAttribute('aria-expanded', String(open));
        });
        onlineButton.setAttribute('aria-expanded', 'false');
        sidebar.insertBefore(onlineButton, document.getElementById('online-users-panel'));
        const count = document.getElementById('online-count');
        if (count) {
            const syncCount = () => {
                const target = document.getElementById('staff-compact-online-count');
                if (target) target.textContent = count.textContent.trim();
            };
            syncCount();
            onlineObserver = new MutationObserver(syncCount);
            onlineObserver.observe(count, { childList: true, characterData: true, subtree: true });
        }
    }

    function memberLinkOf(member) {
        return member.querySelector(':scope > .nav-link');
    }

    function makeRailBadge() {
        const railBadge = document.createElement('span');
        railBadge.className = 'staff-compact-rail-badge';
        railBadge.hidden = true;
        return railBadge;
    }

    function makeProxy(member) {
        const source = memberLinkOf(member);
        const item = document.createElement('li');
        item.className = 'nav-item staff-compact-shortcut-proxy';
        item.dataset.shortcutFor = member.id;
        const link = document.createElement('a');
        link.href = '#';
        link.className = 'nav-link';
        const icon = source?.querySelector(':scope > .nav-icon');
        if (icon) link.appendChild(icon.cloneNode(true));
        const label = document.createElement('p');
        label.textContent = menuLabel(member);
        link.title = label.textContent;
        const dot = document.createElement('span');
        dot.className = 'staff-new-dot';
        dot.dataset.menuDot = member.id;
        dot.hidden = true;
        dot.setAttribute('aria-label', 'Ada yang baru');
        link.append(label, dot, makeRailBadge());
        link.addEventListener('click', event => {
            event.preventDefault();
            memberLinkOf(member)?.click();
        });
        item.appendChild(link);
        proxies.set(member.id, { member, item, link, dot });
        return item;
    }

    function attach() {
        if (attached) {
            revealSidebar();
            return false;
        }
        if (!isDesktop()) {
            revealSidebar();
            return false;
        }
        attached = true;
        aside.classList.add('staff-compact-enabled');
        makeControls();
        nav.replaceChildren();
        const heading = document.createElement('li');
        heading.className = 'nav-header staff-compact-shortcuts-label';
        heading.textContent = 'PINTASAN';
        const shortcutHost = document.createElement('li');
        shortcutHost.className = 'staff-compact-shortcuts-host';
        const shortcutList = document.createElement('ul');
        shortcutList.id = 'staff-compact-shortcuts';
        shortcutList.className = 'nav nav-pills flex-column';
        shortcutHost.appendChild(shortcutList);
        nav.append(heading, shortcutHost);
        GROUPS.forEach(definition => nav.appendChild(makeGroup(definition)));
        const empty = document.createElement('li');
        empty.id = 'staff-compact-empty';
        empty.className = 'staff-compact-empty';
        empty.textContent = 'Menu tidak ditemukan';
        empty.hidden = true;
        nav.appendChild(empty);

        const shortcuts = new Set(SHORTCUTS[isDoctor() ? 'dokter' : 'staff']);
        let header = '';
        originalNodes.forEach(node => {
            if (node.classList?.contains('nav-header')) {
                header = node.textContent.trim();
                return;
            }
            if (!node.classList?.contains('nav-item')) return;
            const link = node.querySelector(':scope > .nav-link');
            if (link) link.title = menuLabel(node);
            if (shortcuts.has(node.id)) {
                shortcutList.appendChild(node);
                if (link) link.appendChild(makeRailBadge());
                return;
            }
            groups.get(groupFor(header)).list.appendChild(node);
            // A shortcut nested in a family keeps its place there and gets a proxy here,
            // at the family's position in the sidebar order.
            if (node.classList.contains('staff-menu-family')) {
                node.querySelectorAll(':scope > .staff-menu-family-members > li.nav-item[id]').forEach(member => {
                    if (shortcuts.has(member.id) && !proxies.has(member.id)) shortcutList.appendChild(makeProxy(member));
                });
            }
        });
        badgeObserver = new MutationObserver(() => {
            if (attached) refreshBadges();
        });
        originalItems.forEach(item => {
            item.querySelectorAll('.staff-new-dot').forEach(badge => {
                badgeObserver.observe(badge, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
            });
        });
        activeObserver = new MutationObserver(refresh);
        originalItems.forEach(item => {
            item.querySelectorAll('.nav-link').forEach(link => {
                activeObserver.observe(link, { attributes: true, attributeFilter: ['class'] });
            });
        });
        refresh();
        revealSidebar();
        return true;
    }

    function badgeCount(item) {
        // Global rule: sidebar menus use the "new" red dot (shell/menu-new-badges.js).
        // Each visible dot counts once; the compact group/rail badge renders as a dot.
        return Array.from(item.querySelectorAll('.staff-new-dot')).reduce((total, dot) => (
            total + (dot.hidden || dot.style.display === 'none' ? 0 : 1)
        ), 0);
    }

    function refreshBadges() {
        groups.forEach(group => {
            const badge = group.button.querySelector('.staff-compact-group-badge');
            const total = Array.from(group.list.children).reduce((sum, item) => sum + (isAllowed(item) ? badgeCount(item) : 0), 0);
            badge.hidden = total === 0;
            badge.textContent = '';
            badge.setAttribute('aria-label', total ? 'Ada yang baru' : '');
        });
        proxies.forEach(({ member, dot }) => {
            // Same state as the member's own dot (shell/menu-new-badges.js paints both).
            const memberDot = memberLinkOf(member)?.querySelector(`.staff-new-dot[data-menu-dot="${member.id}"]`);
            dot.hidden = !memberDot || memberDot.hidden || memberDot.style.display === 'none';
        });
        const shortcuts = document.getElementById('staff-compact-shortcuts');
        shortcuts?.querySelectorAll(':scope > .nav-item').forEach(item => {
            const badge = item.querySelector('.staff-compact-rail-badge');
            if (!badge) return;
            const count = isAllowed(item) ? badgeCount(item) : 0;
            badge.hidden = count === 0;
            badge.textContent = '';
            badge.setAttribute('aria-label', count ? 'Ada yang baru' : '');
        });
    }

    function refresh() {
        if (!attached) return;
        // A family <li> has no id: name the active member instead, so moving between two
        // pages of one family counts as a page change, as it does for top-level menus.
        const currentActiveMenuIds = originalItems
            .flatMap(item => Array.from(item.querySelectorAll('.nav-link.active'))
                .map(link => link.parentElement?.id || item.dataset.family || item.id))
            .join(',');
        if (currentActiveMenuIds !== activeMenuIds) {
            closedGroups.clear();
            activeMenuIds = currentActiveMenuIds;
        }
        // Labels change (a family left with one page takes that page's name).
        originalItems.forEach(item => {
            const link = item.querySelector(':scope > .nav-link');
            if (!link) return;
            const label = menuLabel(item);
            if (link.title !== label) link.title = label;
        });
        proxies.forEach(({ member, item, link }) => {
            item.hidden = !isAllowed(member);
            link.classList.toggle('active', Boolean(memberLinkOf(member)?.classList.contains('active')));
        });
        const query = searchInput.value.trim().toLocaleLowerCase('id');
        let matches = 0;
        document.querySelectorAll('#staff-compact-shortcuts > .nav-item').forEach(item => {
            const match = isAllowed(item) && (!query || menuLabel(item).toLocaleLowerCase('id').includes(query));
            item.classList.toggle('staff-compact-filtered', !match);
            if (match) matches++;
        });
        groups.forEach((group, key) => {
            let visible = 0;
            let active = false;
            Array.from(group.list.children).forEach(item => {
                const allowed = isAllowed(item);
                const ownMatch = !query || menuLabel(item).toLocaleLowerCase('id').includes(query);
                let nestedMatches = 0;
                const nestedList = item.querySelector(':scope > .nav-treeview');
                nestedList?.querySelectorAll(':scope > .nav-item').forEach(child => {
                    const childMatch = allowed && isAllowed(child) &&
                        (ownMatch || menuLabel(child).toLocaleLowerCase('id').includes(query));
                    child.classList.toggle('staff-compact-filtered', !childMatch);
                    if (childMatch) nestedMatches++;
                });
                if (query && nestedMatches > 0 && !ownMatch) {
                    if (!item.classList.contains('menu-open')) searchOpenedItems.add(item);
                    item.classList.add('menu-open');
                    if (nestedList) nestedList.style.display = 'block';
                } else if (searchOpenedItems.has(item)) {
                    item.classList.remove('menu-open');
                    searchOpenedItems.delete(item);
                    if (nestedList) nestedList.style.display = '';
                }
                const match = allowed && (ownMatch || nestedMatches > 0);
                item.classList.toggle('staff-compact-filtered', !match);
                if (match) visible++;
                if (allowed && item.querySelector('.nav-link.active')) active = true;
            });
            const open = !closedGroups.has(key) && (query ? visible > 0 : openGroups.has(key) || active);
            group.item.style.display = visible > 0 ? '' : 'none';
            group.item.classList.toggle('menu-open', open);
            group.list.style.display = open ? 'block' : 'none';
            group.button.classList.toggle('active', active);
            group.button.setAttribute('aria-expanded', String(open));
            matches += visible;
        });
        const empty = document.getElementById('staff-compact-empty');
        if (empty) empty.hidden = !query || matches > 0;
        refreshBadges();
    }

    function detach() {
        if (!attached) {
            revealSidebar();
            return;
        }
        attached = false;
        badgeObserver?.disconnect();
        activeObserver?.disconnect();
        onlineObserver?.disconnect();
        groups.clear();
        openGroups.clear();
        closedGroups.clear();
        searchOpenedItems.clear();
        proxies.forEach(({ item }) => item.remove());
        proxies.clear();
        activeMenuIds = '';
        originalItems.forEach(item => {
            item.classList.remove('staff-compact-filtered');
            item.querySelector('.staff-compact-rail-badge')?.remove();
        });
        nav.replaceChildren(...originalNodes);
        searchWrap?.remove();
        collapseButton?.remove();
        searchToggle?.remove();
        onlineButton?.remove();
        sidebar.classList.remove('staff-compact-online-open');
        aside.classList.remove('staff-compact-enabled');
        revealSidebar();
    }

    function syncViewport() {
        if (isDesktop()) attach();
        else detach();
    }

    window.staffCompactSidebar = {
        init(user) {
            currentUser = user;
            // Families settle their visibility a moment after access changes; take it now.
            window.staffMenuFamilies?.sync?.();
            const result = attach();
            if (attached) refresh();
            return result || attached;
        },
        refresh,
        destroy: detach
    };
    window.addEventListener('resize', syncViewport);
    document.addEventListener('staffPageChanged', refresh);
    // Dots may be injected/updated after attach (shell/menu-new-badges.js).
    window.addEventListener('staff:menu-dots-changed', () => {
        if (attached) refreshBadges();
    });
})();
