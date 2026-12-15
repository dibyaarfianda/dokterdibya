// "Kirim juga ke WhatsApp" option of the patient announcement form.
// All markup is built here (index-adminlte.html has a byte budget).

export function formatRupiah(amount) {
    const value = Math.round(Number(amount) || 0);
    return 'Rp' + String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function confirmText({ recipients, cost_idr, days } = {}) {
    return `Kirim pengumuman ini ke WhatsApp ${Number(recipients) || 0} pasien? `
        + `Perkiraan biaya ${formatRupiah(cost_idr)}, selesai dalam ${Number(days) || 0} hari. `
        + 'Pesan yang sudah terkirim tidak dapat ditarik.';
}

export function countsLabel(whatsapp) {
    if (!whatsapp) return '';
    const base = `WhatsApp: ${Number(whatsapp.sent) || 0} terkirim · ${Number(whatsapp.queued) || 0} menunggu · ${Number(whatsapp.failed) || 0} gagal`;
    return whatsapp.status === 'stopped' ? `${base} · dihentikan` : base;
}

function estimateLine(estimate) {
    return `${Number(estimate.recipients) || 0} pasien sudah setuju · perkiraan biaya ${formatRupiah(estimate.cost_idr)}`
        + ` · selesai dalam ${Number(estimate.days) || 0} hari`;
}

// fetchEstimate() -> Promise<{ live, recipients, cost_idr, days }>; rejects or live:false hides the option.
export function mountWhatsAppOption(formEl, { fetchEstimate } = {}) {
    const box = document.createElement('div');
    box.className = 'form-group';
    box.style.display = 'none';

    const wrap = document.createElement('div');
    wrap.className = 'custom-control custom-checkbox';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'custom-control-input';
    input.id = 'announcementSendWhatsapp';
    const label = document.createElement('label');
    label.className = 'custom-control-label';
    label.htmlFor = input.id;
    label.textContent = 'Kirim juga ke WhatsApp';
    wrap.append(input, label);

    const detail = document.createElement('small');
    detail.className = 'form-text text-muted';
    detail.style.display = 'none';
    const note = document.createElement('small');
    note.className = 'form-text text-muted';
    note.textContent = 'Yang dikirim hanya judul pengumuman.';
    box.append(wrap, detail, note);
    formEl.appendChild(box);

    let estimate = null;
    let token = 0;

    function syncDetail() {
        detail.style.display = input.checked && estimate ? 'block' : 'none';
    }
    input.addEventListener('change', syncDetail);

    function hide() {
        token += 1; // invalidates any estimate request still in flight
        estimate = null;
        input.checked = false;
        input.disabled = false;
        box.style.display = 'none';
        syncDetail();
    }

    return {
        isChecked: () => !!estimate && input.checked && !input.disabled,
        getEstimate: () => estimate,
        reset: hide,
        // Called when the modal opens: only create mode asks the server.
        async refresh(isCreateMode) {
            hide();
            if (!isCreateMode || typeof fetchEstimate !== 'function') return;
            const mine = ++token;
            let result;
            try {
                result = await fetchEstimate();
            } catch (_) {
                return;
            }
            if (mine !== token || !result || result.live !== true) return;
            estimate = result;
            detail.textContent = estimateLine(result);
            if (!(Number(result.recipients) > 0)) {
                input.disabled = true;
                detail.textContent = 'Belum ada pasien yang setuju menerima WhatsApp.';
                detail.style.display = 'block';
            }
            box.style.display = 'block';
            syncDetail();
        }
    };
}
