(function () {
    'use strict';

    // Portal "Siapkan kunjungan": the patient answers the pre-visit anamnesa of one booking
    // (spec 2026-12-12-patient-pre-anamnesa-design.md, sections 5.2-5.4). One question per screen.
    // The server decides which questions are shown, what is missing and which answers are danger
    // signs; this page only renders them. Every save sends the WHOLE state (PUT is a full replace).
    // Server text is written with textContent, or through escapeHtml in summaryLines.

    var SAVE_DELAY_MS = 600;
    var REFRESH_LIMIT_MS = 8000;
    var STORY_MAX = 10000;
    var TEXT_MAX = 500;
    var STORY_MIN_FOR_CERITA = 10;
    var HISTORY_MAX = 15;
    var EXCLUSIVE = ['tidak_ada', 'tidak_tahu'];
    var FIXED_STEPS = ['complaint', 'story', 'summary'];
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    var DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    var NUMBER_START = { usia_menarche: 12, siklus_hari: 28, durasi_haid: 5 };
    var CERITA_LABEL = 'Ceritakan dengan kata-kata sendiri';
    var SAVE_FAILED = 'Belum tersimpan. Periksa koneksi Anda.';
    var GENERIC_ERROR = 'Terjadi kesalahan. Silakan coba lagi.';

    // ---------------------------------------------------------------- Pure helpers (tested)

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    /** 'YYYY-MM-DD' of a Date from its local (WIB on the patient's phone) calendar components. */
    function localDate(d) {
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function isIsoDay(value) {
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
    }

    function isoToDisplay(iso) {
        var p = String(iso).split('-');
        return p[2] + '/' + p[1] + '/' + p[0];
    }

    function has(obj, key) {
        return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
    }

    function stepsFor(data) {
        var questions = data && Array.isArray(data.questions) ? data.questions : [];
        return ['complaint'].concat(questions.map(function (q) { return q.key; }), ['story', 'summary']);
    }

    /**
     * Index of the next screen after `index`. A question already answered is passed over, so a
     * patient who went back to change one answer returns straight to where she stopped.
     */
    function nextStep(steps, index, answers) {
        answers = answers || {};
        for (var j = index + 1; j < steps.length; j += 1) {
            if (FIXED_STEPS.indexOf(steps[j]) !== -1) return j;
            if (!has(answers, steps[j])) return j;
        }
        return steps.length - 1;
    }

    function canSend(data) {
        return Boolean(data) && Array.isArray(data.missing) && data.missing.length === 0;
    }

    /** Is `value` a complete answer to question `q`? `today` ('YYYY-MM-DD') refuses a future date. */
    function isAnswered(q, value, today) {
        switch (q.type) {
        case 'choice':
        case 'yesno':
            if (typeof value !== 'string' || value === '') return false;
            return !Array.isArray(q.options) || q.options.some(function (o) { return o.value === value; });
        case 'multi':
            return Array.isArray(value) && value.length > 0;
        case 'number':
            if (value === 'tidak_tahu') return true;
            if (typeof value !== 'number' || !isFinite(value)) return false;
            if (typeof q.min === 'number' && value < q.min) return false;
            if (typeof q.max === 'number' && value > q.max) return false;
            return true;
        case 'text':
            return typeof value === 'string' && value.trim() !== '';
        case 'date_or_unknown':
            if (value === 'lupa') return true;
            if (!isIsoDay(value)) return false;
            return !today || value <= today;
        case 'pregnancy_list':
            return Array.isArray(value) && value.every(function (row) {
                return Boolean(row) && (row.outcome === 'lahir_hidup' || row.outcome === 'abortus');
            });
        default:
            return value !== undefined && value !== null && value !== '';
        }
    }

    function optionLabel(q, value) {
        var hit = (q.options || []).filter(function (o) { return o.value === value; })[0];
        return hit ? hit.label : String(value);
    }

    function answerText(q, value) {
        if (!isAnswered(q, value)) return null;
        switch (q.type) {
        case 'choice':
        case 'yesno':
            return optionLabel(q, value);
        case 'multi':
            return value.map(function (v) { return optionLabel(q, v); }).join(', ');
        case 'number':
            return value === 'tidak_tahu' ? (q.unknown_label || 'Tidak tahu') : String(value);
        case 'text':
            return value === '-' ? (q.empty_label || 'Tidak ada') : value;
        case 'date_or_unknown':
            return value === 'lupa' ? (q.unknown_label || 'Lupa') : isoToDisplay(value);
        case 'pregnancy_list':
            return value.length ? value.length + ' kehamilan' : 'Tidak ingat detailnya';
        default:
            return String(value);
        }
    }

    function summaryRow(step, label, value, missing, editable) {
        return '<div class="sk-sum-row">'
            + '<div class="sk-sum-text"><span class="sk-sum-label">' + escapeHtml(label) + '</span>'
            + '<span class="sk-sum-value' + (missing ? ' is-missing' : '') + '">' + escapeHtml(value) + '</span></div>'
            + (editable ? '<button type="button" class="sk-sum-edit" data-step="' + escapeHtml(step) + '">Ubah</button>' : '')
            + '</div>';
    }

    /** Summary rows as escaped HTML strings. `opts.editable` adds an "Ubah" button per row. */
    function summaryLines(data, opts) {
        var editable = Boolean(opts && opts.editable);
        var complaints = Array.isArray(data.complaints) ? data.complaints : [];
        var answers = data.answers || {};
        var options = Array.isArray(data.complaint_options) ? data.complaint_options : [];
        // The story chip ("cerita") has its own row below: it is not listed as a complaint.
        var labels = complaints.filter(function (code) { return code !== 'cerita'; }).map(function (code) {
            var hit = options.filter(function (o) { return o.code === code; })[0];
            return hit ? hit.label : code;
        });
        var complaintText = labels.length ? labels.join(', ') : (complaints.length ? 'Lihat cerita Anda' : 'Belum dipilih');
        var lines = [summaryRow('complaint', 'Keluhan', complaintText, !complaints.length, editable)];
        (Array.isArray(data.questions) ? data.questions : []).forEach(function (q) {
            var text = answerText(q, answers[q.key]);
            lines.push(summaryRow(q.key, q.label, text === null ? 'Belum dijawab' : text, text === null, editable));
        });
        var story = typeof data.story === 'string' ? data.story.trim() : '';
        var needStory = complaints.indexOf('cerita') !== -1;
        if (story || needStory) {
            lines.push(summaryRow('story', 'Cerita Anda', story || 'Belum diisi', !story, editable));
        }
        return lines;
    }

    /** A pregnancy-list answer (array of row objects) with a card that has no outcome yet. */
    function isUnfinishedRows(value) {
        return Array.isArray(value) && value.some(function (row) {
            return row !== null && typeof row === 'object' && row.outcome !== 'lahir_hidup' && row.outcome !== 'abortus';
        });
    }

    /**
     * Body of every PUT: always the complete state, never a partial object. A pregnancy list with an
     * unfinished card is left out: the server drops cards without an outcome, so sending it would
     * turn an unfinished list into a real (shorter or empty) answer. The cards stay on the page.
     */
    function payloadOf(s) {
        var answers = {};
        var src = s.answers && typeof s.answers === 'object' ? s.answers : {};
        Object.keys(src).forEach(function (key) {
            if (!isUnfinishedRows(src[key])) answers[key] = src[key];
        });
        return {
            complaints: Array.isArray(s.complaints) ? s.complaints.slice() : [],
            answers: answers,
            story: typeof s.story === 'string' ? s.story : ''
        };
    }

    function stepOfMissingIn(data, key) {
        if (key === 'complaints') return 'complaint';
        if (key === 'story') return 'story';
        return stepsFor(data).indexOf(key) !== -1 ? key : 'complaint';
    }

    function resumeStepOf(data) {
        if (!data.complaints || !data.complaints.length) return 'complaint';
        if (Array.isArray(data.missing) && data.missing.length) return stepOfMissingIn(data, data.missing[0]);
        return 'summary';
    }

    /**
     * Which view (and wizard step) the page opens for server data. A sent form that the patient later
     * changed into an incomplete one (complete === false) opens at the first missing question, so she
     * can finish it and press "Kirim" again; `complete` missing (older server) counts as complete.
     */
    function routeFor(data, editing) {
        if (!data.available) return { view: 'unavailable', step: null };
        if (data.locked) return { view: 'locked', step: null };
        if (!data.active) return { view: 'inactive', step: null };
        if (data.status === 'submitted' && !editing && data.complete !== false) return { view: 'submitted', step: null };
        return { view: 'wizard', step: editing ? 'summary' : resumeStepOf(data) };
    }

    window.SiapkanKunjungan = {
        routeFor: routeFor,
        stepsFor: stepsFor,
        nextStep: nextStep,
        summaryLines: summaryLines,
        canSend: canSend,
        isAnswered: isAnswered,
        payloadOf: payloadOf,
        localDate: localDate
    };

    if (typeof document === 'undefined' || !document || !window.PatientSession) return;

    // ---------------------------------------------------------------- Page

    var session = window.PatientSession;

    // Shown inside the booking page's pop up (?popup=1): no portal chrome, links leave the pop up.
    var isPopup = window.top !== window.self && new URLSearchParams(window.location.search).get('popup') === '1';
    var page = isPopup ? window.top : window;
    if (isPopup) document.documentElement.classList.add('sk-popup');

    function loginRedirect() {
        try { session.clearAuth(); } catch (error) { /* ignore */ }
        page.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname + window.location.search.replace('&popup=1', '')));
    }

    if (!session.getToken()) {
        loginRedirect();
        return;
    }

    window.PatientToolShell.init({ activeNav: 'jadwal', unlockOnReady: true });

    var root = document.getElementById('sk-app');
    var heroDate = document.getElementById('sk-hero-date');
    var bookingId = (new URLSearchParams(window.location.search).get('booking') || '').trim();

    var state = {
        data: null,
        complaints: [],
        answers: {},
        story: '',
        view: 'loading',
        step: 'complaint',
        advisoryNext: null,
        editing: false,
        seq: 0,
        savedSeq: 0,
        timer: null,
        inflight: null,
        busy: false,
        seenDanger: {},
        birthAsked: false
    };
    var ui = { next: null, refreshWayOut: null };

    function today() {
        return localDate(new Date());
    }

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function button(className, text, onClick) {
        var node = el('button', className, text);
        node.type = 'button';
        if (onClick) node.addEventListener('click', onClick);
        return node;
    }

    function toast(message) {
        var container = document.getElementById('toast-container');
        if (!container) return;
        var node = el('div', 'toast', message);
        container.appendChild(node);
        window.setTimeout(function () { node.remove(); }, 2800);
    }

    function bookingDateText(iso) {
        if (!isIsoDay(iso)) return '-';
        var p = iso.split('-').map(Number);
        var day = new Date(p[0], p[1] - 1, p[2]);
        return DAYS[day.getDay()] + ', ' + p[2] + ' ' + MONTHS[p[1] - 1] + ' ' + p[0];
    }

    // ---------------------------------------------------------------- API

    function ApiError(message, status, code, body) {
        var error = new Error(message);
        error.status = status;
        error.code = code;
        error.body = body || {};
        return error;
    }

    async function api(method, path, body) {
        var url = '/api/patient/pre-anamnesa/' + path + (path.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
        var headers = { Authorization: 'Bearer ' + session.getToken(), 'Cache-Control': 'no-cache' };
        var init = { method: method, headers: headers, cache: 'no-store' };
        if (body) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        var response = await fetch(url, init);
        if (response.status === 401) {
            loginRedirect();
            throw ApiError('Sesi berakhir', 401, 'UNAUTHORIZED');
        }
        var json = await response.json().catch(function () { return {}; });
        if (!response.ok || json.success === false) {
            throw ApiError(json.message || GENERIC_ERROR, response.status, json.code, json);
        }
        return json;
    }

    // ---------------------------------------------------------------- Loading and saving

    function questionOf(key) {
        var list = state.data && Array.isArray(state.data.questions) ? state.data.questions : [];
        return list.filter(function (q) { return q.key === key; })[0] || null;
    }

    function answeredMap() {
        var out = {};
        var t = today();
        (state.data && state.data.questions || []).forEach(function (q) {
            if (isAnswered(q, state.answers[q.key], t)) out[q.key] = true;
        });
        return out;
    }

    function stepOfMissing(key) {
        return stepOfMissingIn(state.data, key);
    }

    function adopt(data) {
        state.data = data;
        state.complaints = Array.isArray(data.complaints) ? data.complaints.slice() : [];
        state.answers = JSON.parse(JSON.stringify(data.answers || {}));
        state.story = typeof data.story === 'string' ? data.story : '';
        state.seq = 0;
        state.savedSeq = 0;
        state.seenDanger = {};
        (data.danger_flags || []).forEach(function (k) { state.seenDanger[k] = true; });
        if (heroDate) heroDate.textContent = data.booking ? bookingDateText(data.booking.date) : '-';

        var route = routeFor(data, state.editing);
        state.view = route.view;
        if (route.step) state.step = route.step;
        render();
    }

    async function load() {
        if (!/^\d+$/.test(bookingId)) {
            if (heroDate) heroDate.textContent = '-';
            state.view = 'notfound';
            render();
            return;
        }
        try {
            var res = await api('GET', bookingId);
            adopt(res.data);
        } catch (error) {
            if (error.status === 401) return;
            if (heroDate) heroDate.textContent = '-';
            state.view = error.status === 404 ? 'notfound' : 'error';
            render();
        }
    }

    function handleWriteError(error) {
        if (error.status === 401) return true;
        if (['LOCKED', 'INACTIVE', 'NOT_AVAILABLE', 'NOT_FOUND'].indexOf(error.code) !== -1) {
            if (state.timer) window.clearTimeout(state.timer);
            state.timer = null;
            load();
            return true;
        }
        return false;
    }

    function changed() {
        state.seq += 1;
        if (state.timer) window.clearTimeout(state.timer);
        state.timer = window.setTimeout(function () { save().catch(function () {}); }, SAVE_DELAY_MS);
        updateNext();
    }

    /** Sends the full state when something changed since the last good save. Resolves to server data. */
    function save() {
        if (state.timer) window.clearTimeout(state.timer);
        state.timer = null;
        if (state.inflight) {
            return state.inflight.then(function () { return save(); }, function () { return save(); });
        }
        if (state.seq === state.savedSeq) return Promise.resolve(state.data);
        var seq = state.seq;
        state.inflight = api('PUT', bookingId, payloadOf(state)).then(function (res) {
            state.inflight = null;
            if (seq > state.savedSeq) state.savedSeq = seq;
            // Local answers stay the source of what the patient sees (she may still be typing);
            // the server data gives the question list, progress, missing and danger flags.
            state.data = res.data;
            updateProgress();
            return state.data;
        }, function (error) {
            state.inflight = null;
            if (!handleWriteError(error)) toast(SAVE_FAILED);
            throw error;
        });
        return state.inflight;
    }

    // ---------------------------------------------------------------- Navigation

    function currentAnswered() {
        if (state.step === 'complaint') return state.complaints.length > 0;
        if (state.step === 'story') {
            if (state.complaints.indexOf('cerita') === -1) return true;
            return state.story.trim().length >= STORY_MIN_FOR_CERITA;
        }
        var q = questionOf(state.step);
        return q ? isAnswered(q, state.answers[q.key], today()) : true;
    }

    function updateNext() {
        if (ui.next) ui.next.disabled = state.busy || !currentAnswered();
        if (ui.refreshWayOut) ui.refreshWayOut();
    }

    async function goNext() {
        if (state.busy || !currentAnswered()) return;
        state.busy = true;
        updateNext();
        var saved = false;
        try {
            await save();
            saved = true;
        } catch (error) {
            if (handleWriteError(error)) { state.busy = false; return; }
            // Offline: continue with the last question list; the next change retries the save.
        }
        if (saved && openBirthReport()) return; // stays busy until the report is closed
        state.busy = false;
        goForward();
    }

    /**
     * "Kontrol setelah melahirkan" while her pregnancy is still open: the birth report opens first, once
     * per page view. The server accepts it only when the saved draft holds the complaint.
     */
    function openBirthReport() {
        var report = state.data && state.data.birth_report;
        var prompt = window.PregnancyReportPrompt;
        if (state.step !== 'complaint' || state.birthAsked || !report || state.data.status === 'submitted') return false;
        if (!prompt || typeof prompt.openFor !== 'function') return false;
        try {
            state.birthAsked = prompt.openFor({
                hpht: report.hpht, answer: 'lahir_sehat', onDone: afterBirthReport, onLater: afterBirthReport
            });
        } catch (error) {
            return false;
        }
        return state.birthAsked;
    }

    /** Reported or not: re-read the form (the pregnancy may have changed), keep her answers, go on. */
    async function afterBirthReport() {
        var fresh = null;
        if (ui.next) ui.next.textContent = 'Memuat...';
        try {
            fresh = (await Promise.race([api('GET', bookingId), new Promise(function (resolve, reject) {
                window.setTimeout(function () { reject(new Error('timeout')); }, REFRESH_LIMIT_MS);
            })])).data;
        } catch (error) {
            if (error.status === 401) return;
            // Offline or too slow: go on with the last data.
        }
        state.busy = false;
        if (fresh && routeFor(fresh, state.editing).view !== 'wizard') { adopt(fresh); return; }
        if (fresh) state.data = fresh;
        if (state.view === 'wizard') goForward();
    }

    function goForward() {
        var steps = stepsFor(state.data);
        var index = steps.indexOf(state.step);
        var target = steps[nextStep(steps, index < 0 ? 0 : index, answeredMap())];
        var fresh = (state.data.danger_flags || []).filter(function (k) { return !state.seenDanger[k]; });
        fresh.forEach(function (k) { state.seenDanger[k] = true; });
        if (fresh.length) {
            state.advisoryNext = target;
            state.step = 'advisory';
        } else {
            state.step = target;
        }
        render();
    }

    function goBack() {
        var steps = stepsFor(state.data);
        var index = steps.indexOf(state.step);
        state.step = steps[Math.max(0, index - 1)];
        render();
    }

    function goTo(step) {
        state.step = step;
        render();
    }

    async function send() {
        if (state.busy) return;
        state.busy = true;
        render();
        try {
            await save();
        } catch (saveError) {
            // save() already showed its toast or reloaded the page state: no second toast here.
            state.busy = false;
            if (saveError.status !== 401) render();
            return;
        }
        try {
            var res = await api('POST', bookingId + '/submit');
            state.data = res.data;
            state.editing = false;
            state.view = 'done';
            if (isPopup) window.parent.postMessage({ type: 'pre-anamnesa-sent' }, window.location.origin);
        } catch (error) {
            if (error.status === 401) return;
            if (error.code === 'INCOMPLETE') {
                var missing = Array.isArray(error.body.missing) ? error.body.missing : [];
                if (state.data) state.data.missing = missing;
                toast('Masih ada pertanyaan yang belum dijawab.');
                state.step = stepOfMissing(missing[0] || 'complaints');
            } else if (!handleWriteError(error)) {
                toast('Belum terkirim. Periksa koneksi Anda.');
            }
        } finally {
            state.busy = false;
        }
        render();
    }

    // ---------------------------------------------------------------- Rendering helpers

    function updateProgress() {
        var bar = document.getElementById('sk-progress-fill');
        if (!bar || !state.data || !state.data.progress) return;
        var p = state.data.progress;
        var pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
        bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    }

    function chip(label, selected, onClick) {
        var node = button('sk-chip' + (selected ? ' is-selected' : ''), label, onClick);
        node.setAttribute('aria-pressed', selected ? 'true' : 'false');
        return node;
    }

    function setChipSelected(node, selected) {
        node.classList.toggle('is-selected', selected);
        node.setAttribute('aria-pressed', selected ? 'true' : 'false');
    }

    function setAnswer(key, value) {
        if (value === undefined) delete state.answers[key];
        else state.answers[key] = value;
        changed();
    }

    function autoGrow(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = textarea.scrollHeight + 'px';
    }

    function cancelLink() {
        if (state.data && state.data.booking && state.data.booking.is_walk_in) return null;
        return button('sk-cancel-link', 'Tidak jadi datang? Batalkan booking', openCancelModal);
    }

    function homeLink(text) {
        var a = el('a', 'sk-btn sk-btn-primary', text || 'Kembali ke Beranda');
        a.href = '/patient-menu.html';
        if (isPopup) a.target = '_top';
        return a;
    }

    // ---------------------------------------------------------------- Question renderers

    function renderChoice(q, box) {
        var wrap = el('div', 'sk-chips');
        (q.options || []).forEach(function (o) {
            wrap.appendChild(chip(o.label, state.answers[q.key] === o.value, function () {
                setAnswer(q.key, o.value);
                render();
            }));
        });
        box.appendChild(wrap);
    }

    function renderMulti(q, box) {
        box.appendChild(el('p', 'sk-hint', 'Boleh pilih lebih dari satu.'));
        var wrap = el('div', 'sk-chips');
        var current = Array.isArray(state.answers[q.key]) ? state.answers[q.key] : [];
        (q.options || []).forEach(function (o) {
            wrap.appendChild(chip(o.label, current.indexOf(o.value) !== -1, function () {
                var list = Array.isArray(state.answers[q.key]) ? state.answers[q.key].slice() : [];
                var at = list.indexOf(o.value);
                if (at !== -1) list.splice(at, 1);
                else if (EXCLUSIVE.indexOf(o.value) !== -1) list = [o.value];
                else list = list.filter(function (v) { return EXCLUSIVE.indexOf(v) === -1; }).concat(o.value);
                setAnswer(q.key, list.length ? list : undefined);
                render();
            }));
        });
        box.appendChild(wrap);
    }

    function renderNumber(q, box) {
        var min = typeof q.min === 'number' ? q.min : 0;
        var max = typeof q.max === 'number' ? q.max : 20;
        var start = Math.min(max, Math.max(min, NUMBER_START[q.key] != null ? NUMBER_START[q.key] : min));
        var row = el('div', 'sk-stepper');
        var input = el('input', 'sk-number');
        input.type = 'number';
        input.inputMode = 'numeric';
        input.min = String(min);
        input.max = String(max);
        input.setAttribute('aria-label', q.label);
        if (typeof state.answers[q.key] === 'number') input.value = String(state.answers[q.key]);
        var hint = el('p', 'sk-hint sk-warn', '');
        var unknown = null;

        function apply(value) {
            if (value === undefined) {
                setAnswer(q.key, undefined);
            } else {
                setAnswer(q.key, value);
            }
            var v = state.answers[q.key];
            hint.textContent = typeof v === 'number' && (v < min || v > max) ? 'Isi angka ' + min + ' sampai ' + max + '.' : '';
            if (unknown) setChipSelected(unknown, v === 'tidak_tahu');
        }
        function step(delta) {
            var cur = state.answers[q.key];
            var next = typeof cur === 'number' ? cur + delta : start;
            next = Math.min(max, Math.max(min, next));
            input.value = String(next);
            apply(next);
        }
        row.appendChild(button('sk-step-btn', '−', function () { step(-1); }));
        row.appendChild(input);
        row.appendChild(button('sk-step-btn', '+', function () { step(1); }));
        input.addEventListener('input', function () {
            var raw = input.value.trim();
            if (raw === '') { apply(undefined); return; }
            var n = Math.round(Number(raw));
            apply(isFinite(n) ? n : undefined);
        });
        box.appendChild(row);
        box.appendChild(hint);
        if (q.unknown_label) {
            var wrap = el('div', 'sk-chips');
            unknown = chip(q.unknown_label, state.answers[q.key] === 'tidak_tahu', function () {
                input.value = '';
                apply('tidak_tahu');
            });
            wrap.appendChild(unknown);
            box.appendChild(wrap);
        }
    }

    function renderText(q, box) {
        var area = el('textarea', 'sk-textarea');
        area.rows = 2;
        area.setAttribute('maxlength', String(q.key === 'lainnya_detail' ? STORY_MAX : TEXT_MAX));
        area.setAttribute('aria-label', q.label);
        area.placeholder = 'Tulis di sini';
        var cur = state.answers[q.key];
        if (typeof cur === 'string' && cur !== '-') area.value = cur;
        var empty = null;
        area.addEventListener('input', function () {
            autoGrow(area);
            setAnswer(q.key, area.value === '' ? undefined : area.value);
            if (empty) setChipSelected(empty, false);
        });
        box.appendChild(area);
        window.setTimeout(function () { autoGrow(area); }, 0);
        if (q.empty_label) {
            var wrap = el('div', 'sk-chips');
            empty = chip(q.empty_label, cur === '-', function () {
                area.value = '';
                autoGrow(area);
                setAnswer(q.key, '-');
                setChipSelected(empty, true);
            });
            wrap.appendChild(empty);
            box.appendChild(wrap);
        }
    }

    function renderDate(q, box) {
        var max = today();
        var input = el('input', 'sk-date');
        input.type = 'date';
        input.max = max;
        input.setAttribute('aria-label', q.label);
        var cur = state.answers[q.key];
        if (isIsoDay(cur)) input.value = cur;
        var hint = el('p', 'sk-hint sk-warn', '');
        var forgot = null;
        function onPick() {
            var v = input.value;
            setAnswer(q.key, isIsoDay(v) ? v : undefined);
            hint.textContent = isIsoDay(v) && v > max ? 'Tanggal tidak boleh setelah hari ini.' : '';
            if (forgot) setChipSelected(forgot, false);
        }
        input.addEventListener('change', onPick);
        input.addEventListener('input', onPick);
        box.appendChild(input);
        box.appendChild(hint);
        var wrap = el('div', 'sk-chips');
        forgot = chip(q.unknown_label || 'Lupa', cur === 'lupa', function () {
            input.value = '';
            hint.textContent = '';
            setAnswer(q.key, 'lupa');
            setChipSelected(forgot, true);
        });
        wrap.appendChild(forgot);
        box.appendChild(wrap);
    }

    /**
     * Cards to show. Pure: never writes state. Before the first tap the page shows one empty card per
     * earlier pregnancy the patient counted; they enter state only through commitRows on a user action.
     */
    function pregnancyRows(q) {
        var cur = state.answers[q.key];
        if (Array.isArray(cur)) return cur;
        var g = state.answers.gravida;
        var category = state.data && state.data.booking ? state.data.booking.category : '';
        var count = typeof g === 'number' ? g - (category === 'obstetri' ? 1 : 0) : 1;
        count = Math.max(1, Math.min(HISTORY_MAX, count));
        var rows = [];
        for (var i = 0; i < count; i += 1) rows.push({});
        return rows;
    }

    function commitRows(q, rows) {
        state.answers[q.key] = rows;
        changed();
    }

    function rowChips(options, current, onPick) {
        var wrap = el('div', 'sk-chips sk-chips-small');
        options.forEach(function (o) {
            wrap.appendChild(chip(o[1], current === o[0], function () { onPick(o[0]); render(); }));
        });
        return wrap;
    }

    function rowNumber(label, value, min, max, onValue) {
        var field = el('label', 'sk-field');
        field.appendChild(el('span', 'sk-field-label', label));
        var input = el('input', 'sk-number sk-number-wide');
        input.type = 'number';
        input.inputMode = 'numeric';
        input.min = String(min);
        input.max = String(max);
        if (typeof value === 'number') input.value = String(value);
        input.addEventListener('input', function () {
            var n = Math.round(Number(input.value));
            onValue(input.value.trim() !== '' && isFinite(n) ? n : undefined);
        });
        field.appendChild(input);
        return field;
    }

    function renderPregnancyList(q, box) {
        var rows = pregnancyRows(q);
        var commit = function () { commitRows(q, rows); };
        var thisYear = new Date().getFullYear();
        rows.forEach(function (row, i) {
            var card = el('div', 'sk-preg');
            var head = el('div', 'sk-preg-head');
            head.appendChild(el('strong', '', 'Kehamilan ke-' + (i + 1)));
            head.appendChild(button('sk-link-btn', 'Hapus', function () {
                rows.splice(i, 1);
                commit();
                render();
            }));
            card.appendChild(head);
            card.appendChild(rowChips([['lahir_hidup', 'Lahir'], ['abortus', 'Keguguran']], row.outcome, function (v) {
                row.outcome = v;
                commit();
            }));
            card.appendChild(rowNumber('Tahun', row.year, 1950, thisYear, function (v) {
                if (v === undefined) delete row.year; else row.year = v;
                commit();
            }));
            if (row.outcome === 'lahir_hidup') {
                card.appendChild(el('span', 'sk-field-label', 'Usia kehamilan saat lahir'));
                card.appendChild(rowChips([['aterm', 'Cukup bulan'], ['preterm', 'Kurang bulan']], row.term, function (v) { row.term = v; commit(); }));
                card.appendChild(el('span', 'sk-field-label', 'Cara lahir'));
                card.appendChild(rowChips([['normal', 'Normal'], ['sesar', 'Sesar'], ['vakum', 'Vakum'], ['forceps', 'Forceps']], row.delivery_method, function (v) { row.delivery_method = v; commit(); }));
                var baby = Array.isArray(row.babies) && row.babies[0] ? row.babies[0] : {};
                card.appendChild(rowNumber('Berat bayi (gram)', baby.weight_g, 500, 6000, function (v) {
                    if (v === undefined) delete baby.weight_g; else baby.weight_g = v;
                    row.babies = [baby];
                    commit();
                }));
                card.appendChild(el('span', 'sk-field-label', 'Jenis kelamin'));
                card.appendChild(rowChips([['L', 'Laki-laki'], ['P', 'Perempuan']], baby.sex, function (v) {
                    baby.sex = v;
                    row.babies = [baby];
                    commit();
                }));
            } else if (row.outcome === 'abortus') {
                card.appendChild(el('span', 'sk-field-label', 'Dikuret?'));
                card.appendChild(rowChips([['ya', 'Ya'], ['tidak', 'Tidak']], row.kuretase, function (v) { row.kuretase = v; commit(); }));
            }
            box.appendChild(card);
        });
        var actions = el('div', 'sk-chips');
        if (rows.length < HISTORY_MAX) {
            actions.appendChild(button('sk-chip sk-chip-add', '+ Tambah kehamilan', function () {
                rows.push({});
                commit();
                render();
            }));
        }
        actions.appendChild(chip('Tidak ingat detailnya', rows.length === 0, function () {
            state.answers[q.key] = [];
            changed();
            render();
        }));
        box.appendChild(actions);
        if (rows.length) box.appendChild(el('p', 'sk-hint', 'Pilih Lahir atau Keguguran untuk tiap kehamilan. Yang lain boleh dikosongkan.'));
    }

    function renderQuestion(q, box) {
        box.appendChild(el('h2', 'sk-question', q.label));
        switch (q.type) {
        case 'choice':
        case 'yesno':
            renderChoice(q, box);
            break;
        case 'multi':
            renderMulti(q, box);
            break;
        case 'number':
            renderNumber(q, box);
            break;
        case 'text':
            renderText(q, box);
            break;
        case 'date_or_unknown':
            renderDate(q, box);
            break;
        case 'pregnancy_list':
            renderPregnancyList(q, box);
            break;
        default:
            box.appendChild(el('p', 'sk-hint', 'Pertanyaan ini belum dapat ditampilkan.'));
        }
    }

    function renderComplaint(box) {
        box.appendChild(el('h2', 'sk-question', 'Apa yang ingin Anda periksakan?'));
        var typed = state.data.booking && state.data.booking.chief_complaint;
        if (typed) {
            var note = el('p', 'sk-note');
            note.appendChild(el('span', 'sk-note-label', 'Saat booking Anda menulis: '));
            note.appendChild(el('span', '', typed));
            box.appendChild(note);
        }
        box.appendChild(el('p', 'sk-hint', 'Boleh pilih lebih dari satu.'));
        var wrap = el('div', 'sk-chips');
        (state.data.complaint_options || []).forEach(function (o) {
            if (o.code === 'cerita') return;
            wrap.appendChild(chip(o.label, state.complaints.indexOf(o.code) !== -1, function () {
                toggleComplaint(o.code);
            }));
        });
        box.appendChild(wrap);
        var hasCerita = (state.data.complaint_options || []).some(function (o) { return o.code === 'cerita'; });
        if (hasCerita) {
            var selected = state.complaints.indexOf('cerita') !== -1;
            var story = button('sk-story-btn' + (selected ? ' is-selected' : ''), CERITA_LABEL, function () { toggleComplaint('cerita'); });
            story.setAttribute('aria-pressed', selected ? 'true' : 'false');
            box.appendChild(story);
        }
    }

    function toggleComplaint(code) {
        var at = state.complaints.indexOf(code);
        if (at === -1) state.complaints.push(code);
        else state.complaints.splice(at, 1);
        changed();
        render();
    }

    function renderStory(box) {
        var cerita = state.complaints.indexOf('cerita') !== -1;
        box.appendChild(el('h2', 'sk-question', cerita ? 'Ceritakan keluhan Anda di sini.' : 'Ada yang ingin ditambahkan? Ceritakan di sini.'));
        box.appendChild(el('p', 'sk-hint', cerita ? 'Tulis minimal 10 huruf.' : 'Boleh dikosongkan.'));
        var area = el('textarea', 'sk-textarea sk-story');
        area.rows = 4;
        area.setAttribute('maxlength', '10000');
        area.setAttribute('aria-label', 'Cerita Anda');
        area.value = state.story;
        area.addEventListener('input', function () {
            autoGrow(area);
            state.story = area.value.slice(0, STORY_MAX);
            changed();
        });
        box.appendChild(area);
        window.setTimeout(function () { autoGrow(area); }, 0);
    }

    function localData() {
        var d = state.data || {};
        return {
            complaints: state.complaints,
            answers: state.answers,
            story: state.story,
            missing: d.missing,
            complaint_options: d.complaint_options,
            questions: d.questions
        };
    }

    function summaryBlock(editable) {
        var list = el('div', 'sk-summary');
        list.innerHTML = summaryLines(localData(), { editable: editable }).join('');
        if (editable) {
            Array.prototype.forEach.call(list.querySelectorAll('.sk-sum-edit'), function (b) {
                b.addEventListener('click', function () { goTo(b.getAttribute('data-step')); });
            });
        }
        return list;
    }

    function renderSummary(box) {
        box.appendChild(el('h2', 'sk-question', 'Periksa jawaban Anda'));
        box.appendChild(summaryBlock(true));
        var ok = canSend(state.data) && state.seq === state.savedSeq;
        if (!canSend(state.data)) {
            var warn = el('div', 'sk-missing');
            warn.appendChild(el('p', '', 'Masih ada pertanyaan yang belum dijawab.'));
            var first = state.data.missing && state.data.missing[0];
            warn.appendChild(button('sk-link-btn', 'Jawab sekarang', function () { goTo(stepOfMissing(first || 'complaints')); }));
            box.appendChild(warn);
        }
        var sendBtn = button('sk-btn sk-btn-primary sk-btn-block', state.busy ? 'Mengirim...' : 'Kirim', send);
        sendBtn.disabled = state.busy || !canSend(state.data);
        if (!ok && canSend(state.data)) {
            // Unsaved change: save first, then the button reflects the server's missing list.
            save().then(function () { if (state.step === 'summary' && state.view === 'wizard') render(); }, function () {});
        }
        box.appendChild(sendBtn);
    }

    // ---------------------------------------------------------------- Views

    function renderMessage(title, text, extra) {
        var card = el('div', 'sk-card sk-center');
        card.appendChild(el('h2', 'sk-question', title));
        if (text) card.appendChild(el('p', 'sk-hint', text));
        if (extra) card.appendChild(extra);
        card.appendChild(homeLink());
        root.appendChild(card);
    }

    function renderWizard() {
        var card = el('div', 'sk-card');
        var progress = el('div', 'sk-progress');
        var fill = el('span', 'sk-progress-fill');
        fill.id = 'sk-progress-fill';
        progress.appendChild(fill);
        card.appendChild(progress);

        if (state.step === 'advisory') {
            var adv = el('div', 'sk-advisory');
            adv.setAttribute('role', 'alert');
            adv.appendChild(el('i', 'fa-solid fa-triangle-exclamation sk-advisory-icon'));
            adv.appendChild(el('p', 'sk-advisory-text', state.data.danger_advisory || ''));
            card.appendChild(adv);
            var actions = el('div', 'sk-actions');
            actions.appendChild(button('sk-btn sk-btn-primary sk-btn-block', 'Saya mengerti', function () {
                state.step = state.advisoryNext || 'summary';
                state.advisoryNext = null;
                render();
            }));
            card.appendChild(actions);
            root.appendChild(card);
            updateProgress();
            return;
        }

        var body = el('div', 'sk-step');
        if (state.step === 'complaint') renderComplaint(body);
        else if (state.step === 'story') renderStory(body);
        else if (state.step === 'summary') renderSummary(body);
        else {
            var q = questionOf(state.step);
            if (q) renderQuestion(q, body);
            else { state.step = 'complaint'; renderComplaint(body); }
        }
        card.appendChild(body);

        var nav = el('div', 'sk-actions');
        if (state.step !== 'complaint') nav.appendChild(button('sk-btn sk-btn-ghost', 'Kembali', goBack));
        if (state.step !== 'summary') {
            ui.next = button('sk-btn sk-btn-primary', 'Lanjut', goNext);
            nav.appendChild(ui.next);
        }
        card.appendChild(nav);
        if (state.step === 'complaint' || state.step === 'summary') {
            var link = cancelLink();
            if (link) card.appendChild(link);
        }
        root.appendChild(card);
        updateProgress();
        updateNext();
    }

    function render() {
        ui.next = null;
        ui.refreshWayOut = null;
        root.textContent = '';
        switch (state.view) {
        case 'loading':
            root.appendChild(el('p', 'sk-hint sk-loading', 'Memuat...'));
            return;
        case 'notfound':
            renderMessage('Booking tidak ditemukan.', 'Buka halaman ini dari Beranda.');
            return;
        case 'error': {
            var retry = button('sk-btn sk-btn-ghost sk-btn-block', 'Coba lagi', function () { state.view = 'loading'; render(); load(); });
            renderMessage('Halaman belum dapat dimuat.', 'Periksa koneksi Anda, lalu coba lagi.', retry);
            return;
        }
        case 'unavailable':
            renderMessage('Fitur ini belum tersedia.');
            return;
        case 'inactive':
            renderMessage('Booking tidak aktif.', 'Jawaban yang sudah Anda isi tetap tersimpan.');
            return;
        case 'locked': {
            var lockedCard = el('div', 'sk-card');
            lockedCard.appendChild(el('h2', 'sk-question', 'Jawaban Anda sudah dibaca klinik.'));
            lockedCard.appendChild(el('p', 'sk-hint', 'Jawaban tidak dapat diubah lagi. Sampaikan perubahan langsung kepada dokter.'));
            lockedCard.appendChild(summaryBlock(false));
            lockedCard.appendChild(homeLink());
            root.appendChild(lockedCard);
            return;
        }
        case 'submitted': {
            var sentCard = el('div', 'sk-card');
            sentCard.appendChild(el('h2', 'sk-question', 'Jawaban Anda sudah dikirim.'));
            sentCard.appendChild(el('p', 'sk-hint', 'Anda masih dapat mengubahnya sampai dokter mulai memeriksa.'));
            sentCard.appendChild(summaryBlock(false));
            var actions = el('div', 'sk-actions');
            actions.appendChild(button('sk-btn sk-btn-ghost', 'Ubah jawaban', function () {
                state.editing = true;
                state.view = 'wizard';
                state.step = 'summary';
                render();
            }));
            actions.appendChild(homeLink('Beranda'));
            sentCard.appendChild(actions);
            var link = cancelLink();
            if (link) sentCard.appendChild(link);
            root.appendChild(sentCard);
            return;
        }
        case 'done':
            renderMessage('Terima kasih. Jawaban Anda sudah diterima klinik.', 'Sampai jumpa di Klinik Privat.');
            return;
        default:
            renderWizard();
        }
    }

    // ---------------------------------------------------------------- Cancel booking (same endpoint and text as Beranda)

    function openCancelModal() {
        if (document.getElementById('sk-cancel-modal')) return;
        var overlay = el('div', 'sk-modal-overlay');
        overlay.id = 'sk-cancel-modal';
        var card = el('section', 'sk-modal');
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-label', 'Batalkan booking');
        card.appendChild(el('div', 'sk-modal-kicker', 'Booking'));
        card.appendChild(el('h2', 'sk-question', 'Batalkan janji temu?'));
        card.appendChild(el('p', 'sk-hint', 'Mohon tuliskan alasan pembatalan agar tim klinik dapat mencatat perubahan jadwal Anda.'));
        var label = el('label', 'sk-field-label', 'Alasan pembatalan');
        label.setAttribute('for', 'sk-cancel-reason');
        card.appendChild(label);
        var reason = el('textarea', 'sk-textarea');
        reason.id = 'sk-cancel-reason';
        reason.rows = 3;
        reason.value = 'Tidak dapat hadir sesuai jadwal';
        card.appendChild(reason);
        var err = el('p', 'sk-warn sk-hint', '');
        card.appendChild(err);
        var actions = el('div', 'sk-actions');
        function close() { overlay.remove(); }
        actions.appendChild(button('sk-btn sk-btn-ghost', 'Batal', close));
        var confirm = button('sk-btn sk-btn-danger', 'Ya, Batalkan', async function () {
            var text = reason.value.trim();
            if (text.length < 10) { err.textContent = 'Alasan pembatalan minimal 10 karakter.'; return; }
            err.textContent = '';
            confirm.disabled = true;
            confirm.textContent = 'Memproses...';
            try {
                var id = state.data && state.data.booking ? state.data.booking.id : bookingId;
                var response = await fetch('/api/sunday-appointments/' + id + '/cancel', {
                    method: 'PUT',
                    headers: { Authorization: 'Bearer ' + session.getToken(), 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
                    body: JSON.stringify({ reason: text })
                });
                if (response.status === 401) { loginRedirect(); return; }
                var data = await response.json().catch(function () { return {}; });
                if (!response.ok) throw new Error(data.message || 'Gagal membatalkan janji temu');
                if (state.timer) window.clearTimeout(state.timer);
                state.timer = null;
                toast(data.message || 'Janji temu berhasil dibatalkan');
                window.setTimeout(function () { page.location.href = '/patient-menu.html'; }, 700);
            } catch (error) {
                err.textContent = error.message || 'Gagal membatalkan janji temu';
                confirm.disabled = false;
                confirm.textContent = 'Ya, Batalkan';
            }
        });
        actions.appendChild(confirm);
        card.appendChild(actions);
        overlay.appendChild(card);
        overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });
        document.body.appendChild(overlay);
    }

    render();
    load();
})();
