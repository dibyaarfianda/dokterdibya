/**
 * Penjualan Obat Module
 * Medication sales for hospital patients (RSIA Melinda, RSUD Gambiran, RS Bhayangkara)
 */

import { getIdToken } from './vps-auth-v2.js';

const API_URL = window.location.hostname === 'localhost'
    ? 'http://localhost:3000/api'
    : 'https://dokterdibya.com/api';

let currentUser = null;
let currentSales = [];
let currentSaleData = null;
let obatOptions = [];
// patientSearchTimeout removed - using direct text input now

function hasAccountPermission(permission) {
    return typeof window.hasAccountPermission !== 'function'
        || window.hasAccountPermission(permission);
}

// Hospital options
const HOSPITALS = [
    { value: 'rsia_melinda', label: 'RSIA Melinda' },
    { value: 'rsud_gambiran', label: 'RSUD Gambiran' },
    { value: 'rs_bhayangkara', label: 'RS Bhayangkara' }
];

// Format currency
function formatRupiah(amount) {
    const number = Math.round(amount || 0);
    return 'Rp ' + number.toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

// Parse rupiah to number
function parseRupiah(str) {
    if (typeof str === 'number') return str;
    return parseInt(String(str).replace(/[^\d]/g, '')) || 0;
}

// Calculate age from birth date
function calculateAge(birthDate) {
    if (!birthDate) return '-';
    const today = new Date();
    const birth = new Date(birthDate);
    let age = today.getFullYear() - birth.getFullYear();
    const monthDiff = today.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
        age--;
    }
    return age + ' tahun';
}

// Get auth token
async function getToken() {
    if (window.getAuthToken) {
        return window.getAuthToken();
    }
    return await getIdToken();
}

// API helper
async function apiRequest(endpoint, options = {}) {
    const token = await getToken();
    const response = await fetch(`${API_URL}${endpoint}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            ...options.headers
        }
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error || data.message || 'Request failed');
    }
    return data;
}

// Show alert using SweetAlert2 or fallback
function showAlert(type, message) {
    if (window.Swal) {
        window.Swal.fire({
            icon: type === 'error' ? 'error' : 'success',
            title: type === 'error' ? 'Error' : 'Sukses',
            text: message,
            timer: type === 'error' ? undefined : 2000,
            showConfirmButton: type === 'error'
        });
    } else {
        alert(message);
    }
}

// Show confirm dialog
async function showConfirm(title, text) {
    if (window.Swal) {
        const result = await window.Swal.fire({
            title,
            text,
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Ya',
            cancelButtonText: 'Batal'
        });
        return result.isConfirmed;
    }
    return confirm(`${title}\n${text}`);
}

// Render the page
function renderPage() {
    const container = document.getElementById('penjualan-obat-page');
    if (!container) return;

    // Get current month date range as default
    const now = new Date();
    const firstDayOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    container.innerHTML = `
        <style>
            #penjualan-obat-page .obat-sales-toolbar {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                flex-wrap: wrap !important;
                gap: 12px !important;
            }
            #penjualan-obat-page #btn-new-obat-sale {
                flex-shrink: 0 !important;
                white-space: nowrap !important;
            }
            #penjualan-obat-page .obat-sales-filters {
                display: grid !important;
                grid-template-columns: minmax(340px, 1fr) 160px 180px !important;
                align-items: center !important;
                gap: 8px !important;
                flex: 0 1 710px !important;
                min-width: 0 !important;
                max-width: 100% !important;
                margin-left: auto !important;
            }
            #penjualan-obat-page .obat-sales-date-range {
                display: grid !important;
                grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) !important;
                align-items: center !important;
                gap: 8px !important;
                min-width: 0 !important;
            }
            #penjualan-obat-page .obat-sales-filters .form-control,
            #penjualan-obat-page #btn-new-obat-sale {
                height: 38px !important;
            }
            #penjualan-obat-page .obat-sales-filters > .form-control {
                width: 100% !important;
                min-width: 0 !important;
            }
            #penjualan-obat-page .obat-sales-date-separator {
                color: #6c757d !important;
                white-space: nowrap !important;
            }
            @media (max-width: 991.98px) {
                #penjualan-obat-page .obat-sales-filters {
                    flex-basis: 100% !important;
                    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                }
                #penjualan-obat-page .obat-sales-date-range {
                    grid-column: 1 / -1 !important;
                }
            }
            @media (max-width: 575.98px) {
                #penjualan-obat-page .obat-sales-filters .form-control {
                    font-size: 14px !important;
                    padding-left: 8px !important;
                }
            }
        </style>
        <div class="container-fluid">
            <!-- Header with New Sale Button and Filters -->
            <div class="row mb-3">
                <div class="col-12">
                    <div class="obat-sales-toolbar">
                        ${hasAccountPermission('medications.sales_write') ? `<button class="btn btn-primary" id="btn-new-obat-sale">
                            <i class="fas fa-plus"></i> Penjualan Baru
                        </button>` : '<span></span>'}
                        <div class="obat-sales-filters" role="group" aria-label="Filter penjualan obat">
                            <div class="obat-sales-date-range" role="group" aria-label="Rentang tanggal penjualan">
                                <input type="date" class="form-control" id="filter-date-from" aria-label="Tanggal mulai" value="${firstDayOfMonth}">
                                <span class="obat-sales-date-separator">s/d</span>
                                <input type="date" class="form-control" id="filter-date-to" aria-label="Tanggal akhir" value="${today}">
                            </div>
                            <select class="form-control" id="filter-status" aria-label="Status penjualan">
                                <option value="">Semua Status</option>
                                <option value="draft">Draft</option>
                                <option value="payment_pending">Payment Pending</option>
                                <option value="paid">Paid</option>
                            </select>
                            <select class="form-control" id="filter-hospital" aria-label="Rumah sakit">
                                <option value="">Semua RS</option>
                                ${HOSPITALS.map(h => `<option value="${h.value}">${h.label}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Summary Cards -->
            <div class="row mb-3">
                <div class="col-md-3 col-sm-6">
                    <div class="small-box bg-success">
                        <div class="inner">
                            <h4 id="summary-paid">Rp 0</h4>
                            <p>Total Lunas</p>
                        </div>
                        <div class="icon"><i class="fas fa-check-circle"></i></div>
                    </div>
                </div>
                <div class="col-md-3 col-sm-6">
                    <div class="small-box bg-warning">
                        <div class="inner">
                            <h4 id="summary-pending">Rp 0</h4>
                            <p>Total Pending</p>
                        </div>
                        <div class="icon"><i class="fas fa-clock"></i></div>
                    </div>
                </div>
                <div class="col-md-3 col-sm-6">
                    <div class="small-box bg-info">
                        <div class="inner">
                            <h4 id="summary-draft">Rp 0</h4>
                            <p>Total Draft</p>
                        </div>
                        <div class="icon"><i class="fas fa-file-alt"></i></div>
                    </div>
                </div>
                <div class="col-md-3 col-sm-6">
                    <div class="small-box bg-primary">
                        <div class="inner">
                            <h4 id="summary-total">Rp 0</h4>
                            <p>Grand Total</p>
                        </div>
                        <div class="icon"><i class="fas fa-calculator"></i></div>
                    </div>
                </div>
            </div>

            <!-- Sales List -->
            <div class="row">
                <div class="col-12">
                    <div class="card">
                        <div class="card-header">
                            <h3 class="card-title">Daftar Penjualan Obat <span id="sales-count" class="badge badge-secondary ml-2">0</span></h3>
                        </div>
                        <div class="card-body table-responsive p-0">
                            <table class="table table-hover table-striped" id="obat-sales-table">
                                <thead>
                                    <tr>
                                        <th>No. Penjualan</th>
                                        <th>Tanggal</th>
                                        <th>Pasien</th>
                                        <th>Rumah Sakit</th>
                                        <th>Total</th>
                                        <th>Status</th>
                                        <th>Aksi</th>
                                    </tr>
                                </thead>
                                <tbody id="obat-sales-tbody">
                                    <tr>
                                        <td colspan="7" class="text-center py-4">
                                            <i class="fas fa-spinner fa-spin"></i> Memuat data...
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Sale Form Modal -->
        <div class="modal fade" id="modal-obat-sale" tabindex="-1" data-backdrop="static">
            <div class="modal-dialog modal-xl">
                <div class="modal-content">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title" id="modal-sale-title">Penjualan Baru</h5>
                        <button type="button" class="close text-white" data-dismiss="modal">
                            <span>&times;</span>
                        </button>
                    </div>
                    <div class="modal-body">
                        <form id="form-obat-sale">
                            <input type="hidden" id="sale-id" value="">

                            <div class="row mb-3">
                                <!-- Patient Name Input -->
                                <div class="col-md-5">
                                    <div class="form-group">
                                        <label>Nama Pasien <span class="text-danger">*</span></label>
                                        <input type="text" class="form-control" id="patient-name"
                                               placeholder="Masukkan nama pasien..." required>
                                    </div>
                                </div>

                                <!-- Patient Age Input -->
                                <div class="col-md-3">
                                    <div class="form-group">
                                        <label>Umur</label>
                                        <input type="text" class="form-control" id="patient-age"
                                               placeholder="cth: 25 tahun">
                                    </div>
                                </div>

                                <!-- Hospital Selection -->
                                <div class="col-md-4">
                                    <div class="form-group">
                                        <label>Rumah Sakit <span class="text-danger">*</span></label>
                                        <select class="form-control" id="hospital-source" required>
                                            <option value="">-- Pilih Rumah Sakit --</option>
                                            ${HOSPITALS.map(h => `<option value="${h.value}">${h.label}</option>`).join('')}
                                        </select>
                                    </div>
                                </div>
                            </div>

                            <!-- Obat Items -->
                            <div class="card">
                                <div class="card-header bg-light">
                                    <h6 class="mb-0"><i class="fas fa-pills"></i> Item Obat/Alkes</h6>
                                </div>
                                <div class="card-body">
                                    <table class="table table-bordered" id="obat-items-table">
                                        <thead class="thead-light">
                                            <tr>
                                                <th style="width: 40%;">Obat/Alkes</th>
                                                <th style="width: 15%;">Qty</th>
                                                <th style="width: 20%;">Harga</th>
                                                <th style="width: 20%;">Subtotal</th>
                                                <th style="width: 5%;"></th>
                                            </tr>
                                        </thead>
                                        <tbody id="obat-items-tbody">
                                            <!-- Items will be added here -->
                                        </tbody>
                                        <tfoot>
                                            <tr>
                                                <td colspan="5">
                                                    <button type="button" class="btn btn-outline-primary btn-sm" id="btn-add-obat-item">
                                                        <i class="fas fa-plus"></i> Tambah Item
                                                    </button>
                                                </td>
                                            </tr>
                                            <tr class="bg-light">
                                                <td colspan="3" class="text-right"><strong>TOTAL:</strong></td>
                                                <td colspan="2"><strong id="grand-total">Rp 0</strong></td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                            </div>
                        </form>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                        <button type="button" class="btn btn-primary" id="btn-save-sale">
                            <i class="fas fa-save"></i> Simpan Draft
                        </button>
                        <button type="button" class="btn btn-success d-none" id="btn-save-sale-paid" title="Simpan dan langsung tandai lunas (Tunai)">
                            <i class="fas fa-check"></i> Lunas
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- View Sale Modal -->
        <div class="modal fade" id="modal-view-sale" tabindex="-1">
            <div class="modal-dialog modal-lg">
                <div class="modal-content">
                    <div class="modal-header bg-info text-white">
                        <h5 class="modal-title">Detail Penjualan</h5>
                        <button type="button" class="close text-white" onclick="window.hideObatSaleModal('modal-view-sale')">
                            <span>&times;</span>
                        </button>
                    </div>
                    <div class="modal-body" id="view-sale-content">
                        <!-- Content will be loaded here -->
                    </div>
                    <div class="modal-footer" id="view-sale-footer">
                        <!-- Actions will be added here -->
                    </div>
                </div>
            </div>
        </div>
    `;

    setupEventListeners();
    loadSales();
    loadObatOptions();
}

// Setup event listeners
function setupEventListeners() {
    // New sale button
    document.getElementById('btn-new-obat-sale')?.addEventListener('click', () => openSaleModal());

    // Filter changes
    document.getElementById('filter-status')?.addEventListener('change', loadSales);
    document.getElementById('filter-hospital')?.addEventListener('change', loadSales);
    document.getElementById('filter-date-from')?.addEventListener('change', loadSales);
    document.getElementById('filter-date-to')?.addEventListener('change', loadSales);

    // Add obat item
    document.getElementById('btn-add-obat-item')?.addEventListener('click', addObatItemRow);

    // Save sale
    document.getElementById('btn-save-sale')?.addEventListener('click', () => saveSale());
    document.getElementById('btn-save-sale-paid')?.addEventListener('click', () => saveSale({ markPaid: true }));
}

// Load sales list
async function loadSales() {
    const tbody = document.getElementById('obat-sales-tbody');
    if (!tbody) return;

    tbody.innerHTML = `
        <tr>
            <td colspan="7" class="text-center py-4">
                <i class="fas fa-spinner fa-spin"></i> Memuat data...
            </td>
        </tr>
    `;

    try {
        const status = document.getElementById('filter-status')?.value || '';
        const hospital = document.getElementById('filter-hospital')?.value || '';
        const dateFrom = document.getElementById('filter-date-from')?.value || '';
        const dateTo = document.getElementById('filter-date-to')?.value || '';

        let endpoint = '/obat-sales?limit=10000&';
        if (status) endpoint += `status=${status}&`;
        if (hospital) endpoint += `hospital_source=${hospital}&`;
        if (dateFrom) endpoint += `date_from=${dateFrom}&`;
        if (dateTo) endpoint += `date_to=${dateTo}&`;

        const data = await apiRequest(endpoint);
        currentSales = data.data || [];

        // Update summary cards
        updateSummary(currentSales);

        // Update sales count
        const countEl = document.getElementById('sales-count');
        if (countEl) countEl.textContent = currentSales.length;

        if (currentSales.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="7" class="text-center py-4 text-muted">
                        <i class="fas fa-inbox fa-2x mb-2"></i><br>
                        Belum ada data penjualan
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = currentSales.map(sale => {
            const statusBadge = getStatusBadge(sale.status);
            const hospitalLabel = HOSPITALS.find(h => h.value === sale.hospital_source)?.label || sale.hospital_source;
            const createdAt = DibyaDateTime.date(new Date(sale.created_at), {
                day: '2-digit', month: 'short', year: 'numeric'
            });

            return `
                <tr>
                    <td><strong>${sale.sale_number}</strong></td>
                    <td>${createdAt}</td>
                    <td>
                        ${sale.patient_name || '-'}
                        ${sale.patient_age ? `<br><small class="text-muted">${sale.patient_age}</small>` : ''}
                    </td>
                    <td>${hospitalLabel}</td>
                    <td>${formatRupiah(sale.total)}</td>
                    <td>${statusBadge}</td>
                    <td>
                        <button class="btn btn-sm btn-info" onclick="window.viewObatSale(${sale.id})" title="Lihat">
                            <i class="fas fa-eye"></i>
                        </button>
                        ${sale.status === 'draft' && hasAccountPermission('medications.sales_write') ? `
                            <button class="btn btn-sm btn-warning" onclick="window.editObatSale(${sale.id})" title="Edit">
                                <i class="fas fa-edit"></i>
                            </button>
                        ` : ''}
                        ${sale.status === 'draft' && hasAccountPermission('medications.sales_delete') ? `
                            <button class="btn btn-sm btn-danger" onclick="window.deleteObatSale(${sale.id})" title="Hapus">
                                <i class="fas fa-trash"></i>
                            </button>
                        ` : ''}
                    </td>
                </tr>
            `;
        }).join('');

    } catch (error) {
        console.error('Failed to load sales:', error);
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="text-center py-4 text-danger">
                    <i class="fas fa-exclamation-circle"></i> Gagal memuat data: ${error.message}
                </td>
            </tr>
        `;
        updateSummary([]);
    }
}

// Update summary cards
function updateSummary(sales) {
    let totalPaid = 0;
    let totalPending = 0;
    let totalDraft = 0;

    sales.forEach(sale => {
        const amount = parseFloat(sale.total) || 0;
        if (sale.status === 'paid') {
            totalPaid += amount;
        } else if (sale.status === 'payment_pending' || sale.status === 'confirmed') {
            totalPending += amount;
        } else if (sale.status === 'draft') {
            totalDraft += amount;
        }
    });

    const grandTotal = totalPaid + totalPending + totalDraft;

    const paidEl = document.getElementById('summary-paid');
    const pendingEl = document.getElementById('summary-pending');
    const draftEl = document.getElementById('summary-draft');
    const totalEl = document.getElementById('summary-total');

    if (paidEl) paidEl.textContent = formatRupiah(totalPaid);
    if (pendingEl) pendingEl.textContent = formatRupiah(totalPending);
    if (draftEl) draftEl.textContent = formatRupiah(totalDraft);
    if (totalEl) totalEl.textContent = formatRupiah(grandTotal);
}

// Get status badge HTML
function getStatusBadge(status) {
    const badges = {
        draft: '<span class="badge badge-secondary">Draft</span>',
        confirmed: '<span class="badge badge-info">Confirmed</span>',
        payment_pending: '<span class="badge badge-warning">Payment Pending</span>',
        paid: '<span class="badge badge-success">Paid</span>'
    };
    return badges[status] || status;
}

// Payment method labels
const PAYMENT_METHODS = {
    cash: 'Tunai',
    bpjs: 'BPJS',
    insurance: 'Asuransi'
};

// Load obat options for dropdown
async function loadObatOptions() {
    try {
        const data = await apiRequest('/obat');
        obatOptions = (data.data || []).filter(item => item.stock > 0);
    } catch (error) {
        console.error('Failed to load obat options:', error);
        obatOptions = [];
    }
}

// Clear patient form fields
function clearPatientForm() {
    document.getElementById('patient-name').value = '';
    document.getElementById('patient-age').value = '';
}

// Open sale modal (new or edit)
function openSaleModal(saleData = null) {
    currentSaleData = saleData;

    document.getElementById('modal-sale-title').textContent = saleData ? 'Edit Penjualan' : 'Penjualan Baru';
    document.getElementById('sale-id').value = saleData?.id || '';
    document.getElementById('btn-save-sale-paid')?.classList
        .toggle('d-none', !hasAccountPermission('billing.finalize'));
    document.getElementById('hospital-source').value = saleData?.hospital_source || '';

    // Clear items and patient form
    document.getElementById('obat-items-tbody').innerHTML = '';
    clearPatientForm();

    if (saleData) {
        // Set patient name and age
        document.getElementById('patient-name').value = saleData.patient_name || '';
        document.getElementById('patient-age').value = saleData.patient_age || '';

        // Load items
        if (saleData.items && saleData.items.length > 0) {
            saleData.items.forEach(item => addObatItemRow(item));
        }
    }

    // Add one empty row if no items
    if (document.getElementById('obat-items-tbody').children.length === 0) {
        addObatItemRow();
    }

    updateGrandTotal();
    $('#modal-obat-sale').modal('show');
}

// Add obat item row
function addObatItemRow(itemData = null) {
    const tbody = document.getElementById('obat-items-tbody');
    if (!tbody) return;

    const index = tbody.children.length;
    const row = document.createElement('tr');
    row.className = 'obat-item-row';
    row.dataset.index = index;

    const obatSelect = `
        <select class="form-control form-control-sm obat-select" data-index="${index}" onchange="window.onObatSelect(${index})">
            <option value="">-- Pilih Obat --</option>
            ${obatOptions.map(o => `
                <option value="${o.id}"
                        data-code="${o.code}"
                        data-name="${o.name}"
                        data-price="${o.price}"
                        data-stock="${o.stock}"
                        ${itemData && itemData.obat_id == o.id ? 'selected' : ''}>
                    ${o.code} - ${o.name} (Stok: ${o.stock})
                </option>
            `).join('')}
        </select>
    `;

    row.innerHTML = `
        <td>${obatSelect}</td>
        <td>
            <input type="number" class="form-control form-control-sm text-center item-qty"
                   value="${itemData?.quantity || 1}" min="1" data-index="${index}"
                   onchange="window.updateItemSubtotal(${index})">
        </td>
        <td>
            <input type="number" class="form-control form-control-sm text-right item-price"
                   value="${itemData?.price || 0}" min="0" step="1000" data-index="${index}"
                   onchange="window.updateItemSubtotal(${index})">
        </td>
        <td class="text-right">
            <span class="item-subtotal">${formatRupiah(itemData?.total || 0)}</span>
        </td>
        <td class="text-center">
            <button type="button" class="btn btn-danger btn-sm" onclick="window.removeObatItem(${index})">
                <i class="fas fa-times"></i>
            </button>
        </td>
    `;

    tbody.appendChild(row);

    if (itemData) {
        updateItemSubtotal(index);
    }
}

// On obat select
window.onObatSelect = function(index) {
    const row = document.querySelector(`.obat-item-row[data-index="${index}"]`);
    if (!row) return;

    const select = row.querySelector('.obat-select');
    const option = select.options[select.selectedIndex];
    const price = option.dataset.price || 0;

    row.querySelector('.item-price').value = price;
    updateItemSubtotal(index);
};

// Update item subtotal
window.updateItemSubtotal = function(index) {
    const row = document.querySelector(`.obat-item-row[data-index="${index}"]`);
    if (!row) return;

    const qty = parseInt(row.querySelector('.item-qty').value) || 0;
    const price = parseFloat(row.querySelector('.item-price').value) || 0;
    const subtotal = qty * price;

    row.querySelector('.item-subtotal').textContent = formatRupiah(subtotal);
    updateGrandTotal();
};

// Remove obat item
window.removeObatItem = function(index) {
    const row = document.querySelector(`.obat-item-row[data-index="${index}"]`);
    if (row) {
        row.remove();
        updateGrandTotal();
    }
};

// Update grand total
function updateGrandTotal() {
    let total = 0;
    document.querySelectorAll('.obat-item-row').forEach(row => {
        const qty = parseInt(row.querySelector('.item-qty').value) || 0;
        const price = parseFloat(row.querySelector('.item-price').value) || 0;
        total += qty * price;
    });
    document.getElementById('grand-total').textContent = formatRupiah(total);
}

// Save sale
let saleSaving = false;

async function saveSale({ markPaid = false } = {}) {
    if (saleSaving) return;
    const patientName = document.getElementById('patient-name').value.trim();
    const patientAge = document.getElementById('patient-age').value.trim();
    const hospitalSource = document.getElementById('hospital-source').value;
    const saleId = document.getElementById('sale-id').value;

    if (!patientName) {
        showAlert('error', 'Masukkan nama pasien terlebih dahulu');
        return;
    }

    if (!hospitalSource) {
        showAlert('error', 'Pilih rumah sakit terlebih dahulu');
        return;
    }

    // Collect items
    const items = [];
    document.querySelectorAll('.obat-item-row').forEach(row => {
        const select = row.querySelector('.obat-select');
        const option = select.options[select.selectedIndex];

        if (select.value) {
            items.push({
                obat_id: parseInt(select.value),
                obat_code: option.dataset.code || '',
                obat_name: option.dataset.name || '',
                quantity: parseInt(row.querySelector('.item-qty').value) || 1,
                price: parseFloat(row.querySelector('.item-price').value) || 0
            });
        }
    });

    if (items.length === 0) {
        showAlert('error', 'Tambahkan minimal satu item obat');
        return;
    }

    if (markPaid) {
        const total = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
        const ok = await showConfirm('Simpan sebagai Lunas?',
            `Total ${formatRupiah(total)} dibayar tunai. Stok obat langsung dikurangi dan penjualan tidak bisa diubah lagi.`);
        if (!ok) return;
    }

    saleSaving = true;
    const saveButtons = ['btn-save-sale', 'btn-save-sale-paid']
        .map(id => document.getElementById(id)).filter(Boolean);
    saveButtons.forEach(btn => { btn.disabled = true; });

    let savedId = saleId;
    try {
        const payload = {
            patient_name: patientName,
            patient_age: patientAge || null,
            hospital_source: hospitalSource,
            items
        };

        if (saleId) {
            await apiRequest(`/obat-sales/${saleId}`, {
                method: 'PUT',
                body: JSON.stringify(payload)
            });
        } else {
            const created = await apiRequest('/obat-sales', {
                method: 'POST',
                body: JSON.stringify(payload)
            });
            savedId = created?.data?.id;
            // Later clicks edit this draft instead of creating a second one.
            if (savedId) document.getElementById('sale-id').value = savedId;
        }
    } catch (error) {
        console.error('Failed to save sale:', error);
        showAlert('error', error.message);
        saleSaving = false;
        saveButtons.forEach(btn => { btn.disabled = false; });
        return;
    }

    if (markPaid) {
        try {
            if (!savedId) throw new Error('Nomor penjualan tidak diterima dari server');
            await apiRequest(`/obat-sales/${savedId}/confirm`, {
                method: 'POST',
                body: JSON.stringify({ payment_method: 'cash' })
            });
            showAlert('success', 'Penjualan disimpan dan ditandai lunas');
        } catch (error) {
            console.error('Failed to mark sale paid:', error);
            showAlert('error', `Penjualan tersimpan sebagai draft, tetapi belum lunas: ${error.message}`);
            saleSaving = false;
            saveButtons.forEach(btn => { btn.disabled = false; });
            loadSales();
            return;
        }
    } else {
        showAlert('success', saleId ? 'Penjualan berhasil diperbarui' : 'Penjualan berhasil disimpan');
    }

    saleSaving = false;
    saveButtons.forEach(btn => { btn.disabled = false; });
    $('#modal-obat-sale').modal('hide');
    loadSales();
}

// View sale
// Reliable modal show/hide (Bootstrap jQuery or pure-JS fallback)
function showModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    if (window.$ && window.$.fn && window.$.fn.modal) {
        try { $(el).modal('show'); return; } catch(e) {}
    }
    // Pure JS fallback
    el.style.display = 'block';
    el.classList.add('show');
    document.body.classList.add('modal-open');
    let backdrop = document.getElementById('_modal_backdrop_' + modalId);
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = '_modal_backdrop_' + modalId;
        backdrop.className = 'modal-backdrop fade show';
        backdrop.style.zIndex = '1040';
        backdrop.onclick = function() { hideModal(modalId); };
        document.body.appendChild(backdrop);
    }
}
function hideModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    if (window.$ && window.$.fn && window.$.fn.modal) {
        try { $(el).modal('hide'); return; } catch(e) {}
    }
    el.style.display = 'none';
    el.classList.remove('show');
    document.body.classList.remove('modal-open');
    const backdrop = document.getElementById('_modal_backdrop_' + modalId);
    if (backdrop) backdrop.remove();
}

// Used by onclick handlers in this module's markup (ES module scope is not global)
window.hideObatSaleModal = hideModal;

window.viewObatSale = async function(id) {
    try {
        const data = await apiRequest(`/obat-sales/${id}`);
        const sale = data.data;
        if (!sale) throw new Error('Data penjualan tidak ditemukan');

        const hospitalLabel = HOSPITALS.find(h => h.value === sale.hospital_source)?.label || sale.hospital_source;
        const createdAt = DibyaDateTime.date(new Date(sale.created_at), {
            day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });

        // Payment method label
        const paymentMethodLabel = sale.payment_method ? PAYMENT_METHODS[sale.payment_method] || sale.payment_method : '-';

        const content = document.getElementById('view-sale-content');
        content.innerHTML = `
            <div class="row mb-3">
                <div class="col-md-6">
                    <p><strong>No. Penjualan:</strong> ${sale.sale_number}</p>
                    <p><strong>Tanggal:</strong> ${createdAt}</p>
                    <p><strong>Dibuat oleh:</strong> ${sale.created_by || '-'}</p>
                </div>
                <div class="col-md-6">
                    <p><strong>Pasien:</strong> ${sale.patient_name || '-'}</p>
                    <p><strong>Umur:</strong> ${sale.patient_age || '-'}</p>
                    <p><strong>Rumah Sakit:</strong> ${hospitalLabel}</p>
                </div>
            </div>

            <table class="table table-bordered">
                <thead class="thead-light">
                    <tr>
                        <th>Obat/Alkes</th>
                        <th class="text-center">Qty</th>
                        <th class="text-right">Harga</th>
                        <th class="text-right">Subtotal</th>
                    </tr>
                </thead>
                <tbody>
                    ${(sale.items || []).map(item => `
                        <tr>
                            <td>${item.obat_code} - ${item.obat_name}</td>
                            <td class="text-center">${item.quantity}</td>
                            <td class="text-right">${formatRupiah(item.price)}</td>
                            <td class="text-right">${formatRupiah(item.total)}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr class="bg-light">
                        <td colspan="3" class="text-right"><strong>TOTAL:</strong></td>
                        <td class="text-right"><strong>${formatRupiah(sale.total)}</strong></td>
                    </tr>
                </tfoot>
            </table>

            <div class="row">
                <div class="col-12">
                    <p><strong>Status:</strong> ${getStatusBadge(sale.status)}</p>
                    ${sale.payment_method ? `<p><strong>Metode Pembayaran:</strong> ${paymentMethodLabel}</p>` : ''}
                    ${sale.confirmed_at ? `<p><small class="text-muted">Confirmed: ${DibyaDateTime.dateTime(new Date(sale.confirmed_at))} oleh ${sale.confirmed_by}</small></p>` : ''}
                    ${sale.paid_at ? `<p><small class="text-muted">Paid: ${DibyaDateTime.dateTime(new Date(sale.paid_at))} oleh ${sale.paid_by}</small></p>` : ''}
                </div>
            </div>
        `;

        // Footer actions based on status
        const footer = document.getElementById('view-sale-footer');
        let actions = '<button type="button" class="btn btn-secondary" onclick="window.hideObatSaleModal(\'modal-view-sale\')">Tutup</button>';

        if (sale.status === 'draft' && hasAccountPermission('billing.finalize')) {
            actions += `
                <button type="button" class="btn btn-success" onclick="window.confirmObatSale(${sale.id})">
                    <i class="fas fa-check"></i> Confirm
                </button>
            `;
        } else if (sale.status === 'confirmed') {
            // Legacy confirmed without payment method - allow setting payment method
            if (hasAccountPermission('billing.process_payment')) actions += `
                <button type="button" class="btn btn-warning" onclick="window.setPaymentMethod(${sale.id})">
                    <i class="fas fa-credit-card"></i> Cara Pembayaran
                </button>
                <button type="button" class="btn btn-success" onclick="window.markObatSalePaid(${sale.id})">
                    <i class="fas fa-money-bill"></i> Mark as Paid
                </button>
            `;
            if (hasAccountPermission('billing.export')) actions += `
                <button type="button" class="btn btn-primary" onclick="window.printObatSaleInvoice(${sale.id})">
                    <i class="fas fa-print"></i> Print Invoice
                </button>
            `;
        } else if (sale.status === 'payment_pending') {
            // Payment pending - show mark as paid and print invoice
            if (hasAccountPermission('billing.process_payment')) actions += `
                <button type="button" class="btn btn-success" onclick="window.markObatSalePaid(${sale.id})">
                    <i class="fas fa-money-bill"></i> Mark as Paid
                </button>
            `;
            if (hasAccountPermission('billing.export')) actions += `
                <button type="button" class="btn btn-primary" onclick="window.printObatSaleInvoice(${sale.id})">
                    <i class="fas fa-print"></i> Print Invoice
                </button>
            `;
        } else if (sale.status === 'paid') {
            if (hasAccountPermission('billing.export')) actions += `
                <button type="button" class="btn btn-primary" onclick="window.printObatSaleInvoice(${sale.id})">
                    <i class="fas fa-print"></i> Print Invoice
                </button>
            `;
        }

        footer.innerHTML = actions;
        showModal('modal-view-sale');
    } catch (error) {
        console.error('Failed to load sale:', error);
        showAlert('error', 'Gagal memuat detail: ' + error.message);
    }
};

// Edit sale
window.editObatSale = async function(id) {
    if (!hasAccountPermission('medications.sales_write')) return;
    try {
        const data = await apiRequest(`/obat-sales/${id}`);
        openSaleModal(data.data);
    } catch (error) {
        console.error('Failed to load sale for edit:', error);
        showAlert('error', error.message);
    }
};

// Delete sale
window.deleteObatSale = async function(id) {
    if (!hasAccountPermission('medications.sales_delete')) return;
    const confirmed = await showConfirm('Hapus Penjualan?', 'Penjualan ini akan dihapus permanen.');
    if (!confirmed) return;

    try {
        await apiRequest(`/obat-sales/${id}`, { method: 'DELETE' });
        showAlert('success', 'Penjualan berhasil dihapus');
        loadSales();
    } catch (error) {
        console.error('Failed to delete sale:', error);
        showAlert('error', error.message);
    }
};

// Confirm sale with payment method selection
window.confirmObatSale = async function(id) {
    if (!hasAccountPermission('billing.finalize')) return;
    if (!window.Swal) {
        showAlert('error', 'SweetAlert2 tidak tersedia');
        return;
    }

    const result = await window.Swal.fire({
        title: 'Konfirmasi Penjualan',
        html: `
            <p class="mb-3">Pilih metode pembayaran:</p>
            <select id="swal-payment-method" class="form-control">
                <option value="cash">Tunai (langsung lunas)</option>
                <option value="bpjs">BPJS (pending payment)</option>
                <option value="insurance">Asuransi Lainnya (pending payment)</option>
            </select>
            <small class="text-muted mt-2 d-block">
                Tunai: Status langsung "Paid"<br>
                BPJS/Asuransi: Status "Payment Pending" hingga pembayaran diterima
            </small>
        `,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Konfirmasi',
        cancelButtonText: 'Batal',
        preConfirm: () => {
            const paymentMethod = document.getElementById('swal-payment-method').value;
            if (!paymentMethod) {
                Swal.showValidationMessage('Pilih metode pembayaran');
                return false;
            }
            return paymentMethod;
        }
    });

    if (!result.isConfirmed) return;

    const paymentMethod = result.value;

    try {
        await apiRequest(`/obat-sales/${id}/confirm`, {
            method: 'POST',
            body: JSON.stringify({ payment_method: paymentMethod })
        });

        const statusMsg = paymentMethod === 'cash'
            ? 'Penjualan berhasil dikonfirmasi dan ditandai lunas'
            : 'Penjualan berhasil dikonfirmasi (menunggu pembayaran)';

        showAlert('success', statusMsg);
        hideModal('modal-view-sale');
        loadSales();
    } catch (error) {
        console.error('Failed to confirm sale:', error);
        showAlert('error', error.message);
    }
};

// Set payment method for legacy confirmed sales
window.setPaymentMethod = async function(id) {
    if (!hasAccountPermission('billing.process_payment')) return;
    if (!window.Swal) {
        showAlert('error', 'SweetAlert2 tidak tersedia');
        return;
    }

    const result = await window.Swal.fire({
        title: 'Set Metode Pembayaran',
        html: `
            <p class="mb-3">Pilih metode pembayaran:</p>
            <select id="swal-payment-method" class="form-control">
                <option value="bpjs">BPJS</option>
                <option value="insurance">Asuransi Lainnya</option>
            </select>
            <small class="text-muted mt-2 d-block">
                Status akan berubah menjadi "Payment Pending"
            </small>
        `,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Simpan',
        cancelButtonText: 'Batal',
        preConfirm: () => {
            return document.getElementById('swal-payment-method').value;
        }
    });

    if (!result.isConfirmed) return;

    try {
        await apiRequest(`/obat-sales/${id}/set-payment-method`, {
            method: 'POST',
            body: JSON.stringify({ payment_method: result.value })
        });
        showAlert('success', 'Metode pembayaran berhasil disimpan');
        hideModal('modal-view-sale');
        loadSales();
    } catch (error) {
        console.error('Failed to set payment method:', error);
        showAlert('error', error.message);
    }
};

// Mark sale as paid
window.markObatSalePaid = async function(id) {
    if (!hasAccountPermission('billing.process_payment')) return;
    const confirmed = await showConfirm('Tandai Lunas?', 'Pembayaran akan ditandai sebagai sudah diterima.');
    if (!confirmed) return;

    try {
        await apiRequest(`/obat-sales/${id}/mark-paid`, { method: 'POST' });
        showAlert('success', 'Pembayaran berhasil dikonfirmasi');
        hideModal('modal-view-sale');
        loadSales();
    } catch (error) {
        console.error('Failed to mark paid:', error);
        showAlert('error', error.message);
    }
};

// Print invoice
window.printObatSaleInvoice = async function(id) {
    if (!hasAccountPermission('billing.export')) return;
    try {
        const data = await apiRequest(`/obat-sales/${id}/print-invoice`, { method: 'POST' });
        if (data.downloadUrl) {
            window.open(data.downloadUrl, '_blank');
        } else {
            showAlert('error', 'Invoice URL tidak tersedia');
        }
    } catch (error) {
        console.error('Failed to print invoice:', error);
        showAlert('error', error.message);
    }
};

// Initialize module
window.initPenjualanObat = async function() {
    try {
        currentUser = window.auth?.currentUser;
        if (!currentUser) {
            console.error('No authenticated user found');
            return;
        }

        renderPage();
    } catch (error) {
        console.error('Failed to initialize Penjualan Obat:', error);
        showAlert('error', 'Gagal menginisialisasi halaman');
    }
};

// Export for module loading
export { };
