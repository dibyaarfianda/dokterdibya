/* Surat Wanita app: storage and small screen helpers. */
(function () {
    'use strict';
    const $ = id => document.getElementById(id);

    // ---- What stays on the phone: only unsent text (core.js), the email, the owner and two notification choices ----
    const storage = (() => { try { return window.localStorage; } catch { return undefined; } })();
    const memory = new Map(); // when storage is blocked or full
    const keep = {
        get(key) {
            if (memory.has(key)) return memory.get(key);
            try { return storage.getItem(key); } catch { return null; }
        },
        set(key, value) {
            try { storage.setItem(key, value); memory.delete(key); } catch { memory.set(key, value); }
        },
        remove(key) {
            memory.delete(key);
            try { storage.removeItem(key); } catch { /* nothing kept */ }
        }
    };

    // ---- Small helpers ----
    function make(tag, className = '', text = '', ...children) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        node.append(...children.filter(Boolean));
        return node;
    }

    function makeButton(className, text, onClick) {
        const button = make('button', className, text);
        button.type = 'button';
        button.addEventListener('click', onClick);
        return button;
    }

    function initials(name) {
        return String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
    }

    // Round: the initials, and the photo over them once it is there.
    function avatar(className, name, address) {
        const circle = make('span', className, initials(name));
        if (!address) return circle;
        const photo = make('img');
        photo.alt = '';
        photo.addEventListener('error', () => photo.remove());
        photo.src = address;
        photo.addEventListener('click', event => {
            event.stopPropagation(); // the rest of the row opens the conversation
            openZoom(name, address);
        });
        circle.append(photo);
        return circle;
    }

    const patientPhoto = item => item?.patient_photo
        && `/api/staff-inbox/patient-photo/${encodeURIComponent(item.patient_id)}?v=${item.patient_photo}&size=small`;

    // ---- A tapped photo, large. It has its own step in the history: the phone's back button closes it ----
    let zoomed = null;
    function openZoom(name, address) {
        if (zoomed) return;
        const mine = zoomed = {};
        const photo = $('zoom-photo');
        photo.src = address; // the small one until the large one is there
        photo.alt = `Foto ${name}`;
        $('zoom-name').textContent = name;
        $('zoom').hidden = false;
        $('views').inert = true;
        $('zoom-close').focus();
        history.pushState({ ...history.state, zoom: true }, '');
        const large = new Image();
        large.addEventListener('load', () => { if (zoomed === mine) photo.src = large.src; });
        large.src = address.replace('size=small', 'size=large');
    }

    // Without a step back: that one is already done, or the whole screen goes.
    function hideZoom() {
        if (!zoomed) return false;
        $('zoom').hidden = true;
        $('zoom-photo').removeAttribute('src');
        $('views').inert = Boolean(answerAsk);
        zoomed.done?.();
        zoomed = null;
        return true;
    }

    // Ends when it is gone: app.js hides it at the popstate.
    function closeZoom() {
        const mine = zoomed;
        return mine && (mine.closed ||= new Promise(done => {
            mine.done = done;
            history.back();
        }));
    }
    $('zoom').addEventListener('click', closeZoom);

    let toastTimer;
    function toast(text) {
        $('toast').textContent = text;
        $('toast').hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
    }

    let answerAsk = null;
    function ask(question, yes) {
        closeAsk(false);
        $('ask-text').textContent = question;
        $('ask-yes').textContent = yes;
        $('ask').hidden = false;
        $('views').inert = true;
        $('ask-no').focus();
        return new Promise(resolve => { answerAsk = resolve; });
    }

    function closeAsk(answer) {
        if (!answerAsk) return;
        const resolve = answerAsk;
        answerAsk = null;
        $('ask').hidden = true;
        $('views').inert = false;
        resolve(answer);
    }

    // The strip under the header tells that what is on the screen may be old.
    function connection(error) {
        for (const strip of document.querySelectorAll('.strip')) {
            strip.hidden = !error;
            strip.textContent = error ? error.message : '';
        }
    }

    window.InboxUi = { $, storage, keep, make, makeButton, avatar, patientPhoto, toast, ask, closeAsk, asking: () => Boolean(answerAsk || zoomed), hideZoom, closeZoom, connection };
})();
