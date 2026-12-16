/**
 * Sidebar item + page container for "Stok Opname" (staff blind counting).
 *
 * The markup is injected here (not in index-adminlte.html, which has a byte budget).
 * Shown only to staff holding `stock_opname.count` (doctors and protected accounts always hold it).
 * The page itself lives in pages/stock-opname-page.js (feature 'stockOpname').
 */
const NAV_ID = 'nav-stock-opname';
const CONTENT_ID = 'content-stock-opname';
const PAGE_KEY = 'stock-opname';
const FRAGMENT = '/staff/public/fragments/pages/content-stock-opname.html';
const MAX_USER_RETRIES = 10;

let started = false;
let retries = 0;
// The injected <li>. compact-sidebar.js rebuilds the nav from the nodes it captured at load
// (attach/detach), which drops this item; it is put back (same element: keeps dot and state).
let navItem = null;
let navObserver = null;
let resyncTimer = null;

function currentUser() {
    return window.currentStaffUser || window.auth?.currentUser || null;
}

function canCount() {
    // Without a loaded user hasAccountPermission would answer true for everyone, so wait for the user.
    if (!currentUser()) return false;
    return typeof window.hasAccountPermission === 'function'
        && window.hasAccountPermission('stock_opname.count');
}

function ensureContainer() {
    let container = document.getElementById(CONTENT_ID);
    if (container) return container;
    const anchor = document.getElementById('content-drug-audit');
    if (!anchor) return null;
    container = document.createElement('div');
    container.id = CONTENT_ID;
    container.className = 'd-none';
    container.setAttribute('data-page-fragment', FRAGMENT);
    anchor.insertAdjacentElement('afterend', container);
    // main.js keeps a map of page containers (hideAllPages); register the new one now.
    window.initPages?.();
    return container;
}

function ensureNavItem() {
    if (document.getElementById(NAV_ID)) return true;
    const anchor = document.getElementById('management-nav-kelola-obat');
    if (!anchor) return false;
    if (!navItem) {
        navItem = document.createElement('li');
        navItem.className = 'nav-item';
        navItem.id = NAV_ID;
        navItem.innerHTML = `
        <a href="#" class="nav-link" data-staff-call="showStockOpnamePage">
            <i class="nav-icon fas fa-capsules"></i>
            <p>Stok Opname</p>
        </a>`;
    }
    anchor.insertAdjacentElement('afterend', navItem);
    window.staffCompactSidebar?.refresh?.();
    return true;
}

function removeNavItem() {
    document.getElementById(NAV_ID)?.remove();
}

function sync() {
    if (!currentUser()) {
        if (retries < MAX_USER_RETRIES) {
            retries += 1;
            setTimeout(sync, 1000);
        }
        return;
    }
    if (canCount()) {
        ensureContainer();
        ensureNavItem();
    } else {
        removeNavItem();
    }
}

// Debounced: compact-sidebar moves many nodes at once.
function scheduleNavResync() {
    if (resyncTimer) return;
    resyncTimer = setTimeout(() => {
        resyncTimer = null;
        if (canCount()) ensureNavItem();
    }, 50);
}

function onSidebarMutation(records) {
    // Records made only by inserting/removing our own item are ignored (no mutation loop).
    const foreign = records.some((record) => ![...record.addedNodes, ...record.removedNodes]
        .every((node) => node === navItem));
    if (!foreign || document.getElementById(NAV_ID)) return;
    scheduleNavResync();
}

function observeSidebar() {
    if (navObserver) return;
    const nav = document.querySelector('.main-sidebar .nav-sidebar');
    if (!nav) return;
    navObserver = new MutationObserver(onSidebarMutation);
    navObserver.observe(nav, { childList: true, subtree: true });
}

function hideWhenLeaving(event) {
    if (event?.detail?.page === PAGE_KEY) return;
    document.getElementById(CONTENT_ID)?.classList.add('d-none');
}

async function showStockOpnamePage() {
    if (!canCount()) return;
    ensureContainer();
    ensureNavItem();
    await window.ensureRegisteredPage?.(PAGE_KEY);
    if (typeof window.ensureStaffFeature === 'function') await window.ensureStaffFeature('stockOpname');
    if (typeof window.hideAllPages === 'function') window.hideAllPages();
    document.getElementById(CONTENT_ID)?.classList.remove('d-none');
    window.setTitleAndActive?.('Stok Opname', NAV_ID, PAGE_KEY);
    window.initStockOpnamePage?.();
}

export function initStockOpnameNav() {
    if (started) {
        sync();
        return;
    }
    started = true;
    window.showStockOpnamePage = showStockOpnamePage;
    document.addEventListener('page:changed', hideWhenLeaving);
    document.addEventListener('page:changed', () => sync());
    window.addEventListener('staff:access-changed', () => sync());
    observeSidebar();
    sync();
}
