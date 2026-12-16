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
    const item = document.createElement('li');
    item.className = 'nav-item';
    item.id = NAV_ID;
    item.innerHTML = `
        <a href="#" class="nav-link" data-staff-call="showStockOpnamePage">
            <i class="nav-icon fas fa-capsules"></i>
            <p>Stok Opname</p>
        </a>`;
    anchor.insertAdjacentElement('afterend', item);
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
    window.addEventListener('staff:access-changed', () => sync());
    sync();
}
