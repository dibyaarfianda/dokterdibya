/*
 * NIK form of the patient portal (window.PatientNikForm). Needs /scripts/nik-rules.js.
 * Used inside the registration form (fields), and as its own window in Profil and before a booking (open).
 *
 *   load(token)                       -> the server state, { enabled:false } when closed, null when it cannot be read
 *   fields(host, { getBirthDate, state }) -> { validate(), refresh(), focus() }
 *                                        validate() -> { valid, message, value } or null when she wants to correct the date
 *   open({ token, state, onSaved, note })  -> closes the window after a save and calls onSaved(newState)
 *   consentChoice(state)              -> { label, input } for the BPJS check, null while it is closed
 *   saveConsent(token, wanted)        -> the new state (a NIK that is already saved)
 *
 * The typed NIK is never logged, stored in the browser, or put in an address.
 */
(function (root) {
    'use strict';

    const ENDPOINT = '/api/patient/identity';
    const MISMATCH = 'Tanggal lahir di NIK berbeda dengan yang Anda isi. Periksa kembali.';
    const rules = () => root.NikRules;

    function todayWib() {
        return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function addStyle() {
        if (document.getElementById('nik-form-style')) return;
        const style = el('style');
        style.id = 'nik-form-style';
        style.textContent = `
            .nik-form { font-family: 'Inter', sans-serif; color: #15221d; text-align: left; }
            .nik-form [hidden] { display: none !important; }
            .nik-form .nik-label { display: block; font-size: 13px; font-weight: 700; margin: 0 0 8px; color: #2c3f37; text-transform: none; letter-spacing: 0; }
            .nik-form .nik-input { width: 100%; box-sizing: border-box; min-height: 48px; padding: 12px 14px; border: 1px solid rgba(84,104,95,0.35); border-radius: 14px; background: #fff; color: #15221d; font-size: 16px !important; font-family: inherit; }
            .nik-form .nik-input:focus { outline: none; border-color: #7ea89f; box-shadow: 0 0 0 4px rgba(126,168,159,0.22); }
            .nik-form .nik-help { font-size: 12px; line-height: 1.45; color: #55685f; margin-top: 6px; }
            .nik-form .nik-help a { color: #1f6f64; text-decoration: underline; }
            .nik-form .nik-warning { font-size: 13px; line-height: 1.45; color: #8a5300; margin-top: 8px; font-weight: 600; }
            .nik-form .nik-error { font-size: 13px; line-height: 1.45; color: #a12b2b; margin-top: 10px; font-weight: 600; }
            .nik-form label.nik-choice { display: flex; align-items: center; gap: 10px; min-height: 44px; font-size: 14px; font-weight: 500; line-height: 1.4; margin: 4px 0 0; color: #15221d; text-transform: none; letter-spacing: 0; cursor: pointer; }
            .nik-form .nik-choice input { width: 20px; height: 20px; flex: 0 0 auto; margin: 0; accent-color: #0c1012; }
            .nik-form .nik-block + .nik-block { margin-top: 14px; }
            .nik-overlay { position: fixed; inset: 0; z-index: 3100; display: flex; align-items: center; justify-content: center; padding: 14px; background: rgba(17,17,17,0.55); }
            .nik-card { width: 100%; max-width: 440px; max-height: 100%; overflow-y: auto; box-sizing: border-box; padding: 18px; border-radius: 20px; background: #fff; }
            .nik-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
            .nik-title { font-size: 18px; font-weight: 700; line-height: 1.3; }
            .nik-note { font-size: 14px; line-height: 1.5; color: #43564d; margin: 4px 0 16px; }
            .nik-close { border: 0; background: none; color: #15221d; font-size: 28px !important; line-height: 1; min-width: 44px; min-height: 44px; margin: -8px -10px 0 0; cursor: pointer; }
            .nik-save { width: 100%; min-height: 48px; margin-top: 18px; border: 0; border-radius: 14px; background: #0c1012; color: #fff; font: 700 15px 'Inter', sans-serif; cursor: pointer; }
            .nik-save:disabled { background: #cfd8d4; color: #5f716a; cursor: default; }`;
        document.head.appendChild(style);
    }

    function choice(text) {
        const label = el('label', 'nik-choice');
        const input = el('input');
        input.type = 'checkbox';
        label.append(input, el('span', '', text));
        return { label, input };
    }

    const CONSENT = 'Saya setuju NIK, nama, dan tanggal lahir saya dicocokkan dengan data BPJS Kesehatan melalui RSIA Melinda. Boleh tidak dicentang.';

    /** Never ticked for her: only her own earlier consent shows as a tick. */
    function consentChoice(state) {
        if (!state || !state.bpjs_check) return null;
        addStyle();
        const consent = choice(CONSENT);
        consent.input.id = 'nik-bpjs-consent';
        consent.input.checked = state.bpjs_consent === true;
        return consent;
    }

    function fields(host, { getBirthDate, state } = {}) {
        addStyle();
        const birthDate = () => (getBirthDate ? getBirthDate() : (state && state.birth_date)) || null;
        const box = el('div', 'nik-form');

        const numberBlock = el('div', 'nik-block');
        const label = el('label', 'nik-label', 'NIK *');
        const input = el('input', 'nik-input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = 'off';
        input.maxLength = 24;
        input.placeholder = '16 angka';
        input.id = 'nik-input';
        label.htmlFor = input.id;
        const help = el('div', 'nik-help', 'NIK ada di KTP dan Kartu Keluarga. Dipakai untuk memastikan identitas Anda. ');
        const policy = el('a', '', 'Kebijakan privasi');
        policy.href = '/privacy-policy.html';
        policy.target = '_blank';
        policy.rel = 'noopener';
        help.appendChild(policy);
        const warning = el('div', 'nik-warning');
        warning.setAttribute('role', 'status');
        numberBlock.append(label, input, help, warning);

        const mother = choice('Memakai NIK ibu (untuk pasien di bawah 17 tahun)');
        const none = choice('Saya tidak punya NIK');
        const reasonBlock = el('div', 'nik-block');
        const reasonLabel = el('label', 'nik-label', 'Alasan tidak punya NIK *');
        const reason = el('select', 'nik-input');
        reason.id = 'nik-reason';
        reasonLabel.htmlFor = reason.id;
        reason.appendChild(new Option('Pilih alasan', ''));
        Object.entries(rules().NO_NIK_REASONS).forEach(([value, text]) => reason.appendChild(new Option(text, value)));
        reasonBlock.append(reasonLabel, reason);
        const consent = consentChoice(state);
        box.append(numberBlock, reasonBlock, mother.label, none.label, ...(consent ? [consent.label] : []));
        host.replaceChildren(box);

        if (state && state.owner === 'mother') mother.input.checked = true;
        if (state && state.owner === 'none') {
            none.input.checked = true;
            reason.value = state.no_nik_reason || '';
        }

        const owner = () => (none.input.checked ? 'none' : (mother.input.checked ? 'mother' : 'self'));
        const mismatch = () => owner() === 'self' && rules().birthDateMatches(input.value, birthDate()) === false;

        function refresh() {
            const age = rules().ageOn(birthDate(), todayWib());
            const young = age !== null && age < rules().ADULT_AGE;
            if (!young) mother.input.checked = false;
            const without = none.input.checked;
            mother.label.hidden = !young || without;
            numberBlock.hidden = without;
            reasonBlock.hidden = !without;
            label.textContent = mother.input.checked ? 'NIK ibu *' : 'NIK *';
            if (consent) consent.label.hidden = owner() !== 'self';
            warning.textContent = mismatch() ? MISMATCH : '';
        }

        function validate() {
            refresh();
            const result = rules().validateIdentity(
                { nik: input.value, owner: owner(), no_nik_reason: reason.value },
                { birthDate: birthDate(), today: todayWib() }
            );
            if (result.valid && mismatch() && !root.confirm(`${MISMATCH}\n\nTetap simpan NIK ini?`)) {
                input.focus();
                return null;
            }
            if (result.valid && consent && owner() === 'self') result.value.bpjs_consent = consent.input.checked;
            return result;
        }

        [input, mother.input, none.input, reason].forEach(node => ['input', 'change'].forEach(type => node.addEventListener(type, refresh)));
        refresh();
        return { validate, refresh, focus: () => (none.input.checked ? reason : input).focus() };
    }

    async function load(token) {
        if (!token || (root.PatientSession && root.PatientSession.isDemoMode && root.PatientSession.isDemoMode())) return { enabled: false };
        try {
            const response = await fetch(`${ENDPOINT}?_t=${Date.now()}`, {
                headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' }, cache: 'no-store'
            });
            const body = await response.json();
            return response.ok && body.success ? body : null;
        } catch (_error) {
            return null;
        }
    }

    async function save(token, value, path = '') {
        let response;
        let body = null;
        try {
            response = await fetch(ENDPOINT + path, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(value)
            });
            body = await response.json();
        } catch (_error) {
            body = null;
        }
        if (response && response.ok && body && body.success) return body;
        throw new Error((body && body.message) || 'NIK gagal disimpan. Periksa koneksi, lalu coba lagi.');
    }

    function open({ token, state, onSaved, note } = {}) {
        addStyle();
        document.getElementById('nik-overlay')?.remove();
        const overlay = el('div', 'nik-overlay');
        overlay.id = 'nik-overlay';
        const card = el('form', 'nik-card nik-form');
        card.noValidate = true;
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-labelledby', 'nik-title');
        const head = el('div', 'nik-head');
        const title = el('div', 'nik-title', state && state.owner ? 'Ubah NIK' : 'Lengkapi NIK');
        title.id = 'nik-title';
        const close = el('button', 'nik-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', 'Tutup');
        close.style.setProperty('font-size', '28px', 'important'); // the portal theme shrinks button text
        head.append(title, close);
        card.append(head, el('div', 'nik-note', note || 'Isi NIK sesuai KTP atau Kartu Keluarga.'));

        let birth = null;
        if (!(state && state.birth_date)) {
            const block = el('div', 'nik-block');
            const label = el('label', 'nik-label', 'Tanggal lahir *');
            birth = el('input', 'nik-input');
            birth.type = 'date';
            birth.id = 'nik-birth-date';
            birth.max = todayWib();
            label.htmlFor = birth.id;
            block.append(label, birth);
            card.appendChild(block);
        }
        const host = el('div', 'nik-block');
        const error = el('div', 'nik-error');
        error.setAttribute('role', 'alert');
        const button = el('button', 'nik-save', 'Simpan');
        button.type = 'submit';
        card.append(host, error, button);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        const form = fields(host, { state, getBirthDate: () => (birth ? birth.value : state.birth_date) });
        if (birth) ['input', 'change'].forEach(type => birth.addEventListener(type, form.refresh));

        const before = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const dismiss = () => {
            overlay.remove();
            document.body.style.overflow = before;
        };
        close.addEventListener('click', dismiss);
        overlay.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); });

        card.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (button.disabled) return;
            error.textContent = '';
            if (birth && !birth.value) {
                error.textContent = 'Isi tanggal lahir Anda.';
                birth.focus();
                return;
            }
            const result = form.validate();
            if (!result) return;
            if (!result.valid) {
                error.textContent = result.message;
                form.focus();
                return;
            }
            button.disabled = true;
            button.textContent = 'Menyimpan...';
            try {
                const saved = await save(token, { ...result.value, ...(birth ? { birth_date: birth.value } : {}) });
                dismiss();
                if (onSaved) onSaved(saved);
            } catch (failure) {
                error.textContent = failure.message;
                button.disabled = false;
                button.textContent = 'Simpan';
            }
        });
        (birth || { focus: form.focus }).focus();
    }

    const saveConsent = (token, wanted) => save(token, { consent: wanted }, '/bpjs-consent');

    root.PatientNikForm = { load, fields, open, consentChoice, saveConsent };
})(window);
