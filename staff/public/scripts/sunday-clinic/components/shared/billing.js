import { isSuperadminUser } from '../../../role-constants.js';

/**
 * Billing Component (Shared / Tagihan)
 * Billing items, payments, invoice
 * Used across all 3 templates (Obstetri, Gyn Repro, Gyn Special)
 *
 * Sections:
 * 1. Billing Items (Consultations, Procedures, Tests, Medications)
 * 2. Total Calculation
 * 3. Payment Information
 * 4. Invoice Actions
 */

// Format currency helper - no decimals, with thousands separator
function formatRupiah(amount) {
    const number = Math.round(amount || 0);
    return 'Rp ' + number.toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

function escapeHtml(value) {
    if (!value) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatDateTime(value) {
    if (!value) return '';
    return DibyaDateTime.dateTime(new Date(value), {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

// Surat, buku and the admin fee come from the active ADMINISTRATIF tindakan,
// so names and prices follow Kelola Tindakan. S01 (admin fee) is never an add-on.
const ADMIN_FEE_CODE = 'S01';

async function loadAdministratifCatalog() {
    const token = window.getToken?.();
    if (!token) return [];
    const response = await fetch('/api/tindakan?category=ADMINISTRATIF&active=true', {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
        throw new Error(result.message || 'Gagal memuat daftar biaya administratif.');
    }
    return (Array.isArray(result.data) ? result.data : [])
        .filter(item => item.code)
        .map(item => ({ code: String(item.code), name: item.name, price: Number(item.price || 0) }))
        .sort((a, b) => (a.code === ADMIN_FEE_CODE ? -1 : b.code === ADMIN_FEE_CODE ? 1
            : String(a.name).localeCompare(String(b.name), 'id')));
}

function getAdditionalBillingAddOns() {
    return additionalBillingModalState?.addOnList || [];
}

function renderAdditionalBillingAddOnOptions() {
    const select = document.getElementById('additional-billing-addon-select');
    if (!select) return;
    const addOns = getAdditionalBillingAddOns();
    select.innerHTML = addOns.length
        ? addOns.map(item => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.name)} - ${formatRupiah(item.price)}</option>`).join('')
        : '<option value="">Belum ada surat atau buku aktif</option>';
}

let additionalBillingModalState = null;
let additionalBillingPaymentState = null;
let saldoUsableIdr = 0; // usable live saldo of the patient, from GET .../additional (top-level saldo_usable_idr)
let billingCancellationState = null;

function hasAccountPermission(permission) {
    return typeof window.hasAccountPermission !== 'function'
        || window.hasAccountPermission(permission);
}

function getAdditionalBillingToken() {
    return window.getToken?.();
}

function refreshBillingSection() {
    if (window.handleSectionChange) {
        window.handleSectionChange('billing', { pushHistory: false });
    }
}

function showModal(modal) {
    if (window.$ && window.$.fn && window.$.fn.modal) {
        window.$(modal).modal('show');
        return;
    }
    modal.style.display = 'block';
    modal.classList.add('show');
}

function hideModal(modal) {
    if (window.$ && window.$.fn && window.$.fn.modal) {
        window.$(modal).modal('hide');
        return;
    }
    modal.style.display = 'none';
    modal.classList.remove('show');
}

function setAdditionalBillingModalError(message = '') {
    const errorElement = document.getElementById('additional-billing-modal-error');
    if (!errorElement) return;
    errorElement.textContent = message;
    errorElement.style.display = message ? 'block' : 'none';
}

function canCancelBilling(billing) {
    const identity = window.currentStaffUser || window.currentStaffIdentity || window.auth?.currentUser;
    const delegatedReset = identity?.access_mode === 'account'
        && !identity?.is_doctor_protected
        && hasAccountPermission('billing.reset');
    return (isSuperadminUser(window.currentStaffIdentity) || delegatedReset)
        && Boolean(billing?.id)
        && (billing?.status === 'draft' || billing?.status === 'confirmed')
        && !billing?.has_pending_payment;
}

function ensureBillingCancellationModal() {
    let modal = document.getElementById('billing-cancellation-modal');
    if (modal) return modal;

    document.body.insertAdjacentHTML('beforeend', `
        <div class="modal fade" id="billing-cancellation-modal" tabindex="-1" role="dialog" aria-labelledby="billingCancellationModalTitle" aria-hidden="true">
            <div class="modal-dialog" role="document">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title" id="billingCancellationModalTitle">Batalkan Invoice</h5>
                        <button type="button" class="close" data-dismiss="modal" aria-label="Tutup"><span aria-hidden="true">&times;</span></button>
                    </div>
                    <div class="modal-body">
                        <div id="billing-cancellation-error" class="alert alert-danger" role="alert" style="display:none;"></div>
                        <dl class="row mb-3">
                            <dt class="col-4">Invoice</dt><dd class="col-8" id="billing-cancellation-reference"></dd>
                            <dt class="col-4">Pasien</dt><dd class="col-8" id="billing-cancellation-patient"></dd>
                            <dt class="col-4">Nominal asli</dt><dd class="col-8" id="billing-cancellation-total"></dd>
                        </dl>
                        <div class="form-group mb-0">
                            <label for="billing-cancellation-reason">Alasan pembatalan <span class="text-danger">*</span></label>
                            <textarea id="billing-cancellation-reason" class="form-control" rows="3" maxlength="2000" required></textarea>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Kembali</button>
                        <button type="button" class="btn btn-danger" id="billing-cancellation-submit">Lanjutkan Pembatalan</button>
                    </div>
                </div>
            </div>
        </div>
    `);
    modal = document.getElementById('billing-cancellation-modal');
    document.getElementById('billing-cancellation-submit').addEventListener('click', submitBillingCancellation);
    return modal;
}

function openBillingCancellationModal(billing, patientName, additional = false) {
    if (!canCancelBilling(billing) || !window.routeMrSlug) return;
    const modal = ensureBillingCancellationModal();
    billingCancellationState = {
        mrId: window.routeMrSlug,
        additionalBillingId: additional ? billing.id : null,
        reference: additional ? billing.reference_number : (billing.invoice_number || billing.mr_id || window.routeMrSlug),
        patientName: patientName || '-',
        total: Number(billing.total || 0)
    };
    document.getElementById('billing-cancellation-reference').textContent = billingCancellationState.reference;
    document.getElementById('billing-cancellation-patient').textContent = billingCancellationState.patientName;
    document.getElementById('billing-cancellation-total').textContent = formatRupiah(billingCancellationState.total);
    document.getElementById('billing-cancellation-reason').value = '';
    document.getElementById('billing-cancellation-error').style.display = 'none';
    showModal(modal);
}

async function submitBillingCancellation() {
    const state = billingCancellationState;
    const reason = document.getElementById('billing-cancellation-reason').value.trim();
    const errorElement = document.getElementById('billing-cancellation-error');
    if (!state || !hasAccountPermission('billing.reset')) return;
    if (!reason) {
        errorElement.textContent = 'Alasan pembatalan wajib diisi.';
        errorElement.style.display = 'block';
        return;
    }
    if (!window.confirm(`Batalkan invoice ${state.reference} untuk ${state.patientName} sebesar ${formatRupiah(state.total)}? Tindakan ini tidak dapat dibatalkan.`)) return;

    const button = document.getElementById('billing-cancellation-submit');
    const token = getAdditionalBillingToken();
    if (!token) {
        errorElement.textContent = 'Sesi staf tidak tersedia. Masuk kembali lalu coba lagi.';
        errorElement.style.display = 'block';
        return;
    }
    button.disabled = true;
    try {
        const path = state.additionalBillingId
            ? `/api/sunday-clinic/billing/${encodeURIComponent(state.mrId)}/additional/${state.additionalBillingId}/cancel`
            : `/api/sunday-clinic/billing/${encodeURIComponent(state.mrId)}/cancel`;
        const response = await fetch(path, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.message || 'Gagal membatalkan invoice.');
        hideModal(document.getElementById('billing-cancellation-modal'));
        billingCancellationState = null;
        window.showSuccess?.(result.message || 'Invoice dibatalkan.');
        refreshBillingSection();
    } catch (error) {
        errorElement.textContent = error.message || 'Gagal membatalkan invoice.';
        errorElement.style.display = 'block';
    } finally {
        button.disabled = false;
    }
}

function getAdditionalBillingItemMeta(item) {
    if (item.item_type === 'admin') {
        const addOn = getAdditionalBillingAddOns().find(entry => entry.code === item.item_code);
        return {
            name: addOn?.name || item.item_name || 'Item administratif',
            price: Number(addOn?.price ?? item.price ?? 0)
        };
    }

    if (item.item_type === 'tindakan') {
        const tindakan = additionalBillingModalState?.tindakanList?.find(
            entry => Number(entry.id) === Number(item.tindakan_id ?? item.tindakanId)
        );
        return {
            name: tindakan?.name || item.item_name || 'Tarif',
            price: Number(tindakan?.price ?? item.price ?? 0)
        };
    }

    const obat = additionalBillingModalState?.obatList?.find(
        entry => Number(entry.id) === Number(item.obat_id ?? item.obatId)
    );
    return {
        name: obat?.name || item.item_name || 'Obat',
        price: Number(obat?.price ?? item.price ?? 0)
    };
}

function renderAdditionalBillingObatOptions(filterText = '') {
    const select = document.getElementById('additional-billing-obat-select');
    if (!select || !additionalBillingModalState) return;

    const previousValue = select.value;
    const normalizedFilter = filterText.trim().toLowerCase();
    const options = (additionalBillingModalState.obatList || [])
        .filter(item => !normalizedFilter ||
            String(item.name || '').toLowerCase().includes(normalizedFilter) ||
            String(item.code || '').toLowerCase().includes(normalizedFilter))
        .map(item => `<option value="${Number(item.id)}">${escapeHtml(item.name)}${item.code ? ` (${escapeHtml(item.code)})` : ''} - ${formatRupiah(item.price)}</option>`)
        .join('');

    select.innerHTML = '<option value="">Pilih obat</option>' + options;
    if (previousValue && select.querySelector(`option[value="${previousValue}"]`)) {
        select.value = previousValue;
    }
}

function renderAdditionalBillingTindakanOptions(filterText = '') {
    const select = document.getElementById('additional-billing-tindakan-select');
    if (!select || !additionalBillingModalState) return;

    const previousValue = select.value;
    const normalizedFilter = filterText.trim().toLowerCase();
    const options = (additionalBillingModalState.tindakanList || [])
        .filter(item => !normalizedFilter ||
            String(item.name || '').toLowerCase().includes(normalizedFilter) ||
            String(item.code || '').toLowerCase().includes(normalizedFilter) ||
            String(item.category || '').toLowerCase().includes(normalizedFilter))
        .map(item => `<option value="${Number(item.id)}">${escapeHtml(item.name)}${item.code ? ` (${escapeHtml(item.code)})` : ''} - ${formatRupiah(item.price)}</option>`)
        .join('');

    select.innerHTML = '<option value="">Pilih tarif</option>' + options;
    if (previousValue && select.querySelector(`option[value="${previousValue}"]`)) {
        select.value = previousValue;
    }
}

function getAdditionalBillingItemTypeLabel(itemType) {
    if (itemType === 'obat') return 'Obat';
    if (itemType === 'tindakan') return 'Tarif';
    return 'Surat/Buku';
}

function renderAdditionalBillingModalItems() {
    const container = document.getElementById('additional-billing-modal-items');
    const totalElement = document.getElementById('additional-billing-modal-total');
    if (!container || !totalElement || !additionalBillingModalState) return;

    const items = additionalBillingModalState.items || [];
    const total = items.reduce((sum, item) => {
        const meta = getAdditionalBillingItemMeta(item);
        return sum + (Number(item.quantity || 0) * meta.price);
    }, 0);

    totalElement.textContent = formatRupiah(total);
    if (items.length === 0) {
        container.innerHTML = '<tr><td colspan="5" class="text-center text-muted">Belum ada item.</td></tr>';
        return;
    }

    container.innerHTML = items.map((item, index) => {
        const meta = getAdditionalBillingItemMeta(item);
        const subtitle = item.item_type === 'obat' && item.caraPakai
            ? `<small class="text-muted d-block">${escapeHtml(item.caraPakai)}</small>`
            : '';
        return `
            <tr>
                <td>
                    ${escapeHtml(meta.name)}
                    ${subtitle}
                </td>
                <td><span class="badge badge-light">${getAdditionalBillingItemTypeLabel(item.item_type)}</span></td>
                <td class="text-center">${Number(item.quantity || 0)}</td>
                <td class="text-right">${formatRupiah(meta.price * Number(item.quantity || 0))}</td>
                <td class="text-center">
                    <button type="button" class="btn btn-sm btn-outline-danger additional-billing-remove-item"
                            data-item-index="${index}" title="Hapus item" aria-label="Hapus item">
                        <i class="fas fa-times"></i>
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

function toggleAdditionalBillingPicker() {
    const itemType = document.getElementById('additional-billing-item-type')?.value || 'obat';
    const obatFields = document.getElementById('additional-billing-obat-fields');
    const tindakanFields = document.getElementById('additional-billing-tindakan-fields');
    const addOnFields = document.getElementById('additional-billing-addon-fields');
    if (obatFields) obatFields.style.display = itemType === 'obat' ? '' : 'none';
    if (tindakanFields) tindakanFields.style.display = itemType === 'tindakan' ? '' : 'none';
    if (addOnFields) addOnFields.style.display = itemType === 'admin' ? '' : 'none';
}

function ensureAdditionalBillingEditorModal() {
    let modal = document.getElementById('additional-billing-modal');
    if (!modal) {
        document.body.insertAdjacentHTML('beforeend', `
            <div class="modal fade" id="additional-billing-modal" tabindex="-1" role="dialog" aria-labelledby="additionalBillingModalTitle" aria-hidden="true">
                <div class="modal-dialog modal-lg" role="document">
                    <div class="modal-content">
                        <div class="modal-header">
                            <h5 class="modal-title" id="additionalBillingModalTitle"><i class="fas fa-plus-circle mr-2"></i>Tagihan Tambahan</h5>
                            <button type="button" class="close" data-dismiss="modal" aria-label="Tutup"><span aria-hidden="true">&times;</span></button>
                        </div>
                        <div class="modal-body">
                            <div id="additional-billing-modal-error" class="alert alert-danger" style="display:none;"></div>
                            <div class="row">
                                <div class="col-md-4">
                                    <div class="form-group">
                                        <label for="additional-billing-item-type">Jenis</label>
                                        <select id="additional-billing-item-type" class="form-control">
                                            <option value="obat">Obat</option>
                                            <option value="tindakan">Tarif</option>
                                            <option value="admin">Surat / Buku</option>
                                        </select>
                                    </div>
                            </div>
                                <div class="col-md-2">
                                    <div class="form-group">
                                        <label for="additional-billing-item-quantity">Jumlah</label>
                                        <input id="additional-billing-item-quantity" class="form-control" type="number" min="1" max="1000" value="1">
                                    </div>
                                </div>
                                <div class="col-md-6 d-flex align-items-end pb-3">
                                    <button type="button" class="btn btn-outline-primary btn-block" id="additional-billing-add-item">
                                        <i class="fas fa-plus mr-1"></i>Tambah Item
                                    </button>
                                </div>
                            </div>
                            <div id="additional-billing-obat-fields">
                                <div class="row">
                                    <div class="col-md-4">
                                        <div class="form-group">
                                            <label for="additional-billing-obat-search">Cari Obat</label>
                                            <input id="additional-billing-obat-search" class="form-control" type="search" placeholder="Nama atau kode obat">
                                        </div>
                                    </div>
                                    <div class="col-md-8">
                                        <div class="form-group">
                                            <label for="additional-billing-obat-select">Obat</label>
                                            <select id="additional-billing-obat-select" class="form-control"></select>
                                        </div>
                                    </div>
                                </div>
                                <div class="row">
                                    <div class="col-md-6">
                                        <div class="form-group">
                                            <label for="additional-billing-cara-pakai">Aturan Pakai</label>
                                            <input id="additional-billing-cara-pakai" class="form-control" type="text" maxlength="500">
                                        </div>
                                    </div>
                                    <div class="col-md-6">
                                        <div class="form-group">
                                            <label for="additional-billing-latin-sig">Signa Latin</label>
                                            <input id="additional-billing-latin-sig" class="form-control" type="text" maxlength="500">
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div id="additional-billing-tindakan-fields" style="display:none;">
                                <div class="row">
                                    <div class="col-md-4">
                                        <div class="form-group">
                                            <label for="additional-billing-tindakan-search">Cari Tarif</label>
                                            <input id="additional-billing-tindakan-search" class="form-control" type="search" placeholder="Nama, kode, atau kategori">
                                        </div>
                                    </div>
                                    <div class="col-md-8">
                                        <div class="form-group">
                                            <label for="additional-billing-tindakan-select">Tarif</label>
                                            <select id="additional-billing-tindakan-select" class="form-control"></select>
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div id="additional-billing-addon-fields" style="display:none;">
                                <div class="form-group">
                                    <label for="additional-billing-addon-select">Surat / Buku</label>
                                    <select id="additional-billing-addon-select" class="form-control"></select>
                                </div>
                            </div>
                            <div class="table-responsive mt-3">
                                <table class="table table-sm table-bordered mb-1">
                                    <thead class="thead-light">
                                        <tr>
                                            <th>Item</th>
                                            <th>Jenis</th>
                                            <th class="text-center">Qty</th>
                                            <th class="text-right">Total</th>
                                            <th style="text-align: center !important; vertical-align: middle !important; width: 54px; min-width: 54px;">Aksi</th>
                                        </tr>
                                    </thead>
                                    <tbody id="additional-billing-modal-items"></tbody>
                                    <tfoot>
                                        <tr class="font-weight-bold">
                                            <td colspan="3" class="text-right">TOTAL</td>
                                            <td class="text-right" id="additional-billing-modal-total">Rp 0</td>
                                            <td></td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                            <button type="button" class="btn btn-primary" id="additional-billing-save-draft"><i class="fas fa-save mr-1"></i>Simpan Draft</button>
                        </div>
                    </div>
                </div>
            </div>
        `);
        modal = document.getElementById('additional-billing-modal');
    }

    if (modal.dataset.bound === '1') return modal;
    modal.dataset.bound = '1';

    document.getElementById('additional-billing-item-type')?.addEventListener('change', toggleAdditionalBillingPicker);
    document.getElementById('additional-billing-obat-search')?.addEventListener('input', event => {
        renderAdditionalBillingObatOptions(event.target.value || '');
    });
    document.getElementById('additional-billing-tindakan-search')?.addEventListener('input', event => {
        renderAdditionalBillingTindakanOptions(event.target.value || '');
    });
    document.getElementById('additional-billing-add-item')?.addEventListener('click', () => {
        if (!additionalBillingModalState) return;
        const itemType = document.getElementById('additional-billing-item-type')?.value || 'obat';
        const quantity = Number(document.getElementById('additional-billing-item-quantity')?.value || 0);
        if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 1000) {
            setAdditionalBillingModalError('Jumlah item harus berupa angka bulat antara 1 dan 1000.');
            return;
        }

        if (itemType === 'obat') {
            const obatId = Number(document.getElementById('additional-billing-obat-select')?.value || 0);
            const obat = additionalBillingModalState.obatList.find(item => Number(item.id) === obatId);
            if (!obat) {
                setAdditionalBillingModalError('Pilih obat terlebih dahulu.');
                return;
            }
            additionalBillingModalState.items.push({
                item_type: 'obat',
                obat_id: obat.id,
                item_name: obat.name,
                price: Number(obat.price || 0),
                quantity,
                caraPakai: document.getElementById('additional-billing-cara-pakai')?.value || '',
                latinSig: document.getElementById('additional-billing-latin-sig')?.value || ''
            });
        } else if (itemType === 'tindakan') {
            const tindakanId = Number(document.getElementById('additional-billing-tindakan-select')?.value || 0);
            const tindakan = additionalBillingModalState.tindakanList.find(item => Number(item.id) === tindakanId);
            if (!tindakan) {
                setAdditionalBillingModalError('Pilih tarif terlebih dahulu.');
                return;
            }
            additionalBillingModalState.items.push({
                item_type: 'tindakan',
                tindakan_id: tindakan.id,
                item_code: tindakan.code,
                item_name: tindakan.name,
                price: Number(tindakan.price || 0),
                quantity
            });
        } else {
            const code = document.getElementById('additional-billing-addon-select')?.value || '';
            const addOn = getAdditionalBillingAddOns().find(item => item.code === code);
            if (!addOn) {
                setAdditionalBillingModalError('Pilih surat atau buku terlebih dahulu.');
                return;
            }
            additionalBillingModalState.items.push({
                item_type: 'admin',
                item_code: addOn.code,
                item_name: addOn.name,
                price: addOn.price,
                quantity
            });
        }

        setAdditionalBillingModalError('');
        document.getElementById('additional-billing-item-quantity').value = '1';
        renderAdditionalBillingModalItems();
    });

    document.getElementById('additional-billing-modal-items')?.addEventListener('click', event => {
        const button = event.target.closest('.additional-billing-remove-item');
        if (!button || !additionalBillingModalState) return;
        const index = Number(button.dataset.itemIndex);
        if (!Number.isInteger(index)) return;
        additionalBillingModalState.items.splice(index, 1);
        renderAdditionalBillingModalItems();
    });

    document.getElementById('additional-billing-save-draft')?.addEventListener('click', async function() {
        if (!additionalBillingModalState) return;
        if (additionalBillingModalState.items.length === 0) {
            setAdditionalBillingModalError('Tambahkan minimal satu item.');
            return;
        }

        const token = getAdditionalBillingToken();
        if (!token) return;
        const isEditing = !!additionalBillingModalState.additionalBillingId;
        const endpoint = isEditing
            ? `/api/sunday-clinic/billing/${additionalBillingModalState.mrId}/additional/${additionalBillingModalState.additionalBillingId}`
            : `/api/sunday-clinic/billing/${additionalBillingModalState.mrId}/additional`;

        try {
            this.disabled = true;
            this.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Menyimpan';
            setAdditionalBillingModalError('');
            const response = await fetch(endpoint, {
                method: isEditing ? 'PUT' : 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ items: additionalBillingModalState.items })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Gagal menyimpan tagihan tambahan.');
            }

            hideModal(modal);
            window.showSuccess?.(result.message || 'Tagihan tambahan disimpan.');
            refreshBillingSection();
        } catch (error) {
            setAdditionalBillingModalError(error.message || 'Gagal menyimpan tagihan tambahan.');
        } finally {
            this.disabled = false;
            this.innerHTML = '<i class="fas fa-save mr-1"></i>Simpan Draft';
        }
    });

    return modal;
}

async function openAdditionalBillingEditor(billing = null) {
    if (billing && billing.status !== 'draft') return;
    const mrId = window.routeMrSlug;
    const token = getAdditionalBillingToken();
    if (!mrId || !token) return;

    const modal = ensureAdditionalBillingEditorModal();
    additionalBillingModalState = {
        mrId,
        additionalBillingId: billing?.id || null,
        items: (billing?.items || []).map(item => ({
            item_type: item.item_type,
            obat_id: item.item_data?.obatId,
            tindakan_id: item.item_data?.tindakanId,
            item_code: item.item_code,
            item_name: item.item_name,
            price: Number(item.price || 0),
            quantity: Number(item.quantity || 1),
            caraPakai: item.item_data?.caraPakai || item.item_data?.cara_pakai || '',
            latinSig: item.item_data?.latinSig || item.item_data?.latin_sig || ''
        })),
        obatList: [],
        tindakanList: [],
        addOnList: []
    };

    document.getElementById('additionalBillingModalTitle').innerHTML = billing
        ? '<i class="fas fa-edit mr-2"></i>Ubah Tagihan Tambahan'
        : '<i class="fas fa-plus-circle mr-2"></i>Tagihan Tambahan';
    document.getElementById('additional-billing-obat-search').value = '';
    document.getElementById('additional-billing-tindakan-search').value = '';
    document.getElementById('additional-billing-item-type').value = 'obat';
    toggleAdditionalBillingPicker();
    setAdditionalBillingModalError('');
    renderAdditionalBillingAddOnOptions();
    renderAdditionalBillingModalItems();
    showModal(modal);

    try {
        const [obatResponse, tindakanResponse] = await Promise.all([
            fetch('/api/obat?active=true', {
                headers: { 'Authorization': `Bearer ${token}` }
            }),
            fetch('/api/tindakan?active=true', {
                headers: { 'Authorization': `Bearer ${token}` }
            })
        ]);
        const [obatResult, tindakanResult] = await Promise.all([
            obatResponse.json().catch(() => ({})),
            tindakanResponse.json().catch(() => ({}))
        ]);
        if (!obatResponse.ok || !obatResult.success) {
            throw new Error(obatResult.message || 'Gagal memuat daftar obat.');
        }
        if (!tindakanResponse.ok || !tindakanResult.success) {
            throw new Error(tindakanResult.message || 'Gagal memuat daftar tarif.');
        }
        additionalBillingModalState.obatList = Array.isArray(obatResult.data) ? obatResult.data : [];
        const tindakanRows = Array.isArray(tindakanResult.data) ? tindakanResult.data : [];
        additionalBillingModalState.tindakanList = tindakanRows
            .filter(item => String(item.category || '').trim().toUpperCase() !== 'ADMINISTRATIF');
        additionalBillingModalState.addOnList = tindakanRows
            .filter(item => String(item.category || '').trim().toUpperCase() === 'ADMINISTRATIF'
                && item.code && String(item.code) !== ADMIN_FEE_CODE)
            .map(item => ({ code: String(item.code), name: item.name, price: Number(item.price || 0) }));
        renderAdditionalBillingAddOnOptions();
        renderAdditionalBillingObatOptions();
        renderAdditionalBillingTindakanOptions();
        renderAdditionalBillingModalItems();
    } catch (error) {
        setAdditionalBillingModalError(error.message || 'Gagal memuat katalog tagihan tambahan.');
    }
}

function ensureAdditionalBillingPaymentModal() {
    let modal = document.getElementById('additional-billing-payment-modal');
    if (!modal) {
        document.body.insertAdjacentHTML('beforeend', `
            <div class="modal fade" id="additional-billing-payment-modal" tabindex="-1" role="dialog" aria-labelledby="additionalBillingPaymentModalTitle" aria-hidden="true">
                <div class="modal-dialog" role="document">
                    <div class="modal-content">
                        <div class="modal-header">
                            <h5 class="modal-title" id="additionalBillingPaymentModalTitle"><i class="fas fa-money-bill-wave mr-2"></i>Catat Pembayaran</h5>
                            <button type="button" class="close" data-dismiss="modal" aria-label="Tutup"><span aria-hidden="true">&times;</span></button>
                        </div>
                        <div class="modal-body">
                            <div id="additional-billing-payment-error" class="alert alert-danger" style="display:none;"></div>
                            <div class="form-group">
                                <label for="additional-billing-payment-method">Metode Pembayaran</label>
                                <select id="additional-billing-payment-method" class="form-control">
                                    <option value="cash">Tunai</option>
                                    <option value="debit">Debit</option>
                                    <option value="transfer">Transfer</option>
                                    <option value="saldo">Saldo pasien</option>
                                </select>
                                <small id="additional-billing-payment-saldo" class="form-text text-muted"></small>
                            </div>
                            <div class="form-group mb-0">
                                <label for="additional-billing-payment-notes">Catatan</label>
                                <textarea id="additional-billing-payment-notes" class="form-control" rows="3" maxlength="2000"></textarea>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                            <button type="button" class="btn btn-primary" id="additional-billing-payment-save"><i class="fas fa-check mr-1"></i>Tandai Lunas</button>
                        </div>
                    </div>
                </div>
            </div>
        `);
        modal = document.getElementById('additional-billing-payment-modal');
    }

    if (modal.dataset.bound === '1') return modal;
    modal.dataset.bound = '1';
    document.getElementById('additional-billing-payment-save')?.addEventListener('click', async function() {
        if (!additionalBillingPaymentState) return;
        const token = getAdditionalBillingToken();
        if (!token) return;

        const errorElement = document.getElementById('additional-billing-payment-error');
        try {
            this.disabled = true;
            this.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Memproses';
            errorElement.style.display = 'none';
            const method = document.getElementById('additional-billing-payment-method').value;
            const payload = {
                payment_method: method,
                notes: document.getElementById('additional-billing-payment-notes').value
            };
            if (method === 'saldo') payload.expected_saldo_idr = additionalBillingPaymentState.saldoUsable;
            const response = await fetch(
                `/api/sunday-clinic/billing/${additionalBillingPaymentState.mrId}/additional/${additionalBillingPaymentState.additionalBillingId}/mark-paid`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(payload)
                }
            );
            const result = await response.json().catch(() => ({}));
            if (response.status === 409 && method === 'saldo') {
                hideModal(modal);
                window.showError?.(result.message || 'Saldo pasien berubah. Muat ulang tagihan.');
                refreshBillingSection();
                return;
            }
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Gagal mencatat pembayaran tagihan tambahan.');
            }

            hideModal(modal);
            window.showSuccess?.(result.message || 'Pembayaran tagihan tambahan dicatat.');
            refreshBillingSection();
        } catch (error) {
            errorElement.textContent = error.message || 'Gagal mencatat pembayaran tagihan tambahan.';
            errorElement.style.display = 'block';
        } finally {
            this.disabled = false;
            this.innerHTML = '<i class="fas fa-check mr-1"></i>Tandai Lunas';
        }
    });

    return modal;
}

function openAdditionalBillingPaymentModal(billing) {
    const mrId = window.routeMrSlug;
    if (!mrId || !billing?.id || billing.status !== 'confirmed') return;
    const modal = ensureAdditionalBillingPaymentModal();
    const total = Math.max(0, Math.ceil(Number(billing.total) || 0));
    const saldoUsable = Math.max(0, Math.trunc(Number(saldoUsableIdr) || 0));
    additionalBillingPaymentState = { mrId, additionalBillingId: billing.id, saldoUsable };
    const option = document.querySelector('#additional-billing-payment-method option[value="saldo"]');
    if (option) option.disabled = saldoUsable < total;
    const saldoNote = document.getElementById('additional-billing-payment-saldo');
    if (saldoNote) {
        saldoNote.textContent = `Saldo tersedia ${formatRupiah(saldoUsable)}`
            + (saldoUsable < total ? ' (kurang dari tagihan, tidak dapat dipakai)' : '');
    }
    document.getElementById('additional-billing-payment-method').value = 'cash';
    document.getElementById('additional-billing-payment-notes').value = '';
    const errorElement = document.getElementById('additional-billing-payment-error');
    errorElement.style.display = 'none';
    showModal(modal);
}

/** "Pasien mengganti pembayaran": record cash for this bill, then redraw. additionalId null = main bill. */
async function switchBillToCash(mrId, additionalId, action) {
    const token = getAdditionalBillingToken();
    if (!mrId || !token) return;
    if (!window.confirm(switchPaymentConfirmText(action))) return;
    const path = additionalId
        ? `/api/sunday-clinic/billing/${encodeURIComponent(mrId)}/additional/${additionalId}/payment-choice`
        : `/api/sunday-clinic/billing/${encodeURIComponent(mrId)}/payment-choice`;
    try {
        const response = await fetch(path, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ choice: 'cash' })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.message || 'Gagal mengubah pembayaran.');
        window.showSuccess?.('Pembayaran diubah ke bayar di kasir.');
    } catch (error) {
        window.showError?.(error.message || 'Gagal mengubah pembayaran.');
    }
    refreshBillingSection();
}

async function runAdditionalBillingAction(action, billing) {
    const mrId = window.routeMrSlug;
    const token = getAdditionalBillingToken();
    if (!mrId || !token || !billing?.id) return;

    if (billing.status === 'cancelled' && action !== 'print-invoice' && action !== 'print-etiket') return;

    if (action === 'edit') {
        await openAdditionalBillingEditor(billing);
        return;
    }
    if (action === 'mark-paid') {
        openAdditionalBillingPaymentModal(billing);
        return;
    }
    if (action === 'switch-pay') {
        await switchBillToCash(mrId, billing.id, billPaymentAction(billing));
        return;
    }

    const requiresConfirmation = action === 'confirm';
    if (requiresConfirmation && !window.confirm(`Konfirmasi tagihan tambahan ${billing.reference_number}?`)) {
        return;
    }

    const endpointSuffix = {
        confirm: 'confirm',
        'print-invoice': 'print-invoice',
        'print-etiket': 'print-etiket'
    }[action];
    if (!endpointSuffix) return;

    try {
        const response = await fetch(
            `/api/sunday-clinic/billing/${mrId}/additional/${billing.id}/${endpointSuffix}`,
            {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            }
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
            throw new Error(result.message || 'Gagal memproses tagihan tambahan.');
        }

        if (result.downloadUrl) {
            window.open(result.downloadUrl, '_blank');
        }
        window.showSuccess?.(result.portal_sent === true
            ? (action === 'confirm' ? CONFIRM_SENT_TOAST : PORTAL_SENT_TOAST)
            : (result.message || 'Tagihan tambahan berhasil diproses.'));
        refreshBillingSection();
    } catch (error) {
        window.showError?.(error.message || 'Gagal memproses tagihan tambahan.');
    }
}

function getAdditionalBillingStatusBadge(status) {
    if (status === 'confirmed') return '<span class="badge badge-success">Dikonfirmasi</span>';
    if (status === 'paid') return '<span class="badge badge-primary">Lunas</span>';
    if (status === 'cancelled') return '<span class="badge badge-danger">Dibatalkan</span>';
    return '<span class="badge badge-warning">Draft</span>';
}

function canRecordBillingReturn() {
    return typeof window.hasAccountPermission === 'function'
        ? window.hasAccountPermission('billing.reset')
        : isSuperadminUser(window.currentStaffIdentity || window.currentUser || {});
}

function formatReturnDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? `${match[3]}-${match[2]}-${match[1]}` : String(value || '');
}

function renderBillingReturns(data, error) {
    if (error) return `<section id="billing-returns-panel" class="pt-4 mt-4 border-top"><h5>Retur / Pengembalian</h5><div class="alert alert-danger">${escapeHtml(error)} Muat ulang halaman untuk mencoba lagi.</div></section>`;
    if (!data) return '';
    return `<section id="billing-returns-panel" class="pt-4 mt-4 border-top">
        <div class="d-flex justify-content-between align-items-center mb-3"><h5 class="mb-0"><i class="fas fa-undo text-danger mr-2"></i>Retur / Pengembalian</h5>
        ${canRecordBillingReturn() ? '<button type="button" id="btn-create-billing-return" class="btn btn-outline-danger btn-sm">Catat Retur / Minus</button>' : ''}</div>
        <p class="text-muted">Pengembalian obat atau uang dari invoice yang sudah lunas. Retur obat otomatis menambah stok kembali.</p>
        <div class="table-responsive"><table class="table table-sm table-bordered"><thead><tr>
        ${['Tanggal / Petugas', 'Invoice Asal', 'Jenis / Alasan', 'Pengurangan'].map(title => `<th style="text-align: center !important; vertical-align: middle !important;">${title}</th>`).join('')}
        </tr></thead><tbody>${data.returns.length ? data.returns.map(row => `<tr>
            <td>${escapeHtml(formatDateTime(row.created_at))}${row.accounting_date ? `<small class="d-block">Dibukukan ${escapeHtml(formatReturnDate(row.accounting_date))}</small>` : ''}<small class="d-block">${escapeHtml(row.actor_name)}</small></td>
            <td>${escapeHtml(data.invoices.find(invoice => Number(invoice.additional_billing_id || 0) === Number(row.additional_billing_id || 0))?.reference_number || row.mr_id)}<small class="d-block">Retur R${Number(row.id)}</small></td>
            <td>${row.kind === 'obat' ? `${escapeHtml(row.item_name)} × ${Number(row.quantity)}` : 'Pengembalian uang'}<small class="d-block">${escapeHtml(row.reason)} · ${row.payment_method === 'saldo' ? 'Kembali ke saldo' : row.payment_method === 'cash' ? 'Tunai' : 'Transfer'}${Number(row.saldo_amount) > 0 && row.payment_method !== 'saldo' ? ` · ${formatRupiah(row.saldo_amount)} ke saldo` : ''}</small></td>
            <td class="text-right text-danger">−${formatRupiah(row.amount)}</td></tr>`).join('') : '<tr><td colspan="4" class="text-center text-muted">Belum ada retur / pengembalian.</td></tr>'}</tbody></table></div>
        <div class="text-right">Total dibayar: <strong>${formatRupiah(data.paid_total)}</strong><br>Retur / minus: <strong class="text-danger">−${formatRupiah(data.return_total)}</strong><br>Penerimaan bersih: <strong>${formatRupiah(data.net_total)}</strong></div>
        <form id="billing-return-form" class="border rounded p-3 mt-3" hidden>
            <div class="alert alert-info">Catat setelah uang diserahkan atau ditransfer kepada pasien. Tombol ini mencatat pengembalian, tidak mengirim uang otomatis. Transaksi masuk closing pada tanggal retur yang dipilih.</div>
            <div id="billing-return-error" class="alert alert-danger" hidden></div>
            <fieldset id="billing-return-fields">
            <div class="form-group"><label for="billing-return-invoice">Invoice asal</label><select id="billing-return-invoice" class="form-control">${data.invoices.map((invoice, i) => `<option value="${i}">${escapeHtml(invoice.reference_number)} — sisa dapat dikembalikan ${formatRupiah(invoice.total - invoice.returned_total)}</option>`).join('')}</select></div>
            <div class="form-group"><label for="billing-return-kind">Jenis</label><select id="billing-return-kind" class="form-control"><option value="obat">Retur obat + pengembalian uang</option><option value="money">Pengembalian uang</option></select></div>
            <div id="billing-return-obat-fields"><div class="form-group"><label for="billing-return-item">Obat dari invoice asal</label><select id="billing-return-item" class="form-control"></select></div>
            <div class="form-group"><label for="billing-return-quantity">Jumlah dikembalikan</label><input type="number" min="1" step="1" value="1" id="billing-return-quantity" class="form-control"></div></div>
            <div class="form-group"><label for="billing-return-amount">Nominal pengembalian (Rp)</label><input id="billing-return-amount" type="number" min="0.01" step="0.01" class="form-control" required></div>
            <div class="form-group"><label for="billing-return-date">Tanggal retur (masuk closing tanggal ini)</label><input id="billing-return-date" type="date" class="form-control" value="${escapeHtml(data.today || '')}" max="${escapeHtml(data.today || '')}" required><small class="form-text text-muted">Default hari ini. Pilih tanggal mundur bila retur terjadi saat poli sebelumnya. Tanggal yang sudah di-closing ditolak.</small></div>
            <div id="billing-return-saldo-split" class="alert alert-light border" hidden></div>
            <div class="form-group" id="billing-return-method-group"><label for="billing-return-method">Metode pengembalian</label><select id="billing-return-method" class="form-control"><option value="cash">Tunai</option><option value="transfer">Transfer</option></select></div>
            <div class="form-group"><label for="billing-return-reason">Alasan / catatan pengembalian</label><textarea id="billing-return-reason" class="form-control" rows="2" maxlength="2000" required></textarea></div>
            </fieldset><button type="submit" id="billing-return-save" class="btn btn-danger">Simpan Pengembalian</button>
        </form></section>`;
}

function bindBillingReturns(data, mrId) {
    const form = document.getElementById('billing-return-form');
    if (!form || !data || !canRecordBillingReturn()) return;
    const field = name => document.getElementById(`billing-return-${name}`);
    const storageKey = `clinic-return-pending:${mrId}`;
    let pending = null;
    const error = message => { field('error').textContent = message; field('error').hidden = !message; };
    // Bayar di muka (Tahap 2): the part of the main bill paid from saldo goes back to saldo
    // (whole rupiah, server: resolveReturnMoney); a method is asked only for the cash part.
    const updateSplit = () => {
        const invoice = data.invoices[Number(field('invoice').value)];
        const amount = Number(field('amount').value) || 0;
        const saldoPart = Math.max(0, Math.min(Math.floor(amount), Number(invoice?.saldo_left || 0)));
        const cashPart = Math.round((amount - saldoPart) * 100) / 100;
        const box = field('saldo-split');
        if (box) {
            box.hidden = saldoPart <= 0;
            box.textContent = saldoPart > 0
                ? `${formatRupiah(saldoPart)} kembali ke saldo pasien` + (cashPart > 0
                    ? ` · ${formatRupiah(cashPart)} diserahkan tunai/transfer`
                    : ' · tidak ada uang yang diserahkan')
                : '';
        }
        const methodGroup = field('method-group');
        if (methodGroup) methodGroup.hidden = saldoPart > 0 && cashPart <= 0;
        return { saldoPart, cashPart };
    };
    const updateAmount = () => {
        const invoice = data.invoices[Number(field('invoice').value)];
        const isObat = field('kind').value === 'obat';
        field('obat-fields').hidden = !isObat;
        field('amount').readOnly = isObat;
        field('quantity').required = isObat;
        field('quantity').disabled = !isObat;
        field('amount').max = Math.max(0, Number(invoice?.total || 0) - Number(invoice?.returned_total || 0));
        if (isObat) {
            const item = invoice?.items.find(item => Number(item.id) === Number(field('item').value));
            field('quantity').max = item?.remaining_quantity || 0;
            const returned = Number(item?.quantity || 0) - Number(item?.remaining_quantity || 0);
            const requested = Number(field('quantity').value);
            field('amount').value = item ? (Math.round(Number(item.total) * 100 * (returned + requested) / Number(item.quantity)) - Math.round(Number(item.total) * 100 * returned / Number(item.quantity))) / 100 : '';
        }
        updateSplit();
    };
    const updateInvoice = () => {
        const invoice = data.invoices[Number(field('invoice').value)];
        field('date').min = invoice?.service_date || '';
        field('item').innerHTML = (invoice?.items || []).filter(item => item.remaining_quantity > 0).map(item => `<option value="${Number(item.id)}">${escapeHtml(item.item_name)} — sisa ${Number(item.remaining_quantity)}</option>`).join('');
        updateAmount();
    };
    field('invoice').addEventListener('change', updateInvoice);
    field('kind').addEventListener('change', () => { field('amount').value = ''; updateAmount(); });
    field('item').addEventListener('change', updateAmount);
    field('quantity').addEventListener('input', updateAmount);
    field('amount').addEventListener('input', updateSplit);
    document.getElementById('btn-create-billing-return')?.addEventListener('click', () => { form.hidden = !form.hidden; });
    updateInvoice();
    try {
        pending = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
        if (pending && data.returns.some(row => row.request_key === pending.request_key)) {
            sessionStorage.removeItem(storageKey);
            pending = null;
        }
        if (pending) {
            form.hidden = false;
            field('invoice').value = data.invoices.findIndex(invoice => Number(invoice.additional_billing_id || 0) === Number(pending.additional_billing_id || 0));
            field('kind').value = pending.kind;
            updateInvoice();
            field('item').value = pending.item_id || '';
            field('quantity').value = pending.quantity || 1;
            field('reason').value = pending.reason;
            if (pending.payment_method) field('method').value = pending.payment_method;
            if (pending.accounting_date) field('date').value = pending.accounting_date;
            updateAmount();
            if (pending.kind === 'money') field('amount').value = pending.amount;
            field('fields').disabled = true;
            error('Hasil penyimpanan sebelumnya belum pasti. Tekan Periksa / Simpan Ulang untuk memeriksa transaksi yang sama.');
            field('save').textContent = 'Periksa / Simpan Ulang';
        }
    } catch (_) { error('Penyimpanan sesi browser tidak tersedia. Aktifkan sebelum mencatat retur.'); }
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = field('save');
        if (button.disabled) return;
        error('');
        try {
            if (!pending) {
                const invoice = data.invoices[Number(field('invoice').value)];
                if (!invoice) throw new Error('Invoice asal tidak tersedia.');
                const split = updateSplit();
                const payload = { additional_billing_id: invoice.additional_billing_id, kind: field('kind').value,
                    item_id: Number(field('item').value), quantity: Number(field('quantity').value), amount: Number(field('amount').value),
                    reason: field('reason').value.trim(),
                    // No method when the whole retur goes back to saldo; the server records 'saldo'.
                    payment_method: split.saldoPart > 0 && split.cashPart <= 0 ? undefined : field('method').value,
                    accounting_date: field('date').value || data.today,
                    request_key: crypto.randomUUID() };
                sessionStorage.setItem(storageKey, JSON.stringify(payload));
                pending = payload;
            }
            button.disabled = true;
            field('fields').disabled = true;
            const response = await fetch(`/api/sunday-clinic/billing/${encodeURIComponent(mrId)}/returns`, {
                method: 'POST', headers: { 'Authorization': `Bearer ${getAdditionalBillingToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(pending)
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                if (response.status >= 400 && response.status < 500 && ['INVALID_BILLING_RETURN', 'SUNDAY_CLINIC_CLOSED'].includes(result.code)) {
                    sessionStorage.removeItem(storageKey);
                    pending = null;
                    field('fields').disabled = false;
                }
                throw new Error(result.message || 'Pengembalian belum berhasil disimpan.');
            }
            const returnedMedicine = pending.kind === 'obat';
            sessionStorage.removeItem(storageKey);
            pending = null;
            const toSaldo = Number(result.data?.saldo_amount) || 0;
            window.showSuccess?.((returnedMedicine ? 'Retur obat tercatat dan stok telah dikembalikan.' : 'Pengembalian uang berhasil dicatat.')
                + (toSaldo > 0 ? ` ${formatRupiah(toSaldo)} kembali ke saldo pasien.` : ''));
            refreshBillingSection();
        } catch (err) {
            error(`${err.message}${pending ? ' Hasil belum pasti; gunakan tombol ini untuk memeriksa transaksi yang sama.' : ''}`);
        } finally {
            button.disabled = false;
            button.textContent = pending ? 'Periksa / Simpan Ulang' : 'Simpan Pengembalian';
        }
    });
}

// Patient's payment choice on the cashier bill card, main and additional (spec 4a, 6).
// wibTime/billPaymentMethodName/billPortalStatus are pure (no DOM, no escaping) and tested as text.
function wibTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta' })
        .format(date).replace(':', '.');
}

function billPaymentMethodName(va) {
    // "VA Maybank (bisa dari bank lain)" -> "VA Maybank": the note is for patients, not the status line.
    return String((va && va.method_label) || '').replace(/\s*\(.*\)\s*$/, '');
}

/**
 * One status line for a bill: paid > online paid into saldo > open online payment > cash chosen > shown with no choice > not shown.
 * qr is set only for an open, unexpired QRIS (the server sends qr_string only then).
 */
function billPortalStatus(bill, now = new Date()) {
    const none = { text: '', tone: 'muted', qr: null };
    const status = bill && bill.status;
    const va = (bill && bill.va_payment) || null;
    if (status === 'paid') {
        if (va && va.status === 'paid' && va.bill_paid_by_va === true) {
            return { text: `Lunas otomatis, dibayar online (${billPaymentMethodName(va)}) ${wibTime(va.paid_at)}`, tone: 'muted', qr: null };
        }
        return none;
    }
    if (status !== 'confirmed') return none;
    if (va && va.status === 'paid') {
        // Paid online but not lunas (auto-lunas failed): the money is in saldo; never collect again.
        return { text: 'Pembayaran online sudah diterima dan masuk saldo pasien. Pakai "Pasien mengganti pembayaran", lalu Tandai Lunas.', tone: 'warning', qr: null };
    }
    if (va && va.status === 'pending' && !cashChoiceWins(bill, va)) {
        const expires = va.expires_at ? new Date(va.expires_at) : null;
        const openQris = va.method_type === 'qris' && Boolean(va.qr_string)
            && Boolean(expires) && !Number.isNaN(expires.getTime()) && expires > now;
        return {
            text: `Pasien sedang membayar online (${billPaymentMethodName(va)}), belum masuk. Tanyakan dulu sebelum menerima tunai.`,
            tone: 'warning',
            qr: openQris ? { qrString: va.qr_string, amountIdr: Math.round(Number(va.amount_idr) || 0), expiresTime: wibTime(va.expires_at) } : null
        };
    }
    if (bill.patient_cash_chosen_at) {
        return { text: `Pasien memilih bayar tunai (${wibTime(bill.patient_cash_chosen_at)})`, tone: 'info', qr: null };
    }
    if (bill.portal_shown_at) {
        return { text: 'Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.', tone: 'muted', qr: null };
    }
    return { text: 'Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien.', tone: 'muted', qr: null };
}

/** True when the patient's cash choice is newer than this open online order (or the order time is unknown). */
function cashChoiceWins(bill, va) {
    const chosen = bill && bill.patient_cash_chosen_at ? new Date(bill.patient_cash_chosen_at) : null;
    if (!chosen || Number.isNaN(chosen.getTime())) return false;
    const created = va && va.created_at ? new Date(va.created_at) : null;
    return !created || Number.isNaN(created.getTime()) || chosen >= created;
}

function rupiahText(value) {
    return 'Rp' + Math.max(0, Math.round(Number(value) || 0)).toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

/**
 * The cashier's main button follows the patient's choice (spec 2026-12-10 payment choice), confirmed bills only:
 * choose (disabled "Pilih pembayaran") / cash ("Tandai Lunas", note Tunai or Saldo) / waiting (disabled
 * "Menunggu pembayaran pasien", note the online method). saldo = { deduct, remaining } for the main bill's
 * partial saldo, {} for additional bills (their saldo is whole-bill only). canSwitch shows "Pasien mengganti pembayaran".
 */
function billPaymentAction(bill, saldo = {}, now = new Date()) {
    if (!bill || bill.status !== 'confirmed') return null;
    const va = bill.va_payment || null;
    const deduct = Math.max(0, Math.round(Number(saldo.deduct) || 0));
    const remaining = Math.max(0, Math.round(Number(saldo.remaining) || 0));
    const expires = va && va.expires_at ? new Date(va.expires_at) : null;
    const vaOpen = Boolean(va) && va.status === 'pending' && Boolean(expires) && !Number.isNaN(expires.getTime()) && expires > now;
    if (bill.patient_cash_chosen_at && (!vaOpen || cashChoiceWins(bill, va))) {
        const note = deduct > 0 && remaining <= 0
            ? 'Saldo'
            : deduct > 0 ? `Saldo ${rupiahText(deduct)} + Tunai ${rupiahText(remaining)}` : 'Tunai';
        return { state: 'cash', label: 'Tandai Lunas', enabled: true, note, canSwitch: false };
    }
    if (vaOpen) {
        const method = va.method_type === 'qris' || va.method_type === 'ewallet'
            ? (billPaymentMethodName(va) || 'QRIS')
            : `Virtual Account ${billPaymentMethodName(va).replace(/^VA\s+/i, '')}`;
        return {
            state: 'waiting',
            label: 'Menunggu pembayaran pasien',
            enabled: false,
            note: (deduct > 0 ? `Saldo ${rupiahText(deduct)} + ` : '') + method,
            canSwitch: true,
            openMethod: billPaymentMethodName(va),
            openUntil: wibTime(va.expires_at)
        };
    }
    return { state: 'choose', label: 'Pilih pembayaran', enabled: false, note: '', canSwitch: true };
}

/** Confirm text before "Pasien mengganti pembayaran" records cash. */
function switchPaymentConfirmText(action) {
    const base = 'Ubah ke bayar di kasir?';
    if (!action || action.state !== 'waiting') return base;
    return `${base}\n\n${action.openMethod} masih bisa dibayar sampai ${action.openUntil}. Kalau pasien tetap membayarnya, uang masuk ke saldo pasien.`;
}

/**
 * How a paid bill was paid, for the line under the items: [{ label, amount }].
 * An online payment (VA/QRIS) that made the bill lunas goes through saldo in the ledger, but staff see
 * it as what it was: "Dibayar online (QRIS)". Only saldo the patient already had stays "Dibayar dari saldo".
 */
function paidSplitParts(deduct, remaining, va) {
    const used = Math.max(0, Math.round(Number(deduct) || 0));
    const rest = Math.max(0, Math.round(Number(remaining) || 0));
    const online = va && va.status === 'paid' && va.bill_paid_by_va === true
        ? Math.min(used, Math.max(0, Math.round(Number(va.amount_idr) || 0)))
        : 0;
    const parts = [];
    if (online > 0) parts.push({ label: `Dibayar online (${billPaymentMethodName(va)})`, amount: online });
    if (used - online > 0) parts.push({ label: 'Dibayar dari saldo', amount: used - online });
    if (rest > 0 || online === 0) parts.push({ label: 'Dibayar tunai/transfer', amount: rest });
    return parts;
}
// --- end bill portal status ---

const PORTAL_SENT_TOAST = 'Invoice dicetak. Tagihan sudah dikirim ke HP pasien.';
const CONFIRM_SENT_TOAST = 'Tagihan dikonfirmasi dan dikirim ke HP pasien.';

/** Note beside the pay button ("Tunai", "Virtual Account BNI", ...) and the "Pasien mengganti pembayaran" link. */
// sizeClass: 'small' on the main card; '' in the additional bill rows (the row cell sets a readable size).
function renderPaymentNote(action, linkAttrs, sizeClass = 'small') {
    if (!action) return '';
    const note = action.note ? `<span class="sc-billing-pay-note font-weight-bold">${escapeHtml(action.note)}</span>` : '';
    const link = action.canSwitch
        ? `<a href="#" class="sc-billing-switch-pay ml-2" role="button" ${linkAttrs}>Pasien mengganti pembayaran</a>`
        : '';
    return note || link ? `<div class="${sizeClass} mb-2 sc-billing-pay-choice">${note}${link}</div>` : '';
}

// data-tour marks are read only inside the main card's .sc-billing-main-status (never the additional bill rows).
// Bootstrap .text-warning (#ffc107) is unreadable on white: warning lines on the bill card use dark amber.
const BILL_WARNING_STYLE = ' style="color: #8a5300 !important;"';

function renderBillPortalStatus(bill, sizeClass = 'small') {
    const portal = billPortalStatus(bill);
    if (!portal.text) return '';
    const toneClass = portal.tone === 'warning' ? 'text-warning' : portal.tone === 'info' ? 'text-info' : 'text-muted';
    const notChosen = portal.text.startsWith('Pasien belum memilih cara bayar');
    const statusTour = ` data-tour="staff-bill-status${notChosen ? ' staff-bill-not-chosen' : ''}"`;
    const qrTour = ' data-tour="staff-bill-qris"';
    const qrHtml = portal.qr
        ? `<div class="sc-billing-qris text-center my-2"${qrTour}>
               <img data-qris-string="${escapeHtml(portal.qr.qrString)}" width="160" height="160" alt="Kode QRIS" style="width:160px;height:160px;background:#fff;padding:4px;border:1px solid #dee2e6;">
               <div class="small font-weight-bold">Rp${escapeHtml(portal.qr.amountIdr.toLocaleString('id-ID', { maximumFractionDigits: 0 }))} · Berlaku sampai ${escapeHtml(portal.qr.expiresTime)}</div>
               <div class="small text-muted">Scan dengan aplikasi bank atau e-wallet</div>
           </div>`
        : '';
    const toneStyle = portal.tone === 'warning' ? BILL_WARNING_STYLE : '';
    return `<div class="${sizeClass} ${toneClass} mb-2 sc-billing-portal-status"${toneStyle}${statusTour}>${escapeHtml(portal.text)}</div>${qrHtml}`;
}

// Guided tour (spec section 7, staff steps 1-6) on the main bill card. The tour module loads on demand;
// it starts by itself once per browser and replays from "Lihat panduan" under the buttons.
const STAFF_BILL_TOUR_ID = 'staff-bill';
const STAFF_BILL_TOUR_STEPS = [
    { selector: '.sc-billing-section [data-tour="staff-bill-confirm"]', text: 'Konfirmasi tagihan setelah dicek.' },
    { selector: '.sc-billing-section [data-tour="staff-bill-print"]', text: 'Konfirmasi sudah mengirim tagihan ke HP pasien. Cetak invoice bila perlu; QR QRIS ikut tercetak.' },
    { selector: '.sc-billing-main-status [data-tour~="staff-bill-not-chosen"]', text: 'Minta pasien membuka portal dan memilih cara bayar.' },
    { selector: '.sc-billing-main-status [data-tour~="staff-bill-status"]', text: 'Di sini terlihat pilihan pasien: tunai, atau sedang membayar online.' },
    { selector: '.sc-billing-main-status [data-tour="staff-bill-qris"]', text: 'Kalau pasien memilih QRIS, QR tampil di sini. Cetak ulang invoice bila pasien ingin memfoto QR.' },
    { selector: '.sc-billing-section [data-tour="staff-bill-mark-paid"]', text: 'Tombol ini mengikuti pilihan pasien. Tandai Lunas muncul bila pasien bayar tunai; VA dan QRIS lunas otomatis. Pasien berubah pikiran di kasir? Pakai "Pasien mengganti pembayaran".' }
];

async function attachStaffBillTour() {
    const holder = document.querySelector('.sc-billing-section .sc-billing-tour-link');
    if (!holder) return;
    let tour = null;
    try {
        const mod = await import('../../../shell/guided-tour.js');
        tour = mod.default || window.GuidedTour || null;
    } catch (error) {
        console.error('[Billing] Guided tour failed to load:', error);
        return;
    }
    if (!tour || !holder.isConnected) return;
    tour.link(holder, STAFF_BILL_TOUR_ID, STAFF_BILL_TOUR_STEPS);
    setTimeout(() => {
        if (holder.isConnected) tour.start(STAFF_BILL_TOUR_ID, STAFF_BILL_TOUR_STEPS);
    }, 300);
}

/** Draws every QRIS placeholder on the page with the staff vendor QR library (loaded only when needed). */
async function hydrateBillQrisImages(root) {
    if (!root) return;
    const images = Array.from(root.querySelectorAll('img[data-qris-string]')).filter(img => !img.getAttribute('src'));
    if (images.length === 0) return;
    let QRCode = null;
    try {
        const mod = await import('../../../vendor/qrcode.esm.js');
        QRCode = typeof mod.toDataURL === 'function' ? mod : mod.default;
    } catch (error) {
        console.error('[Billing] QR library failed to load:', error);
    }
    for (const img of images) {
        try {
            img.src = await QRCode.toDataURL(img.dataset.qrisString, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
        } catch (error) {
            const note = document.createElement('div');
            note.className = 'small text-danger';
            note.textContent = 'Kode QRIS tidak dapat ditampilkan. Minta pasien membuka portal.';
            img.replaceWith(note);
        }
    }
}

function renderAdditionalBillingPanel(additionalBillings) {
    const rows = additionalBillings.map(billing => {
        const items = Array.isArray(billing.items) ? billing.items : [];
        const itemSummary = items.map(item => `${item.item_name || '-'} x${Number(item.quantity || 0)}`).join(', ');
        const hasObat = items.some(item => item.item_type === 'obat' && Number(item.quantity || 0) > 0);
        const actionButtons = [];

        if (billing.status === 'draft' && hasAccountPermission('billing.create')) {
            actionButtons.push(`<button type="button" class="btn btn-sm btn-outline-primary" data-additional-billing-action="edit" data-additional-billing-id="${billing.id}" title="Ubah draft" aria-label="Ubah draft"><i class="fas fa-edit"></i></button>`);
        }
        if (billing.status === 'draft' && hasAccountPermission('billing.finalize')) {
            actionButtons.push(`<button type="button" class="btn btn-sm btn-outline-success" data-additional-billing-action="confirm" data-additional-billing-id="${billing.id}" title="Konfirmasi tagihan" aria-label="Konfirmasi tagihan"><i class="fas fa-check"></i></button>`);
        } else if (billing.status === 'confirmed' && hasAccountPermission('billing.process_payment')) {
            const payAction = billPaymentAction(billing);
            actionButtons.push(payAction && payAction.enabled
                ? `<button type="button" class="btn btn-sm btn-outline-primary" data-additional-billing-action="mark-paid" data-additional-billing-id="${billing.id}" title="Tandai lunas" aria-label="Tandai lunas"><i class="fas fa-money-bill-wave"></i></button>`
                : `<button type="button" class="btn btn-sm btn-outline-secondary" disabled title="${escapeHtml(payAction ? payAction.label : 'Pilih pembayaran')}" aria-label="${escapeHtml(payAction ? payAction.label : 'Pilih pembayaran')}"><i class="fas fa-hourglass-half"></i></button>`);
        }

        if (canCancelBilling(billing)) {
            actionButtons.push(`<button type="button" class="btn btn-sm btn-outline-danger" data-additional-billing-action="cancel" data-additional-billing-id="${billing.id}" title="Batalkan invoice" aria-label="Batalkan invoice"><i class="fas fa-ban"></i></button>`);
        }

        if (hasAccountPermission('billing.export') && (billing.status === 'confirmed' || billing.status === 'paid' || billing.status === 'cancelled')) {
            actionButtons.push(`<button type="button" class="btn btn-sm btn-outline-success" data-additional-billing-action="print-invoice" data-additional-billing-id="${billing.id}" title="Cetak invoice" aria-label="Cetak invoice"><i class="fas fa-receipt"></i></button>`);
            if (hasObat && billing.status !== 'cancelled') {
                actionButtons.push(`<button type="button" class="btn btn-sm btn-outline-secondary" data-additional-billing-action="print-etiket" data-additional-billing-id="${billing.id}" title="Cetak etiket" aria-label="Cetak etiket"><i class="fas fa-tag"></i></button>`);
            }
        }

        const rowAction = billing.status === 'confirmed' && hasAccountPermission('billing.process_payment') ? billPaymentAction(billing) : null;
        const portalStatusHtml = renderBillPortalStatus(billing, '') + (rowAction ? renderPaymentNote(rowAction, `data-additional-billing-action="switch-pay" data-additional-billing-id="${billing.id}"`, '') : '');
        const portalStatusRow = portalStatusHtml
            ? `<tr class="additional-billing-portal-row"><td colspan="5" style="font-size: 0.95rem !important;">${portalStatusHtml}</td></tr>`
            : '';

        return `
            <tr>
                <td data-label="Referensi"><div class="additional-billing-value"><strong>${escapeHtml(billing.reference_number || '-')}</strong><small class="d-block text-muted">${escapeHtml(formatDateTime(billing.created_at))}</small>${billing.status === 'cancelled' ? `<small class="d-block text-danger">Alasan: ${escapeHtml(billing.cancellation_reason || '-')}</small><small class="d-block text-muted">${escapeHtml(billing.cancelled_by_name || billing.cancelled_by || '-')} · ${escapeHtml(formatDateTime(billing.cancelled_at))}</small>` : ''}</div></td>
                <td data-label="Item"><div class="additional-billing-value" title="${escapeHtml(itemSummary)}">${escapeHtml(itemSummary || '-')}</div></td>
                <td data-label="Total" class="text-right font-weight-bold"><div class="additional-billing-value">${formatRupiah(billing.total)}</div></td>
                <td data-label="Status" class="text-center"><div class="additional-billing-value">${getAdditionalBillingStatusBadge(billing.status)}</div></td>
                <td data-label="Aksi" style="text-align: center !important; vertical-align: middle !important; white-space: nowrap;"><div class="additional-billing-value additional-billing-actions">${actionButtons.join(' ')}</div></td>
            </tr>
            ${portalStatusRow}
        `;
    }).join('');

    const billingContent = rows ? `
        <div class="table-responsive">
            <table class="table table-sm table-bordered mb-0 additional-billing-table">
                <thead class="thead-light">
                    <tr>
                        <th>Referensi</th>
                        <th>Item</th>
                        <th class="text-right">Total</th>
                        <th style="text-align: center !important; vertical-align: middle !important; width: 116px; min-width: 116px;">Status</th>
                        <th style="text-align: center !important; vertical-align: middle !important; width: 150px; min-width: 150px;">Aksi</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    ` : `
        <div class="additional-billing-empty">
            <i class="fas fa-receipt" aria-hidden="true"></i>
            <span>Belum ada tagihan tambahan.</span>
        </div>
    `;

    return `
        <section class="pt-4 mt-4 border-top" id="additional-billing-panel">
            <div class="d-flex justify-content-between align-items-center mb-3">
                <h5 class="mb-0"><i class="fas fa-plus-circle text-primary mr-2"></i>Tagihan Tambahan</h5>
                ${hasAccountPermission('billing.create') ? `<button type="button" class="btn btn-primary btn-sm" id="btn-create-additional-billing">
                    <i class="fas fa-plus mr-1"></i>Buat Tagihan Tambahan
                </button>` : ''}
            </div>
            ${billingContent}
        </section>
    `;
}

export default {
    /**
     * Render the Billing form
     */
    async render(state) {
        const record = state.recordData || {};
        const category = record?.mrCategory || record?.mr_category || 'obstetri';

        // Use obstetri format for all categories (as per user request)
        // Tagihan is the same across obstetri, gyn_repro, gyn_special
        return await this.renderObstetriFormat(state);

        /* Disabled: Use new detailed format for other categories
        const billing = state.billingData || state.recordData?.billing || {};
        const items = billing.items || [];

        return `
            <div class="card mb-3">
                <div class="card-header bg-danger text-white">
                    <h5 class="mb-0">
                        <i class="fas fa-file-invoice-dollar"></i> Tagihan / Billing
                    </h5>
                </div>
                <div class="card-body">
                    <!-- Billing Items Section -->
                    ${this.renderBillingItems(items)}

                    <hr>

                    <!-- Total Calculation Section -->
                    ${this.renderTotalCalculation(billing)}

                    <hr>

                    <!-- Payment Information Section -->
                    ${this.renderPaymentInformation(billing)}

                    <hr>

                    <!-- Invoice Actions Section -->
                    ${this.renderInvoiceActions(billing, state)}
                </div>
            </div>

            <script>
                window.billingItemCounter = ${items.length};

                // Add Billing Item
                window.addBillingItem = function() {
                    const index = window.billingItemCounter++;
                    const html = \`
                        <tr class="billing-item-row" data-index="\${index}">
                            <td>
                                <select class="form-control form-control-sm" name="billing_items[\${index}][category]"
                                        onchange="window.updateBillingCategory(\${index})">
                                    <option value="">-- Pilih --</option>
                                    <option value="konsultasi">Konsultasi</option>
                                    <option value="tindakan">Tindakan</option>
                                    <option value="usg">USG</option>
                                    <option value="lab">Pemeriksaan Lab</option>
                                    <option value="obat">Obat</option>
                                    <option value="lainnya">Lainnya</option>
                                </select>
                            </td>
                            <td>
                                <input type="text" class="form-control form-control-sm" name="billing_items[\${index}][description]"
                                       placeholder="Deskripsi item" required>
                            </td>
                            <td>
                                <input type="number" class="form-control form-control-sm text-center" name="billing_items[\${index}][quantity]"
                                       value="1" min="1" onchange="window.calculateBillingTotal()">
                            </td>
                            <td>
                                <input type="number" class="form-control form-control-sm text-right" name="billing_items[\${index}][price]"
                                       placeholder="0" min="0" step="1000" onchange="window.calculateBillingTotal()">
                            </td>
                            <td class="text-right">
                                <span class="item-subtotal">Rp 0</span>
                            </td>
                            <td class="text-center">
                                <button type="button" class="btn btn-danger btn-sm"
                                        onclick="window.removeBillingItem(\${index})">
                                    <i class="fas fa-trash"></i>
                                </button>
                            </td>
                        </tr>
                    \`;
                    document.querySelector('#billing-items-table tbody').insertAdjacentHTML('beforeend', html);
                    window.calculateBillingTotal();
                };

                window.removeBillingItem = function(index) {
                    const row = document.querySelector(\`.billing-item-row[data-index="\${index}"]\`);
                    if (row) row.remove();
                    window.calculateBillingTotal();
                };

                window.updateBillingCategory = function(index) {
                    // Optional: Auto-fill prices based on category
                    // This could be integrated with a price list from backend
                };

                // Calculate Total
                window.calculateBillingTotal = function() {
                    let subtotal = 0;

                    document.querySelectorAll('.billing-item-row').forEach(row => {
                        const index = row.dataset.index;
                        const quantity = parseFloat(document.querySelector(\`[name="billing_items[\${index}][quantity]"]\`)?.value) || 0;
                        const price = parseFloat(document.querySelector(\`[name="billing_items[\${index}][price]"]\`)?.value) || 0;
                        const itemSubtotal = quantity * price;

                        // Update item subtotal display
                        const subtotalElement = row.querySelector('.item-subtotal');
                        if (subtotalElement) {
                            subtotalElement.textContent = 'Rp ' + Math.round(itemSubtotal).toLocaleString('id-ID', { maximumFractionDigits: 0 });
                        }

                        subtotal += itemSubtotal;
                    });

                    // Update subtotal
                    document.getElementById('billing-subtotal').textContent = 'Rp ' + Math.round(subtotal).toLocaleString('id-ID', { maximumFractionDigits: 0 });

                    // Calculate discount
                    const discountType = document.querySelector('[name="discount_type"]')?.value || 'none';
                    const discountValue = parseFloat(document.querySelector('[name="discount_value"]')?.value) || 0;
                    let discount = 0;

                    if (discountType === 'percentage') {
                        discount = (subtotal * discountValue) / 100;
                    } else if (discountType === 'fixed') {
                        discount = discountValue;
                    }

                    document.getElementById('billing-discount').textContent = 'Rp ' + Math.round(discount).toLocaleString('id-ID', { maximumFractionDigits: 0 });

                    // Calculate tax (if applicable)
                    const taxRate = parseFloat(document.querySelector('[name="tax_rate"]')?.value) || 0;
                    const afterDiscount = subtotal - discount;
                    const tax = (afterDiscount * taxRate) / 100;

                    document.getElementById('billing-tax').textContent = 'Rp ' + Math.round(tax).toLocaleString('id-ID', { maximumFractionDigits: 0 });

                    // Calculate grand total
                    const grandTotal = afterDiscount + tax;
                    document.getElementById('billing-grand-total').textContent = 'Rp ' + Math.round(grandTotal).toLocaleString('id-ID', { maximumFractionDigits: 0 });

                    // Update payment calculation
                    window.calculatePaymentBalance();
                };

                // Calculate Payment Balance
                window.calculatePaymentBalance = function() {
                    const grandTotalText = document.getElementById('billing-grand-total')?.textContent || 'Rp 0';
                    const grandTotal = parseFloat(grandTotalText.replace(/[^0-9]/g, '')) || 0;
                    const amountPaid = parseFloat(document.querySelector('[name="amount_paid"]')?.value) || 0;
                    const balance = grandTotal - amountPaid;

                    const balanceElement = document.getElementById('payment-balance');
                    if (balanceElement) {
                        balanceElement.textContent = 'Rp ' + Math.round(balance).toLocaleString('id-ID', { maximumFractionDigits: 0 });
                        if (balance > 0) {
                            balanceElement.className = 'text-danger font-weight-bold';
                        } else if (balance === 0) {
                            balanceElement.className = 'text-success font-weight-bold';
                        } else {
                            balanceElement.className = 'text-warning font-weight-bold';
                        }
                    }

                    // Update payment status
                    const statusElement = document.querySelector('[name="payment_status"]');
                    if (statusElement && !statusElement.disabled) {
                        if (balance === 0 && grandTotal > 0) {
                            statusElement.value = 'paid';
                        } else if (amountPaid > 0 && balance > 0) {
                            statusElement.value = 'partial';
                        } else {
                            statusElement.value = 'unpaid';
                        }
                    }
                };

                // Initialize calculations
                window.calculateBillingTotal();

                // Attach event listeners
                document.querySelector('[name="discount_type"]')?.addEventListener('change', window.calculateBillingTotal);
                document.querySelector('[name="discount_value"]')?.addEventListener('input', window.calculateBillingTotal);
                document.querySelector('[name="tax_rate"]')?.addEventListener('input', window.calculateBillingTotal);
                document.querySelector('[name="amount_paid"]')?.addEventListener('input', window.calculatePaymentBalance);
            </script>
        `;
    */
    },

    /**
     * Render Billing Items section
     */
    renderBillingItems(items) {
        return `
            <div class="form-section">
                <h6 class="text-primary mb-3">
                    <i class="fas fa-list"></i> Daftar Item Tagihan
                </h6>

                <div class="table-responsive">
                    <table class="table table-bordered table-sm" id="billing-items-table">
                        <thead class="thead-light">
                            <tr>
                                <th width="15%">Kategori</th>
                                <th width="35%">Deskripsi</th>
                                <th width="10%" class="text-center">Qty</th>
                                <th width="15%" class="text-right">Harga Satuan</th>
                                <th width="15%" class="text-right">Subtotal</th>
                                <th width="10%" class="text-center">Aksi</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${this.renderBillingItemsRows(items)}
                        </tbody>
                    </table>
                </div>

                <button type="button" class="btn btn-sm btn-outline-primary" onclick="window.addBillingItem()">
                    <i class="fas fa-plus"></i> Tambah Item
                </button>

                <div class="mt-3">
                    <small class="text-muted">
                        <strong>Note:</strong> Obat yang diresepkan di bagian "Rencana Tatalaksana" dapat ditambahkan di sini sebagai item billing.
                    </small>
                </div>
            </div>
        `;
    },

    /**
     * Render Billing Items rows
     */
    renderBillingItemsRows(items) {
        if (!items || items.length === 0) {
            return `
                <tr>
                    <td colspan="6" class="text-center text-muted">
                        Belum ada item tagihan. Klik "Tambah Item" untuk menambahkan.
                    </td>
                </tr>
            `;
        }

        return items.map((item, index) => {
            const quantity = item.quantity || 1;
            const price = item.price || 0;
            const subtotal = quantity * price;

            return `
                <tr class="billing-item-row" data-index="${index}">
                    <td>
                        <select class="form-control form-control-sm" name="billing_items[${index}][category]"
                                onchange="window.updateBillingCategory(${index})">
                            <option value="">-- Pilih --</option>
                            <option value="konsultasi" ${item.category === 'konsultasi' ? 'selected' : ''}>Konsultasi</option>
                            <option value="tindakan" ${item.category === 'tindakan' ? 'selected' : ''}>Tindakan</option>
                            <option value="usg" ${item.category === 'usg' ? 'selected' : ''}>USG</option>
                            <option value="lab" ${item.category === 'lab' ? 'selected' : ''}>Pemeriksaan Lab</option>
                            <option value="obat" ${item.category === 'obat' ? 'selected' : ''}>Obat</option>
                            <option value="lainnya" ${item.category === 'lainnya' ? 'selected' : ''}>Lainnya</option>
                        </select>
                    </td>
                    <td>
                        <input type="text" class="form-control form-control-sm" name="billing_items[${index}][description]"
                               value="${item.description || ''}"
                               placeholder="Deskripsi item" required>
                    </td>
                    <td>
                        <input type="number" class="form-control form-control-sm text-center" name="billing_items[${index}][quantity]"
                               value="${quantity}" min="1" onchange="window.calculateBillingTotal()">
                    </td>
                    <td>
                        <input type="number" class="form-control form-control-sm text-right" name="billing_items[${index}][price]"
                               value="${price}" min="0" step="1000" onchange="window.calculateBillingTotal()">
                    </td>
                    <td class="text-right">
                        <span class="item-subtotal">Rp ${Math.round(subtotal).toLocaleString('id-ID', { maximumFractionDigits: 0 })}</span>
                    </td>
                    <td class="text-center">
                        <button type="button" class="btn btn-danger btn-sm"
                                onclick="window.removeBillingItem(${index})">
                            <i class="fas fa-trash"></i>
                        </button>
                    </td>
                </tr>
            `;
        }).join('');
    },

    /**
     * Render Total Calculation section
     */
    renderTotalCalculation(billing) {
        const subtotal = this.calculateSubtotal(billing.items || []);
        const discountType = billing.discount_type || 'none';
        const discountValue = billing.discount_value || 0;
        const taxRate = billing.tax_rate || 0;

        let discount = 0;
        if (discountType === 'percentage') {
            discount = (subtotal * discountValue) / 100;
        } else if (discountType === 'fixed') {
            discount = discountValue;
        }

        const afterDiscount = subtotal - discount;
        const tax = (afterDiscount * taxRate) / 100;
        const grandTotal = afterDiscount + tax;

        return `
            <div class="form-section">
                <h6 class="text-primary mb-3">
                    <i class="fas fa-calculator"></i> Perhitungan Total
                </h6>

                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Tipe Diskon:</label>
                            <select class="form-control" name="discount_type">
                                <option value="none" ${discountType === 'none' ? 'selected' : ''}>Tidak ada diskon</option>
                                <option value="percentage" ${discountType === 'percentage' ? 'selected' : ''}>Persentase (%)</option>
                                <option value="fixed" ${discountType === 'fixed' ? 'selected' : ''}>Nominal (Rp)</option>
                            </select>
                        </div>
                    </div>

                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Nilai Diskon:</label>
                            <input type="number" class="form-control" name="discount_value"
                                   value="${discountValue}" min="0" step="0.01"
                                   placeholder="Masukkan nilai diskon">
                        </div>
                    </div>
                </div>

                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Pajak (%):</label>
                            <input type="number" class="form-control" name="tax_rate"
                                   value="${taxRate}" min="0" max="100" step="0.1"
                                   placeholder="Contoh: 10 untuk PPN 10%">
                            <small class="text-muted">Kosongkan jika tidak ada pajak</small>
                        </div>
                    </div>
                </div>

                <hr>

                <div class="row">
                    <div class="col-md-8 text-right">
                        <strong>Subtotal:</strong>
                    </div>
                    <div class="col-md-4 text-right">
                        <span id="billing-subtotal" class="h6">Rp ${Math.round(subtotal).toLocaleString('id-ID', { maximumFractionDigits: 0 })}</span>
                    </div>
                </div>

                <div class="row mt-2">
                    <div class="col-md-8 text-right">
                        <strong>Diskon:</strong>
                    </div>
                    <div class="col-md-4 text-right">
                        <span id="billing-discount" class="text-danger">Rp ${Math.round(discount).toLocaleString('id-ID', { maximumFractionDigits: 0 })}</span>
                    </div>
                </div>

                <div class="row mt-2">
                    <div class="col-md-8 text-right">
                        <strong>Pajak:</strong>
                    </div>
                    <div class="col-md-4 text-right">
                        <span id="billing-tax">Rp ${Math.round(tax).toLocaleString('id-ID', { maximumFractionDigits: 0 })}</span>
                    </div>
                </div>

                <hr>

                <div class="row">
                    <div class="col-md-8 text-right">
                        <strong class="h5">TOTAL:</strong>
                    </div>
                    <div class="col-md-4 text-right">
                        <span id="billing-grand-total" class="h4 text-primary font-weight-bold">
                            Rp ${Math.round(grandTotal).toLocaleString('id-ID', { maximumFractionDigits: 0 })}
                        </span>
                    </div>
                </div>
            </div>
        `;
    },

    /**
     * Calculate subtotal from items
     */
    calculateSubtotal(items) {
        if (!items || items.length === 0) return 0;

        return items.reduce((total, item) => {
            const quantity = item.quantity || 1;
            const price = item.price || 0;
            return total + (quantity * price);
        }, 0);
    },

    /**
     * Render Payment Information section
     */
    renderPaymentInformation(billing) {
        const paymentStatus = billing.payment_status || 'unpaid';
        const paymentMethod = billing.payment_method || '';
        const amountPaid = billing.amount_paid || 0;
        const paymentDate = billing.payment_date || '';
        const paymentNotes = billing.payment_notes || '';

        // Calculate balance
        const subtotal = this.calculateSubtotal(billing.items || []);
        const discountType = billing.discount_type || 'none';
        const discountValue = billing.discount_value || 0;
        const taxRate = billing.tax_rate || 0;

        let discount = 0;
        if (discountType === 'percentage') {
            discount = (subtotal * discountValue) / 100;
        } else if (discountType === 'fixed') {
            discount = discountValue;
        }

        const afterDiscount = subtotal - discount;
        const tax = (afterDiscount * taxRate) / 100;
        const grandTotal = afterDiscount + tax;
        const balance = grandTotal - amountPaid;

        let balanceClass = 'text-danger';
        if (balance === 0) balanceClass = 'text-success';
        else if (balance < 0) balanceClass = 'text-warning';

        return `
            <div class="form-section">
                <h6 class="text-primary mb-3">
                    <i class="fas fa-money-bill-wave"></i> Informasi Pembayaran
                </h6>

                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Status Pembayaran:</label>
                            <select class="form-control" name="payment_status">
                                <option value="unpaid" ${paymentStatus === 'unpaid' ? 'selected' : ''}>
                                    Belum Dibayar
                                </option>
                                <option value="partial" ${paymentStatus === 'partial' ? 'selected' : ''}>
                                    Dibayar Sebagian
                                </option>
                                <option value="paid" ${paymentStatus === 'paid' ? 'selected' : ''}>
                                    Lunas
                                </option>
                            </select>
                        </div>
                    </div>

                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Metode Pembayaran:</label>
                            <select class="form-control" name="payment_method">
                                <option value="">-- Pilih --</option>
                                <option value="cash" ${paymentMethod === 'cash' ? 'selected' : ''}>Tunai (Cash)</option>
                                <option value="debit" ${paymentMethod === 'debit' ? 'selected' : ''}>Kartu Debit</option>
                                <option value="credit" ${paymentMethod === 'credit' ? 'selected' : ''}>Kartu Kredit</option>
                                <option value="transfer" ${paymentMethod === 'transfer' ? 'selected' : ''}>Transfer Bank</option>
                                <option value="e_wallet" ${paymentMethod === 'e_wallet' ? 'selected' : ''}>E-Wallet (OVO, GoPay, dll)</option>
                                <option value="insurance" ${paymentMethod === 'insurance' ? 'selected' : ''}>Asuransi</option>
                                <option value="other" ${paymentMethod === 'other' ? 'selected' : ''}>Lainnya</option>
                            </select>
                        </div>
                    </div>
                </div>

                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Jumlah Dibayar:</label>
                            <div class="input-group">
                                <div class="input-group-prepend">
                                    <span class="input-group-text">Rp</span>
                                </div>
                                <input type="number" class="form-control" name="amount_paid"
                                       value="${amountPaid}" min="0" step="1000"
                                       placeholder="0">
                            </div>
                        </div>
                    </div>

                    <div class="col-md-6">
                        <div class="form-group">
                            <label>Tanggal Pembayaran:</label>
                            <input type="date" class="form-control" name="payment_date"
                                   value="${paymentDate}">
                        </div>
                    </div>
                </div>

                <div class="row">
                    <div class="col-md-12">
                        <div class="form-group">
                            <label>Catatan Pembayaran:</label>
                            <textarea class="form-control" name="payment_notes" rows="2"
                                      placeholder="Catatan tambahan tentang pembayaran...">${paymentNotes}</textarea>
                        </div>
                    </div>
                </div>

                <div class="alert alert-${balance > 0 ? 'warning' : (balance === 0 ? 'success' : 'info')} mt-3">
                    <div class="row">
                        <div class="col-md-6">
                            <strong>Sisa Tagihan:</strong>
                        </div>
                        <div class="col-md-6 text-right">
                            <span id="payment-balance" class="${balanceClass} font-weight-bold h5">
                                Rp ${Math.round(balance).toLocaleString('id-ID', { maximumFractionDigits: 0 })}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        `;
    },

    /**
     * Render Invoice Actions section
     */
    renderInvoiceActions(billing, state) {
        const invoiceNumber = billing.invoice_number || 'Belum dibuat';
        const invoiceDate = billing.invoice_date || '';
        const isConfirmed = billing.is_confirmed || false;

        return `
            <div class="form-section">
                <h6 class="text-primary mb-3">
                    <i class="fas fa-file-invoice"></i> Invoice
                </h6>

                <div class="row mb-3">
                    <div class="col-md-6">
                        <div class="info-group">
                            <label class="text-muted">Nomor Invoice:</label>
                            <div class="info-value">
                                <strong>${invoiceNumber}</strong>
                            </div>
                        </div>
                    </div>

                    <div class="col-md-6">
                        <div class="info-group">
                            <label class="text-muted">Tanggal Invoice:</label>
                            <div class="info-value">
                                ${invoiceDate || 'Belum dibuat'}
                            </div>
                        </div>
                    </div>
                </div>

                <div class="row">
                    <div class="col-md-12">
                        ${isConfirmed ? `
                            <div class="alert alert-success">
                                <i class="fas fa-check-circle"></i>
                                <strong>Invoice sudah dikonfirmasi</strong>
                            </div>
                            <button type="button" class="btn btn-primary" onclick="window.printInvoice()">
                                <i class="fas fa-print"></i> Cetak Invoice
                            </button>
                        ` : `
                            <div class="alert alert-info">
                                <i class="fas fa-info-circle"></i>
                                Invoice akan dibuat setelah Anda menyimpan dan mengkonfirmasi tagihan.
                            </div>
                        `}
                    </div>
                </div>
            </div>

            <script>
                window.printInvoice = function() {
                    // In production, this would call the print invoice API
                    window.showToast('error', 'Fungsi cetak invoice akan diimplementasikan pada integrasi backend');
                };
            </script>
        `;
    },

    /**
     * Save billing data
     */
    async save(state) {
        try {
            const data = {
                items: this.collectBillingItemsData(),
                discount_type: document.querySelector('[name="discount_type"]')?.value || 'none',
                discount_value: parseFloat(document.querySelector('[name="discount_value"]')?.value) || 0,
                tax_rate: parseFloat(document.querySelector('[name="tax_rate"]')?.value) || 0,
                payment_status: document.querySelector('[name="payment_status"]')?.value || 'unpaid',
                payment_method: document.querySelector('[name="payment_method"]')?.value || '',
                amount_paid: parseFloat(document.querySelector('[name="amount_paid"]')?.value) || 0,
                payment_date: document.querySelector('[name="payment_date"]')?.value || '',
                payment_notes: document.querySelector('[name="payment_notes"]')?.value || ''
            };

            // Calculate totals
            const subtotal = this.calculateSubtotal(data.items);
            let discount = 0;
            if (data.discount_type === 'percentage') {
                discount = (subtotal * data.discount_value) / 100;
            } else if (data.discount_type === 'fixed') {
                discount = data.discount_value;
            }

            const afterDiscount = subtotal - discount;
            const tax = (afterDiscount * data.tax_rate) / 100;
            const grandTotal = afterDiscount + tax;

            data.subtotal = subtotal;
            data.discount_amount = discount;
            data.tax_amount = tax;
            data.grand_total = grandTotal;
            data.balance = grandTotal - data.amount_paid;

            console.log('[Billing] Saving data:', data);

            // Validation: At least one item required
            if (!data.items || data.items.length === 0) {
                throw new Error('Minimal satu item tagihan harus diisi');
            }

            // In production, this would call the API
            // const response = await apiClient.saveBilling(state.currentMrId, data);

            return {
                success: true,
                data: data
            };

        } catch (error) {
            console.error('[Billing] Save failed:', error);
            return {
                success: false,
                error: error.message
            };
        }
    },

    /**
     * Collect Billing Items data
     */
    collectBillingItemsData() {
        const items = [];
        document.querySelectorAll('.billing-item-row').forEach(row => {
            const index = row.dataset.index;
            const category = document.querySelector(`[name="billing_items[${index}][category]"]`)?.value;
            const description = document.querySelector(`[name="billing_items[${index}][description]"]`)?.value;
            const quantity = parseFloat(document.querySelector(`[name="billing_items[${index}][quantity]"]`)?.value) || 1;
            const price = parseFloat(document.querySelector(`[name="billing_items[${index}][price]"]`)?.value) || 0;

            if (description) {
                items.push({
                    category: category,
                    description: description,
                    quantity: quantity,
                    price: price,
                    subtotal: quantity * price
                });
            }
        });

        return items;
    },

    /**
     * Render old Obstetri format (read-only with confirmation)
     */
    async renderObstetriFormat(state) {
        // Load billing data from API
        let billing = { items: [], status: 'draft' };
        let additionalBillings = [];
        const mrId = state.recordData?.mrId || state.recordData?.mr_id || state.currentMrId;

        try {
            if (mrId) {
                const token = window.getToken?.();
                if (token) {
                    const response = await fetch(`/api/sunday-clinic/billing/${mrId}`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    });

                    if (response.ok) {
                        const result = await response.json();
                        if (result.success && result.data) {
                            billing = result.data;
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[Billing] Failed to load billing data:', error);
        }

        const items = billing.items || [];
        const status = billing.status || 'draft';
        const hasPendingPayment = !!billing.has_pending_payment;
        const canEditBilling = hasAccountPermission('billing.create')
            && status !== 'paid' && status !== 'cancelled' && !(status === 'confirmed' && hasPendingPayment);
        this.currentBilling = billing;
        this.patientName = state.patientData?.fullName || state.patientData?.full_name || state.patientData?.name || billing.patient_name || '-';

        if (status === 'paid' && mrId) {
            try {
                const token = getAdditionalBillingToken();
                if (token) {
                    const response = await fetch(`/api/sunday-clinic/billing/${mrId}/additional`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    const result = await response.json().catch(() => ({}));
                    if (response.ok && result.success && Array.isArray(result.data)) {
                        additionalBillings = result.data;
                        saldoUsableIdr = Math.max(0, Math.trunc(Number(result.saldo_usable_idr) || 0));
                    } else if (!response.ok) {
                        throw new Error(result.message || 'Gagal memuat tagihan tambahan.');
                    }
                }
            } catch (error) {
                console.error('[Billing] Failed to load additional billing data:', error);
            }
        }
        this.additionalBillings = additionalBillings;
        this.returnData = null;
        this.returnError = null;
        if (status === 'paid' && mrId) {
            try {
                const response = await fetch(`/api/sunday-clinic/billing/${encodeURIComponent(mrId)}/returns`, {
                    headers: { 'Authorization': `Bearer ${getAdditionalBillingToken()}` }, cache: 'no-store'
                });
                const result = await response.json();
                if (!response.ok || !result.success || !Array.isArray(result.data?.invoices)) throw new Error(result.message || 'Gagal memuat data retur.');
                this.returnData = result.data;
            } catch (error) { this.returnError = error.message; }
        }

        const escapeHtml = (str) => {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        };

        const formatRupiahLocal = (amount) => {
            const number = Math.round(amount || 0);
            return 'Rp ' + number.toLocaleString('id-ID', { maximumFractionDigits: 0 });
        };

        // Calculate total
        let subtotal = 0;
        const itemsHtml = items.map(item => {
            const itemTotal = (item.quantity || 1) * (item.price || 0);
            subtotal += itemTotal;

            // Show delete button for editable obat items.
            const showDeleteBtn = item.item_type === 'obat' && canEditBilling && hasAccountPermission('billing.reset');
            const deleteBtn = showDeleteBtn
                ? `<button type="button" class="btn btn-sm btn-outline-danger ml-2 delete-obat-btn"
                           data-item-id="${item.id}"
                           data-item-name="${escapeHtml(item.item_name)}"
                           title="Hapus obat ini">
                       <i class="fas fa-times"></i>
                   </button>`
                : '';

            return `
                <tr data-item-id="${item.id}">
                    <td data-label="Item">
                        ${escapeHtml(item.item_name)}
                        ${deleteBtn}
                    </td>
                    <td data-label="Qty" class="text-center">${item.quantity || 1}</td>
                    <td data-label="Harga" class="text-right">${formatRupiahLocal(item.price)}</td>
                    <td data-label="Total" class="text-right font-weight-bold">${formatRupiahLocal(itemTotal)}</td>
                </tr>
            `;
        }).join('');

        // Status badge + who confirmed
        const confirmedBy = billing.confirmed_by || '';
        const confirmedAt = billing.confirmed_at ? DibyaDateTime.dateTime(new Date(billing.confirmed_at), { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
        const lastModifiedBy = billing.last_modified_by || '';
        const lastModifiedAt = billing.last_modified_at ? formatDateTime(billing.last_modified_at) : '';
        let statusBadge = '<span class="badge badge-warning">Draft</span>';
        if (status === 'confirmed') {
            statusBadge = `<span class="badge badge-success">Dikonfirmasi</span>`;
        } else if (status === 'paid') {
            statusBadge = `<span class="badge badge-primary">Lunas</span>`;
        } else if (status === 'cancelled') {
            statusBadge = `<span class="badge badge-danger">Dibatalkan</span>`;
        }
        const confirmedByHtml = (status === 'confirmed' || status === 'paid') && confirmedBy
            ? `<div class="sc-billing-meta sc-billing-meta-confirmed">
                   <i class="fas fa-user-check text-success mr-1"></i>
                   <strong>Dikonfirmasi oleh: ${escapeHtml(confirmedBy)}</strong>
                   ${confirmedAt ? `<span class="text-muted ml-2">${confirmedAt}</span>` : ''}
               </div>`
            : '';
        const lastModifiedHtml = (lastModifiedBy || lastModifiedAt)
            ? `<div class="sc-billing-meta sc-billing-meta-modified">
                   <i class="fas fa-history text-muted mr-1"></i>
                   <strong>Terakhir diubah: ${escapeHtml(lastModifiedBy || 'Staff')}</strong>
                   ${lastModifiedAt ? `<span class="text-muted ml-2">${lastModifiedAt}</span>` : ''}
               </div>`
            : '';
        const cancellationHtml = status === 'cancelled'
            ? `<div class="sc-billing-meta sc-billing-meta-cancelled text-danger">
                   <i class="fas fa-ban mr-1"></i><strong>Invoice dibatalkan</strong>
                   <span class="d-block">Alasan: ${escapeHtml(billing.cancellation_reason || '-')}</span>
                   <span class="d-block">Oleh: ${escapeHtml(billing.cancelled_by_name || billing.cancelled_by || '-')} ${escapeHtml(formatDateTime(billing.cancelled_at))}</span>
               </div>`
            : '';
        const cancelButtonHtml = canCancelBilling(billing)
            ? `<button type="button" class="btn btn-outline-danger btn-sm flex-fill" id="btn-cancel-billing"><i class="fas fa-ban mr-1"></i>Batalkan Invoice</button>`
            : '';
        const historyButtonHtml = billing.id
            ? `<button type="button" class="btn btn-outline-secondary btn-sm flex-fill sc-billing-history-action" id="btn-billing-audit-history">
                   <i class="fas fa-history mr-1"></i>Riwayat Perubahan
               </button>`
            : '';

        // Bayar di muka (Tahap 2): live prepay saldo that pays this bill (server: CheckupPrepayCoverage).
        const prepay = billing.prepay || {};
        const prepayInfo = {
            live: Number(prepay.live_balance_idr) || 0,
            deduct: Number(prepay.deduct_idr) || 0,
            remaining: Number(prepay.remaining_due_idr) || 0
        };
        const prepayPreview = status === 'confirmed' && prepay.mode === 'preview' && prepayInfo.deduct > 0;
        const prepayUsed = status === 'paid' && prepay.mode === 'used' && prepayInfo.deduct > 0;
        const prepayHtml = prepayPreview
            ? `<div class="alert alert-info py-2 px-3 mb-2 sc-billing-prepay">
                   <i class="fas fa-wallet mr-1"></i>Saldo di muka ${formatRupiahLocal(prepayInfo.live)} → dipotong ${formatRupiahLocal(prepayInfo.deduct)} · <strong>Sisa dibayar ${formatRupiahLocal(prepayInfo.remaining)}</strong>
               </div>`
            : prepayUsed
                ? `<div class="alert alert-light border py-2 px-3 mb-2 sc-billing-prepay">
                       <i class="fas fa-wallet mr-1"></i>${paidSplitParts(prepayInfo.deduct, prepayInfo.remaining, billing.va_payment)
                           .map(part => `${escapeHtml(part.label)} ${formatRupiahLocal(part.amount)}`).join(' · ')}
                   </div>`
                : '';
        // VA from the patient portal (Bayar tagihan): newest order of this visit; every value is escaped.
        const vaOrder = billing.va_payment || null;
        const vaTime = (value) => {
            if (!value) return '';
            const date = new Date(value);
            if (Number.isNaN(date.getTime())) return '';
            // Same "HH.MM" WIB format as the portal status line (wibTime).
            return wibTime(date);
        };
        let vaHtml = '';
        // Patient's choice / open online payment / paid online (one line; QR while a QRIS is open).
        // A confirmed bill already paid online keeps only the vaHtml warning below (no duplicate line).
        const portalStatusHtml = status === 'confirmed' && vaOrder && vaOrder.status === 'paid'
            ? ''
            : renderBillPortalStatus(billing);
        if (vaOrder && vaOrder.status === 'pending') {
            vaHtml = `<div class="small text-muted mb-2 sc-billing-va">${escapeHtml(billPaymentMethodName(vaOrder))} dibuat ${escapeHtml(vaTime(vaOrder.created_at))}, menunggu pembayaran Rp${escapeHtml((Math.round(Number(vaOrder.amount_idr) || 0)).toLocaleString('id-ID', { maximumFractionDigits: 0 }))}</div>`;
        } else if (vaOrder && vaOrder.status === 'paid') {
            const methodName = escapeHtml(billPaymentMethodName(vaOrder)); // "VA BNI", "QRIS", "OVO"
            const paidTime = escapeHtml(vaTime(vaOrder.paid_at));
            if (status === 'paid' && vaOrder.bill_paid_by_va === true) {
                // Shown by portalStatusHtml: "Lunas otomatis, dibayar online (...) HH.MM".
                vaHtml = '';
            } else if (status === 'paid') {
                // The bill was already lunas when the VA money arrived: it stays in the patient's saldo.
                const vaAmount = escapeHtml((Math.round(Number(vaOrder.amount_idr) || 0)).toLocaleString('id-ID', { maximumFractionDigits: 0 }));
                vaHtml = `<div class="small text-warning mb-2 sc-billing-va"${BILL_WARNING_STYLE}>${methodName} dibayar ${paidTime} setelah tagihan lunas — Rp${vaAmount} masuk saldo pasien</div>`;
            } else {
                vaHtml = `<div class="small text-warning mb-2 sc-billing-va"${BILL_WARNING_STYLE}>${methodName} dibayar ${paidTime} — masuk saldo. Pakai "Pasien mengganti pembayaran", lalu Tandai Lunas.</div>`;
            }
        }
        const markPaidLabel = prepayPreview ? `Tandai Lunas (sisa ${formatRupiahLocal(prepayInfo.remaining)})` : 'Tandai Lunas';
        // The main button follows the patient's choice; note + "Pasien mengganti pembayaran" go under the status line.
        const mainPayAction = status === 'confirmed' ? billPaymentAction(billing, prepayPreview ? prepayInfo : {}) : null;
        const mainPayNoteHtml = mainPayAction && hasAccountPermission('billing.process_payment')
            ? renderPaymentNote(mainPayAction, 'data-switch-pay-main="1"')
            : '';

        // Action buttons
        let actionsHtml = '';
        if (status === 'draft') {
            actionsHtml = `
                <div class="d-flex flex-wrap align-items-center sc-billing-actions" style="gap:6px;">
                    ${hasAccountPermission('billing.finalize') ? `<button type="button" class="btn btn-primary btn-sm flex-fill" id="btn-confirm-billing" data-tour="staff-bill-confirm">
                        <i class="fas fa-check mr-1"></i>Konfirmasi Tagihan
                    </button>` : ''}
                    ${cancelButtonHtml}
                    ${hasAccountPermission('billing.export') ? `<button type="button" class="btn btn-secondary btn-sm flex-fill" id="btn-print-etiket" disabled>
                        <i class="fas fa-tag mr-1"></i>Cetak Etiket
                    </button>
                    <button type="button" class="btn btn-secondary btn-sm flex-fill" id="btn-print-invoice" data-tour="staff-bill-print" disabled>
                        <i class="fas fa-receipt mr-1"></i>Cetak Invoice
                    </button>` : ''}
                    ${historyButtonHtml}
                </div>`;
        } else if (status === 'confirmed') {
            actionsHtml = `
                <div class="d-flex flex-wrap align-items-center sc-billing-actions" style="gap:6px;">
                    ${hasAccountPermission('billing.process_payment') ? (mainPayAction && !mainPayAction.enabled
                        ? `<button type="button" class="btn btn-secondary btn-sm flex-fill" id="btn-mark-paid-waiting" data-tour="staff-bill-mark-paid" disabled>
                        <i class="fas fa-hourglass-half mr-1"></i>${escapeHtml(mainPayAction.label)}
                    </button>`
                        : `<button type="button" class="btn btn-primary btn-sm flex-fill" id="btn-mark-paid" data-tour="staff-bill-mark-paid" data-expected-prepay="${prepayPreview ? prepayInfo.deduct : 0}" data-label="${escapeHtml(markPaidLabel)}">
                        <i class="fas fa-money-bill-wave mr-1"></i>${escapeHtml(markPaidLabel)}
                    </button>`) : ''}
                    ${cancelButtonHtml}
                    ${hasAccountPermission('billing.export') ? `<button type="button" class="btn btn-success btn-sm flex-fill" id="btn-print-etiket">
                        <i class="fas fa-tag mr-1"></i>Cetak Etiket
                    </button>
                    <button type="button" class="btn btn-success btn-sm flex-fill" id="btn-print-invoice" data-tour="staff-bill-print">
                        <i class="fas fa-receipt mr-1"></i>Cetak Invoice
                    </button>` : ''}
                    ${historyButtonHtml}
                    ${billing.printed_at ? '<span class="small text-muted align-self-center sc-billing-printed-state">Telah dicetak</span>' : ''}
                </div>`;
        } else if (status === 'paid') {
            actionsHtml = `
                <div class="d-flex flex-wrap align-items-center sc-billing-actions" style="gap:6px;">
                    <span class="badge badge-lg badge-primary align-self-center sc-billing-paid-state">
                        <i class="fas fa-check-circle mr-1"></i>Sudah Lunas
                    </span>
                    ${hasAccountPermission('billing.export') ? `<button type="button" class="btn btn-success btn-sm flex-fill" id="btn-print-etiket">
                        <i class="fas fa-tag mr-1"></i>Cetak Etiket
                    </button>
                    <button type="button" class="btn btn-success btn-sm flex-fill" id="btn-print-invoice" data-tour="staff-bill-print">
                        <i class="fas fa-receipt mr-1"></i>Cetak Invoice
                    </button>` : ''}
                    ${historyButtonHtml}
                    ${billing.printed_at ? '<span class="small text-muted align-self-center sc-billing-printed-state">Telah dicetak</span>' : ''}
                </div>`;
        } else if (status === 'cancelled') {
            actionsHtml = `
                <div class="d-flex flex-wrap align-items-center sc-billing-actions" style="gap:6px;">
                    ${hasAccountPermission('billing.export') ? `<button type="button" class="btn btn-success btn-sm flex-fill" id="btn-print-invoice">
                        <i class="fas fa-receipt mr-1"></i>Cetak Invoice Batal
                    </button>` : ''}
                    ${historyButtonHtml}
                </div>`;
        }

        // Admin items (admin fee, surat, buku) follow the active ADMINISTRATIF tindakan.
        let adminItems = [];
        let adminCatalogError = '';
        try {
            adminItems = await loadAdministratifCatalog();
        } catch (error) {
            console.error('[Billing] Failed to load administratif catalog:', error);
            adminCatalogError = error.message || 'Gagal memuat daftar biaya administratif.';
        }
        const catalogCodes = new Set(adminItems.map(item => item.code));
        // An item already on the bill whose tindakan is now inactive stays visible, so it can be unticked.
        items
            .filter(item => item.item_type === 'tindakan' && item.item_code && !catalogCodes.has(item.item_code)
                && (/^S0[1-4]$/.test(item.item_code) || item.item_data?.category === 'ADMINISTRATIF'))
            .forEach(item => {
                catalogCodes.add(item.item_code);
                adminItems.push({ code: item.item_code, name: item.item_name, price: Number(item.price || 0) });
            });
        const existingAdminCodes = items
            .filter(item => item.item_type === 'tindakan' && item.item_code && catalogCodes.has(item.item_code))
            .map(item => item.item_code);

        const adminCheckboxesHtml = adminItems.map(item => {
            const isChecked = existingAdminCodes.includes(item.code);
            return `
                <div class="col-md-6 col-lg-3 mb-2 sc-billing-admin-column">
                    <div class="custom-control custom-checkbox sc-billing-admin-option">
                        <input type="checkbox" class="custom-control-input admin-item-checkbox"
                               id="admin-${item.code}"
                               data-code="${item.code}"
                               data-name="${escapeHtml(item.name)}"
                               data-price="${item.price}"
                               ${isChecked ? 'checked' : ''}
                               ${!canEditBilling ? 'disabled' : ''}>
                        <label class="custom-control-label" for="admin-${item.code}">
                            ${escapeHtml(item.name)}
                            <small class="text-muted d-block">${formatRupiahLocal(item.price)}</small>
                        </label>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <div class="sc-section sc-billing-section">
                <div class="sc-section-header">
                    <h3>Tagihan & Pembayaran</h3>
                </div>
                <div class="sc-card sc-billing-card">
                    <!-- Admin Items Section -->
                    <div class="mb-4 sc-billing-admin-section">
                        <h6 class="text-primary mb-3">
                            <i class="fas fa-clipboard-list mr-2"></i>Biaya Administratif
                        </h6>
                        <div class="row sc-billing-admin-grid">
                            ${adminCheckboxesHtml}
                        </div>
                        ${adminCatalogError ? `<small class="text-danger d-block mb-1"><i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(adminCatalogError)} Muat ulang halaman.</small>` : ''}
                        ${status === 'confirmed' && hasPendingPayment ? `<small class="text-warning"${BILL_WARNING_STYLE}><i class="fas fa-lock mr-1"></i>Ada pembayaran online pending. Batalkan link pembayaran terlebih dahulu sebelum mengubah tagihan.</small>` : ''}
                        ${status === 'confirmed' && !hasPendingPayment ? '<small class="text-info"><i class="fas fa-edit mr-1"></i>Tagihan sudah dikonfirmasi. Perubahan akan dicatat di riwayat.</small>' : ''}
                        ${status === 'paid' ? '<small class="text-muted"><i class="fas fa-lock mr-1"></i>Tagihan sudah dibayar.</small>' : ''}
                        ${status === 'cancelled' ? '<small class="text-muted"><i class="fas fa-lock mr-1"></i>Invoice dibatalkan. Rincian asli hanya dapat dilihat.</small>' : ''}
                    </div>

                    <hr>

                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <h5 class="mb-0">Rincian Tagihan</h5>
                        ${statusBadge}
                    </div>

                    <div class="sc-billing-table-wrap">
                    <table class="table table-bordered sc-billing-table">
                        <thead class="thead-light">
                            <tr>
                                <th>Item</th>
                                <th width="10%" class="text-center">Qty</th>
                                <th width="20%" class="text-right">Harga</th>
                                <th width="20%" class="text-right">Total</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${itemsHtml || '<tr><td colspan="4" class="text-center text-muted">Belum ada item tagihan. Item akan muncul setelah Planning disimpan.</td></tr>'}
                            ${itemsHtml ? `
                            <tr class="table-active font-weight-bold sc-billing-total-row">
                                <td colspan="3" class="text-right">GRAND TOTAL</td>
                                <td data-label="Total" class="text-right">${formatRupiahLocal(status === 'cancelled' ? (billing.total ?? subtotal) : subtotal)}</td>
                            </tr>
                            ` : ''}
                        </tbody>
                    </table>
                    </div>

                    ${prepayHtml}
                    <div class="sc-billing-main-status">${portalStatusHtml}${mainPayNoteHtml}</div>
                    ${vaHtml}

                    <div class="sc-billing-meta-stack">
                        ${confirmedByHtml}
                        ${lastModifiedHtml}
                        ${cancellationHtml}
                    </div>

                    <div class="mt-3">
                        ${actionsHtml}
                        <div class="sc-billing-tour-link"></div>
                    </div>

                    ${status === 'paid' ? renderAdditionalBillingPanel(additionalBillings) : ''}
                    ${status === 'paid' ? renderBillingReturns(this.returnData, this.returnError) : ''}
                </div>
            </div>
        `;
    },

    /**
     * Setup event handlers after render
     */
    async afterRender(state) {
        // Setup billing button handlers
        setTimeout(() => {
            hydrateBillQrisImages(document.querySelector('.sc-billing-section'));
            attachStaffBillTour();
            bindBillingReturns(this.returnData, state.recordData?.mrId || state.recordData?.mr_id || state.currentMrId);
            const additionalBillingsById = new Map(
                (this.additionalBillings || []).map(billing => [Number(billing.id), billing])
            );
            const createAdditionalBillingButton = document.getElementById('btn-create-additional-billing');
            if (createAdditionalBillingButton) {
                createAdditionalBillingButton.addEventListener('click', () => openAdditionalBillingEditor());
            }
            document.getElementById('btn-cancel-billing')?.addEventListener('click', () => {
                openBillingCancellationModal(this.currentBilling, this.patientName);
            });
            document.querySelectorAll('[data-additional-billing-action]').forEach(button => {
                button.addEventListener('click', async () => {
                    const billing = additionalBillingsById.get(Number(button.dataset.additionalBillingId));
                    if (!billing) {
                        window.showError?.('Tagihan tambahan tidak ditemukan. Muat ulang halaman.');
                        return;
                    }
                    if (button.dataset.additionalBillingAction === 'cancel') {
                        openBillingCancellationModal(billing, this.patientName, true);
                    } else {
                        await runAdditionalBillingAction(button.dataset.additionalBillingAction, billing);
                    }
                });
            });

            // 0. Admin item checkboxes
            const adminCheckboxes = document.querySelectorAll('.admin-item-checkbox');
            adminCheckboxes.forEach(checkbox => {
                checkbox.addEventListener('change', async function() {
                    const code = this.dataset.code;
                    const name = this.dataset.name;
                    const price = parseFloat(this.dataset.price);
                    const isChecked = this.checked;

                    try {
                        const token = window.getToken?.();
                        if (!token) return;

                        const mrId = window.routeMrSlug;
                        if (!mrId) {
                            window.showToast('error', 'MR ID tidak ditemukan');
                            return;
                        }

                        // Disable checkbox during request
                        this.disabled = true;

                        if (isChecked) {
                            // Add admin item to billing
                            // First fetch existing items
                            let existingItems = [];
                            const fetchResponse = await fetch(`/api/sunday-clinic/billing/${mrId}`, {
                                method: 'GET',
                                headers: { 'Authorization': `Bearer ${token}` }
                            });

                            if (fetchResponse.ok) {
                                const billingData = await fetchResponse.json();
                                if (billingData.data && billingData.data.items) {
                                    existingItems = billingData.data.items.map(item => ({
                                        item_type: item.item_type,
                                        item_code: item.item_code,
                                        item_name: item.item_name,
                                        quantity: item.quantity,
                                        item_data: item.item_data
                                    }));
                                }
                            }

                            // Add new admin item
                            existingItems.push({
                                item_type: 'tindakan',
                                item_code: code,
                                item_name: name,
                                quantity: 1
                            });

                            // Save all items
                            const response = await fetch(`/api/sunday-clinic/billing/${mrId}`, {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'Authorization': `Bearer ${token}`
                                },
                                body: JSON.stringify({ items: existingItems })
                            });

                            if (!response.ok) {
                                throw new Error('Gagal menambahkan item');
                            }

                            if (window.showSuccess) {
                                window.showSuccess(`${name} ditambahkan ke tagihan`);
                            }
                        } else {
                            // Remove admin item from billing
                            const response = await fetch(`/api/sunday-clinic/billing/${mrId}/items/code/${code}`, {
                                method: 'DELETE',
                                headers: {
                                    'Authorization': `Bearer ${token}`,
                                    'Content-Type': 'application/json'
                                }
                            });

                            if (!response.ok) {
                                throw new Error('Gagal menghapus item');
                            }

                            if (window.showSuccess) {
                                window.showSuccess(`${name} dihapus dari tagihan`);
                            }
                        }

                        // Reload billing section to show updated items
                        if (window.handleSectionChange) {
                            window.handleSectionChange('billing', { pushHistory: false });
                        }

                    } catch (error) {
                        console.error('Error updating admin item:', error);
                        // Revert checkbox state
                        this.checked = !isChecked;
                        this.disabled = false;
                        if (window.showError) {
                            window.showError(error.message || 'Gagal mengubah item');
                        }
                    }
                });
            });

            // 0b. Individual obat delete buttons
            const deleteObatBtns = document.querySelectorAll('.delete-obat-btn');
            deleteObatBtns.forEach(btn => {
                btn.addEventListener('click', async function() {
                    const itemId = this.dataset.itemId;
                    const itemName = this.dataset.itemName;

                    if (!confirm(`Hapus obat "${itemName}" dari tagihan?`)) {
                        return;
                    }

                    try {
                        const token = window.getToken?.();
                        if (!token) return;

                        const mrId = window.routeMrSlug;
                        if (!mrId) {
                            window.showToast('error', 'MR ID tidak ditemukan');
                            return;
                        }

                        // Disable button during request
                        this.disabled = true;
                        this.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

                        const response = await fetch(`/api/sunday-clinic/billing/${mrId}/items/id/${itemId}`, {
                            method: 'DELETE',
                            headers: {
                                'Authorization': `Bearer ${token}`,
                                'Content-Type': 'application/json'
                            }
                        });

                        if (!response.ok) {
                            const errorData = await response.json().catch(() => ({}));
                            throw new Error(errorData.message || 'Gagal menghapus obat');
                        }

                        const result = await response.json();

                        if (window.showSuccess) {
                            window.showSuccess(result.message || 'Obat berhasil dihapus');
                        }

                        // NOTE: No longer need to touch textarea - it's only for custom entries now
                        // Billing items are shown in the item list, not textarea

                        // Refresh terapi items list in Planning if container exists
                        if (document.getElementById('terapi-items-container') && window.renderTerapiItemsList) {
                            window.renderTerapiItemsList();
                        }

                        // Refresh tindakan items list in Planning if container exists
                        if (document.getElementById('tindakan-items-container') && window.renderTindakanItemsList) {
                            window.renderTindakanItemsList();
                        }

                        // Reload billing section to show updated items
                        if (window.handleSectionChange) {
                            window.handleSectionChange('billing', { pushHistory: false });
                        }

                    } catch (error) {
                        console.error('Error deleting obat:', error);
                        if (window.showError) {
                            window.showError(error.message || 'Gagal menghapus obat');
                        }
                        // Re-enable button on error
                        this.disabled = false;
                        this.innerHTML = '<i class="fas fa-times"></i>';
                    }
                });
            });

            // 1. Confirm billing button (all staff)
                    const confirmBtn = document.getElementById('btn-confirm-billing');
                    if (confirmBtn) {
                        confirmBtn.addEventListener('click', async function() {
                            try {
                                const token = window.getToken?.();
                                if (!token) return;

                                const mrId = window.routeMrSlug;
                                if (!mrId) {
                                    window.showToast('error', 'MR ID tidak ditemukan');
                                    return;
                                }

                                const response = await fetch(`/api/sunday-clinic/billing/${mrId}/confirm`, {
                                    method: 'POST',
                                    headers: {
                                        'Authorization': `Bearer ${token}`,
                                        'Content-Type': 'application/json'
                                    }
                                });

                                if (!response.ok) {
                                    const error = await response.json();
                                    throw new Error(error.message || 'Gagal mengkonfirmasi tagihan');
                                }

                                const result = await response.json();

                                if (window.showSuccess) {
                                    window.showSuccess(result.portal_sent === true ? CONFIRM_SENT_TOAST : 'Tagihan berhasil dikonfirmasi!');
                                }

                                // Backend will broadcast via Socket.IO
                                console.log('[Billing] Billing confirmed, server will broadcast to all users');

                                // Reload billing section
                                if (window.handleSectionChange) {
                                    window.handleSectionChange('billing', { pushHistory: false });
                                }
                            } catch (error) {
                                console.error('Error confirming billing:', error);
                                if (window.showError) {
                                    window.showError(error.message || 'Gagal mengkonfirmasi tagihan');
                                } else {
                                    window.showToast('error', error.message || 'Gagal mengkonfirmasi tagihan');
                                }
                            }
                        });
                    }

                    // 2. Print etiket button
                    const etiketBtn = document.getElementById('btn-print-etiket');
                    if (etiketBtn) {
                        etiketBtn.addEventListener('click', async function() {
                            if (this.disabled) return;
                            try {
                                const token = window.getToken?.();
                                const mrId = window.routeMrSlug;

                                const response = await fetch(`/api/sunday-clinic/billing/${mrId}/print-etiket`, {
                                    method: 'POST',
                                    headers: {
                                        'Authorization': `Bearer ${token}`,
                                        'Content-Type': 'application/json'
                                    }
                                });

                                if (!response.ok) throw new Error('Gagal mencetak etiket');

                                const data = await response.json();
                                if (data.success && data.downloadUrl) {
                                    // Open download URL in new tab
                                    window.open(data.downloadUrl, '_blank');
                                } else {
                                    throw new Error(data.message || 'Gagal mencetak etiket');
                                }

                                if (window.showSuccess) {
                                    window.showSuccess('Etiket berhasil dicetak!');
                                }

                                // Reload to update printed status
                                setTimeout(() => {
                                    if (window.handleSectionChange) {
                                        window.handleSectionChange('billing', { pushHistory: false });
                                    }
                                }, 1000);
                            } catch (error) {
                                console.error('Error printing etiket:', error);
                                if (window.showError) {
                                    window.showError(error.message);
                                }
                            }
                        });
                    }

                    // 3. Print invoice button
                    const invoiceBtn = document.getElementById('btn-print-invoice');
                    if (invoiceBtn) {
                        invoiceBtn.addEventListener('click', async function() {
                            if (this.disabled) return;

                            try {
                                const token = window.getToken?.();
                                const mrId = window.routeMrSlug;

                                const response = await fetch(`/api/sunday-clinic/billing/${mrId}/print-invoice`, {
                                    method: 'POST',
                                    headers: {
                                        'Authorization': `Bearer ${token}`,
                                        'Content-Type': 'application/json'
                                    }
                                });

                                if (!response.ok) throw new Error('Gagal mencetak invoice');

                                const data = await response.json();
                                if (data.success && data.downloadUrl) {
                                    // Open download URL in new tab
                                    window.open(data.downloadUrl, '_blank');
                                } else {
                                    throw new Error(data.message || 'Gagal mencetak invoice');
                                }

                                if (window.showSuccess) {
                                    // portal_sent only on the print that sent the bill to the patient's portal.
                                    window.showSuccess(data.portal_sent === true ? PORTAL_SENT_TOAST : 'Invoice berhasil dicetak!');
                                }

                                // Reload to update printed status
                                setTimeout(() => {
                                    if (window.handleSectionChange) {
                                        window.handleSectionChange('billing', { pushHistory: false });
                                    }
                                }, 1000);
                            } catch (error) {
                                console.error('Error printing invoice:', error);
                                if (window.showError) {
                                    window.showError(error.message);
                                }
                            }
                        });
                    }

                    // 4. Billing audit history
                    const auditHistoryBtn = document.getElementById('btn-billing-audit-history');
                    if (auditHistoryBtn && auditHistoryBtn.dataset.bound !== '1') {
                        auditHistoryBtn.dataset.bound = '1';
                        auditHistoryBtn.addEventListener('click', async function() {
                            const token = window.getToken?.();
                            const mrId = window.routeMrSlug;

                            if (!token || !mrId) {
                                window.showToast?.('error', 'MR ID tidak ditemukan');
                                return;
                            }

                            let modal = document.getElementById('billing-audit-modal');
                            if (!modal) {
                                document.body.insertAdjacentHTML('beforeend', `
                                    <div class="modal fade" id="billing-audit-modal" tabindex="-1" role="dialog" aria-labelledby="billingAuditModalLabel" aria-hidden="true">
                                        <div class="modal-dialog modal-lg" role="document">
                                            <div class="modal-content">
                                                <div class="modal-header">
                                                    <h5 class="modal-title" id="billingAuditModalLabel">
                                                        <i class="fas fa-history mr-2"></i>Riwayat Perubahan Tagihan
                                                    </h5>
                                                    <button type="button" class="close" data-dismiss="modal" aria-label="Close">
                                                        <span aria-hidden="true">&times;</span>
                                                    </button>
                                                </div>
                                                <div class="modal-body" id="billing-audit-modal-content"></div>
                                                <div class="modal-footer">
                                                    <button type="button" class="btn btn-secondary" data-dismiss="modal">Tutup</button>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                `);
                                modal = document.getElementById('billing-audit-modal');
                            }

                            const content = document.getElementById('billing-audit-modal-content');
                            content.innerHTML = '<div class="text-center text-muted py-3"><i class="fas fa-spinner fa-spin mr-1"></i>Memuat riwayat...</div>';

                            if (window.$ && window.$.fn && window.$.fn.modal) {
                                window.$(modal).modal('show');
                            } else {
                                modal.style.display = 'block';
                                modal.classList.add('show');
                            }

                            try {
                                const response = await fetch(`/api/sunday-clinic/billing/${mrId}/audit`, {
                                    headers: { 'Authorization': `Bearer ${token}` }
                                });

                                if (!response.ok) {
                                    const errorData = await response.json().catch(() => ({}));
                                    throw new Error(errorData.message || 'Gagal memuat riwayat perubahan');
                                }

                                const result = await response.json();
                                const history = Array.isArray(result.data) ? result.data : [];
                                const actionLabels = {
                                    billing_created: 'Tagihan dibuat',
                                    billing_saved: 'Tagihan disimpan',
                                    billing_confirmed: 'Tagihan dikonfirmasi',
                                    billing_cancelled: 'Invoice dibatalkan',
                                    item_added: 'Item ditambahkan',
                                    item_removed: 'Item dihapus',
                                    billing_marked_paid: 'Tagihan lunas'
                                };

                                if (history.length === 0) {
                                    content.innerHTML = '<div class="text-muted text-center py-3">Belum ada riwayat perubahan.</div>';
                                    return;
                                }

                                content.innerHTML = history.map(entry => `
                                    <div class="border-bottom py-2">
                                        <div class="d-flex justify-content-between align-items-start">
                                            <div>
                                                <strong>${escapeHtml(actionLabels[entry.action] || entry.action)}</strong>
                                                <div class="text-muted small">
                                                    ${escapeHtml(entry.actor_name || 'Staff')}
                                                    ${entry.actor_role ? `&middot; ${escapeHtml(entry.actor_role)}` : ''}
                                                </div>
                                            </div>
                                            <span class="text-muted small">${escapeHtml(formatDateTime(entry.created_at))}</span>
                                        </div>
                                        ${entry.summary ? `<div class="mt-1">${escapeHtml(entry.summary)}</div>` : ''}
                                    </div>
                                `).join('');
                            } catch (error) {
                                console.error('Error loading billing audit history:', error);
                                content.innerHTML = `<div class="alert alert-danger mb-0">${escapeHtml(error.message || 'Gagal memuat riwayat perubahan')}</div>`;
                            }
                        });
                    }

                    // 4b. "Pasien mengganti pembayaran" (main bill)
                    const switchPayLink = document.querySelector('[data-switch-pay-main="1"]');
                    if (switchPayLink && switchPayLink.dataset.bound !== '1') {
                        switchPayLink.dataset.bound = '1';
                        switchPayLink.addEventListener('click', event => {
                            event.preventDefault();
                            switchBillToCash(window.routeMrSlug, null, billPaymentAction(this.currentBilling || {},
                                this.currentBilling && this.currentBilling.prepay && this.currentBilling.prepay.mode === 'preview'
                                    ? { deduct: this.currentBilling.prepay.deduct_idr, remaining: this.currentBilling.prepay.remaining_due_idr }
                                    : {}));
                        });
                    }

                    // 5. Mark as Paid button - deducts stock from inventory
                    const markPaidBtn = document.getElementById('btn-mark-paid');
                    if (markPaidBtn && markPaidBtn.dataset.bound !== '1') {
                        markPaidBtn.dataset.bound = '1';
                        markPaidBtn.addEventListener('click', async function() {

                            try {
                                const token = window.getToken?.();
                                if (!token) return;

                                const mrId = window.routeMrSlug;
                                if (!mrId) {
                                    window.showToast('error', 'MR ID tidak ditemukan');
                                    return;
                                }

                                // Disable button during request
                                this.disabled = true;
                                this.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Memproses...';

                                const response = await fetch(`/api/sunday-clinic/billing/${mrId}/mark-paid`, {
                                    method: 'POST',
                                    headers: {
                                        'Authorization': `Bearer ${token}`,
                                        'Content-Type': 'application/json'
                                    },
                                    // The saldo deduction the cashier saw; the server refuses (409) if it changed.
                                    body: JSON.stringify({ expected_prepay_idr: Number(this.dataset.expectedPrepay || 0) })
                                });

                                if (!response.ok) {
                                    const error = await response.json().catch(() => ({}));
                                    if (response.status === 409) {
                                        // Saldo or status changed since this page was drawn: show why, then redraw.
                                        if (window.showError) window.showError(error.message || 'Data tagihan berubah. Muat ulang tagihan.');
                                        else window.showToast?.('error', error.message || 'Data tagihan berubah. Muat ulang tagihan.');
                                        if (window.handleSectionChange) {
                                            window.handleSectionChange('billing', { pushHistory: false });
                                        }
                                        return;
                                    }
                                    throw new Error(error.message || 'Gagal menandai pembayaran');
                                }

                                const result = await response.json();
                                const paidPrepay = result.prepay || {};

                                if (window.showSuccess) {
                                    window.showSuccess(Number(paidPrepay.deduct_idr) > 0
                                        ? `Pembayaran berhasil dicatat! ${formatRupiah(paidPrepay.deduct_idr)} dari saldo, sisa ${formatRupiah(paidPrepay.remaining_due_idr)} diterima.`
                                        : 'Pembayaran berhasil dicatat! Stok obat telah dikurangi.');
                                }

                                // Reload billing section to show updated status
                                if (window.handleSectionChange) {
                                    window.handleSectionChange('billing', { pushHistory: false });
                                }
                            } catch (error) {
                                console.error('Error marking payment:', error);
                                // Re-enable button on error
                                this.disabled = false;
                                this.innerHTML = '<i class="fas fa-money-bill-wave mr-2"></i>' + escapeHtml(this.dataset.label || 'Tandai Lunas');

                                if (window.showError) {
                                    window.showError(error.message || 'Gagal menandai pembayaran');
                                } else {
                                    window.showToast('error', error.message || 'Gagal menandai pembayaran');
                                }
                            }
                        });
                    }
                }, 100);
    }
};
