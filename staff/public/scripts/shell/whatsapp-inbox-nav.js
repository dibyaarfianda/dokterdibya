/**
 * Sidebar item + page container for "Pesan WhatsApp" (what patients send to the clinic
 * WhatsApp number; staff can only READ it).
 *
 * The markup is injected here (not in index-adminlte.html, which has a byte budget).
 * Shown only to staff holding `whatsapp_inbox.view` (doctors and protected accounts always hold it).
 * The page itself is the staff feature 'whatsappInbox' (loaded by the feature loader only).
 */
const NAV_ID = 'nav-whatsapp-inbox';
const CONTENT_ID = 'whatsapp-inbox-page';
const PAGE_KEY = 'whatsapp-inbox';
const MAX_USER_RETRIES = 10;

let started = false;
let retries = 0;
// The injected <li>. compact-sidebar.js rebuilds the nav from the nodes it captured at load,
// which drops this item; it is put back (same element: keeps its red dot and state).
let navItem = null;
let navObserver = null;
let resyncTimer = null;

function currentUser() {
    return window.currentStaffUser || window.auth?.currentUser || null;
}

function canRead() {
    // Without a loaded user hasAccountPermission would answer true for everyone, so wait for the user.
    if (!currentUser()) return false;
    return typeof window.hasAccountPermission === 'function'
        && window.hasAccountPermission('whatsapp_inbox.view');
}

function ensureContainer() {
    let container = document.getElementById(CONTENT_ID);
    if (container) return container;
    const anchor = document.getElementById('content-drug-audit');
    if (!anchor) return null;
    container = document.createElement('div');
    container.id = CONTENT_ID;
    container.className = 'd-none';
    anchor.insertAdjacentElement('afterend', container);
    // hideAllPages() hides every element whose id ends in "-page", so no registration is needed.
    return container;
}

function ensureNavItem() {
    if (document.getElementById(NAV_ID)) return true;
    const anchor = document.getElementById('nav-tanya-dokter');
    if (!anchor) return false;
    if (!navItem) {
        navItem = document.createElement('li');
        navItem.className = 'nav-item';
        navItem.id = NAV_ID;
        navItem.innerHTML = `
        <a href="#" class="nav-link" data-staff-call="showWhatsAppInboxPage">
            <i class="nav-icon fab fa-whatsapp"></i>
            <p>Pesan WhatsApp</p>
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
    if (canRead()) {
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
        if (canRead()) ensureNavItem();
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

async function showWhatsAppInboxPage() {
    if (!canRead()) return;
    ensureContainer();
    ensureNavItem();
    if (typeof window.ensureStaffFeature === 'function') await window.ensureStaffFeature('whatsappInbox');
    if (typeof window.hideAllPages === 'function') window.hideAllPages();
    document.getElementById(CONTENT_ID)?.classList.remove('d-none');
    window.setTitleAndActive?.('Pesan WhatsApp', NAV_ID, PAGE_KEY);
    window.initWhatsAppInboxPage?.();
}

export function initWhatsAppInboxNav() {
    if (started) {
        sync();
        return;
    }
    started = true;
    window.showWhatsAppInboxPage = showWhatsAppInboxPage;
    document.addEventListener('page:changed', hideWhenLeaving);
    document.addEventListener('page:changed', () => sync());
    window.addEventListener('staff:access-changed', () => sync());
    observeSidebar();
    sync();
}
