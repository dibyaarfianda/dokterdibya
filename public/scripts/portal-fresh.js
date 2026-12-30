/*
 * Brings a new version of the portal to a patient who never closes it.
 *
 * A page that is opened is always the newest one, but the installed portal is mostly just left and picked up again,
 * for days, on the same page. So each time she comes back, this page compares its own version (the ?v= of this file)
 * with the one on the server (CACHE_VERSION in /sw.js) and loads itself again when they differ.
 *
 * It never does so while she could lose something: typed text, a chosen photo, an open window, or a form used in the
 * last ten minutes (the camera also hides the page). With an open window it waits until she has closed it, otherwise
 * for the next time she comes back.
 * Only on pages that show information. Never on a page with a booking, payment, form or running timer
 * (list in PortalFresh.test.js): those are always opened anew.
 */
(function () {
    'use strict';

    const script = document.currentScript;
    const mine = script && new URL(script.src, location.href).searchParams.get('v');
    if (!mine || window.top !== window) return; // the staff panel shows antrian.html in a frame

    const CHECK_GAP = 30 * 1000;
    const FORM_REST = 10 * 60 * 1000;
    const RETRY_GAP = 5 * 60 * 1000; // the server may still hand out the old page for a minute after a release
    const KEY = 'portal_fresh_try';
    const WINDOWS = '[role="dialog"], [aria-modal="true"], dialog[open], [class*="modal"].active, [id*="modal"].active, '
        + '[class*="sheet"].active, [id*="sheet"].active, [class*="lightbox"].active, [class*="modal"].show, .swal2-container, #nik-overlay';

    let lastCheck = 0;
    let lastForm = 0;
    let waiting = null; // the new version, while an open window holds it back

    const formUsed = (event) => {
        const field = event.target;
        if (event.type !== 'click' || (field && field.matches && field.matches('input[type="file"]'))) lastForm = Date.now();
    };
    ['click', 'input', 'change'].forEach(type => document.addEventListener(type, formUsed, true));

    // Closed windows stay in the page, transparent or moved away: only what she can really see counts.
    function visible(node) {
        if (!node.getClientRects().length || getComputedStyle(node).visibility === 'hidden') return false;
        for (let at = node; at; at = at.parentElement) if (Number(getComputedStyle(at).opacity) === 0) return false;
        return true;
    }

    function onScreen(node) {
        const box = node.getBoundingClientRect();
        return visible(node) && box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;
    }

    const windowOpen = () => [...document.querySelectorAll(WINDOWS)].some(onScreen);

    function formInUse() {
        if (lastForm && Date.now() - lastForm < FORM_REST) return true;
        const fields = [...document.querySelectorAll('textarea, input')];
        return fields.some(field => (field.type === 'file' ? field.files.length > 0
            : ['text', 'search', 'tel', 'email', 'number', 'textarea', 'password'].includes(field.type)
                && visible(field) && field.value !== field.defaultValue));
    }

    function triedJustNow(version) {
        try {
            const [tried, at] = (sessionStorage.getItem(KEY) || '').split('|');
            if (tried === version && Date.now() - Number(at) < RETRY_GAP) return true;
            sessionStorage.setItem(KEY, `${version}|${Date.now()}`);
            return false;
        } catch (_error) {
            return true; // without a memory it could load again and again
        }
    }

    function renew(version) {
        waiting = null;
        if (document.hidden || formInUse()) return;
        if (windowOpen()) waiting = version;
        else if (!triedJustNow(version)) location.reload();
    }

    // Closing a window is a tap; the pause lets it close and send what it has to send.
    document.addEventListener('click', () => {
        if (waiting) setTimeout(() => { if (waiting) renew(waiting); }, 1500);
    }, true);

    async function check() {
        if (document.hidden || Date.now() - lastCheck < CHECK_GAP) return;
        lastCheck = Date.now();
        try {
            const response = await fetch('/sw.js', { cache: 'no-store' });
            if (!response.ok) return;
            const found = (await response.text()).match(/CACHE_VERSION = '([^']+)'/);
            if (found && found[1] !== mine) renew(found[1]);
        } catch (_error) { /* no connection: next time */ }
    }

    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', (event) => { if (event.persisted) check(); });
})();
