/* Asks a patient to complete the details (date, place, method) of an already ended pregnancy.
   Opened by PregnancyReportPrompt.check() when the status says kind 'complete'.
   open(statusData) -> boolean. The prompt is mandatory: no close or skip button, the overlay and
   Escape do nothing; it closes only after a saved answer (then the page reloads) or after a 409.
   The stored outcome is never shown: need.outcome only says whether to ask it.
   POST /api/patient/pregnancy-report { kind:'complete', pregnancy_id, answer?, ended_on?, place?, delivery? }
   Styles: the .ppr-* classes of pregnancy-report-prompt.js (PregnancyReportPrompt.ensureStyle) plus a small
   #bdp-style block for the classes only this form uses. All text goes through textContent; sizes are px. */
(function (global) {
    'use strict';

    var SUBMIT_URL = '/api/patient/pregnancy-report';
    var MAX_PLACE = 120;
    var MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli',
        'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    var TITLE = 'Lengkapi data persalinan';
    var SUBTITLE = 'Jawaban Ibu membantu dokter menjaga catatan Ibu tetap terbaru.';
    var SECTION = 'Tempat dan cara persalinan';
    var PLACE_LABEL = 'Tempat bersalin (RS / klinik / bidan)';
    var ANSWERS = {
        lahir: 'Sudah melahirkan',
        keguguran: 'Keguguran',
        ektopik: 'Hamil di luar kandungan'
    };
    var DELIVERY = { normal: 'Normal', sc: 'SC (Caesar)', vakum: 'Vakum', forceps: 'Forceps' };
    var CHIPS = { normal: 'Normal', sc: 'SC', vakum: 'Vakum', forceps: 'Forceps' };
    var FAILED = 'Gagal menyimpan. Coba lagi.';
    var STALE = 'Data kehamilan sudah berubah. Muat ulang halaman.';
    var CSS = [
        '.bdp-section{margin:0 0 10px;font-size:14px;line-height:1.35;font-weight:900;color:#111;}',
        '.bdp-methods{flex-wrap:wrap;}',
        '.bdp-methods .ppr-chip{min-width:64px;}'
    ].join('');

    var ui = null;

    function el(tag, className, text) {
        var node = global.document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function tagged(node, name) {
        node.setAttribute('data-bdp', name);
        return node;
    }

    function button(className, text, name, onClick) {
        var b = tagged(el('button', className, text), name);
        b.setAttribute('type', 'button');
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    function todayString() {
        var d = new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function isDateString(value) {
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
    }

    function formatDate(value) {
        if (!isDateString(value)) return '-';
        var parts = value.split('-');
        var month = MONTHS[Number(parts[1]) - 1];
        return month ? Number(parts[2]) + ' ' + month + ' ' + parts[0] : value;
    }

    function token() {
        var session = global.PatientSession;
        return session && typeof session.getToken === 'function' ? session.getToken() : null;
    }

    function ensureStyle() {
        var shared = global.PregnancyReportPrompt;
        if (shared && typeof shared.ensureStyle === 'function') shared.ensureStyle();
        if (global.document.getElementById('bdp-style')) return;
        var style = el('style');
        style.setAttribute('id', 'bdp-style');
        style.textContent = CSS;
        (global.document.head || global.document.body).appendChild(style);
    }

    function close(reload) {
        if (ui) {
            if (ui.overlay.parentNode) ui.overlay.parentNode.removeChild(ui.overlay);
            if (ui.card.parentNode) ui.card.parentNode.removeChild(ui.card);
            if (global.document.body && global.document.body.style) global.document.body.style.overflow = ui.prevOverflow || '';
        }
        ui = null;
        if (reload && global.location && typeof global.location.reload === 'function') global.location.reload();
    }

    function setBusy(busy) {
        if (!ui) return;
        ui.busy = busy;
        ui.buttons.forEach(function (b) { b.disabled = busy; });
    }

    function collectButtons(node) {
        if (node.tagName === 'BUTTON') ui.buttons.push(node);
        // Element.children is an HTMLCollection (no forEach in browsers).
        Array.prototype.forEach.call(node.children || [], collectButtons);
    }

    function render(nodes) {
        ui.card.textContent = '';
        ui.buttons = [];
        nodes.forEach(function (n) {
            ui.card.appendChild(n);
            collectButtons(n);
        });
    }

    function header() {
        return [
            el('h2', 'ppr-title', TITLE),
            el('p', 'ppr-sub', (ui.label ? ui.label + '. ' : '') + SUBTITLE)
        ];
    }

    function field(label, input) {
        var wrap = el('div', 'ppr-field');
        wrap.appendChild(el('label', 'ppr-label', label));
        wrap.appendChild(input);
        return wrap;
    }

    function input(type, name, value) {
        var i = tagged(el('input', 'ppr-input'), name);
        i.setAttribute('type', type);
        i.type = type;
        i.value = value === undefined || value === null ? '' : String(value);
        return i;
    }

    // What the form asks, from need + the chosen answer (the server keeps the same rules).
    function asks(f) {
        var need = ui.need;
        if (!need.outcome) {
            return { date: false, place: need.place, placeRequired: need.place, method: need.method };
        }
        var birth = f.answer === 'lahir';
        return {
            date: need.ended_on,
            place: need.place,
            placeRequired: birth && need.place,
            method: birth && need.method
        };
    }

    // ---- Step 1: choose (only when the outcome is unknown) -----------------------------------

    function showChoose() {
        var list = el('div', 'ppr-stack');
        Object.keys(ANSWERS).forEach(function (key) {
            list.appendChild(button('ppr-answer', ANSWERS[key], 'answer-' + key, function () {
                if (ui.busy) return;
                if (ui.form.answer !== key) ui.form = blankForm(key);
                showForm();
            }));
        });
        render(header().concat([list]));
    }

    function blankForm(answer) {
        return { answer: answer, ended_on: '', place: '', delivery: '' };
    }

    // ---- Step 2: form ---------------------------------------------------------------------------

    function readForm() {
        var f = ui.form;
        if (!ui.inputs) return f;
        if (ui.inputs.ended_on) f.ended_on = String(ui.inputs.ended_on.value || '').trim();
        if (ui.inputs.place) f.place = String(ui.inputs.place.value || '');
        return f;
    }

    function showForm(errorText) {
        var f = ui.form;
        var a = asks(f);
        var birth = f.answer === 'lahir';
        var nodes = header();
        nodes.push(el('p', 'bdp-section', ui.need.outcome ? ANSWERS[f.answer] : SECTION));
        ui.inputs = {};

        if (a.date) {
            var date = input('date', 'ended_on', f.ended_on);
            date.setAttribute('max', todayString());
            if (isDateString(ui.hpht)) date.setAttribute('min', ui.hpht);
            ui.inputs.ended_on = date;
            nodes.push(field(birth ? 'Tanggal lahir' : 'Tanggal', date));
        }
        if (a.place) {
            var place = input('text', 'place', f.place);
            place.setAttribute('maxlength', String(MAX_PLACE));
            place.setAttribute('autocomplete', 'off');
            ui.inputs.place = place;
            nodes.push(field(a.placeRequired ? PLACE_LABEL : 'Tempat (opsional)', place));
        }
        if (a.method) {
            var methods = el('div', 'ppr-toggle bdp-methods');
            Object.keys(CHIPS).forEach(function (key) {
                var chip = button('ppr-chip', CHIPS[key], 'delivery-' + key, function () {
                    readForm();
                    f.delivery = key;
                    showForm();
                });
                chip.setAttribute('aria-pressed', f.delivery === key ? 'true' : 'false');
                methods.appendChild(chip);
            });
            nodes.push(field('Cara persalinan', methods));
        }

        ui.formError = tagged(el('p', 'ppr-error', errorText || ''), 'error');
        nodes.push(ui.formError);
        var actions = el('div', 'ppr-actions');
        if (ui.need.outcome) {
            actions.appendChild(button('ppr-btn', 'Kembali', 'back', function () {
                readForm();
                ui.inputs = null;
                showChoose();
            }));
        }
        actions.appendChild(button('ppr-btn ppr-primary', 'Lanjut', 'next', function () {
            readForm();
            var problem = validate(f);
            if (problem) {
                ui.formError.textContent = problem;
                return;
            }
            showSummary();
        }));
        nodes.push(actions);
        render(nodes);
    }

    function validate(f) {
        var a = asks(f);
        var birth = f.answer === 'lahir';
        if (a.date) {
            if (!isDateString(f.ended_on)) return birth ? 'Tanggal lahir wajib diisi.' : 'Tanggal wajib diisi.';
            if (f.ended_on > todayString()) return 'Tanggal tidak boleh setelah hari ini.';
            if (isDateString(ui.hpht) && f.ended_on < ui.hpht) return 'Tanggal tidak boleh sebelum HPHT.';
        }
        if (a.place) {
            var place = f.place.trim();
            if (a.placeRequired && !place) return 'Tempat bersalin wajib diisi.';
            if (place.length > MAX_PLACE) return 'Tempat maksimal 120 karakter.';
        }
        if (a.method && !Object.prototype.hasOwnProperty.call(DELIVERY, f.delivery)) return 'Pilih cara persalinan.';
        return null;
    }

    // ---- Step 3: summary ------------------------------------------------------------------------

    function row(label, value) {
        var r = el('div', 'ppr-row');
        r.appendChild(el('span', '', label));
        r.appendChild(el('strong', '', value));
        return r;
    }

    function showSummary() {
        var f = ui.form;
        var a = asks(f);
        var birth = f.answer === 'lahir';
        var box = tagged(el('div', 'ppr-summary'), 'summary');
        if (ui.need.outcome) box.appendChild(row('Jawaban', ANSWERS[f.answer]));
        if (a.date) box.appendChild(row(birth ? 'Tanggal lahir' : 'Tanggal', formatDate(f.ended_on)));
        if (a.place) box.appendChild(row(a.placeRequired ? 'Tempat bersalin' : 'Tempat', f.place.trim() || '-'));
        if (a.method) box.appendChild(row('Cara persalinan', DELIVERY[f.delivery]));
        ui.inputs = null;
        ui.summaryError = tagged(el('p', 'ppr-error'), 'error');
        var actions = el('div', 'ppr-actions');
        actions.appendChild(button('ppr-btn', 'Ubah', 'edit', function () {
            if (ui.busy) return;
            showForm();
        }));
        actions.appendChild(button('ppr-btn ppr-primary', 'Ya, benar', 'confirm', function () {
            if (ui.busy) return;
            submit();
        }));
        render([el('h2', 'ppr-title', 'Apakah data ini sudah benar?'), box, ui.summaryError, actions]);
    }

    // ---- Sending --------------------------------------------------------------------------------

    function bodyFor(f) {
        var a = asks(f);
        var body = { kind: 'complete', pregnancy_id: ui.pregnancyId };
        if (ui.need.outcome) body.answer = f.answer;
        if (a.date) body.ended_on = f.ended_on;
        var place = f.place.trim();
        if (a.place && place) body.place = place;
        if (a.method) body.delivery = f.delivery;
        return body;
    }

    function post(body) {
        return global.fetch(SUBMIT_URL + '?_t=' + Date.now(), {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + token(),
                'Cache-Control': 'no-cache',
                'Content-Type': 'application/json'
            },
            cache: 'no-store',
            body: JSON.stringify(body)
        }).then(function (response) {
            return Promise.resolve(response.json ? response.json() : {}).catch(function () { return {}; })
                .then(function (data) { return { status: response.status, ok: response.ok, data: data || {} }; });
        });
    }

    function message(result, fallback) {
        return result.data && typeof result.data.message === 'string' && result.data.message ? result.data.message : fallback;
    }

    function submit() {
        var current = ui;
        setBusy(true);
        post(bodyFor(ui.form)).then(function (result) {
            if (ui !== current) return;
            setBusy(false);
            if (result.ok && result.data.success) {
                showEnd('Terima kasih, Ibu. Data sudah kami terima.', 'Tutup', 'close');
            } else if (result.status === 409) {
                showEnd(message(result, STALE), 'OK', 'reload');
            } else if (result.status === 400) {
                showForm(message(result, FAILED));
            } else {
                ui.summaryError.textContent = FAILED;
            }
        }).catch(function () {
            if (ui !== current) return;
            setBusy(false);
            ui.summaryError.textContent = FAILED;
        });
    }

    // ---- Step 4: end (thanks, or the data changed) -----------------------------------------------

    function showEnd(text, label, name) {
        var actions = el('div', 'ppr-actions');
        actions.appendChild(button('ppr-btn ppr-primary', label, name, function () { close(true); }));
        render([tagged(el('p', 'ppr-done', text), 'done'), actions]);
    }

    // ---- Entry ----------------------------------------------------------------------------------

    function valid(data) {
        return Boolean(data && data.kind === 'complete' && data.need && typeof data.need === 'object'
            && data.pregnancy_id !== null && data.pregnancy_id !== undefined);
    }

    function open(data) {
        if (ui || !valid(data)) return false;
        ensureStyle();
        var body = global.document.body;
        var overlay = el('div', 'ppr-overlay');
        var card = tagged(el('div', 'ppr-card'), 'card');
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('tabindex', '-1');
        var need = data.need;
        var known = data.known && typeof data.known === 'object' ? data.known : {};
        ui = {
            overlay: overlay,
            card: card,
            pregnancyId: data.pregnancy_id,
            need: {
                outcome: need.outcome === true,
                ended_on: need.ended_on === true,
                place: need.place === true,
                method: need.method === true
            },
            hpht: isDateString(known.hpht) ? known.hpht : (isDateString(data.hpht) ? data.hpht : null),
            label: typeof data.label === 'string' ? data.label : '',
            form: blankForm(''),
            buttons: [],
            busy: false,
            prevOverflow: body.style ? body.style.overflow : ''
        };
        body.appendChild(overlay);
        body.appendChild(card);
        if (body.style) body.style.overflow = 'hidden';
        try {
            if (ui.need.outcome) showChoose();
            else showForm();
            if (typeof card.focus === 'function') card.focus();
        } catch (error) {
            // Never leave a locked page behind an empty overlay.
            close(false);
            return false;
        }
        return true;
    }

    function isOpen() { return ui !== null; }

    global.BirthDetailsPrompt = { open: open, isOpen: isOpen };
})(typeof window !== 'undefined' ? window : this);
