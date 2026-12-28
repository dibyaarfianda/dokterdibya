// Portal page "Kartu Darurat": the patient's own emergency card, built by the server from her
// Klinik Privat record. She can show a code to the midwife or doctor on duty (valid 6 hours, one
// active code at a time, she can revoke it) and save the card as a picture for when there is no signal.
import { renderCard, cardToPng, formatMoment, pngFileName } from './emergency-card-view.js?v=20261229kronologi1';

const session = window.PatientSession;
if (!session || !session.getToken()) {
    window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname));
} else {
    start();
}

function start() {
    const shell = window.PatientToolShell;
    shell.init({ activeNav: 'aplikasi', unlockOnReady: true });

    const root = document.getElementById('emergency-card');
    const API = '/api/patient/emergency-card';
    const state = { card: null, canShare: false, link: null, busy: false };

    async function api(method, path) {
        const response = await fetch(API + path + '?_t=' + Date.now(), {
            method,
            headers: { Authorization: 'Bearer ' + session.getToken(), 'Cache-Control': 'no-cache' },
            cache: 'no-store'
        });
        let data = null;
        try { data = await response.json(); } catch (error) { data = null; }
        if (response.status === 401) {
            window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname));
            throw new Error('Sesi berakhir.');
        }
        if (!response.ok || !data || !data.success) {
            const error = new Error((data && data.message) || 'Terjadi gangguan. Coba lagi sebentar lagi.');
            error.status = response.status;
            throw error;
        }
        return data;
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function button(label, className, onClick) {
        const node = el('button', 'btn' + (className ? ' ' + className : ''), label);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    }

    function note(text) {
        const old = root.querySelector('.page-note');
        if (old) old.remove();
        if (!text) return;
        const node = el('div', 'plain page-note', text);
        node.setAttribute('role', 'status');
        node.style.marginTop = '10px';
        const doc = root.querySelector('.doc');
        if (doc) doc.appendChild(node);
    }

    function message(title, text, retry) {
        root.textContent = '';
        const doc = el('article', 'doc');
        doc.appendChild(el('div', 'message-title', title));
        doc.appendChild(el('div', 'plain', text));
        if (retry) {
            const actions = el('div', 'actions');
            actions.appendChild(button('Coba lagi', '', retry));
            doc.appendChild(actions);
        }
        root.appendChild(doc);
    }

    function openedText(link) {
        const count = Number(link.open_count) || 0;
        if (!count) return 'Belum dibuka';
        const last = formatMoment(link.last_opened_at);
        return `${count} kali` + (last ? `, terakhir ${last.replace(/^.* pukul /, 'pukul ')}` : '');
    }

    function showCard() {
        root.textContent = '';
        const doc = el('article', 'doc');
        doc.innerHTML = renderCard(state.card, { publicView: false });

        if (state.link) {
            const box = el('div', 'active-code');
            box.appendChild(el('b', '', 'Kode Anda masih aktif.'));
            box.appendChild(document.createTextNode(` Berlaku sampai ${formatMoment(state.link.expires_at)}. ${openedText(state.link)}. `));
            const revoke = el('button', 'link-btn', 'Cabut akses sekarang');
            revoke.type = 'button';
            revoke.addEventListener('click', revokeLink);
            box.appendChild(revoke);
            doc.appendChild(box);
        }

        const actions = el('div', 'actions');
        if (state.canShare) {
            actions.appendChild(button('Tunjukkan ke bidan/dokter jaga', '', makeLink));
        }
        actions.appendChild(button('Simpan sebagai gambar', 'quiet', savePicture));
        doc.appendChild(actions);
        if (!state.canShare) {
            doc.appendChild(el('div', 'plain', 'Akun uji tidak dapat membuat kode.')).style.marginTop = '10px';
        }
        root.appendChild(doc);
    }

    function showCode(made) {
        root.textContent = '';
        const doc = el('article', 'doc');
        const top = el('div', 'doc-top');
        const head = el('div');
        const title = el('div', 'doc-title', 'Kode untuk bidan/dokter jaga.');
        title.setAttribute('role', 'heading');
        title.setAttribute('aria-level', '1');
        head.appendChild(title);
        head.appendChild(el('div', 'doc-sub', state.card.patient.name || ''));
        top.appendChild(head);
        doc.appendChild(top);
        doc.appendChild(el('hr', 'rule strong'));

        const wrap = el('div', 'qr-wrap');
        const qr = el('div', 'qr');
        qr.setAttribute('role', 'img');
        qr.setAttribute('aria-label', 'Kode QR kartu darurat');
        // The picture comes from our own server (qrcode library), not from the record.
        qr.innerHTML = made.qr_svg;
        wrap.appendChild(qr);
        wrap.appendChild(el('div', 'lead', 'Minta bidan atau dokter jaga memindai kode ini dengan kamera ponsel.'));
        wrap.appendChild(el('div', 'plain', 'Bidan atau dokter akan melihat kartu ini saja. Tidak perlu akun, dan tidak bisa mengubah apa pun. Kode berlaku 6 jam. Kode lama Anda tidak berlaku lagi.'));
        doc.appendChild(wrap);
        doc.appendChild(el('hr', 'rule'));

        const facts = el('ul', 'facts');
        const row = (label, value) => {
            const li = el('li');
            li.appendChild(el('span', '', label));
            li.appendChild(el('span', '', value));
            facts.appendChild(li);
        };
        row('Berlaku sampai', formatMoment(made.expires_at));
        row('Sudah dibuka', 'Belum dibuka');
        doc.appendChild(facts);

        const actions = el('div', 'actions');
        actions.appendChild(button('Cabut akses sekarang', 'stop', revokeLink));
        actions.appendChild(button('Kembali ke kartu', 'quiet', load));
        doc.appendChild(actions);
        root.appendChild(doc);
        // 'instant': the portal sets smooth scrolling, and the code must be on screen at once.
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }

    async function makeLink() {
        if (state.busy) return;
        state.busy = true;
        note('Membuat kode...');
        try {
            const made = await api('POST', '/link');
            state.link = { expires_at: made.expires_at, open_count: 0, last_opened_at: null };
            showCode(made);
        } catch (error) {
            note(error.message);
        } finally {
            state.busy = false;
        }
    }

    async function revokeLink() {
        if (state.busy) return;
        state.busy = true;
        note('Mencabut akses...');
        try {
            await api('DELETE', '/link');
            state.link = null;
            showCard();
            note('Akses dicabut. Kode tadi tidak berlaku lagi.');
        } catch (error) {
            note(error.message);
        } finally {
            state.busy = false;
        }
    }

    async function savePicture() {
        if (state.busy) return;
        state.busy = true;
        note('Menyiapkan gambar...');
        try {
            const now = new Date();
            const blob = await cardToPng(state.card, { now });
            const name = pngFileName(now);
            const file = typeof File === 'function' ? new File([blob], name, { type: 'image/png' }) : null;
            if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
                try {
                    await navigator.share({ files: [file], title: 'Kartu darurat' });
                    note('Gambar siap. Simpan di galeri agar bisa dibuka tanpa internet.');
                    return;
                } catch (error) {
                    if (error && error.name === 'AbortError') { note(''); return; }
                }
            }
            const url = URL.createObjectURL(blob);
            const link = el('a');
            link.href = url;
            link.download = name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            note('Gambar disimpan. Gambar ini tidak berubah saat data Anda diperbarui, simpan ulang setelah kunjungan berikutnya.');
        } catch (error) {
            note('Gambar tidak dapat dibuat. Coba lagi.');
        } finally {
            state.busy = false;
        }
    }

    async function load() {
        try {
            const data = await api('GET', '');
            try {
                if (data.available) sessionStorage.setItem('emergency_card_available', '1');
                else sessionStorage.removeItem('emergency_card_available');
            } catch (error) { /* the Dokumen sheet item just stays as it was */ }
            if (!data.available || !data.card) {
                message('Kartu darurat', 'Kartu darurat belum dibuka untuk akun Anda.');
                return;
            }
            state.card = data.card;
            state.canShare = !!data.can_share;
            state.link = data.link || null;
            showCard();
        } catch (error) {
            message('Kartu belum dapat dimuat', error.message, load);
        }
    }

    load();
}
