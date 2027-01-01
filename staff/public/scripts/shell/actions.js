(function initStaffShellActions() {
var shellActionsInitialized = false;

function callGlobal(fnName) {
    if (typeof window[fnName] !== 'function') return false;
    window[fnName]();
    return true;
}

function logoutFallback() {
    localStorage.removeItem(window.TOKEN_KEY);
    sessionStorage.removeItem(window.TOKEN_KEY);
    localStorage.removeItem('cache_version');
    window.location.replace('/staff/public/login.html');
}

// The phone app for patient messages. Shown only when the server says it is switched on (200).
var INBOX_APP_ITEM = { icon: 'fa-mobile-alt', text: 'Pasang Surat Wanita di HP', color: '#0d6efd', permission: 'community_chat.view',
    href: '/inbox-pasien/', askFirst: '/api/staff-inbox/devices' };

function showWhenAvailable(link, url) {
    link.style.display = 'none';
    fetch(url, { headers: { Authorization: 'Bearer ' + (window.getAuthToken?.() || '') }, cache: 'no-store' })
        .then(function(response) { if (response.status === 200) link.style.display = 'flex'; })
        .catch(function() {});
}

function openMobileMenu() {
    // Remove existing if any
    var existing = document.getElementById('dynamic-mobile-menu');
    if(existing) existing.remove();

    // Create container with FLEXBOX to position content at bottom
    var container = document.createElement('div');
    container.id = 'dynamic-mobile-menu';
    container.style.position = 'fixed';
    container.style.top = '0';
    container.style.left = '0';
    container.style.width = '100%';
    container.style.height = '100%';
    container.style.zIndex = '2147483647';
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.justifyContent = 'flex-end';

    // Create overlay as background
    var overlay = document.createElement('div');
    overlay.style.position = 'absolute';
    overlay.style.top = '0';
    overlay.style.left = '0';
    overlay.style.width = '100%';
    overlay.style.height = '100%';
    overlay.style.background = 'rgba(0,0,0,0.5)';
    overlay.style.zIndex = '1';
    overlay.onclick = closeMobileMenu;

    // Create content panel - NO position absolute, just flex child
    var content = document.createElement('div');
    content.style.position = 'relative';
    content.style.zIndex = '2';
    content.style.width = '100%';
    content.style.backgroundColor = '#ffffff';
    content.style.borderTopLeftRadius = '20px';
    content.style.borderTopRightRadius = '20px';
    content.style.maxHeight = '70%';
    content.style.overflowY = 'auto';
    content.style.boxShadow = '0 -4px 20px rgba(0,0,0,0.3)';

    // Header
    var header = document.createElement('div');
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.padding = '16px 20px';
    header.style.borderBottom = '1px solid #eee';

    var title = document.createElement('span');
    title.style.fontWeight = '600';
    title.style.fontSize = '16px';
    title.style.color = '#333';
    title.textContent = 'Menu Lainnya';

    var closeBtn = document.createElement('button');
    closeBtn.style.background = 'none';
    closeBtn.style.border = 'none';
    closeBtn.style.fontSize = '24px';
    closeBtn.style.color = '#666';
    closeBtn.style.padding = '4px 8px';
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = closeMobileMenu;

    header.appendChild(title);
    header.appendChild(closeBtn);

    // Menu items container
    var items = document.createElement('div');
    items.style.padding = '8px 0 16px 0';

    var menuData = [
        {icon: 'fa-flask', text: 'Laboratorium', fn: 'showLaboratoriumPage', color: '#268477', permission: 'lab_exam.view'},
        {icon: 'fa-user-cog', text: 'Profil', fn: 'showProfileSettings', color: '#0d6efd'},
        {icon: 'fa-capsules', text: 'Obat', fn: 'showKelolaObatManagementPage', color: '#0d6efd'},
        {icon: 'fa-prescription', text: 'Template Resep', fn: 'showTemplateResepPage', color: '#0d6efd', doctorOnly: true},
        {icon: 'fa-hand-holding-medical', text: 'Tarif', fn: 'showKelolaTindakanPage', color: '#0d6efd'},
        {icon: 'fa-calendar-day', text: 'Pengaturan Booking', fn: 'showBookingSettingsPage', color: '#0d6efd', doctorOnly: true},
        {icon: 'fa-pills', text: 'Penjualan', fn: 'showPenjualanObatPage', color: '#0d6efd'},
        {icon: 'divider'},
        INBOX_APP_ITEM,
        {icon: 'fa-sync-alt', text: 'Perbarui Aplikasi', fn: 'clearAppCache', color: '#6c757d'},
        {icon: 'divider'},
        {icon: 'fa-sign-out-alt', text: 'Logout', fn: 'handleLogout', color: '#dc3545'}
    ];

    if (window.staffMobileQuickMenu) {
        const sections = window.staffMobileQuickMenu.groupedMoreItems();
        const grouped = [];
        sections.forEach(function(section) {
            if (section.label) grouped.push({ icon: 'heading', text: section.label });
            section.items.forEach(function(entry) { grouped.push(entry); });
        });
        menuData = [
            { icon: 'fa-sliders-h', text: 'Atur Quick Menu', run: window.staffMobileQuickMenu.openEditor, color: '#0d6efd' },
            ...grouped,
            { icon: 'divider' },
            INBOX_APP_ITEM,
            { icon: 'fa-sync-alt', text: 'Perbarui Aplikasi', fn: 'clearAppCache', color: '#6c757d' },
            { icon: 'fa-sign-out-alt', text: 'Logout', fn: 'handleLogout', color: '#dc3545' }
        ];
    }

    menuData.forEach(function(item) {
        if (item.permission && typeof window.hasAccountPermission === 'function' && !window.hasAccountPermission(item.permission)) return;
        if (item.doctorOnly && !window.staffRoleConstants?.isProtectedAccountUser?.(window.currentStaffUser || window.auth?.currentUser)) return;
        if (item.icon === 'heading') {
            var heading = document.createElement('div');
            heading.textContent = item.text;
            heading.style.fontSize = '11px';
            heading.style.textTransform = 'uppercase';
            heading.style.letterSpacing = '0.04em';
            heading.style.color = '#8a8f98';
            heading.style.padding = '12px 20px 4px';
            items.appendChild(heading);
        } else if (item.icon === 'divider') {
            var divider = document.createElement('div');
            divider.style.height = '1px';
            divider.style.background = '#eee';
            divider.style.margin = '8px 20px';
            items.appendChild(divider);
        } else {
            var link = document.createElement('a');
            link.href = '#';
            link.style.display = 'flex';
            link.style.alignItems = 'center';
            link.style.gap = '14px';
            link.style.padding = '14px 20px';
            link.style.color = item.color === '#dc3545' ? '#dc3545' : '#333';
            link.style.textDecoration = 'none';
            link.style.fontSize = '14px';
            link.onclick = function(e) {
                e.preventDefault();
                closeMobileMenu();
                if (item.run) item.run();
                else if (typeof window[item.fn] === 'function') window[item.fn]();
            };
            if (item.href) {
                // Outside the panel's own app, so that the browser can install it.
                link.href = item.href;
                link.target = '_blank';
                link.rel = 'noopener';
                link.onclick = function() { setTimeout(closeMobileMenu, 0); };
            }
            if (item.askFirst) showWhenAvailable(link, item.askFirst);

            var icon = document.createElement('i');
            icon.className = 'fas ' + item.icon;
            icon.style.width = '24px';
            icon.style.fontSize = '18px';
            icon.style.color = item.color;
            icon.style.textAlign = 'center';

            var text = document.createTextNode(' ' + item.text);

            link.appendChild(icon);
            link.appendChild(text);
            if (item.dotKey || item.navId) {
                var dot = document.createElement('span');
                dot.className = 'staff-new-dot';
                dot.dataset.menuDot = item.dotKey || item.navId;
                dot.hidden = true;
                link.appendChild(dot);
            }
            items.appendChild(link);
        }
    });

    content.appendChild(header);
    content.appendChild(items);
    container.appendChild(overlay);
    container.appendChild(content);
    document.body.appendChild(container);
    document.body.style.overflow = 'hidden';
    window.staffMenuNewBadges?.apply();
}
function closeMobileMenu() {
    var m = document.getElementById('dynamic-mobile-menu');
    if(m) m.remove();
    document.body.style.overflow = '';
}
// The Inbox Pasien app on the same site keeps its own worker and cache.
function clearAppCache() {
    if(!confirm('Hapus cache dan muat ulang aplikasi?\nAnda perlu login ulang.')) return;
    var done = function(){ window.location.reload(true); };
    var tasks = [];
    if('serviceWorker' in navigator) {
        tasks.push(
            navigator.serviceWorker.getRegistrations().then(function(regs){
                return Promise.all(regs.filter(function(r){ return !new URL(r.scope).pathname.startsWith('/inbox-pasien/'); }).map(function(r){ return r.unregister(); }));
            })
        );
    }
    if('caches' in window) {
        tasks.push(
            caches.keys().then(function(keys){
                return Promise.all(keys.filter(function(k){ return !k.startsWith('inbox-pasien-'); }).map(function(k){ return caches.delete(k); }));
            })
        );
    }
    localStorage.removeItem(window.TOKEN_KEY);
    sessionStorage.removeItem(window.TOKEN_KEY);
    Promise.all(tasks).then(done).catch(done);
}
function mobileNavClick(btn, action) {
    document.querySelectorAll('#mobile-action-bar button').forEach(function(button) {
        var active = button === btn;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
}

function syncMobileNavForPage(page) {
    if (!page) return;
    var pageActions = {
        'dashboard': 'dashboard',
        'klinik-private': 'klinik',
        'sunday-clinic': 'klinik',
        'hospital-appointments': 'klinik',
        'appointments': 'klinik',
        'docboard': 'docboard',
        'kelola-pasien': 'pasien',
        'patients': 'pasien',
        'hospital-patients': 'pasien',
        'tanya-dokter': 'tanya',
        'profile-settings': 'profile',
        'laboratorium': 'laboratorium'
    };
    var action = pageActions[page] || (page === 'community-chat' ? 'community' : 'nav-' + page);
    var selectedButton = document.getElementById('mobile-btn-' + window.staffMobileQuickMenu?.activeKey())
        || document.getElementById('mobile-btn-' + action);
    if (!selectedButton && window.staffMobileQuickMenu) {
        selectedButton = Array.from(document.querySelectorAll('#mobile-action-bar [data-mobile-nav]')).find(button => {
            var navId = button.dataset.mobileNav;
            return document.getElementById(navId)?.querySelector(':scope > .nav-link.active');
        });
    }
    mobileNavClick(selectedButton || document.getElementById('mobile-btn-more'), action);
}

const shellActionHandlers = {
    'open-profile-settings': function() {
        callGlobal('showProfileSettings');
    },
    'logout': function() {
        if (!callGlobal('handleLogout')) {
            logoutFallback();
        }
    },
    'show-dashboard': function() {
        callGlobal('showDashboardPage');
    },
    'show-kantor-saya': function() {
        callGlobal('showKantorSayaPage');
    },
    'show-klinik-private': function() {
        callGlobal('showKlinikPrivatePage');
    },
    'show-sunday-clinic-closing': function() {
        callGlobal('showSundayClinicClosingPage');
    },
    'show-antrian-online': function() {
        callGlobal('showAntrianOnlinePage');
    },
    'show-manage-patients': function() {
        callGlobal('showManagePatientsPage');
    },
    'show-tanya-dokter': function() {
        callGlobal('showTanyaDokterPage');
    },
    'mobile-nav': function(element) {
        var action = element.dataset.mobileNav || '';
        mobileNavClick(element, action);

        if (window.staffMobileQuickMenu?.navigate(action)) return true;

        if (action === 'dashboard') return callGlobal('showDashboardPage');
        if (action === 'klinik') return callGlobal('showKlinikPrivatePage');
        if (action === 'docboard') return callGlobal('showDocboardPage');
        if (action === 'pasien') return callGlobal('showManagePatientsPage');
        if (action === 'tanya') return callGlobal('showTanyaDokterPage');
        if (action === 'more') return openMobileMenu();
    },
    'open-mobile-menu': function() {
        openMobileMenu();
    }
};

function bindShellActions() {
    if (shellActionsInitialized) return;
    shellActionsInitialized = true;

    document.addEventListener('page:changed', function(event) {
        syncMobileNavForPage(event.detail?.page);
    });
    syncMobileNavForPage(window.__currentPage || window.staffPageRegistry?.activeKey || 'dashboard');

    document.addEventListener('click', function(event) {
        var target = event.target.closest('[data-shell-action]');
        if (target) {
            var actionName = target.dataset.shellAction || '';
            var handler = shellActionHandlers[actionName];
            if (typeof handler !== 'function') return;

            event.preventDefault();
            handler(target, event);
            return;
        }

        target = event.target.closest('[data-staff-call]');
        if (!target) return;
        var globalHandler = window[target.dataset.staffCall || ''];
        if (typeof globalHandler !== 'function') return;
        event.preventDefault();
        var args = JSON.parse(target.dataset.staffArgs || '[]');
        globalHandler.apply(window, args);

        var afterHandler = window[target.dataset.staffAfter || ''];
        if (typeof afterHandler === 'function') {
            var afterArgs = JSON.parse(target.dataset.staffAfterArgs || '[]');
            afterHandler.apply(window, afterArgs);
        }
    });
}

bindShellActions();

window.openMobileMenu = openMobileMenu;
window.closeMobileMenu = closeMobileMenu;
window.clearAppCache = clearAppCache;
window.mobileNavClick = mobileNavClick;
window.syncMobileNavForPage = syncMobileNavForPage;
})();
