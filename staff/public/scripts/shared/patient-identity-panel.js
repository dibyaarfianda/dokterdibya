/**
 * NIK row in the staff "Detail Pasien" window (window.PatientIdentityPanel).
 * mount(host, patientId): fills `host`; the row around it stays hidden while the feature is closed.
 * The NIK is masked. "Lihat NIK" asks the server for the number, which writes it to the activity log.
 */
(function () {
    'use strict';

    const API = '/api/patient-identities/';
    const METHOD_LABELS = { ktp: 'KTP', kk: 'Kartu Keluarga' };
    const REASONS = [['wna', 'Warga negara asing'], ['belum_terbit', 'NIK belum terbit']];

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    const canEdit = () => !(typeof window.hasAccountPermission === 'function' && window.hasAccountPermission('patients.edit') === false);

    async function call(patientId, method, suffix, body) {
        let response;
        let result = null;
        try {
            response = await fetch(`${API}${encodeURIComponent(patientId)}${suffix || ''}?_t=${Date.now()}`, {
                method,
                headers: {
                    Authorization: `Bearer ${window.getAuthToken()}`,
                    'Cache-Control': 'no-cache',
                    ...(body ? { 'Content-Type': 'application/json' } : {})
                },
                ...(body ? { body: JSON.stringify(body) } : {})
            });
            result = await response.json();
        } catch (_error) {
            result = null;
        }
        if (response && response.ok && result && result.success) return result.data;
        throw new Error((result && result.message) || 'NIK gagal diproses. Silakan coba lagi.');
    }

    function button(text, onClick, className) {
        const node = el('button', `btn btn-xs ${className || 'btn-outline-secondary'} mr-1 mt-1`, text);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    }

    function dateTime(value) {
        const format = window.DibyaDateTime && window.DibyaDateTime.dateTime;
        return format ? format(new Date(value)) : '';
    }

    function mount(host, patientId) {
        const row = host.closest('[data-identity-row]') || host;
        const error = el('div', 'text-danger small mt-1');
        error.setAttribute('role', 'alert');

        async function run(work, trigger) {
            error.textContent = '';
            if (trigger) trigger.disabled = true;
            try {
                await work();
            } catch (failure) {
                error.textContent = failure.message;
                if (trigger) trigger.disabled = false;
            }
        }

        /** New data from the server: the patient list behind this window follows. */
        function show(data) {
            render(data);
            document.dispatchEvent(new CustomEvent('patient-nik-status', { detail: { patientId, status: data.status } }));
        }

        function editForm(data) {
            const form = el('form', 'mt-2');
            form.noValidate = true;
            const owner = el('select', 'form-control form-control-sm mb-1');
            owner.setAttribute('aria-label', 'Pemilik NIK');
            [['self', 'NIK pasien'], ['mother', 'NIK ibu (pasien di bawah 17 tahun)'], ['none', 'Tidak punya NIK']]
                .forEach(([value, text]) => owner.appendChild(new Option(text, value)));
            owner.value = data.owner || 'self';
            const nik = el('input', 'form-control form-control-sm mb-1');
            nik.type = 'text';
            nik.inputMode = 'numeric';
            nik.maxLength = 24;
            nik.autocomplete = 'off';
            nik.placeholder = 'NIK 16 angka';
            nik.setAttribute('aria-label', 'NIK');
            const reason = el('select', 'form-control form-control-sm mb-1');
            reason.setAttribute('aria-label', 'Alasan tidak punya NIK');
            reason.appendChild(new Option('Pilih alasan', ''));
            REASONS.forEach(([value, text]) => reason.appendChild(new Option(text, value)));
            reason.value = data.no_nik_reason || '';
            const sync = () => {
                nik.hidden = owner.value === 'none';
                reason.hidden = owner.value !== 'none';
            };
            owner.addEventListener('change', sync);
            sync();
            const save = el('button', 'btn btn-xs btn-primary mr-1', 'Simpan');
            save.type = 'submit';
            form.append(owner, nik, reason, save, button('Batal', () => render(data)));
            form.addEventListener('submit', (event) => {
                event.preventDefault();
                run(async () => show(await call(patientId, 'PUT', '', {
                    owner: owner.value, nik: nik.value, no_nik_reason: reason.value
                })), save);
            });
            return form;
        }

        function render(data) {
            error.textContent = '';
            const parts = [];
            const line = el('div');
            if (!data.filled) {
                line.append(el('span', 'text-muted', 'NIK belum diisi'));
            } else if (data.owner === 'none') {
                line.append(el('span', '', `Tidak punya NIK (${data.no_nik_reason_label || '-'})`), el('span', 'badge badge-warning ml-2', 'Cek identitas'));
            } else {
                const number = el('span', 'text-monospace', data.nik_masked || '-');
                line.append(number);
                if (data.owner === 'mother') line.append(el('span', 'ml-1', '(NIK ibu)'));
                line.append(el('span', `badge badge-${data.checked ? 'success' : 'secondary'} ml-2`, data.checked ? 'Sudah dicek staf' : 'Belum dicek'));
            }
            parts.push(line);
            const note = (text, className) => parts.push(el('div', `small ${className || 'text-muted'}`, text));
            if (data.checked) note(`Dicek dengan ${METHOD_LABELS[data.check_method]} oleh ${data.checked_by}, ${dateTime(data.checked_at)}`);
            if (!data.checked && data.bpjs_result === 'match') note(`Nama dan tanggal lahir cocok dengan BPJS, ${dateTime(data.bpjs_checked_at)}`);
            if (!data.checked && data.bpjs_result === 'mismatch') note('Nama atau tanggal lahir berbeda dengan data BPJS. Cek KTP.', 'text-danger');
            if (!data.checked && data.bpjs_result === 'not_found') note('Tidak ditemukan di BPJS (bisa jadi bukan peserta JKN). Cek KTP.');
            if (!data.checked && data.bpjs_waiting) note('Menunggu pencocokan dengan BPJS.');
            if (data.birth_date_matches === false) note('Tanggal lahir di NIK berbeda dengan data pasien.', 'text-danger');
            if (data.filled && !data.complete && data.owner === 'mother') note('Pasien sudah 17 tahun. NIK sendiri diminta saat booking berikutnya.', 'text-danger');
            if (data.duplicate_patient_ids && data.duplicate_patient_ids.length) {
                note(`NIK dipakai di akun lain: ${data.duplicate_patient_ids.join(', ')}`, 'text-danger');
            }
            if (data.entered_by_staff) note(`Diisi oleh staf: ${data.entered_by_staff}`);

            if (canEdit()) {
                const actions = el('div');
                if (data.nik_masked) {
                    const reveal = button('Lihat NIK', () => run(async () => {
                        const { nik } = await call(patientId, 'POST', '/reveal');
                        line.querySelector('.text-monospace').textContent = nik;
                        reveal.remove();
                    }, reveal));
                    actions.append(reveal);
                    if (data.checked) {
                        const cancel = button('Batalkan cek', () => run(async () => show(await call(patientId, 'DELETE', '/check')), cancel));
                        actions.append(cancel);
                    } else {
                        Object.entries(METHOD_LABELS).forEach(([method, label]) => {
                            const check = button(`Sudah dicek: ${label}`, () => run(async () => show(await call(patientId, 'POST', '/check', { method })), check), 'btn-outline-success');
                            actions.append(check);
                        });
                    }
                }
                actions.append(button(data.filled ? 'Ubah' : 'Isi NIK', () => {
                    actions.replaceWith(editForm(data));
                    host.querySelector('form input:not([hidden]), form select')?.focus();
                }));
                parts.push(actions);
            }
            host.replaceChildren(...parts, error);
        }

        return call(patientId, 'GET').then((data) => {
            if (!data.enabled) return;
            show(data);
            row.hidden = false;
        }).catch((failure) => {
            host.replaceChildren(el('span', 'text-danger small', failure.message));
            row.hidden = false;
        });
    }

    window.PatientIdentityPanel = { mount };
})();
