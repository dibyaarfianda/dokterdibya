/**
 * "Data kelahiran": the facts of a live birth that closes an ongoing pregnancy.
 * Classic script (window.BirthForm), used by Kelola Pasien and by the Private Clinic visit page.
 *
 * open({ patientName, hpht, prefill, onSave }) -> Promise<birth | null>
 *   birth = { ended_on, delivery_method, delivery_indication?, delivery_place?, babies? }; null = cancelled.
 *   hpht only feeds the gestational age line; the server checks the weeks.
 *   onSave(birth) is optional. When it rejects, the form stays open with the typed facts and shows
 *   error.message; open() then resolves only after a save that worked, or null when the staff member leaves.
 *   When the error has unknownResult (no readable answer: the save may have arrived), Simpan stays disabled.
 * submit(patientId, birth, { pregnancyId }) and stillPregnant(patientId, pregnancyId) throw with the server message.
 *   pregnancyId (optional): the pregnancy on screen; the server refuses when it is no longer the ongoing one.
 */
(function () {
    'use strict';

    const SPONTANEOUS = 'Spt B (Spontan)';
    // Same values as DELIVERY_METHODS in staff/backend/services/PregnancyEpisodeRules.js.
    const METHODS = [SPONTANEOUS, 'SC (Caesar)', 'Vakum', 'Forceps'];
    const MAX_BABIES = 10;
    const MIN_WEIGHT_G = 100;
    const MAX_WEIGHT_G = 7000;

    function esc(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function todayLocal() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    /** Calendar day number of 'YYYY-MM-DD'; UTC math on the parts, so no time zone shift. */
    function dayNumber(value) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
        return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
    }

    function gestationalAgeText(hpht, date) {
        const start = dayNumber(hpht);
        const end = dayNumber(date);
        if (start === null || end === null || end < start) return '';
        const days = end - start;
        return `Usia kehamilan pada tanggal ini: ${Math.floor(days / 7)} minggu ${days % 7} hari`;
    }

    const needsIndication = method => Boolean(method) && method !== SPONTANEOUS;

    function babyRowHtml() {
        return `<div class="d-flex mb-1 bf-baby">
            <input type="text" inputmode="numeric" maxlength="5" class="form-control form-control-sm mr-1 bf-baby-weight" placeholder="Berat (gram)" aria-label="Berat bayi (gram)">
            <select class="form-control form-control-sm bf-baby-sex" aria-label="Jenis kelamin bayi"><option value="">Jenis kelamin</option><option value="L">Laki-laki</option><option value="P">Perempuan</option></select>
        </div>`;
    }

    function formHtml({ patientName, prefill }) {
        const p = prefill || {};
        const methods = METHODS.map(m => `<option value="${esc(m)}"${p.delivery_method === m ? ' selected' : ''}>${esc(m)}</option>`).join('');
        return `<div class="text-left">
            <p class="mb-3"><strong>${esc(patientName)}</strong></p>
            <div class="form-group"><label for="bf-date">Tanggal lahir</label>
                <input type="date" id="bf-date" class="form-control" max="${todayLocal()}" value="${esc(p.ended_on)}">
                <small id="bf-ga" class="form-text text-muted" aria-live="polite"></small></div>
            <div class="form-group"><label for="bf-method">Cara lahir</label>
                <select id="bf-method" class="form-control"><option value="">Pilih cara lahir</option>${methods}</select></div>
            <div class="form-group" id="bf-indication-block"><label for="bf-indication">Indikasi</label>
                <input type="text" id="bf-indication" class="form-control" maxlength="255"></div>
            <div class="form-group"><label for="bf-place">Tempat lahir (opsional)</label>
                <input type="text" id="bf-place" class="form-control" maxlength="120" value="${esc(p.delivery_place)}"></div>
            <div class="form-group mb-0"><label>Bayi (opsional)</label><div id="bf-babies">${babyRowHtml()}</div>
                <button type="button" class="btn btn-xs btn-outline-secondary" id="bf-add-baby">+ Bayi</button></div>
        </div>`;
    }

    function wire(root, hpht) {
        const date = root.querySelector('#bf-date');
        const method = root.querySelector('#bf-method');
        const showAge = () => { root.querySelector('#bf-ga').textContent = gestationalAgeText(hpht, date.value); };
        const showIndication = () => {
            root.querySelector('#bf-indication-block').style.display = needsIndication(method.value) ? '' : 'none';
        };
        date.addEventListener('change', showAge);
        method.addEventListener('change', showIndication);
        root.querySelector('#bf-add-baby').addEventListener('click', () => {
            if (root.querySelectorAll('.bf-baby').length >= MAX_BABIES) return;
            root.querySelector('#bf-babies').insertAdjacentHTML('beforeend', babyRowHtml());
        });
        showAge();
        showIndication();
    }

    /** -> { birth } or { error }. */
    function read(root) {
        const value = id => String(root.querySelector(id).value || '').trim();
        const birth = { ended_on: value('#bf-date'), delivery_method: value('#bf-method') };
        if (!birth.ended_on) return { error: 'Tanggal lahir wajib diisi' };
        if (birth.ended_on > todayLocal()) return { error: 'Tanggal lahir tidak boleh di masa depan' };
        if (!birth.delivery_method) return { error: 'Cara lahir wajib diisi' };
        if (needsIndication(birth.delivery_method)) {
            birth.delivery_indication = value('#bf-indication');
            if (!birth.delivery_indication) return { error: 'Indikasi wajib diisi untuk persalinan SC/Vakum/Forceps' };
        }
        const place = value('#bf-place');
        if (place) birth.delivery_place = place;

        const babies = [];
        for (const row of Array.from(root.querySelectorAll('.bf-baby'))) {
            const weight = String(row.querySelector('.bf-baby-weight').value || '').trim();
            const sex = row.querySelector('.bf-baby-sex').value;
            if (!weight && !sex) continue;
            const baby = {};
            if (weight) {
                baby.weight_g = /^\d+$/.test(weight) ? Number(weight) : NaN;
                if (!(baby.weight_g >= MIN_WEIGHT_G && baby.weight_g <= MAX_WEIGHT_G)) {
                    return { error: `Berat bayi harus ${MIN_WEIGHT_G} sampai ${MAX_WEIGHT_G} gram` };
                }
            }
            if (sex) baby.sex = sex;
            baby.alive = true;
            babies.push(baby);
        }
        if (babies.length) birth.babies = babies;
        return { birth };
    }

    async function open({ patientName, hpht = null, prefill = null, onSave = null } = {}) {
        // showValidationMessage writes HTML.
        const refuse = message => { Swal.showValidationMessage(esc(message)); return false; };
        let unknownResult = null; // message of a save that may have arrived: never send it again from here
        const result = await Swal.fire({
            title: 'Data kelahiran',
            html: formHtml({ patientName, prefill }),
            showCancelButton: true,
            confirmButtonText: 'Simpan',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#28a745',
            focusConfirm: false,
            showLoaderOnConfirm: Boolean(onSave),
            // A click beside the form or Esc must not drop it while the save is running.
            allowOutsideClick: () => !Swal.isLoading(),
            allowEscapeKey: () => !Swal.isLoading(),
            didOpen: popup => wire(popup, hpht),
            preConfirm: async () => {
                if (unknownResult) return refuse(unknownResult);
                const { birth, error } = read(Swal.getPopup());
                if (error) return refuse(error);
                if (onSave) {
                    try {
                        await onSave(birth);
                    } catch (failure) {
                        const message = (failure && failure.message) || 'Gagal menyimpan data kelahiran';
                        if (failure && failure.unknownResult) {
                            unknownResult = message;
                            // SweetAlert2 re-enables its buttons right after this returns.
                            const button = Swal.getConfirmButton();
                            setTimeout(() => { button.disabled = true; }, 0);
                        }
                        return refuse(message);
                    }
                }
                return birth;
            }
        });
        return result && result.isConfirmed ? result.value : null;
    }

    /** No readable answer: the save may have reached the server, so a blind retry could record it twice. */
    function unknownResultError(message) {
        return Object.assign(new Error(message), { unknownResult: true });
    }

    async function post(url, body) {
        let response;
        try {
            response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${window.getAuthToken ? window.getAuthToken() : ''}`
                },
                body: JSON.stringify(body)
            });
        } catch (_) {
            throw unknownResultError('Koneksi terputus. Muat ulang halaman sebelum mencoba lagi.');
        }
        const result = await response.json().catch(() => null);
        if (!result || (!response.ok && !result.message)) {
            throw unknownResultError('Gagal menyimpan. Muat ulang halaman sebelum mencoba lagi.');
        }
        if (!response.ok || result.success === false) throw new Error(result.message || 'Gagal menyimpan.');
        return result;
    }

    function submit(patientId, birth, { pregnancyId = null } = {}) {
        return post(`/api/patients/${encodeURIComponent(patientId)}/mark-delivered`,
            pregnancyId ? { ...birth, pregnancy_id: pregnancyId } : birth);
    }

    async function stillPregnant(patientId, pregnancyId) {
        await post(`/api/pregnancies/patient/${encodeURIComponent(patientId)}/still-ongoing`, { pregnancy_id: pregnancyId });
    }

    window.BirthForm = { open, submit, stillPregnant };
})();
