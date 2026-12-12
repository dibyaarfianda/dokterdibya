const API_BASE = '/api/sunday-appointments';
const state = {
    appointments: [],
    isLoading: false,
    realtimeBound: false,
    realtimeRetryCount: 0
};

// Expose state globally for WebView onclick handlers
window._klinikPrivateState = state;

const clinics = [
    { key: 'weekend', prefix: 'weekend-clinic', dayOfWeek: 6, name: 'Weekend Clinic', practiceDate: null, appointments: [], loadFailed: false, elements: {} },
    { key: 'sunday', prefix: 'klinik-private', dayOfWeek: 0, name: 'Sunday Clinic', practiceDate: null, appointments: [], loadFailed: false, elements: {} }
];
// Walk-in bookings have no session or slot: they get their own card, loaded separately
// (GET /list?source=walk_in&from=today) and are registered in state.appointments so Periksa works.
const walkIn = { key: 'walk_in', prefix: 'walk-in', name: 'Walk-in', isWalkIn: true, appointments: [], loadFailed: false, elements: {} };
let hasInitialized = false;
let loadSequence = 0;

// Today as YYYY-MM-DD from local date parts (UTC conversion would shift the day in GMT+7).
function todayLocalDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// Walk-in card and booking modal markup, injected once (kept out of index-adminlte.html for its size budget).
const WALK_IN_CARD_HTML = `<div class="row" id="walk-in-card-row">
<div class="col-12">
<div class="card card-primary card-outline">
<div class="card-header d-flex justify-content-between align-items-center flex-wrap">
<div class="mb-2 mb-md-0">
<h3 class="card-title mb-1"><i class="fas nav-icon fa-walking mr-2"></i>Walk-in</h3>
<div class="text-muted small"><span id="walk-in-date-label">Mulai hari ini</span></div>
</div>
<div class="d-flex align-items-center flex-wrap">
<button type="button" class="btn btn-sm btn-success mr-2 d-none" id="walk-in-add-btn" onclick="window.openWalkInBookingModal && window.openWalkInBookingModal()">
<i class="fas fa-plus mr-1"></i>Booking Walk-in
</button>
<span class="badge badge-primary mr-3" id="walk-in-count">0 Pasien</span>
<button class="btn btn-sm btn-outline-primary" id="walk-in-refresh-btn">
<i class="fas fa-sync-alt mr-1"></i>Refresh
</button>
</div>
</div>
<div class="card-body no-padding">
<div id="walk-in-loading" class="text-center py-5 text-muted">
<i class="fas fa-spinner fa-spin fa-2x mb-2"></i>
<p class="mb-0">Memuat booking walk-in...</p>
</div>
<div id="walk-in-error" class="alert alert-danger m-3 d-none"></div>
<div id="walk-in-empty" class="text-center py-5 text-muted d-none">
<i class="fas fa-calendar-times fa-2x mb-2"></i>
<p class="mb-0">Belum ada booking walk-in</p>
</div>
<div id="walk-in-table-wrapper" class="table-responsive d-none">
<table class="table table-hover mb-0">
<thead class="thead-light">
<tr>
<th style="width: 13%;" class="text-center">Tanggal</th>
<th style="width: 20%;">Nama Pasien</th>
<th style="width: 6%;">Usia</th>
<th style="width: 10%;">Kategori</th>
<th style="width: 29%;">Alasan</th>
<th style="width: 10%;">Status</th>
<th style="width: 12%;" class="text-center">Aksi</th>
</tr>
</thead>
<tbody id="walk-in-tbody"></tbody>
</table>
</div>
</div>
</div>
</div>
</div>`;
const WALK_IN_MODAL_HTML = `<div class="modal fade" id="modal-walk-in-booking" tabindex="-1" role="dialog" aria-labelledby="walk-in-modal-title" aria-hidden="true">
<div class="modal-dialog modal-dialog-centered" role="document">
<div class="modal-content" style="max-height: 640px !important;">
<div class="modal-header">
<h5 class="modal-title" id="walk-in-modal-title"><i class="fas fa-walking mr-2"></i>Booking Walk-in</h5>
<button type="button" class="close" data-dismiss="modal" aria-label="Close">
<span aria-hidden="true">&times;</span>
</button>
</div>
<div class="modal-body" style="max-height: 480px !important; overflow-y: auto !important;">
<div class="form-group">
<label for="walk-in-patient-search">Pasien</label>
<div class="input-group">
<input type="text" id="walk-in-patient-search" class="form-control" placeholder="Nama, ID, atau nomor telepon" autocomplete="off">
<div class="input-group-append">
<button class="btn btn-outline-secondary" type="button" id="walk-in-patient-search-btn" onclick="window.searchWalkInPatient && window.searchWalkInPatient()">
<i class="fas fa-search"></i>
</button>
</div>
</div>
<div id="walk-in-patient-results" class="list-group mt-2" style="max-height: 200px !important; overflow-y: auto !important;"></div>
<div id="walk-in-selected-patient" class="alert alert-success py-2 mt-2 mb-0 d-none"></div>
<input type="hidden" id="walk-in-patient-id">
</div>
<div class="form-group">
<label for="walk-in-date">Tanggal</label>
<input type="date" id="walk-in-date" class="form-control">
</div>
<div class="form-group">
<label for="walk-in-category">Kategori</label>
<select id="walk-in-category" class="form-control">
<option value="obstetri">Obstetri</option>
<option value="gyn_repro">Ginekologi Reproduksi</option>
<option value="gyn_special">Ginekologi Khusus</option>
</select>
</div>
<div class="form-group mb-0">
<label for="walk-in-complaint">Keluhan (opsional)</label>
<textarea id="walk-in-complaint" class="form-control" rows="3" maxlength="1000"></textarea>
</div>
<div id="walk-in-modal-error" class="alert alert-danger mt-3 mb-0 d-none"></div>
</div>
<div class="modal-footer">
<button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
<button type="button" class="btn btn-primary" id="walk-in-save-btn" disabled onclick="window.saveWalkInBooking && window.saveWalkInBooking()">Simpan</button>
</div>
</div>
</div>
</div>`;

function injectWalkInMarkup() {
    if (typeof document === 'undefined') return;
    if (!document.getElementById('walk-in-card-row')) {
        const anchor = document.getElementById('klinik-private-card-row');
        if (anchor && typeof anchor.insertAdjacentHTML === 'function') {
            anchor.insertAdjacentHTML('afterend', WALK_IN_CARD_HTML);
        }
    }
    if (!document.getElementById('modal-walk-in-booking')) {
        const body = document.body;
        if (body && typeof body.insertAdjacentHTML === 'function') {
            body.insertAdjacentHTML('beforeend', WALK_IN_MODAL_HTML);
        }
    }
}

function syncStateAppointments() {
    state.appointments = [...clinics.flatMap(c => c.appointments), ...walkIn.appointments];
}

function ensureElements() {
    if (hasInitialized) return;
    injectWalkInMarkup();
    for (const clinic of clinics) {
        const suffixes = { cardRow: 'card-row', dateLabel: 'date-label', countBadge: 'count', refreshBtn: 'refresh-btn',
            loading: 'loading', tableWrapper: 'table-wrapper', tbody: 'tbody', emptyState: 'empty', errorBox: 'error' };
        for (const [key, suffix] of Object.entries(suffixes)) {
            clinic.elements[key] = document.getElementById(`${clinic.prefix}-${suffix}`);
        }
        clinic.elements.refreshBtn?.addEventListener('click', () => loadUpcomingAppointments({ force: true }));
    }
    const walkInSuffixes = { cardRow: 'card-row', dateLabel: 'date-label', countBadge: 'count', refreshBtn: 'refresh-btn',
        loading: 'loading', tableWrapper: 'table-wrapper', tbody: 'tbody', emptyState: 'empty', errorBox: 'error', addBtn: 'add-btn' };
    for (const [key, suffix] of Object.entries(walkInSuffixes)) {
        walkIn.elements[key] = document.getElementById(`${walkIn.prefix}-${suffix}`);
    }
    walkIn.elements.refreshBtn?.addEventListener('click', () => loadUpcomingAppointments({ force: true }));
    // Shown whenever the user may create bookings, even if the walk-in list fails to load.
    walkIn.elements.addBtn?.classList.toggle('d-none', !hasAccountPermission('online_queue.write'));
    hasInitialized = true;
}

function getToken() {
    const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');
    if (!token) {
        window.location.href = 'login.html';
    }
    return token;
}

function escapeHtml(value) {
    if (value === null || value === undefined) {
        return '';
    }
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function setLoading(clinic, isLoading) {
    const elements = clinic.elements;
    if (elements.loading) {
        elements.loading.classList.toggle('d-none', !isLoading);
    }
    if (!isLoading) {
        return;
    }
    if (elements.tableWrapper) {
        elements.tableWrapper.classList.add('d-none');
    }
    if (elements.emptyState) {
        elements.emptyState.classList.add('d-none');
    }
    if (elements.errorBox) {
        elements.errorBox.classList.add('d-none');
        elements.errorBox.textContent = '';
    }
}

function setError(clinic, message) {
    const elements = clinic.elements;
    if (!elements.errorBox) return;
    elements.errorBox.textContent = message || 'Terjadi kesalahan saat memuat data.';
    elements.errorBox.classList.remove('d-none');
    if (elements.tableWrapper) {
        elements.tableWrapper.classList.add('d-none');
    }
    if (elements.emptyState) {
        elements.emptyState.classList.add('d-none');
    }
}

function showTemporaryToast(message) {
    if (!message) return;
    const toast = document.createElement('div');
    toast.className = 'dashboard-toast error visible';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.classList.remove('visible');
        toast.addEventListener('transitionend', () => toast.remove(), { once: true });
    }, 3000);
}

function setupRealtimeUpdates() {
    if (state.realtimeBound) {
        return;
    }

    if (!window.socket) {
        if (state.realtimeRetryCount < 10) {
            state.realtimeRetryCount += 1;
            window.setTimeout(setupRealtimeUpdates, 1000);
        }
        return;
    }

    const refreshAppointments = () => loadUpcomingAppointments({ force: true });

    window.socket.on('booking:new', refreshAppointments);
    window.socket.on('booking:update', refreshAppointments);
    window.socket.on('booking:cancel', refreshAppointments);
    window.socket.on('sunday_clinic_closing_updated', refreshAppointments);

    state.realtimeBound = true;
}

function updateCount(clinic, count) {
    const elements = clinic.elements;
    if (!elements.countBadge) return;
    const suffix = count === 1 ? 'Pasien' : 'Pasien';
    elements.countBadge.textContent = `${count} ${suffix}`;
}

function formatPatientId(id) {
    if (id === null || id === undefined || id === '') {
        return '-';
    }
    return String(id).padStart(5, '0');
}

function formatAge(age) {
    if (typeof age !== 'number' || Number.isNaN(age)) {
        return '-';
    }
    return `${age} th`;
}

function getStatusMeta(status) {
    const normalized = (status || '').toLowerCase();
    const map = {
        pending: { label: 'Pending', className: 'badge-warning' },
        pending_confirmation: { label: 'Menunggu Konfirmasi', className: 'badge-warning' },
        confirmed: { label: 'Confirmed', className: 'badge-success' },
        completed: { label: 'Completed', className: 'badge-secondary' },
        cancelled: { label: 'Cancelled', className: 'badge-danger' },
        no_show: { label: 'No Show', className: 'badge-danger' }
    };
    return map[normalized] || { label: status || '-', className: 'badge-secondary' };
}

function hasAccountPermission(permission) {
    return typeof window.hasAccountPermission !== 'function' || window.hasAccountPermission(permission);
}

function renderAppointments(clinic, appointments) {
    const elements = clinic.elements;
    if (!elements.tbody || !elements.tableWrapper || !elements.emptyState) {
        return;
    }

    elements.tbody.innerHTML = '';
    if (clinic.isWalkIn && elements.addBtn) {
        elements.addBtn.classList.toggle('d-none', !hasAccountPermission('online_queue.write'));
    }

    if (!appointments || appointments.length === 0) {
        elements.emptyState.querySelector?.('p')?.replaceChildren(clinic.isWalkIn ? 'Belum ada booking walk-in' : 'Belum ada pasien yang terjadwal');
        elements.tableWrapper.classList.add('d-none');
        elements.emptyState.classList.remove('d-none');
        updateCount(clinic, 0);
        return;
    }

    elements.tableWrapper.classList.remove('d-none');
    elements.emptyState.classList.add('d-none');

    appointments.forEach(appointment => {
        const tr = document.createElement('tr');
        // Format slot time for first column
        const time = appointment.time || '-';
        const slotNumber = appointment.slot_number || '-';
        // A walk-in has no time or slot: show the date and the Walk-in badge instead.
        const slotBadge = clinic.isWalkIn
            ? `<span class="badge badge-info">Walk-in</span><div class="small text-muted mt-1">${escapeHtml(appointment.dateFormatted || '-')}</div>`
            : `<span class="badge badge-info">${escapeHtml(time)}</span><div class="small text-muted mt-1">Slot ${slotNumber}</div>`;

        // Format session info for name column
        const sessionLabel = clinic.isWalkIn ? '' : (appointment.sessionLabel || '');
        const infoLine = sessionLabel ? `<div class="small text-muted">${escapeHtml(sessionLabel)}</div>` : '';

        // Category badge
        const categoryBadges = {
            'obstetri': '<span class="badge badge-info">Obstetri</span>',
            'gyn_repro': '<span class="badge badge-success">Reproduksi</span>',
            'gyn_special': '<span class="badge badge-warning">Ginekologi</span>'
        };
        const categoryBadgeHtml = categoryBadges[appointment.consultation_category] || '<span class="badge badge-secondary">-</span>';
        // Staff with online_queue.write can change the category (also the DRD's, if already created).
        const categoryBadge = hasAccountPermission('online_queue.write')
            ? `<button type="button" class="btn btn-link p-0 text-nowrap klinik-category-btn" title="Ubah kategori" onclick="window.handleKlinikChangeCategory && window.handleKlinikChangeCategory(${Number(appointment.id)})">${categoryBadgeHtml} <i class="fas fa-pen text-muted" style="font-size: 10px;"></i></button>`
            : categoryBadgeHtml;

        const complaint = appointment.chief_complaint ? escapeHtml(appointment.chief_complaint) : '-';
        const statusMeta = getStatusMeta(appointment.status);
        const statusBadge = `<span class="badge ${statusMeta.className}">${escapeHtml(statusMeta.label)}</span>`;
        const isPendingConfirmation = (appointment.status || '').toLowerCase() === 'pending_confirmation';
        const confirmationAlreadySent = Boolean(appointment.confirmation_popup_enabled_at);
        const confirmationButton = isPendingConfirmation && hasAccountPermission('online_queue.write') ? `
                <button type="button" class="btn btn-sm btn-${confirmationAlreadySent ? 'success' : 'warning'} klinik-private-popup-btn ml-1" onclick="window.handleKlinikConfirmationPopup && window.handleKlinikConfirmationPopup(${Number(appointment.id)})" title="${confirmationAlreadySent ? 'Kirim ulang popup konfirmasi' : 'Kirim popup konfirmasi ke pasien'}">
                    <i class="fas fa-${confirmationAlreadySent ? 'bell-slash' : 'bell'} mr-1"></i>Popup
                </button>
            ` : '';

        // Check if patient has completed examination
        const isSelesai = (appointment.status || '').toLowerCase() === 'completed';
        const selesaiClass = isSelesai ? 'patient-selesai' : '';

        // First visit to the Private Clinic (set by the backend)
        const newPatientBadge = appointment.is_new_patient
            ? ' <span class="badge badge-success klinik-new-patient-badge ml-1" title="Pertama kali ke Private Clinic">Baru</span>'
            : '';

        const preAnamnesaBadge = appointment.pre_anamnesa_submitted
            ? (appointment.pre_anamnesa_danger
                ? ' <span class="badge badge-light ml-1" style="color:#8a5300" title="Pasien sudah mengisi anamnesa">Anamnesa pasien ⚠</span>'
                : ' <span class="badge badge-light ml-1" title="Pasien sudah mengisi anamnesa">Anamnesa pasien ✓</span>')
            : '';

        tr.innerHTML = `
            <td class="text-center">${slotBadge}</td>
            <td>
                <div class="font-weight-bold ${selesaiClass}">${escapeHtml(appointment.patient_name || '-')}${newPatientBadge}${preAnamnesaBadge}</div>
                ${infoLine}
            </td>
            <td>${formatAge(appointment.patientAge)}</td>
            <td>${categoryBadge}</td>
            <td class="complaint-cell">${complaint}</td>
            <td>${statusBadge}</td>
            <td class="text-center">
                ${hasAccountPermission('sunday_clinic.create') ? `<button type="button" class="btn btn-sm btn-primary klinik-private-periksa-btn" onclick="window.handleKlinikPeriksa && window.handleKlinikPeriksa(${Number(appointment.id)})">
                    <i class="fas fa-stethoscope mr-1"></i>Periksa
                </button>` : ''}
                ${confirmationButton}
            </td>
        `;

        elements.tbody.appendChild(tr);
    });

    updateCount(clinic, appointments.length);
}

async function handlePeriksa(appointment) {
    if (!appointment || !appointment.patient_id) {
        return;
    }

    // Show category selection modal
    showCategoryModal(appointment);
}

// Expose appointment-ID actions globally for WebView onclick handlers
window.handleKlinikPeriksa = function(id) {
    if (!hasAccountPermission('sunday_clinic.create')) return;
    const appointment = state.appointments.find(apt => String(apt.id) === String(id));
    if (appointment) {
        handlePeriksa(appointment);
    }
};

window.handleKlinikConfirmationPopup = async function(id) {
    if (!hasAccountPermission('online_queue.write')) return;
    const appointment = state.appointments.find(apt => String(apt.id) === String(id));
    if (!appointment) return;

    if ((appointment.status || '').toLowerCase() !== 'pending_confirmation') {
        showTemporaryToast('Popup hanya untuk pasien yang masih menunggu konfirmasi.');
        return;
    }

    if (!confirm(`Kirim popup konfirmasi kehadiran untuk ${appointment.patient_name || 'pasien ini'}?\n\nPopup akan muncul saat pasien membuka portal pasien.`)) {
        return;
    }

    try {
        const token = getToken();
        const response = await fetch(`${API_BASE}/${appointment.id}/trigger-confirmation-popup`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            }
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Gagal mengirim popup konfirmasi');
        }

        if (typeof window.showToast === 'function') {
            window.showToast('success', data.message || 'Popup konfirmasi dikirim');
        } else {
            showTemporaryToast(data.message || 'Popup konfirmasi dikirim');
        }

        await loadUpcomingAppointments({ force: true });
    } catch (error) {
        console.error('Klinik Private: gagal mengirim popup konfirmasi', error);
        showTemporaryToast(error.message || 'Gagal mengirim popup konfirmasi.');
    }
};

const CATEGORY_CHOICES = [
    { value: 'obstetri', icon: 'fa-baby text-info', label: 'Obstetri', desc: 'Kehamilan & Persalinan' },
    { value: 'gyn_repro', icon: 'fa-venus text-success', label: 'Ginekologi Reproduksi', desc: 'Program Hamil, KB' },
    { value: 'gyn_special', icon: 'fa-microscope text-warning', label: 'Ginekologi Khusus', desc: 'Kista, Miom, Pasca Operasi, dll' }
];

window.handleKlinikChangeCategory = function(id) {
    if (!hasAccountPermission('online_queue.write')) return;
    const appointment = state.appointments.find(apt => String(apt.id) === String(id));
    if (appointment) showChangeCategoryModal(appointment);
};

function showChangeCategoryModal(appointment) {
    document.getElementById('category-change-modal')?.remove();
    const current = appointment.consultation_category || '';
    const options = CATEGORY_CHOICES.map(choice => `
        <label class="category-option d-block mb-2">
            <input type="radio" name="change_category" value="${choice.value}" ${current === choice.value ? 'checked' : ''}>
            <span class="ml-2"><i class="fas ${choice.icon} mr-1"></i> <strong>${choice.label}</strong> - ${choice.desc}</span>
        </label>`).join('');

    document.body.insertAdjacentHTML('beforeend', `
        <div class="modal fade" id="category-change-modal" tabindex="-1" role="dialog">
            <div class="modal-dialog modal-dialog-centered" role="document">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title"><i class="fas fa-tag mr-2"></i>Ubah Kategori</h5>
                        <button type="button" class="close" data-dismiss="modal"><span>&times;</span></button>
                    </div>
                    <div class="modal-body">
                        <p class="mb-3">Pasien: <strong>${escapeHtml(appointment.patient_name || '-')}</strong></p>
                        <div class="category-options">${options}</div>
                        <p class="small text-muted mb-0 mt-2">Jika pasien sudah diperiksa, kategori DRD-nya ikut diubah.</p>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                        <button type="button" class="btn btn-primary" id="btn-save-category-change">
                            <i class="fas fa-save mr-1"></i>Simpan
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = $('#category-change-modal');
    modal.modal('show');
    modal.on('hidden.bs.modal', function() { this.remove(); });

    const saveBtn = document.getElementById('btn-save-category-change');
    saveBtn.addEventListener('click', async () => {
        const selected = document.querySelector('input[name="change_category"]:checked')?.value;
        if (!selected) {
            showTemporaryToast('Pilih kategori terlebih dahulu.');
            return;
        }
        if (selected === current) {
            modal.modal('hide');
            return;
        }
        saveBtn.disabled = true;
        try {
            const response = await fetch(`${API_BASE}/${appointment.id}/category`, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${getToken()}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ category: selected })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Gagal mengubah kategori');
            }
            modal.modal('hide');
            if (typeof window.showToast === 'function') {
                window.showToast('success', data.message || 'Kategori berhasil diubah');
            } else {
                showTemporaryToast(data.message || 'Kategori berhasil diubah');
            }
            await loadUpcomingAppointments({ force: true });
        } catch (error) {
            console.error('Klinik Private: gagal mengubah kategori', error);
            showTemporaryToast(error.message || 'Gagal mengubah kategori.');
            saveBtn.disabled = false;
        }
    });
}

function showCategoryModal(appointment) {
    // Remove existing modal if any
    const existingModal = document.getElementById('category-select-modal');
    if (existingModal) {
        existingModal.remove();
    }

    const defaultCategory = appointment.consultation_category || 'obstetri';

    const modalHtml = `
        <div class="modal fade" id="category-select-modal" tabindex="-1" role="dialog">
            <div class="modal-dialog modal-dialog-centered" role="document">
                <div class="modal-content">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title">
                            <i class="fas fa-stethoscope mr-2"></i>Pilih Kategori Konsultasi
                        </h5>
                        <button type="button" class="close text-white" data-dismiss="modal">
                            <span>&times;</span>
                        </button>
                    </div>
                    <div class="modal-body">
                        <p class="mb-3">Pasien: <strong>${escapeHtml(appointment.patient_name || '-')}</strong></p>
                        <div class="category-options">
                            <label class="category-option d-block mb-2">
                                <input type="radio" name="mr_category" value="obstetri" ${defaultCategory === 'obstetri' ? 'checked' : ''}>
                                <span class="ml-2"><i class="fas fa-baby text-info mr-1"></i> <strong>Obstetri</strong> - Kehamilan & Persalinan</span>
                            </label>
                            <label class="category-option d-block mb-2">
                                <input type="radio" name="mr_category" value="gyn_repro" ${defaultCategory === 'gyn_repro' ? 'checked' : ''}>
                                <span class="ml-2"><i class="fas fa-venus text-success mr-1"></i> <strong>Ginekologi Reproduksi</strong> - Program Hamil, KB</span>
                            </label>
                            <label class="category-option d-block mb-2">
                                <input type="radio" name="mr_category" value="gyn_special" ${defaultCategory === 'gyn_special' ? 'checked' : ''}>
                                <span class="ml-2"><i class="fas fa-microscope text-warning mr-1"></i> <strong>Ginekologi Khusus</strong> - Kista, Miom, Pasca Operasi, dll</span>
                            </label>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                        <button type="button" class="btn btn-primary" id="btn-start-with-category">
                            <i class="fas fa-check mr-1"></i>Mulai Konsultasi
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);

    const modal = $('#category-select-modal');
    modal.modal('show');

    document.getElementById('btn-start-with-category').addEventListener('click', async () => {
        const selectedCategory = document.querySelector('input[name="mr_category"]:checked').value;
        modal.modal('hide');
        await startClinicRecord(appointment, selectedCategory);
    });

    modal.on('hidden.bs.modal', function() {
        this.remove();
    });
}

async function startClinicRecord(appointment, category) {
    if (!hasAccountPermission('sunday_clinic.create')) return;
    try {
        const token = getToken();
        if (!token) {
            return;
        }

        const response = await fetch(`${API_BASE}/${appointment.id}/start-clinic-record`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ category: category })
        });

        if (!response.ok) {
            throw new Error('Gagal memulai rekam medis Klinik Private');
        }

        const payload = await response.json();
        const record = payload && payload.record ? payload.record : null;
        if (!record || !record.mrId || !record.folderPath) {
            throw new Error('Data rekam medis tidak lengkap');
        }

        try {
            const { updateSessionPatient } = await import('./session-manager.js');
            updateSessionPatient({
                id: appointment.patient_id,
                patientId: appointment.patient_id,
                name: appointment.patient_name,
                whatsapp: appointment.patient_phone || '-',
                age: appointment.patientAge || null,
                sundayClinic: {
                    mrId: record.mrId,
                    appointmentId: record.appointmentId,
                    status: record.status
                }
            });
        } catch (error) {
            console.warn('Unable to update session for patient:', error);
        }

        const mrSlug = record.mrId ? String(record.mrId).toLowerCase() : null;
        const targetUrl = mrSlug
            ? (window.buildSundayClinicAppUrl
                ? window.buildSundayClinicAppUrl(mrSlug, 'identitas')
                : `/staff/public/index-adminlte.html?page=sunday-clinic&mr=${encodeURIComponent(mrSlug)}&section=identitas`)
            : `/${record.folderPath}/identitas/index.html`;

        if (mrSlug && typeof window.showSundayClinicPage === 'function') {
            if (targetUrl) {
                window.history.pushState({}, '', targetUrl);
            }
            await window.showSundayClinicPage({
                mrId: mrSlug,
                section: 'identitas',
                appointmentId: record.appointmentId || appointment.id,
                location: 'klinik_private'
            });
            return;
        }

        window.location.href = targetUrl;

    } catch (error) {
        console.error('Klinik Private: gagal memulai rekam medis', error);
        showTemporaryToast('Gagal membuka rekam medis Klinik Private.');
    }
}

function filterAndSortAppointments(appointments) {
    if (!Array.isArray(appointments)) {
        return [];
    }

    return appointments
        .filter(apt => {
            const status = (apt.status || '').toLowerCase();
            return status === 'pending' || status === 'pending_confirmation' || status === 'confirmed' || status === 'completed';
        })
        .sort((a, b) => {
            const sessionDiff = (a.session || 0) - (b.session || 0);
            if (sessionDiff !== 0) return sessionDiff;
            return (a.slot_number || 0) - (b.slot_number || 0);
        });
}

function arrangeClinicCards() {
    const scheduledClinics = clinics
        .filter(clinic => clinic.practiceDate)
        .sort((left, right) => left.practiceDate.localeCompare(right.practiceDate));
    const primaryClinic = scheduledClinics[0] || clinics[0];
    const container = scheduledClinics
        .map(clinic => clinic.elements.cardRow?.parentNode)
        .find(Boolean);

    if (container) {
        scheduledClinics.forEach(clinic => container.appendChild(clinic.elements.cardRow));
        // Re-appending the clinic cards moved them to the end: keep Walk-in below them.
        if (walkIn.elements.cardRow) container.appendChild(walkIn.elements.cardRow);
    }

    clinics.forEach(clinic => {
        if (!clinic.elements.cardRow) return;
        const shouldShow = clinic === primaryClinic
            || clinic.appointments.length > 0
            || clinic.loadFailed;
        clinic.elements.cardRow.classList.toggle('d-none', !shouldShow);
    });
}

async function loadUpcomingAppointments({ force = false } = {}) {
    ensureElements();
    const token = getToken();
    if (!token || (state.isLoading && !force)) return;
    const sequence = ++loadSequence;
    state.isLoading = true;
    clinics.forEach(clinic => {
        clinic.practiceDate = null;
        clinic.appointments = [];
        clinic.loadFailed = false;
        setLoading(clinic, true);
        updateCount(clinic, 0);
    });
    walkIn.appointments = [];
    walkIn.loadFailed = false;
    setLoading(walkIn, true);
    updateCount(walkIn, 0);
    state.appointments = [];
    const options = { headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }, cache: 'no-store' };
    const walkInPromise = loadWalkInAppointments(sequence, options);
    try {
        const response = await fetch(`${API_BASE}/practice-dates?_t=${Date.now()}`, options);
        if (response.status === 401) window.location.href = 'login.html';
        if (!response.ok) throw new Error('Gagal memuat tanggal praktik');
        const payload = await response.json();
        if (sequence !== loadSequence) return;
        if (!Array.isArray(payload.practices)) throw new Error('Tanggal praktik belum termuat');
        await Promise.all(clinics.map(async clinic => {
            const practices = payload.practices.filter(p => p.dayOfWeek === clinic.dayOfWeek && p.date)
                .sort((a, b) => a.date.localeCompare(b.date));
            const first = practices[0];
            clinic.practiceDate = first?.date || null;
            if (clinic.elements.dateLabel) clinic.elements.dateLabel.textContent = first?.formatted || 'Jadwal belum tersedia';
            if (!first) {
                renderAppointments(clinic, []);
                if (clinic.elements.emptyState) clinic.elements.emptyState.querySelector?.('p')?.replaceChildren('Sesi belum aktif atau jadwal tidak tersedia');
                setLoading(clinic, false);
                return;
            }
            try {
                const results = await Promise.all(practices.filter(p => p.date === first.date).map(async practice => {
                    const result = await fetch(`${API_BASE}/list?date=${practice.date}&session=${practice.session}&_t=${Date.now()}`, options);
                    if (result.status === 401) window.location.href = 'login.html';
                    if (!result.ok) throw new Error(`Gagal memuat pasien ${clinic.name}`);
                    const data = await result.json();
                    if (!Array.isArray(data.appointments)) throw new Error(`Data pasien ${clinic.name} belum termuat`);
                    return data.appointments;
                }));
                if (sequence !== loadSequence) return;
                clinic.appointments = filterAndSortAppointments(results.flat());
                syncStateAppointments();
                renderAppointments(clinic, clinic.appointments);
            } catch (error) {
                if (sequence !== loadSequence) return;
                clinic.loadFailed = true;
                setError(clinic, error.message);
            } finally {
                if (sequence === loadSequence) setLoading(clinic, false);
            }
        }));
        if (sequence === loadSequence) arrangeClinicCards();
    } catch (error) {
        if (sequence !== loadSequence) return;
        clinics.forEach(clinic => {
            clinic.loadFailed = true;
            if (clinic.elements.dateLabel) clinic.elements.dateLabel.textContent = '-';
            setError(clinic, error.message || 'Gagal memuat daftar pasien');
            setLoading(clinic, false);
        });
        arrangeClinicCards();
    } finally {
        await walkInPromise;
        if (sequence === loadSequence) state.isLoading = false;
    }
}

// Walk-in card: upcoming walk-ins from today onward. Never rejects.
async function loadWalkInAppointments(sequence, options) {
    try {
        const result = await fetch(`${API_BASE}/list?source=walk_in&from=${todayLocalDate()}&_t=${Date.now()}`, options);
        if (result.status === 401) window.location.href = 'login.html';
        if (!result.ok) throw new Error('Gagal memuat booking walk-in');
        const data = await result.json();
        if (!Array.isArray(data.appointments)) throw new Error('Data booking walk-in belum termuat');
        if (sequence !== loadSequence) return;
        walkIn.appointments = filterAndSortAppointments(data.appointments).sort((a, b) => {
            const dateA = String(a.appointment_date || '').slice(0, 10);
            const dateB = String(b.appointment_date || '').slice(0, 10);
            if (dateA !== dateB) return dateA < dateB ? -1 : 1;
            return Number(a.id) - Number(b.id);
        });
        syncStateAppointments();
        renderAppointments(walkIn, walkIn.appointments);
    } catch (error) {
        if (sequence !== loadSequence) return;
        walkIn.loadFailed = true;
        setError(walkIn, error.message);
    } finally {
        if (sequence === loadSequence) setLoading(walkIn, false);
    }
}

function getWalkInEl(id) {
    return document.getElementById(id);
}

function setWalkInModalError(message) {
    const box = getWalkInEl('walk-in-modal-error');
    if (!box) return;
    box.textContent = message || '';
    box.classList.toggle('d-none', !message);
}

function clearWalkInPatient() {
    const idInput = getWalkInEl('walk-in-patient-id');
    const selected = getWalkInEl('walk-in-selected-patient');
    const saveBtn = getWalkInEl('walk-in-save-btn');
    if (idInput) idInput.value = '';
    if (selected) { selected.textContent = ''; selected.classList.add('d-none'); }
    if (saveBtn) saveBtn.disabled = true;
}

window.openWalkInBookingModal = function() {
    if (!hasAccountPermission('online_queue.write')) return;
    const today = todayLocalDate();
    const search = getWalkInEl('walk-in-patient-search');
    const results = getWalkInEl('walk-in-patient-results');
    const dateInput = getWalkInEl('walk-in-date');
    const category = getWalkInEl('walk-in-category');
    const complaint = getWalkInEl('walk-in-complaint');
    if (search) {
        search.value = '';
        search.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                window.searchWalkInPatient();
            }
        };
    }
    if (results) results.innerHTML = '';
    if (dateInput) { dateInput.min = today; dateInput.value = today; }
    if (category) category.value = 'obstetri';
    if (complaint) complaint.value = '';
    clearWalkInPatient();
    setWalkInModalError('');
    $('#modal-walk-in-booking').modal('show');
};

window.searchWalkInPatient = async function() {
    const search = getWalkInEl('walk-in-patient-search');
    const results = getWalkInEl('walk-in-patient-results');
    if (!search || !results) return;
    const query = search.value.trim();
    if (query.length < 2) {
        results.innerHTML = '<div class="text-muted p-2">Ketik minimal 2 karakter untuk mencari</div>';
        return;
    }
    results.innerHTML = '<div class="text-center p-2"><i class="fas fa-spinner fa-spin"></i> Mencari...</div>';
    try {
        const token = getToken();
        if (!token) return;
        const response = await fetch(`/api/patients?view=basic&search=${encodeURIComponent(query)}&limit=10`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!response.ok) throw new Error('Search failed');
        const payload = await response.json();
        const patients = payload.data || payload.patients || [];
        state.walkInPatients = {};
        if (patients.length === 0) {
            results.innerHTML = '<div class="text-muted p-2">Pasien tidak ditemukan</div>';
            return;
        }
        results.innerHTML = patients.map(p => {
            const name = p.full_name || p.fullname || p.name || '-';
            state.walkInPatients[String(p.id)] = name;
            return `<button type="button" class="list-group-item list-group-item-action walk-in-patient-option" data-patient-id="${escapeHtml(p.id)}">
                <div class="d-flex justify-content-between align-items-center">
                    <div><strong>${escapeHtml(name)}</strong> <small class="text-muted ml-2">${escapeHtml(p.patient_id || p.id)}</small></div>
                    <small class="text-muted">${escapeHtml(p.whatsapp || p.phone || '')}</small>
                </div>
            </button>`;
        }).join('');
        results.querySelectorAll('.walk-in-patient-option').forEach(btn => {
            btn.addEventListener('click', () => window.selectWalkInPatient(btn.dataset.patientId));
        });
    } catch (error) {
        console.error('Klinik Private: pencarian pasien walk-in gagal', error);
        results.innerHTML = '<div class="text-danger p-2">Gagal mencari pasien</div>';
    }
};

window.selectWalkInPatient = function(id) {
    const name = (state.walkInPatients && state.walkInPatients[String(id)]) || String(id);
    const idInput = getWalkInEl('walk-in-patient-id');
    const selected = getWalkInEl('walk-in-selected-patient');
    const results = getWalkInEl('walk-in-patient-results');
    const saveBtn = getWalkInEl('walk-in-save-btn');
    if (idInput) idInput.value = String(id);
    if (selected) {
        selected.textContent = `Pasien terpilih: ${name}`;
        selected.classList.remove('d-none');
    }
    if (results) results.innerHTML = '';
    if (saveBtn) saveBtn.disabled = false;
    setWalkInModalError('');
};

window.saveWalkInBooking = async function() {
    if (!hasAccountPermission('online_queue.write')) return;
    const patientId = (getWalkInEl('walk-in-patient-id')?.value || '').trim();
    const dateValue = getWalkInEl('walk-in-date')?.value || '';
    const saveBtn = getWalkInEl('walk-in-save-btn');
    if (!patientId) {
        setWalkInModalError('Pilih pasien terlebih dahulu.');
        return;
    }
    if (dateValue && dateValue < todayLocalDate()) {
        setWalkInModalError('Tanggal tidak boleh sebelum hari ini.');
        return;
    }
    setWalkInModalError('');
    if (saveBtn) saveBtn.disabled = true;
    try {
        const token = getToken();
        if (!token) return;
        const response = await fetch(`${API_BASE}/walk-in`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                patient_id: patientId,
                appointment_date: dateValue || undefined,
                consultation_category: getWalkInEl('walk-in-category')?.value || 'obstetri',
                chief_complaint: (getWalkInEl('walk-in-complaint')?.value || '').trim()
            })
        });
        let data = {};
        try { data = await response.json(); } catch (e) { data = {}; }
        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Gagal menyimpan booking walk-in');
        }
        $('#modal-walk-in-booking').modal('hide');
        if (typeof window.showToast === 'function') {
            window.showToast('Booking walk-in tersimpan', 'success');
        }
        await loadUpcomingAppointments({ force: true });
    } catch (error) {
        console.error('Klinik Private: gagal menyimpan booking walk-in', error);
        setWalkInModalError(error.message || 'Gagal menyimpan booking walk-in');
        if (saveBtn) saveBtn.disabled = !(getWalkInEl('walk-in-patient-id')?.value);
    }
};

async function loadRecentPatients() {
    const loadingEl = document.getElementById('sunday-clinic-patients-loading');
    const listEl = document.getElementById('sunday-clinic-patients-list');
    const errorEl = document.getElementById('sunday-clinic-patients-error');
    const tbody = document.getElementById('sunday-clinic-patients-tbody');

    if (!tbody) return;

    try {
        // Show loading
        if (loadingEl) loadingEl.classList.remove('d-none');
        if (listEl) listEl.classList.add('d-none');
        if (errorEl) errorEl.classList.add('d-none');

        const token = getToken();
        const response = await fetch(`/api/sunday-clinic/directory?_=${Date.now()}`, {
            headers: {
                'Authorization': `Bearer ${token}`,
                'Cache-Control': 'no-cache'
            }
        });

        if (!response.ok) {
            throw new Error('Failed to fetch Sunday Clinic patients');
        }

        const result = await response.json();
        const patients = result.success && result.data && result.data.patients ? result.data.patients : [];

        // Get last 10 patients with their most recent visit
        const recentPatients = patients.slice(0, 10).map(patient => {
            const latestVisit = patient.visits && patient.visits.length > 0 ? patient.visits[0] : null;
            return {
                mrId: latestVisit ? latestVisit.mrId : null,
                fullName: patient.fullName,
                appointmentDate: latestVisit ? latestVisit.appointmentDate : null
            };
        }).filter(p => p.mrId); // Only show patients with MR ID

        // Render patients
        tbody.innerHTML = recentPatients.map(patient => {
            const lastVisit = patient.appointmentDate ? DibyaDateTime.date(new Date(patient.appointmentDate), {
                day: 'numeric',
                month: 'short',
                year: 'numeric'
            }) : '-';

            return `
                <tr>
                    <td><strong>${patient.mrId}</strong></td>
                    <td>${patient.fullName || '-'}</td>
                    <td>${lastVisit}</td>
                    <td>
                        <button class="btn btn-sm btn-info" onclick="window.openSundayClinicWithMrId('${patient.mrId}')">
                            <i class="fas fa-folder-open"></i> Buka
                        </button>
                    </td>
                </tr>
            `;
        }).join('');

        // Show list
        if (loadingEl) loadingEl.classList.add('d-none');
        if (listEl) listEl.classList.remove('d-none');

    } catch (error) {
        console.error('Error loading recent patients:', error);
        if (loadingEl) loadingEl.classList.add('d-none');
        if (errorEl) errorEl.classList.remove('d-none');
    }
}

export function initKlinikPrivatePage() {
    ensureElements();
    setupRealtimeUpdates();
    loadUpcomingAppointments();
    loadRecentPatients();
}

window.klinikPrivate = {
    reload: () => loadUpcomingAppointments({ force: true }),
    // Next patient from inside a DRD: the booking category is used as is; without one staff choose it.
    startVisit: (appointment) => (appointment.consultation_category
        ? startClinicRecord(appointment, appointment.consultation_category)
        : showCategoryModal(appointment))
};
