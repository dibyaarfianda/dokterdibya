// Kelola Appointment Script
(function() {
const API_BASE = '/api/sunday-appointments';
const AUTO_NO_CONFIRMATION_REASON = 'Tidak konfirmasi kehadiran sebelum klinik mulai';
const AUTO_NO_CONFIRMATION_REASONS = [
    AUTO_NO_CONFIRMATION_REASON,
    'Tidak konfirmasi kehadiran sebelum jam 09.00 WIB',
    'Tidak konfirmasi kehadiran sebelum jam 14.00 WIB'
];
let appointmentsTable;
let allAppointments = [];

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

function formatDateLocal(dateValue) {
    const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
    if (isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// A walk-in has no session, time or slot (label "Walk-in"); never print null/undefined for it.
function isWalkInAppointment(appointment) {
    return Boolean(appointment) && (appointment.is_walk_in === true || appointment.session === null || appointment.session === undefined);
}

function getSessionText(appointment) {
    return isWalkInAppointment(appointment) ? 'Walk-in' : (appointment.sessionLabel || '-');
}

function getTimeText(appointment) {
    return isWalkInAppointment(appointment) ? 'Walk-in' : (appointment.time || '-');
}

function getSlotText(appointment) {
    return isWalkInAppointment(appointment) || !appointment.slot_number ? '-' : String(appointment.slot_number);
}

// Slotted rows first, walk-ins last within the same date (stable for everything else).
function sortWalkInsLast(appointments) {
    // Key: (rank of the date by first appearance, isWalkIn, original index) is a total order.
    const dateRank = new Map();
    appointments.forEach(apt => {
        const key = formatDateLocal(apt.appointment_date);
        if (!dateRank.has(key)) dateRank.set(key, dateRank.size);
    });
    return appointments
        .map((apt, index) => ({ apt, index, rank: dateRank.get(formatDateLocal(apt.appointment_date)) }))
        .sort((a, b) => (a.rank - b.rank)
            || (Number(isWalkInAppointment(a.apt)) - Number(isWalkInAppointment(b.apt)))
            || (a.index - b.index))
        .map(entry => entry.apt);
}

function isManuallyConfirmable(appointment) {
    return ['pending', 'pending_confirmation'].includes(appointment.status)
        || (appointment.status === 'cancelled'
            && appointment.cancelled_by === 'system'
            && AUTO_NO_CONFIRMATION_REASONS.includes(appointment.cancellation_reason));
}

function initKelolaAppointment() {
    // Check authentication
    const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');
    if (!token) {
        window.location.href = 'login.html';
        return;
    }

    // Check if DataTables is available
    if (typeof $ === 'undefined' || typeof $.fn.DataTable === 'undefined') {
        console.error('DataTables library not loaded; Kelola Appointment disabled on this page');
        return;
    }

    // Clear tbody before initializing DataTable
    $('#appointments-tbody').html('');

    // Destroy existing DataTable if it exists
    if ($.fn.DataTable.isDataTable('#appointments-table')) {
        $('#appointments-table').DataTable().destroy();
    }

    // Initialize DataTable
    appointmentsTable = $('#appointments-table').DataTable({
        paging: true,
        lengthChange: true,
        searching: true,
        ordering: true,
        info: true,
        autoWidth: false,
        responsive: true,
        order: [[1, 'desc']],
        columns: [
            { title: "ID", width: "5%" },
            { title: "Tanggal", width: "15%" },
            { title: "Sesi", width: "10%" },
            { title: "Slot", width: "8%" },
            { title: "Pasien", width: "15%" },
            { title: "Telepon", width: "12%" },
            { title: "Keluhan", width: "25%" },
            { title: "Status", width: "10%" },
            { title: "Aksi", width: "10%", orderable: false }
        ],
        language: {
            url: '//cdn.datatables.net/plug-ins/1.13.6/i18n/id.json'
        }
    });

    // Set the visible date before fetching so initial and subsequent loads show
    // the same clinic-day roster.
    function getNextSunday() {
        const today = new Date();
        const daysUntilSunday = today.getDay() === 0 ? 0 : 7 - today.getDay();
        const nextSunday = new Date(today);
        nextSunday.setDate(today.getDate() + daysUntilSunday);
        return formatDateLocal(nextSunday);
    }
    $('#filter-date').val(getNextSunday());
    loadAppointments();

    $('#status-select').off('change.kelola').on('change.kelola', function() {
        toggleCancellationReasonField(this.value);
    });

    toggleCancellationReasonField($('#status-select').val());

    // Setup real-time booking updates via Socket.IO
    setupRealtimeBookingUpdates();
}

// Real-time booking updates
function setupRealtimeBookingUpdates() {
    // Use existing socket from realtime-sync.js
    // DO NOT create our own socket - wait for realtime-sync to initialize it
    if (!window.socket) {
        console.warn('[KelolaAppointment] Socket not ready yet - realtime updates disabled');
        return;
    }

    const socket = window.socket;
    console.log('[KelolaAppointment] Using existing socket for real-time updates');

    // Listen for new bookings
    socket.on('booking:new', (data) => {
        console.log('[KelolaAppointment] New booking received:', data);
        showToast(`Booking baru: ${data.booking.patient_name}`, 'info');
        // Reload appointments to show the new booking
        loadAppointments();
    });

    // Listen for booking updates
    socket.on('booking:update', (data) => {
        console.log('[KelolaAppointment] Booking updated:', data);
        showToast(`Booking diupdate: ${data.booking.patient_name} - ${data.booking.status}`, 'info');
        loadAppointments();
    });

    // Listen for booking cancellations
    socket.on('booking:cancel', (data) => {
        console.log('[KelolaAppointment] Booking cancelled:', data);
        showToast(`Booking dibatalkan: ${data.booking.patient_name}`, 'warning');
        loadAppointments();
    });

    console.log('[KelolaAppointment] Real-time updates enabled');
}

async function loadAppointments() {
    try {
        const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');
        const date = $('#filter-date').val();
        const session = $('#filter-session').val();
        const status = $('#filter-status').val();

        let url = `${API_BASE}/list?`;
        if (date) url += `date=${date}&`;
        if (session) url += `session=${session}&`;
        if (status) url += `status=${status}&`;

        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) throw new Error('Failed to load appointments');

        const data = await response.json();
        allAppointments = sortWalkInsLast(data.appointments || []);

        renderAppointments(allAppointments);
        updateStatistics(allAppointments);

    } catch (error) {
        console.error('Error loading appointments:', error);
        showToast('Gagal memuat data appointment', 'error');
    }
}

function renderAppointments(appointments) {
    appointmentsTable.clear();

    appointments.forEach(apt => {
        const statusBadge = getStatusBadge(apt.status, apt.cancellation_reason);
        const sessionBadge = `<span class="badge badge-info">${escapeHtml(getSessionText(apt))}</span>`;
        const complaintRaw = (apt.chief_complaint || '').trim();
        const complaintPreview = complaintRaw.length > 80 ? `${complaintRaw.substring(0, 80)}...` : complaintRaw;
        const complaintHtml = complaintRaw ? escapeHtml(complaintPreview) : '-';
        const confirmationAlreadySent = Boolean(apt.confirmation_popup_enabled_at);
        const confirmationButton = apt.status === 'pending_confirmation' ? `
                <button class="btn btn-xs btn-${confirmationAlreadySent ? 'success' : 'primary'}" onclick="triggerConfirmationPopup(${apt.id})" title="${confirmationAlreadySent ? 'Kirim ulang popup konfirmasi' : 'Kirim popup konfirmasi ke pasien'}">
                    <i class="fas fa-${confirmationAlreadySent ? 'bell-slash' : 'bell'}"></i> Popup
                </button>
                ` : '';
        const manualConfirmationButton = isManuallyConfirmable(apt) ? `
                <button class="btn btn-xs btn-success" onclick="manualConfirmAppointment(${apt.id})" title="Konfirmasi pasien sudah hadir">
                    <i class="fas fa-user-check"></i> Konfirmasi Hadir
                </button>
                ` : '';
        
        appointmentsTable.row.add([
            apt.id,
            apt.dateFormatted,
            sessionBadge,
            isWalkInAppointment(apt)
                ? '<strong>Walk-in</strong>'
                : `<strong>${escapeHtml(getTimeText(apt))}</strong><br><small>Slot ${escapeHtml(getSlotText(apt))}</small>`,
            `<strong>${apt.patient_name}</strong><br><small>ID: ${apt.patient_id}</small>`,
            apt.patient_phone || '-',
            `<small>${complaintHtml}</small>`,
            statusBadge,
            `
                <button class="btn btn-xs btn-info" onclick="showDetail(${apt.id})" title="Detail">
                    <i class="fas fa-eye"></i>
                </button>
                <button class="btn btn-xs btn-warning" onclick="showStatusModal(${apt.id}, '${apt.status}')" title="Update Status">
                    <i class="fas fa-edit"></i>
                </button>
                ${confirmationButton}
                ${manualConfirmationButton}
                ${['cancelled', 'completed', 'no_show'].includes(apt.status) ? `
                <button class="btn btn-xs btn-secondary" onclick="archiveAppointment(${apt.id})" title="Arsipkan">
                    <i class="fas fa-archive"></i>
                </button>
                ` : ''}
            `
        ]);
    });

    appointmentsTable.draw();
}

async function manualConfirmAppointment(appointmentId) {
    const apt = allAppointments.find(item => item.id === appointmentId);
    if (!apt) return;

    if (!isManuallyConfirmable(apt)) {
        showToast('Appointment ini sudah diproses', 'error');
        return;
    }

    if (!confirm(`Konfirmasi bahwa ${apt.patient_name} sudah hadir?\n\nStatus appointment akan diubah menjadi Confirmed.`)) {
        return;
    }

    try {
        const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : '';
        const response = await fetch(`${API_BASE}/${appointmentId}/manual-confirm`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            }
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Gagal mengonfirmasi kehadiran');
        }

        showToast(data.message, 'success');
        // The old status filter no longer matches the confirmed appointment. Show
        // all statuses instead of replacing the complete list with only confirmed rows.
        if ($('#filter-status').val() === apt.status) {
            $('#filter-status').val('');
        }
        await loadAppointments();
    } catch (error) {
        console.error('Error manually confirming attendance:', error);
        showToast(error.message || 'Gagal mengonfirmasi kehadiran', 'error');
    }
}

function getStatusBadge(status, cancellationReason) {
    const labels = {
        'pending': 'Pending',
        'pending_confirmation': 'Menunggu Konfirmasi',
        'confirmed': 'Confirmed',
        'completed': 'Completed',
        'cancelled': 'Cancelled',
        'no_show': 'No Show'
    };
    const label = labels[status] || status;
    const tooltip = status === 'cancelled' && cancellationReason
        ? ` title="${escapeHtml(cancellationReason)}"`
        : '';
    return `<span class="status-badge status-${status}"${tooltip}>${label}</span>`;
}

function toggleCancellationReasonField(status) {
    const group = document.getElementById('status-cancel-reason-group');
    if (!group) return;
    if (status === 'cancelled') {
        group.style.display = '';
    } else {
        group.style.display = 'none';
    }
}

function updateStatistics(appointments) {
    const stats = {
        pending: 0,
        pending_confirmation: 0,
        confirmed: 0,
        completed: 0,
        total: appointments.length
    };

    appointments.forEach(apt => {
        if (stats.hasOwnProperty(apt.status)) {
            stats[apt.status]++;
        }
    });

    $('#stats-pending').text(stats.pending + stats.pending_confirmation);
    $('#stats-confirmed').text(stats.confirmed);
    $('#stats-completed').text(stats.completed);
    $('#stats-total').text(stats.total);
}

function showDetail(appointmentId) {
    const apt = allAppointments.find(a => a.id === appointmentId);
    if (!apt) return;

    const complaintBlock = escapeHtml(apt.chief_complaint || '-').replace(/\n/g, '<br>');
    const notesBlock = apt.notes ? escapeHtml(apt.notes).replace(/\n/g, '<br>') : '';
    const displayedCancellationReason = AUTO_NO_CONFIRMATION_REASONS.includes(apt.cancellation_reason)
        ? apt.cancellation_reason.replace(/(\d{2})\.(\d{2})(?= WIB)/g, '$1:$2')
        : apt.cancellation_reason;
    const cancellationReasonBlock = displayedCancellationReason ? escapeHtml(displayedCancellationReason).replace(/\n/g, '<br>') : '';
    const cancelledByLabel = apt.cancelled_by === 'patient' ? 'Pasien' : apt.cancelled_by === 'staff' ? 'Staff Klinik' : apt.cancelled_by === 'system' ? 'Sistem' : '-';
    const cancelledAtLabel = apt.cancelled_at ? DibyaDateTime.dateTime(new Date(apt.cancelled_at)) : null;

    const detailHtml = `
        <div class="appointment-details">
            <div class="row">
                <div class="col-md-6">
                    <p><strong>ID Appointment:</strong> ${apt.id}</p>
                    <p><strong>Tanggal:</strong> ${apt.dateFormatted}</p>
                    <p><strong>Sesi:</strong> ${escapeHtml(getSessionText(apt))}</p>
                    <p><strong>Waktu:</strong> ${escapeHtml(getTimeText(apt))}</p>
                    <p><strong>Slot:</strong> ${escapeHtml(getSlotText(apt))}</p>
                </div>
                <div class="col-md-6">
                    <p><strong>Nama Pasien:</strong> ${apt.patient_name}</p>
                    <p><strong>ID Pasien:</strong> ${apt.patient_id}</p>
                    <p><strong>Telepon:</strong> ${apt.patient_phone || '-'}</p>
                    <p><strong>Email:</strong> ${apt.email || '-'}</p>
                    <p><strong>Status:</strong> ${getStatusBadge(apt.status, apt.cancellation_reason)}</p>
                </div>
            </div>
            <hr>
            <p><strong>Keluhan Utama / Tujuan Konsultasi:</strong></p>
            <p style="background: #f8f9fa; padding: 10px; border-radius: 5px;">${complaintBlock}</p>
            ${notesBlock ? `
                <p><strong>Catatan Staff:</strong></p>
                <p style="background: #fff3cd; padding: 10px; border-radius: 5px;">${notesBlock}</p>
            ` : ''}
            ${apt.status === 'cancelled' ? `
                <hr>
                <p><strong>Dibatalkan Oleh:</strong> ${escapeHtml(cancelledByLabel)}</p>
                ${cancellationReasonBlock ? `
                    <p><strong>Alasan Pembatalan:</strong></p>
                    <p style="background: #fdecea; padding: 10px; border-radius: 5px;">${cancellationReasonBlock}</p>
                ` : ''}
                ${cancelledAtLabel ? `<p><small class="text-muted">Dibatalkan: ${escapeHtml(cancelledAtLabel)}</small></p>` : ''}
            ` : ''}
            <hr>
            <p><small class="text-muted">Dibuat: ${DibyaDateTime.dateTime(new Date(apt.created_at))}</small></p>
            <p><small class="text-muted">Update Terakhir: ${DibyaDateTime.dateTime(new Date(apt.updated_at))}</small></p>
        </div>
    `;

    $('#detail-content').html(detailHtml);
    $('#detailModal').modal('show');
}

function showStatusModal(appointmentId, currentStatus) {
    $('#status-appointment-id').val(appointmentId);
    $('#status-select').val(currentStatus);
    const appointment = allAppointments.find(a => a.id === appointmentId);
    $('#status-notes').val(appointment?.notes || '');
    $('#status-cancel-reason').val(appointment?.cancellation_reason || '');
    toggleCancellationReasonField(currentStatus);
    $('#statusModal').modal('show');
}

async function updateStatus() {
    try {
        const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');
        const appointmentId = $('#status-appointment-id').val();
        const status = $('#status-select').val();
        const notes = $('#status-notes').val();
        const cancellationReasonInput = document.getElementById('status-cancel-reason');
        const cancellationReasonValue = cancellationReasonInput ? cancellationReasonInput.value.trim() : '';

        if (status === 'cancelled' && cancellationReasonValue.length < 10) {
            showToast('Mohon isi alasan pembatalan minimal 10 karakter.', 'error');
            cancellationReasonInput?.focus();
            return;
        }

        const response = await fetch(`${API_BASE}/${appointmentId}/status`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ status, notes, cancellationReason: status === 'cancelled' ? cancellationReasonValue : null })
        });

        if (!response.ok) throw new Error('Failed to update status');

        $('#statusModal').modal('hide');
        showToast('Status berhasil diupdate', 'success');
        loadAppointments();

    } catch (error) {
        console.error('Error updating status:', error);
        showToast('Gagal update status', 'error');
    }
}

function resetFilters() {
    $('#filter-date').val('');
    $('#filter-session').val('');
    $('#filter-status').val('');
    loadAppointments();
}

function showToast(message, type) {
    const bgColor = type === 'success' ? '#28a745' : (type === 'info' ? '#17a2b8' : '#dc3545');
    const toastId = 'toast-' + Date.now();
    const toast = `
        <div id="${toastId}" class="kelola-toast" style="position: fixed; top: 20px; right: 20px; z-index: 9999;
                    background: ${bgColor}; color: white; padding: 15px 20px;
                    border-radius: 5px; box-shadow: 0 4px 6px rgba(0,0,0,0.3);">
            ${message}
        </div>
    `;
    $('body').append(toast);
    setTimeout(() => {
        $('#' + toastId).fadeOut(500, function() { $(this).remove(); });
    }, 3000);
}

async function archiveAppointment(appointmentId) {
    const apt = allAppointments.find(a => a.id === appointmentId);
    if (!apt) return;

    if (!confirm(`Arsipkan appointment untuk ${apt.patient_name}?\n\nAppointment akan dipindahkan ke arsip dan dapat dikembalikan nanti jika diperlukan.`)) {
        return;
    }

    try {
        const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');

        // Move to archive via API
        const response = await fetch(`/api/appointment-archive/archive-single/${appointmentId}`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                archived_reason: 'Manually archived by staff'
            })
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.message || 'Failed to archive appointment');
        }

        showToast('Appointment berhasil diarsipkan', 'success');

        // Reload appointments
        await loadAppointments();

    } catch (error) {
        console.error('Error archiving appointment:', error);
        showToast('Gagal mengarsipkan appointment: ' + error.message, 'error');
    }
}

async function triggerConfirmationPopup(appointmentId) {
    const apt = allAppointments.find(a => a.id === appointmentId);
    if (!apt) return;

    if (apt.status !== 'pending_confirmation') {
        showToast('Popup hanya untuk booking yang masih menunggu konfirmasi', 'error');
        return;
    }

    if (!confirm(`Kirim popup konfirmasi kehadiran untuk ${apt.patient_name}?\n\nPopup akan muncul saat pasien membuka portal pasien.`)) {
        return;
    }

    try {
        const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '') || (typeof window !== 'undefined' && typeof window.getAuthToken === 'function' ? window.getAuthToken() : '');
        const response = await fetch(`${API_BASE}/${appointmentId}/trigger-confirmation-popup`, {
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

        showToast(data.message || 'Popup konfirmasi dikirim', 'success');
        await loadAppointments();
    } catch (error) {
        console.error('Error triggering confirmation popup:', error);
        showToast(error.message || 'Gagal mengirim popup konfirmasi', 'error');
    }
}

function logout() {
    localStorage.removeItem(window.TOKEN_KEY);
    sessionStorage.removeItem(window.TOKEN_KEY);
    localStorage.removeItem('idToken');
    localStorage.removeItem('userProfile');
    window.location.href = 'login.html';
}

// Export global functions that are actually defined
window.initKelolaAppointment = initKelolaAppointment;
window.showDetail = showDetail;
window.showStatusModal = showStatusModal;
window.updateStatus = updateStatus;
window.resetFilters = resetFilters;
window.logout = logout;
window.loadAppointments = loadAppointments;
window.archiveAppointment = archiveAppointment;
window.triggerConfirmationPopup = triggerConfirmationPopup;
window.manualConfirmAppointment = manualConfirmAppointment;


})(); // End IIFE
