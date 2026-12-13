(function (global) {
    'use strict';
    // The server sends "queue:changed" (no patient data) to every signed-in
    // client when a queue status changes. Pages reload their queue at once
    // instead of waiting for the next timed refresh, which stays as the fallback.
    var socket = null;
    var loading = false;
    var timer = null;
    var listeners = [];

    function token() {
        return global.PatientSession && global.PatientSession.getToken ? global.PatientSession.getToken() : null;
    }

    function fire() {
        global.clearTimeout(timer);
        // A short random wait: all open pages do not ask the server in the same instant.
        timer = global.setTimeout(function () {
            if (global.document.visibilityState !== 'visible') return;
            listeners.forEach(function (listener) {
                try { listener(); } catch (_) { /* a page error must not stop the others */ }
            });
        }, 200 + Math.floor(Math.random() * 800));
    }

    function connect() {
        if (socket || typeof global.io !== 'function' || typeof global.bindSocketCredentials !== 'function') return;
        socket = global.io(global.location.origin, {
            autoConnect: false,
            auth: function (callback) { callback({ token: token() }); },
            transports: ['polling'],
            upgrade: false
        });
        global.bindSocketCredentials(socket, token);
        socket.on('queue:changed', fire);
    }

    function ensureClient() {
        if (typeof global.io === 'function') { connect(); return; }
        if (loading) return;
        loading = true;
        var script = global.document.createElement('script');
        script.src = '/socket.io/socket.io.js';
        script.onload = connect;
        script.onerror = function () { loading = false; };
        global.document.head.appendChild(script);
    }

    global.onQueueChanged = function (listener) {
        if (typeof listener !== 'function' || listeners.indexOf(listener) !== -1) return;
        listeners.push(listener);
        ensureClient();
    };
})(window);
