// The Staff page "Antrian Online" shows this same antrian.html in a frame, so staff always
// see the current patient page. Active only inside a frame with ?staff_preview=1.
// The Staff page sends the masked queue; nothing here signs in, tracks or saves.
(function (global) {
    'use strict';
    if (global.parent === global || new URLSearchParams(global.location.search).get('staff_preview') !== '1') return;

    var STAFF_ORIGINS = [global.location.origin, 'https://dokterdibya.com', 'https://www.dokterdibya.com'];
    var render = null;
    var latest = null;

    // Empty in-memory storage: a patient session in the same browser is never read or changed.
    function memoryStorage() {
        var values = new Map();
        return {
            getItem: function (key) { return values.has(String(key)) ? values.get(String(key)) : null; },
            setItem: function (key, value) { values.set(String(key), String(value)); },
            removeItem: function (key) { values.delete(String(key)); },
            clear: function () { values.clear(); },
            key: function (index) { return Array.from(values.keys())[index] || null; },
            get length() { return values.size; }
        };
    }
    ['localStorage', 'sessionStorage'].forEach(function (name) {
        Object.defineProperty(global, name, { configurable: true, value: memoryStorage() });
    });

    // Only the list toggle and Refresh work; links and reminder settings would leave the preview.
    global.addEventListener('click', function (event) {
        if (event.target.closest && event.target.closest('[data-queue-toggle], #refresh-btn')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    global.addEventListener('message', function (event) {
        if (event.source !== global.parent || STAFF_ORIGINS.indexOf(event.origin) === -1) return;
        if (!event.data || event.data.type !== 'staff-queue-preview:data') return;
        latest = event.data;
        if (render) render(latest);
    });

    function ask(type) {
        // Carries no data, so any parent may receive it.
        global.parent.postMessage({ type: type }, '*');
    }

    global.StaffQueuePreview = {
        start: function (renderer) {
            render = renderer;
            if (latest) render(latest);
            ask('staff-queue-preview:ready');
        },
        refresh: function () { ask('staff-queue-preview:refresh'); }
    };
})(window);
