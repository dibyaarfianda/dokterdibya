// Portal page "Kesehatan saya": Kontrol berikutnya, Siklus haid and Hasil USG ginekologi for a patient
// without an ongoing pregnancy. Data: GET /api/patient/gyn-cards. The cards are drawn by gyn-cards-view.js.
import { renderPage, saveFirstPeriod } from './gyn-cards-view.js?v=20261219siklus1';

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
        root.innerHTML = html;
    }

    root.addEventListener('click', async (event) => {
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
        if (result.ok) {
            try {
                const data = await fetchCards();
                const html = data.available ? renderPage(data) : '';
                if (html) root.innerHTML = html;
            } catch (error) { /* the saved message stays; the next visit loads fresh data */ }
        }
    });

    load();
}
