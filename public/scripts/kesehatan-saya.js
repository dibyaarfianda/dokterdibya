// Portal page "Kesehatan saya": Kontrol berikutnya, Siklus haid, Hasil USG ginekologi and (stage 2)
// Skrining leher rahim, KB, Vaksin HPV for a patient without an ongoing pregnancy.
// Data: GET /api/patient/gyn-cards. The cards are drawn by gyn-cards-view.js; "Tambah riwayat" by
// health-events-form.js. After a save or delete the cards are drawn again from a fresh GET.
import { renderPage, saveFirstPeriod, healthEntries } from './gyn-cards-view.js?v=20261229kronologi1';
import { formHtml, readForm, saveEvent, deleteEvent, syncForm } from './health-events-form.js?v=20261229kronologi1';

const session = window.PatientSession;
if (!session || !session.getToken()) {
    window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname));
} else {
    start();
}

function start() {
    window.PatientToolShell.init({ activeNav: 'aplikasi', unlockOnReady: true });
    const root = document.getElementById('gyn-cards-root');

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function message(text, retry) {
        root.textContent = '';
        const box = el('div', 'gyn-cards');
        const card = el('section', 'gyn-card');
        card.appendChild(el('div', 'gyn-text', text));
        if (retry) {
            const button = el('button', 'gyn-btn', 'Coba lagi');
            button.type = 'button';
            button.addEventListener('click', retry);
            card.appendChild(button);
        }
        box.appendChild(card);
        root.appendChild(box);
    }

    async function fetchCards() {
        const response = await fetch('/api/patient/gyn-cards?_t=' + Date.now(), {
            headers: { Authorization: 'Bearer ' + session.getToken(), 'Cache-Control': 'no-cache' },
            cache: 'no-store'
        });
        if (response.status === 401) {
            window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname));
            throw new Error('Sesi berakhir.');
        }
        const data = await response.json();
        if (!response.ok || !data || !data.success) throw new Error('load failed');
        return data;
    }

    async function load() {
        message('Memuat...');
        let data;
        try {
            data = await fetchCards();
        } catch (error) {
            message('Data belum dapat dimuat. Coba lagi.', load);
            return;
        }
        if (!data.available) { message('Belum ada data kesehatan untuk ditampilkan.'); return; }
        const html = renderPage(data);
        if (!html) { message('Belum ada data kesehatan untuk ditampilkan.'); return; }
        lastData = data;
        root.innerHTML = html;
    }

    let lastData = null;
    let busy = false;

    async function redraw() {
        try {
            const data = await fetchCards();
            const html = data.available ? renderPage(data) : '';
            if (html) { lastData = data; root.innerHTML = html; } else { await load(); }
        } catch (error) { /* the saved message stays; the next visit loads fresh data */ }
    }

    function closeForms() {
        root.querySelectorAll('[data-health-form-slot]').forEach((slot) => { slot.innerHTML = ''; });
    }

    function openForm(card, group, entry) {
        const slot = card && card.querySelector('[data-health-form-slot]');
        if (!slot) return;
        closeForms();
        const planned = lastData && lastData.hpv ? lastData.hpv.planned : null;
        slot.innerHTML = formHtml(group, { event: entry ? entry.event : null, planned });
        const form = slot.querySelector('[data-health-form]');
        syncForm(form);
        form.addEventListener('change', () => syncForm(form));
    }

    function setBusy(state) {
        busy = state;
        root.querySelectorAll('[data-health-save], [data-health-delete], [data-health-edit], [data-health-add]')
            .forEach((node) => { node.disabled = state; });
    }

    async function healthClick(event) {
        const add = event.target.closest('[data-health-add]');
        const edit = event.target.closest('[data-health-edit]');
        const del = event.target.closest('[data-health-delete]');
        const save = event.target.closest('[data-health-save]');
        const cancel = event.target.closest('[data-health-cancel]');
        if (!add && !edit && !del && !save && !cancel) return false;
        if (busy) return true;
        if (cancel) { closeForms(); return true; }
        if (add) { openForm(add.closest('[data-health-card]'), add.getAttribute('data-health-add'), null); return true; }
        if (edit) {
            const entry = healthEntries(lastData)[edit.getAttribute('data-health-edit')];
            if (entry) openForm(edit.closest('[data-health-card]'), entry.group, entry);
            return true;
        }
        if (del) {
            if (!window.confirm('Hapus catatan ini?')) return true;
            setBusy(true);
            let result;
            try {
                result = await deleteEvent(del.getAttribute('data-health-delete'), { token: session.getToken() });
            } finally {
                setBusy(false);
            }
            if (result.ok) await redraw();
            else window.alert(result.message);
            return true;
        }
        const form = save.closest('[data-health-form]');
        const out = form && form.querySelector('[data-health-message]');
        const say = (text) => { if (out) out.textContent = text; };
        const input = readForm(form);
        if (input.error) { say(input.error); return true; }
        setBusy(true);
        let result;
        try {
            result = await saveEvent(input, { token: session.getToken(), id: form.getAttribute('data-event-id') || undefined });
        } finally {
            setBusy(false);
        }
        if (!result.ok) { say(result.message); return true; }
        // Saved: close the form at once, so a failed redraw can never leave a Simpan that sends it twice.
        const slot = form.closest('[data-health-form-slot]');
        if (slot) slot.innerHTML = '<div class="gyn-text" data-health-saved>Tersimpan.</div>';
        await redraw();
        return true;
    }

    root.addEventListener('click', async (event) => {
        if (await healthClick(event)) return;
        const button = event.target.closest('[data-gyn-save]');
        if (!button) return;
        const scope = button.closest('.gyn-log');
        const input = scope && scope.querySelector('input[type="date"]');
        const out = scope && scope.querySelector('[data-gyn-message]');
        const setMessage = (text) => { if (out) out.textContent = text; };
        const date = input ? input.value : '';
        if (!date) { setMessage('Pilih tanggal dulu.'); return; }
        button.disabled = true;
        let result;
        try {
            result = await saveFirstPeriod(date, { token: session.getToken() });
        } catch (error) {
            result = { ok: false, message: 'Gagal menyimpan. Coba lagi.' };
        } finally {
            button.disabled = false;
        }
        setMessage(result.message);
        if (result.ok) await redraw();
    });

    load();
}
