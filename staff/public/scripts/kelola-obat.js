// kelola-obat.js - Manage Obat (Superadmin Only)
// Handle CRUD operations for medications, vials, and medical supplies

import { showSuccess, showError, showWarning } from './toast.js';
import { getIdToken } from './vps-auth-v2.js';
import { initOrderObat } from './order-obat.js';
import { openAdjustmentRequestModal, submitAdjustmentRequest } from './kelola-obat-adjustment.js';

console.log('🔄 kelola-obat.js LOADED - Version: 2025-11-08-11:40 - Using AUTH');

// API Base URL
const ORIGIN_BASE = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://localhost:3001'
    : window.location.origin.replace(/\/$/, '');
const API_BASE = `${ORIGIN_BASE}/api`; // Protected endpoint for write operations
const PUBLIC_API = `${ORIGIN_BASE}/public`; // Public endpoint for read operations

// Sediaan = satuan hitung 1 stok (bukan kemasan beli). Harus sama dengan
// staff/backend/constants/obatUnits.js (dicek oleh ObatUnits.test.js).
const OBAT_UNITS = ['tablet', 'kaplet', 'kapsul', 'sachet', 'strip', 'botol', 'tube',
    'ampul', 'vial', 'kolf', 'ovula', 'suppositoria', 'patch', 'syringe', 'box', 'unit'];

function fillUnitOptions() {
    const select = document.getElementById('kelola-obat-unit');
    if (!select || select.dataset.filled === '1') return;
    select.innerHTML = '<option value="">Pilih Sediaan</option>'
        + OBAT_UNITS.map(unit => `<option value="${unit}">${unit}</option>`).join('');
    select.dataset.filled = '1';
}

// Diskon distributor dalam persen ("30%", "1,5%"); selain itu null.
function parseDiscountPercent(text) {
    const match = String(text || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*%$/);
    if (!match) return null;
    const value = parseFloat(match[1].replace(',', '.'));
    return value >= 0 && value < 100 ? value : null;
}

// Harga Beli = harga bersih yang dibayar (sudah diskon, sudah PPN; keputusan user 17 Des 2026),
// jadi HNA+PPN = harga bersih / (1 - diskon). Tanpa diskon: sama dengan harga bersih.
function hnaPlusPpn(costPrice, discountText) {
    const cost = parseFloat(costPrice) || 0;
    if (cost <= 0) return null;
    if (!String(discountText || '').trim()) return Math.round(cost);
    const percent = parseDiscountPercent(discountText);
    if (percent === null) return null;
    return Math.round(cost / (1 - percent / 100));
}

function rupiahCell(value) {
    return value === null ? '-' : `Rp ${value.toLocaleString('id-ID')}`;
}

// Sort lewat klik judul kolom. Klik lagi = balik arah. Nilai kosong selalu di bawah.
let sortKey = null;
let sortDir = 'asc';
const TEXT_SORT_KEYS = new Set(['name', 'category', 'supplier', 'unit']);

function sortValue(item, key) {
    switch (key) {
        case 'name': return item.name || '';
        case 'category': return item.category || '';
        case 'supplier': return item.supplier_name || '';
        case 'unit': return item.unit || '';
        case 'price': return parseFloat(item.price) || 0;
        case 'discount': return parseDiscountPercent(item.discount);
        case 'hna': return hnaPlusPpn(item.default_cost_price, item.discount);
        case 'cost': { const v = parseFloat(item.default_cost_price); return v > 0 ? v : null; }
        case 'het': { const v = parseFloat(item.het); return v > 0 ? v : null; }
        case 'stock': return Number(item.stock) || 0;
        default: return null;
    }
}

function sortObatItems(items, key = sortKey, dir = sortDir) {
    if (!key) return items;
    const factor = dir === 'desc' ? -1 : 1;
    return [...items].sort((a, b) => {
        const va = sortValue(a, key);
        const vb = sortValue(b, key);
        const emptyA = va === null || va === '';
        const emptyB = vb === null || vb === '';
        if (emptyA || emptyB) return emptyA === emptyB ? 0 : (emptyA ? 1 : -1);
        const cmp = TEXT_SORT_KEYS.has(key)
            ? String(va).localeCompare(String(vb), 'id', { sensitivity: 'base', numeric: true })
            : va - vb;
        return cmp * factor;
    });
}

function updateSortIcons() {
    document.querySelectorAll('#kelola-obat-page th[data-sort]').forEach(th => {
        const icon = th.querySelector('.kelola-obat-sort-icon');
        if (!icon) return;
        icon.classList.remove('fa-sort', 'fa-sort-up', 'fa-sort-down');
        icon.classList.add(th.dataset.sort !== sortKey ? 'fa-sort' : (sortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down'));
        icon.style.opacity = th.dataset.sort === sortKey ? '1' : '0.5';
    });
}

function applyCurrentFilters() {
    const searchTerm = document.getElementById('kelola-obat-search')?.value.toLowerCase().trim() || '';
    const category = document.getElementById('kelola-obat-filter-category')?.value || '';
    filterObat(searchTerm, category);
}

function bindSortHeaders() {
    const page = document.getElementById('kelola-obat-page');
    if (!page || page.dataset.sortBound === '1') return;
    page.dataset.sortBound = '1';
    page.addEventListener('click', (event) => {
        const th = event.target.closest('th[data-sort]');
        if (!th || !page.contains(th)) return;
        const key = th.dataset.sort;
        if (sortKey === key) {
            sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        } else {
            sortKey = key;
            sortDir = 'asc';
        }
        applyCurrentFilters();
    });
}

let allObat = [];
let allSuppliers = [];
let isEditMode = false;
let editingObatId = null;
let editingObatActive = true;
let initialized = false;

function hasAccountPermission(permission) {
    return typeof window.hasAccountPermission !== 'function'
        || window.hasAccountPermission(permission);
}

function escapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Initialize the module
export function initKelolaObat() {
    initOrderObat();
    console.log('🚀 [KELOLA-OBAT] initKelolaObat() called');
    console.log('📊 [KELOLA-OBAT] Initialized status:', initialized);

    if (initialized) {
        console.log('⚠️ [KELOLA-OBAT] Already initialized, reloading data...');
        loadObat(); // Just reload data if already initialized
        return;
    }

    initialized = true;
    console.log('🔧 [KELOLA-OBAT] First initialization...');

    // Check if required DOM elements exist
    const form = document.getElementById('kelola-obat-form');
    const tbody = document.getElementById('kelola-obat-list-body');
    const searchInput = document.getElementById('kelola-obat-search');

    console.log('🎯 [KELOLA-OBAT] DOM elements check:');
    console.log('   - Form:', !!form);
    console.log('   - Table body:', !!tbody);
    console.log('   - Search input:', !!searchInput);

    fillUnitOptions();
    bindSortHeaders();
    bindFormSubmit();
    bindSearchFilter();
    loadSuppliers(); // Load suppliers for dropdown
    loadObat();
}

// Bind form submit
function bindFormSubmit() {
    const form = document.getElementById('kelola-obat-form');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const requiredPermission = isEditMode ? 'obat_alkes.edit' : 'obat_alkes.create';
        if (!hasAccountPermission(requiredPermission)) {
            showWarning('Anda tidak memiliki izin untuk menyimpan perubahan obat.');
            return;
        }

        const nameInput = document.getElementById('kelola-obat-name');
        const categoryInput = document.getElementById('kelola-obat-category');
        const supplierInput = document.getElementById('kelola-obat-supplier');
        const priceInput = document.getElementById('kelola-obat-price');
        const costPriceInput = document.getElementById('kelola-obat-cost-price');
        const discountInput = document.getElementById('kelola-obat-discount');

        const name = nameInput?.value?.trim();
        const category = categoryInput?.value?.trim();
        const supplierId = supplierInput?.value || null;
        const price = parseFloat(priceInput?.value || 0);
        const costPrice = parseFloat(costPriceInput?.value || 0);
        const discount = discountInput?.value?.trim() || null;
        const unit = document.getElementById('kelola-obat-unit')?.value || '';
        const hetText = document.getElementById('kelola-obat-het')?.value?.trim() || '';
        const het = hetText === '' ? null : parseFloat(hetText);

        if (!name || !category || price < 0) {
            showWarning('Mohon lengkapi semua field dengan benar');
            return;
        }
        if (!OBAT_UNITS.includes(unit)) {
            showWarning('Pilih sediaan obat (satuan yang dihitung sebagai 1 stok).');
            return;
        }
        if (het !== null && !(het >= 0)) {
            showWarning('HET harus angka 0 atau lebih.');
            return;
        }

        try {
            const token = await getIdToken();
            if (!token) {
                showError('Anda tidak terautentikasi. Silakan login kembali.');
                return;
            }

            const headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            };

            let response;
            if (isEditMode && editingObatId) {
                // Update existing obat
                response = await fetch(`${API_BASE}/obat/${editingObatId}`, {
                    method: 'PUT',
                    headers: headers,
                    body: JSON.stringify({
                        name,
                        category,
                        price,
                        unit,
                        min_stock: 10,
                        is_active: editingObatActive,
                        default_supplier_id: supplierId,
                        default_cost_price: costPrice,
                        discount: discount,
                        het
                    })
                });
            } else {
                // Add new obat
                const code = `OB${Date.now().toString().slice(-6)}`; // Generate simple code
                response = await fetch(`${API_BASE}/obat`, {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify({
                        code,
                        name,
                        category,
                        price,
                        unit,
                        min_stock: 10,
                        default_supplier_id: supplierId,
                        het
                    })
                });
            }

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
            }

            const result = await response.json();
            if (result.success) {
                showSuccess(isEditMode ? 'Obat berhasil diperbarui' : 'Obat berhasil ditambahkan');
                form.reset();
                resetForm();
                loadObat();
            } else {
                throw new Error(result.message || 'Gagal menyimpan obat');
            }
        } catch (error) {
            console.error('Error saving obat:', error);
            showError('Gagal menyimpan obat: ' + error.message);
        }
    });
}

// Bind search/filter
function bindSearchFilter() {
    const searchInput = document.getElementById('kelola-obat-search');
    const categoryFilter = document.getElementById('kelola-obat-filter-category');
    
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const searchTerm = e.target.value.toLowerCase().trim();
            const category = categoryFilter?.value || '';
            filterObat(searchTerm, category);
        });
    }
    
    if (categoryFilter) {
        categoryFilter.addEventListener('change', (e) => {
            const category = e.target.value;
            const searchTerm = searchInput?.value.toLowerCase().trim() || '';
            filterObat(searchTerm, category);
        });
    }
}

// Load suppliers for dropdown
async function loadSuppliers() {
    try {
        const token = await getIdToken();
        if (!token) return;

        const response = await fetch(`${API_BASE}/suppliers?active=true`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            const result = await response.json();
            if (result.success) {
                allSuppliers = result.data;
                console.log('✅ Loaded', allSuppliers.length, 'suppliers');

                // Populate supplier dropdown
                const supplierDropdown = document.getElementById('kelola-obat-supplier');
                if (supplierDropdown) {
                    supplierDropdown.innerHTML = '<option value="">Pilih Supplier</option>' +
                        allSuppliers.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
                }
            }
        }
    } catch (error) {
        console.error('Error loading suppliers:', error);
    }
}

// Load all obat from VPS
async function loadObat() {
    try {
        console.log('🔍 loadObat() called');
        const token = await getIdToken();
        console.log('🔑 Token status:', token ? 'Available (length: ' + token.length + ')' : 'NOT FOUND');

        if (!token) {
            console.error('❌ No token - user not authenticated');
            showError('Tidak terautentikasi. Silakan login kembali.');
            return;
        }

        // Load suppliers first
        await loadSuppliers();

        // Load all items so staff can activate/deactivate specific obat.
        const url = `${API_BASE}/obat?active=all&_t=${Date.now()}`;
        console.log('📡 Fetching from:', url);

        const response = await fetch(url, {
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        console.log('📥 Response status:', response.status, response.statusText);

        if (!response.ok) {
            if (response.status === 403) {
                throw new Error('Anda tidak memiliki izin untuk melihat data obat');
            }
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();

        if (result.success) {
            allObat = result.data;
            console.log('✅ Loaded', allObat.length, 'obat items from VPS');
        } else {
            throw new Error(result.message || 'Failed to load obat');
        }

        renderObatTable(allObat);
    } catch (error) {
        console.error('Error loading obat:', error);
        showError('Gagal memuat data obat dari server: ' + error.message);

        // Show empty state
        const tbody = document.getElementById('kelola-obat-list-body');
        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="12" class="text-center text-danger py-4">
                        <i class="fas fa-exclamation-triangle fa-2x mb-2"></i>
                        <p class="mb-0"><strong>Error: ${error.message}</strong></p>
                        <small>Silakan refresh halaman atau login kembali</small>
                    </td>
                </tr>
            `;
        }
    }
}

// Filter obat based on search term and category
function filterObat(searchTerm = '', category = '') {
    let filtered = allObat;

    if (category) {
        filtered = filtered.filter(obat => obat.category === category);
    }

    if (searchTerm) {
        filtered = filtered.filter(obat => {
            return (
                obat.name?.toLowerCase().includes(searchTerm) ||
                obat.category?.toLowerCase().includes(searchTerm)
            );
        });
    }

    renderObatTable(filtered);
}

// Render obat table
function renderObatTable(obat) {
    const tbody = document.getElementById('kelola-obat-list-body');
    if (!tbody) return;

    const activeItems = sortObatItems(obat.filter(item => Number(item.is_active) === 1));
    const inactiveItems = sortObatItems(obat.filter(item => Number(item.is_active) !== 1));
    updateSortIcons();

    // Helper: category badge class
    function catBadge(cat) {
        return cat === 'Obat' ? 'badge-primary' : 'badge-secondary';
    }

    // Helper: supplier badge
    function supBadge(item) {
        return item.supplier_name
            ? `<span class="badge badge-outline-info" title="${escapeAttr(item.supplier_code || '')}">${escapeAttr(item.supplier_name)}</span>`
            : `<span class="badge badge-light text-muted">-</span>`;
    }

    // --- Render tabel AKTIF ---
    if (activeItems.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="12" class="text-center text-muted py-4">
                    <i class="fas fa-inbox fa-2x mb-2"></i>
                    <p class="mb-0">Tidak ada data obat aktif</p>
                </td>
            </tr>
        `;
    } else {
        tbody.innerHTML = activeItems.map((item, index) => {
            const stockBadge = item.stock <= item.min_stock
                ? `<span class="badge badge-danger">${item.stock}</span>`
                : `<span class="badge badge-success">${item.stock}</span>`;
            const purchaseButton = hasAccountPermission('inventory.purchase') ? `
                        <button class="btn btn-xs btn-success mr-1" data-obat-id="${escapeAttr(item.id)}" data-obat-name="${escapeAttr(item.name || '')}" data-obat-unit="${escapeAttr(item.unit || '')}" onclick="window.openPurchaseModal(this.dataset.obatId, this.dataset.obatName, this.dataset.obatUnit)" title="Tambah Stok">
                            <i class="fas fa-plus"></i>
                        </button>` : '';
            const adjustmentButton = hasAccountPermission('inventory.adjust') ? `
                        <button class="btn btn-xs btn-outline-secondary mr-1" data-obat-id="${escapeAttr(item.id)}" data-obat-name="${escapeAttr(item.name || '')}" onclick="window.openAdjustmentRequestModal(this.dataset.obatId, this.dataset.obatName)" title="Ajukan Penyesuaian">
                            <i class="fas fa-balance-scale"></i>
                        </button>` : '';
            const editButtons = hasAccountPermission('obat_alkes.edit') ? `
                        <button class="btn btn-xs btn-warning mr-1" onclick="window.editObat('${item.id}')" title="Edit">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button class="btn btn-xs btn-secondary" onclick="window.toggleObatStatus('${item.id}', 0)" title="Nonaktifkan">
                            <i class="fas fa-ban"></i>
                        </button>` : '';
            return `
                <tr>
                    <td>${index + 1}</td>
                    <td>${escapeAttr(item.name || '-')}</td>
                    <td><span class="badge ${catBadge(item.category)}">${escapeAttr(item.category || '-')}</span></td>
                    <td>${supBadge(item)}</td>
                    <td>${escapeAttr(item.unit || '-')}</td>
                    <td>${rupiahCell(hnaPlusPpn(item.default_cost_price, item.discount))}</td>
                    <td>${escapeAttr(item.discount || '-')}</td>
                    <td>${rupiahCell(sortValue(item, 'cost'))}</td>
                    <td>Rp ${(parseFloat(item.price) || 0).toLocaleString('id-ID')}</td>
                    <td>${rupiahCell(sortValue(item, 'het'))}</td>
                    <td class="text-center">${stockBadge}</td>
                    <td class="text-center">
                        ${purchaseButton}${adjustmentButton}${editButtons}
                    </td>
                </tr>
            `;
        }).join('');
    }

    // --- Render tabel NONAKTIF ---
    const inactiveBody = document.getElementById('kelola-obat-inactive-body');
    const inactiveSection = document.getElementById('kelola-obat-inactive-section');

    if (inactiveBody && inactiveSection) {
        if (inactiveItems.length === 0) {
            inactiveSection.style.display = 'none';
            inactiveBody.innerHTML = '';
        } else {
            inactiveSection.style.display = '';
            inactiveBody.innerHTML = inactiveItems.map((item, index) => {
                const stockBadge = `<span class="badge badge-secondary">${item.stock}</span>`;
                const editButtons = hasAccountPermission('obat_alkes.edit') ? `
                            <button class="btn btn-xs btn-warning mr-1" onclick="window.editObat('${item.id}')" title="Edit">
                                <i class="fas fa-edit"></i>
                            </button>
                            <button class="btn btn-xs btn-primary mr-1" onclick="window.toggleObatStatus('${item.id}', 1)" title="Aktifkan kembali">
                                <i class="fas fa-check"></i>
                            </button>` : '';
                const deleteButton = hasAccountPermission('obat_alkes.delete') ? `
                            <button class="btn btn-xs btn-danger" onclick="window.deleteObatPermanen('${item.id}')" title="Delete Permanen">
                                <i class="fas fa-trash"></i>
                            </button>` : '';
                return `
                    <tr class="table-secondary">
                        <td class="text-muted">${index + 1}</td>
                        <td class="text-muted">${escapeAttr(item.name || '-')}</td>
                        <td><span class="badge ${catBadge(item.category)}">${escapeAttr(item.category || '-')}</span></td>
                        <td>${supBadge(item)}</td>
                        <td class="text-muted">${escapeAttr(item.unit || '-')}</td>
                        <td class="text-muted">${rupiahCell(hnaPlusPpn(item.default_cost_price, item.discount))}</td>
                        <td class="text-muted">${escapeAttr(item.discount || '-')}</td>
                        <td class="text-muted">${rupiahCell(sortValue(item, 'cost'))}</td>
                        <td class="text-muted">Rp ${(parseFloat(item.price) || 0).toLocaleString('id-ID')}</td>
                        <td class="text-muted">${rupiahCell(sortValue(item, 'het'))}</td>
                        <td class="text-center">${stockBadge}</td>
                        <td class="text-center">
                            ${editButtons}${deleteButton}
                        </td>
                    </tr>
                `;
            }).join('');

            const inactiveCount = document.getElementById('kelola-obat-inactive-count');
            if (inactiveCount) inactiveCount.textContent = inactiveItems.length;
        }
    }

    const countEl = document.getElementById('kelola-obat-total-count');
    if (countEl) countEl.textContent = activeItems.length;
}

// Edit obat
function editObat(obatId) {
    if (!hasAccountPermission('obat_alkes.edit')) return;
    const obat = allObat.find(o => o.id == obatId);
    if (!obat) return;

    isEditMode = true;
    editingObatId = obatId;
    editingObatActive = Number(obat.is_active) === 1;

    const nameInput = document.getElementById('kelola-obat-name');
    const categoryInput = document.getElementById('kelola-obat-category');
    const supplierInput = document.getElementById('kelola-obat-supplier');
    const priceInput = document.getElementById('kelola-obat-price');
    const stockInput = document.getElementById('kelola-obat-stock');
    const costPriceInput = document.getElementById('kelola-obat-cost-price');
    const discountInput = document.getElementById('kelola-obat-discount');
    const submitBtn = document.querySelector('#kelola-obat-form button[type="submit"]');

    if (nameInput) nameInput.value = obat.name || '';
    if (categoryInput) categoryInput.value = obat.category || '';
    if (supplierInput) supplierInput.value = obat.supplier_id || obat.default_supplier_id || '';
    if (priceInput) priceInput.value = parseFloat(obat.price) || 0;
    fillUnitOptions();
    const unitInput = document.getElementById('kelola-obat-unit');
    if (unitInput) unitInput.value = OBAT_UNITS.includes(obat.unit) ? obat.unit : '';
    if (stockInput) stockInput.value = obat.stock || 0;
    document.getElementById('kelola-obat-stock-group')?.classList.remove('d-none');
    if (costPriceInput) costPriceInput.value = parseFloat(obat.default_cost_price) || 0;
    if (discountInput) discountInput.value = obat.discount || '';
    const hetInput = document.getElementById('kelola-obat-het');
    if (hetInput) hetInput.value = parseFloat(obat.het) > 0 ? parseFloat(obat.het) : '';

    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fas fa-save mr-1"></i>Update';
        submitBtn.classList.remove('btn-success');
        submitBtn.classList.add('btn-warning');
    }

    const form = document.getElementById('kelola-obat-form');
    if (form) {
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        nameInput?.focus();
    }
}

// Toggle active/inactive status
async function toggleObatStatus(obatId, newStatus) {
    if (!hasAccountPermission('obat_alkes.edit')) return;
    const obat = allObat.find(o => o.id == obatId);
    if (!obat) return;

    const statusText = Number(newStatus) === 1 ? 'mengaktifkan' : 'menonaktifkan';
    if (!confirm(`Yakin ingin ${statusText} obat "${obat.name}"?`)) return;

    try {
        const token = await getIdToken();
        if (!token) {
            showError('Anda tidak terautentikasi. Silakan login kembali.');
            return;
        }

        const response = await fetch(`${API_BASE}/obat/${obatId}/status`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ is_active: Number(newStatus) === 1 })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
        }

        const result = await response.json();
        if (result.success) {
            showSuccess(Number(newStatus) === 1 ? 'Obat berhasil diaktifkan' : 'Obat berhasil dinonaktifkan');
            loadObat();
        } else {
            throw new Error(result.message || 'Gagal mengubah status obat');
        }
    } catch (error) {
        console.error('Error toggling obat status:', error);
        showError('Gagal mengubah status obat: ' + error.message);
    }
}

// Delete obat permanently (must be inactive and without history)
async function deleteObatPermanen(obatId) {
    if (!hasAccountPermission('obat_alkes.delete')) return;
    const obat = allObat.find(o => o.id == obatId);
    if (!obat) return;

    if (Number(obat.is_active) === 1) {
        showWarning(`Nonaktifkan dulu obat "${obat.name}" sebelum delete permanen`);
        return;
    }

    const confirmed = confirm(
        `DELETE PERMANEN akan menghapus data obat ini selamanya.\n\n` +
        `Obat: "${obat.name}"\n\n` +
        'Lanjutkan delete permanen?'
    );
    if (!confirmed) return;

    try {
        const token = await getIdToken();
        if (!token) {
            showError('Anda tidak terautentikasi. Silakan login kembali.');
            return;
        }

        const response = await fetch(`${API_BASE}/obat/${obatId}/permanent`, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        const result = await response.json().catch(() => ({}));

        if (!response.ok || !result.success) {
            throw new Error(result.message || `HTTP error! status: ${response.status}`);
        }

        showSuccess(result.message || 'Obat berhasil dihapus permanen');
        loadObat();
    } catch (error) {
        console.error('Error deleting obat permanently:', error);
        showError('Gagal delete permanen: ' + error.message);
    }
}

// Legacy delete handler kept for backward compatibility with cached UI.
// Older cached pages may still call window.deleteObat from a red trash button.
// We intentionally map that action to deactivation instead of delete.
async function deleteObat(obatId) {
    const obat = allObat.find(o => o.id == obatId);
    if (!obat) return;

    if (Number(obat.is_active) !== 1) {
        showWarning(`Obat "${obat.name}" sudah nonaktif`);
        return;
    }

    if (!confirm(`Tombol hapus dialihkan menjadi nonaktifkan.\n\nNonaktifkan obat "${obat.name}"?`)) return;
    await toggleObatStatus(obatId, 0);
}

// Reset form
function resetForm() {
    isEditMode = false;
    editingObatId = null;
    editingObatActive = true;

    document.getElementById('kelola-obat-stock-group')?.classList.add('d-none');

    const supplierInput = document.getElementById('kelola-obat-supplier');
    if (supplierInput) supplierInput.value = '';

    const costPriceInput = document.getElementById('kelola-obat-cost-price');
    if (costPriceInput) costPriceInput.value = '';

    const discountInput = document.getElementById('kelola-obat-discount');
    if (discountInput) discountInput.value = '';
    const hetInput = document.getElementById('kelola-obat-het');
    if (hetInput) hetInput.value = '';

    const submitBtn = document.querySelector('#kelola-obat-form button[type="submit"]');
    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fas fa-plus mr-1"></i>Tambah';
        submitBtn.classList.remove('btn-warning');
        submitBtn.classList.add('btn-success');
    }
}

function prepareNewObat() {
    if (!hasAccountPermission('obat_alkes.create')) return;
    const form = document.getElementById('kelola-obat-form');
    const nameInput = document.getElementById('kelola-obat-name');

    if (!form) return;

    form.reset();
    resetForm();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    nameInput?.focus();
}

// Expose functions to window
window.editObat = editObat;
window.deleteObat = deleteObat;
window.toggleObatStatus = toggleObatStatus;
window.deleteObatPermanen = deleteObatPermanen;
window.loadKelolaObatList = loadObat;
window.prepareNewObat = prepareNewObat;
// Adjustment request handlers are exported to window by kelola-obat-adjustment.js
// (re-assigned here so the imported bindings stay referenced even if tree-shaken).
window.openAdjustmentRequestModal = openAdjustmentRequestModal;
window.submitAdjustmentRequest = submitAdjustmentRequest;

