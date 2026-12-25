(function () {
    'use strict';

    // Portal "Buat Gambar" (stage 1, test accounts). The patient writes a request, reads the summary,
    // then asks for the picture. The server decides every limit. Server text goes in with textContent.

    var session = window.PatientSession;
    if (!session || !session.getToken()) {
        window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname));
        return;
    }

    window.PatientToolShell.init({ activeNav: 'aplikasi', unlockOnReady: true });

    var API = '/api/patient/images';
    var EXAMPLE = 'Bayi pakai baju beruang warna cokelat, merangkak di taman bunga sambil tertawa, gaya kartun 3D';
    var MIN = 10;
    var MAX = 300;
    var MAX_FILE = 10 * 1024 * 1024;
    var FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
    var POLL_MS = 3000;
    var GENERIC = 'Terjadi kesalahan. Silakan coba lagi.';

    var root = document.getElementById('bg-app');
    var remainingEl = document.getElementById('bg-remaining');
    var stage = el('section', 'bg-card');
    stage.setAttribute('aria-live', 'polite');
    var gallery = el('section', 'bg-card');
    var state = { text: '', file: null, remaining: 0, urls: {} };

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function button(label, className, onClick) {
        var node = el('button', className, label);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    }

    function show(nodes) {
        stage.replaceChildren.apply(stage, nodes);
    }

    async function call(path, options) {
        var response;
        try {
            response = await fetch(API + path, Object.assign({ cache: 'no-store' }, options, {
                headers: { Authorization: 'Bearer ' + session.getToken() }
            }));
        } catch (_error) {
            throw new Error('Koneksi terputus. Silakan coba lagi.');
        }
        if (response.ok && (response.headers.get('content-type') || '').indexOf('image/') === 0) return response.blob();
        var body = await response.json().catch(function () { return {}; });
        if (!response.ok || !body.success) throw new Error(body.message || GENERIC);
        return body;
    }

    async function pictureUrl(id) {
        if (!state.urls[id]) state.urls[id] = URL.createObjectURL(await call('/' + id + '/file'));
        return state.urls[id];
    }

    async function refreshStatus() {
        var status = await call('/status');
        state.remaining = status.remaining || 0;
        remainingEl.textContent = status.available ? state.remaining + ' dari ' + status.per_day + ' gambar' : '-';
        return status.available;
    }

    // ------------------------------------------------------------ steps

    function showForm(message) {
        var title = el('h2', '', 'Ceritakan gambar bayi yang Anda inginkan');
        title.id = 'bg-title';
        var guide = el('p', 'bg-hint', 'Tulis bajunya, warnanya, posenya, tempatnya, dan gayanya. Jangan menulis nama atau data pribadi.');
        var box = el('textarea');
        box.maxLength = MAX;
        box.placeholder = EXAMPLE;
        box.value = state.text;
        box.setAttribute('aria-labelledby', 'bg-title');
        var count = el('span', 'bg-hint');
        var example = button('Pakai contoh ini', 'bg-link', function () { box.value = EXAMPLE; changed(); box.focus(); });
        var row = el('div', 'bg-row');
        row.append(example, count);

        var input = el('input');
        input.type = 'file';
        input.accept = FILE_TYPES.join(',');
        input.hidden = true;
        var pick = button('Tambah gambar referensi (opsional)', 'bg-btn', function () { input.click(); });
        var chosen = el('div', 'bg-row bg-reference');
        var note = el('p', 'bg-hint', 'Gunakan gambar baju, boneka, ilustrasi, atau tempat. Jangan unggah foto bayi atau orang, USG, atau dokumen medis.');
        var error = el('p', 'bg-error', message || '');
        error.setAttribute('role', 'alert');
        error.hidden = !message;
        var next = button('Lanjut', 'bg-btn primary', submit);

        function fail(text) { error.textContent = text; error.hidden = false; }

        function changed() {
            state.text = box.value;
            count.textContent = box.value.length + '/' + MAX;
            next.disabled = box.value.trim().length < MIN;
        }

        function drawFile() {
            pick.hidden = Boolean(state.file);
            chosen.hidden = !state.file;
            chosen.replaceChildren();
            if (!state.file) return;
            var image = el('img');
            image.alt = 'Gambar referensi';
            var url = URL.createObjectURL(state.file);
            image.onload = image.onerror = function () { URL.revokeObjectURL(url); };
            image.src = url;
            chosen.append(image, button('Hapus gambar', 'bg-link', function () { state.file = null; drawFile(); }));
        }

        async function submit() {
            error.hidden = true;
            next.disabled = true;
            next.textContent = 'Sedang dibaca...';
            var form = new FormData();
            form.append('text', state.text.trim());
            if (state.file) form.append('reference', state.file);
            try {
                showAnswer((await call('/translate', { method: 'POST', body: form })).data);
            } catch (problem) {
                fail(problem.message);
                next.textContent = 'Lanjut';
                changed();
            }
        }

        input.addEventListener('change', function () {
            var file = input.files[0];
            input.value = '';
            if (!file) return;
            if (FILE_TYPES.indexOf(file.type) < 0) return fail('Gunakan gambar JPEG, PNG, atau WebP.');
            if (file.size > MAX_FILE) return fail('Ukuran gambar maksimal 10 MB.');
            error.hidden = true;
            state.file = file;
            drawFile();
        });
        box.addEventListener('input', changed);

        show([title, guide, box, row, pick, input, chosen, note, error, next, el('p', 'bg-hint', 'Gambar diproses layanan AI pihak ketiga.')]);
        drawFile();
        changed();
    }

    function edit() { showForm(); }

    function showAnswer(data) {
        var actions = el('div', 'bg-actions');
        if (data.status === 'ok') {
            var error = el('p', 'bg-error');
            error.setAttribute('role', 'alert');
            error.hidden = true;
            var make = button('Buat gambar', 'bg-btn primary', async function () {
                make.disabled = true;
                try {
                    await call('/' + data.id + '/generate', { method: 'POST' });
                    waitFor(data.id);
                } catch (problem) {
                    error.textContent = problem.message;
                    error.hidden = false;
                    make.disabled = false;
                }
            });
            actions.append(make, button('Ubah cerita', 'bg-btn', edit));
            show([el('h2', '', 'Kami akan membuat:'), el('p', '', data.summary), el('p', 'bg-hint', 'Lanjutkan?'), error, actions]);
            return;
        }
        if (data.status === 'perlu_info') {
            actions.append(button('Lengkapi cerita', 'bg-btn primary', edit));
            show([el('h2', '', 'Ceritakan sedikit lagi'), el('p', '', data.summary), actions]);
            return;
        }
        var nodes = [el('h2', '', 'Maaf, permintaan ini tidak bisa dibuat.'), el('p', '', data.summary)];
        if (data.suggestion) {
            actions.append(button('Pakai saran ini', 'bg-btn primary', function () {
                state.text = data.suggestion;
                state.file = null;
                edit();
            }));
        } else {
            nodes.shift(); // the apology says it already
        }
        actions.append(button('Tulis cerita lain', 'bg-btn', edit));
        show(nodes.concat(actions));
    }

    async function waitFor(id) {
        var wait = el('div', 'bg-wait');
        var icon = el('i', 'fa-solid fa-spinner fa-spin');
        icon.setAttribute('aria-hidden', 'true');
        var message = el('p', '', 'Gambar sedang dibuat. Biasanya kurang dari satu menit.');
        wait.append(icon, message);
        show([wait]);
        for (;;) {
            await new Promise(function (resolve) { window.setTimeout(resolve, POLL_MS); });
            var item;
            try {
                item = (await call('/' + id)).data;
            } catch (problem) {
                message.textContent = problem.message;
                continue; // a lost connection must not lose the picture
            }
            if (item.status === 'generating') continue;
            refreshStatus().catch(function () {});
            if (item.status !== 'done') return showForm(item.message || GENERIC);
            await showPicture(item);
            return drawGallery();
        }
    }

    async function showPicture(item) {
        var image = el('img', 'bg-picture');
        image.alt = item.summary || 'Gambar buatan AI';
        var actions = el('div', 'bg-actions');
        show([image, el('p', '', item.summary), actions]);
        try {
            var url = await pictureUrl(item.id);
            image.src = url;
            actions.append(button('Unduh gambar', 'bg-btn primary', function () {
                var link = el('a');
                link.href = url;
                link.download = 'gambar-sisiwanita-' + item.id + '.jpg';
                document.body.appendChild(link);
                link.click();
                link.remove();
            }));
        } catch (problem) {
            image.replaceWith(el('p', 'bg-error', problem.message));
            actions.append(button('Muat ulang', 'bg-btn primary', function () { showPicture(item); }));
        }
        actions.append(button('Buat gambar lain', 'bg-btn', function () { state.text = ''; state.file = null; edit(); }));
    }

    async function drawGallery(items) {
        var list = (items || (await call('')).data).filter(function (item) { return item.status === 'done'; });
        gallery.hidden = !list.length;
        var grid = el('div', 'bg-grid');
        gallery.replaceChildren(el('h2', '', 'Gambar saya'), grid);
        list.forEach(function (item) {
            var image = el('img');
            image.alt = item.summary || 'Gambar buatan AI';
            var open = button('', '', function () { showPicture(item).then(function () { stage.scrollIntoView({ block: 'start' }); }); });
            open.append(image);
            grid.append(open);
            pictureUrl(item.id).then(function (url) { image.src = url; }).catch(function () {});
        });
    }

    async function start() {
        root.append(stage, gallery);
        gallery.hidden = true;
        try {
            if (!await refreshStatus()) return show([el('p', '', 'Halaman ini belum tersedia.')]);
            var items = (await call('')).data;
            var running = items.find(function (item) { return item.status === 'generating'; });
            if (running) waitFor(running.id); else showForm();
            await drawGallery(items);
        } catch (problem) {
            remainingEl.textContent = '-';
            show([el('p', 'bg-error', problem.message), button('Coba lagi', 'bg-btn primary', function () { window.location.reload(); })]);
        }
    }

    start();
})();
