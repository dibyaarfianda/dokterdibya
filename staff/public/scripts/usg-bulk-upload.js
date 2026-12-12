/**
 * USG Bulk Upload Module
 * Handles bulk upload of USG photos from all Sunday Clinic locations
 */

import { getIdToken } from './vps-auth-v2.js';
import { formatDateLocal } from './date-utils.js';
import { staffApiRequest } from './staff-api.js';
import { readZipDirectory } from './usg-zip-directory.js';

// Use relative URL to avoid CORS issues with www vs non-www
const API_URL = window.location.hostname === 'localhost'
    ? 'http://localhost:3000/api'
    : '/api';

let currentPreviewData = null;
let currentZipFile = null;
let selectedHospital = null;
let hospitals = [];
let previewInFlight = false;

// History state
let historyData = [];
let currentHistoryOffset = 0;
let historyTotal = 0;
const historyLimit = 20;

/**
 * Initialize the bulk upload page
 */
export async function initBulkUploadUSG() {
    await loadHospitals();
    renderPage();
    setupEventListeners();
}

/**
 * Load available hospital locations
 */
async function loadHospitals() {
    try {
        const token = await getIdToken();
        const response = await fetch(`${API_URL}/usg-bulk-upload/hospitals`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await response.json();
        if (data.success) {
            hospitals = data.hospitals;
        }
    } catch (error) {
        console.error('Failed to load hospitals:', error);
        // Fallback hospitals
        hospitals = [
            { value: 'klinik_private', label: 'Klinik Privat' },
            { value: 'rsia_melinda', label: 'RSIA Melinda' },
            { value: 'rsud_gambiran', label: 'RSUD Gambiran' },
            { value: 'rs_bhayangkara', label: 'RS Bhayangkara' }
        ];
    }
}

/**
 * Render the page HTML
 */
function renderPage() {
    const container = document.getElementById('bulk-upload-usg-page');
    if (!container) return;

    const hospitalOptions = hospitals.map(h =>
        `<option value="${h.value}">${h.label}</option>`
    ).join('');

    container.innerHTML = `
        <div class="card">
            <div class="card-header">
                <h3 class="card-title">
                    <i class="fas fa-upload mr-2"></i>Bulk Upload Foto USG
                </h3>
                <div class="card-tools">
                    <button class="btn btn-outline-secondary btn-sm mr-2" id="btn-view-history">
                        <i class="fas fa-history mr-1"></i>Riwayat Upload
                    </button>
                    <span class="badge badge-info" id="selected-hospital-badge">Pilih Lokasi</span>
                </div>
            </div>
            <div class="card-body">
                <!-- Hospital & Date Selector -->
                <div class="row mb-4">
                    <div class="col-md-6">
                        <div class="form-group mb-0">
                            <label for="hospital-select"><strong><i class="fas fa-hospital mr-2"></i>Lokasi Rumah Sakit</strong></label>
                            <select class="form-control" id="hospital-select">
                                <option value="">-- Pilih Lokasi --</option>
                                ${hospitalOptions}
                            </select>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="form-group mb-0">
                            <label for="upload-date"><strong><i class="fas fa-calendar-alt mr-2"></i>Tanggal USG</strong></label>
                            <input type="date" class="form-control" id="upload-date" value="${formatDateLocal(new Date())}">
                            <small class="text-muted">Tanggal pemeriksaan pasien</small>
                        </div>
                    </div>
                </div>

                <!-- Instructions -->
                <div class="alert alert-info">
                    <h5><i class="fas fa-info-circle mr-2"></i>Petunjuk:</h5>
                    <ol class="mb-0">
                        <li>Pilih lokasi rumah sakit dan tanggal USG</li>
                        <li>Buat file ZIP berisi folder dengan nama pasien</li>
                        <li>Struktur: <code>NamaPasien1/file.jpg</code>, <code>NamaPasien2/file.jpg</code>, dst</li>
                        <li>Sistem akan otomatis mencocokkan nama folder dengan pasien</li>
                        <li>Review dan konfirmasi sebelum upload</li>
                    </ol>
                </div>

                <!-- Upload Zone (disabled until hospital selected) -->
                <div id="upload-zone" class="border border-dashed rounded p-5 text-center mb-4" style="border-width: 2px !important; cursor: pointer;">
                    <i class="fas fa-file-archive fa-3x text-muted mb-3"></i>
                    <h5>Drag & Drop file ZIP di sini</h5>
                    <p class="text-muted mb-3">atau klik untuk memilih file</p>
                    <input type="file" id="zip-file-input" accept=".zip" style="display: none;">
                    <button class="btn btn-primary" id="btn-select-file">
                        <i class="fas fa-folder-open mr-2"></i>Pilih File ZIP
                    </button>
                </div>

                <!-- Selected File Info -->
                <div id="file-info" class="d-none mb-4">
                    <div class="card bg-light">
                        <div class="card-body py-2">
                            <div class="d-flex justify-content-between align-items-center">
                                <div>
                                    <i class="fas fa-file-archive text-warning mr-2"></i>
                                    <span id="file-name"></span>
                                    <small class="text-muted ml-2" id="file-size"></small>
                                </div>
                                <button class="btn btn-sm btn-outline-danger" id="btn-clear-file">
                                    <i class="fas fa-times"></i>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Preview Button -->
                <div id="preview-btn-container" class="d-none text-center mb-4">
                    <button class="btn btn-info btn-lg" id="btn-preview">
                        <i class="fas fa-search mr-2"></i>Preview & Cocokkan Pasien
                    </button>
                </div>

                <!-- Loading -->
                <div id="loading-preview" class="d-none text-center py-5">
                    <div class="spinner-border text-primary" role="status"></div>
                    <p class="mt-3 text-muted" id="preview-status" role="status" aria-live="polite">Membaca daftar berkas ZIP di perangkat...</p>
                </div>

                <!-- Preview Results -->
                <div id="preview-results" class="d-none">
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <h5 class="mb-0">
                            <i class="fas fa-list mr-2"></i>Hasil Preview
                            <small class="text-muted ml-2" id="preview-date"></small>
                        </h5>
                        <div id="preview-summary"></div>
                    </div>

                    <div class="table-responsive">
                        <table class="table table-bordered table-hover" id="preview-table">
                            <thead class="thead-light">
                                <tr>
                                    <th style="width: 30px;">
                                        <input type="checkbox" id="select-all-folders" checked>
                                    </th>
                                    <th>Folder</th>
                                    <th>Nama Pasien</th>
                                    <th>Foto</th>
                                    <th>Pasien Cocok</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody id="preview-tbody"></tbody>
                        </table>
                    </div>

                    <div class="mt-4 text-center">
                        <button class="btn btn-secondary mr-2" id="btn-cancel-upload">
                            <i class="fas fa-times mr-2"></i>Batal
                        </button>
                        <button class="btn btn-success btn-lg" id="btn-execute-upload">
                            <i class="fas fa-cloud-upload-alt mr-2"></i>Upload Foto yang Dipilih
                        </button>
                    </div>
                </div>

                <!-- Upload Progress -->
                <div id="upload-progress" class="d-none">
                    <h5 class="mb-3">
                        <i class="fas fa-spinner fa-spin mr-2"></i>Mengupload...
                    </h5>
                    <div class="progress" style="height: 25px;">
                        <div class="progress-bar progress-bar-striped progress-bar-animated"
                             role="progressbar" style="width: 0%;" id="upload-progress-bar">0%</div>
                    </div>
                    <p class="text-muted mt-2" id="upload-status">Mempersiapkan upload...</p>
                </div>

                <!-- Upload Results -->
                <div id="upload-results" class="d-none">
                    <div class="alert alert-success" id="upload-success-alert">
                        <h5><i class="fas fa-check-circle mr-2"></i>Upload Selesai!</h5>
                        <p id="upload-result-summary"></p>
                    </div>
                    <div id="upload-result-details"></div>
                    <div class="mt-4 text-center">
                        <button class="btn btn-primary" id="btn-upload-again">
                            <i class="fas fa-redo mr-2"></i>Upload Lagi
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- History Section (hidden by default) -->
        <div id="upload-history-section" class="d-none">
            <div class="card">
                <div class="card-header">
                    <h3 class="card-title">
                        <i class="fas fa-history mr-2"></i>Riwayat Bulk Upload
                    </h3>
                    <div class="card-tools">
                        <button class="btn btn-outline-primary btn-sm" id="btn-back-to-upload">
                            <i class="fas fa-arrow-left mr-1"></i>Kembali ke Upload
                        </button>
                    </div>
                </div>
                <div class="card-body">
                    <!-- Filters -->
                    <div class="row mb-3">
                        <div class="col-md-3">
                            <label>Lokasi RS</label>
                            <select class="form-control form-control-sm" id="history-filter-hospital">
                                <option value="">Semua Lokasi</option>
                                ${hospitals.map(h => `<option value="${h.value}">${h.label}</option>`).join('')}
                            </select>
                        </div>
                        <div class="col-md-3">
                            <label>Dari Tanggal</label>
                            <input type="date" class="form-control form-control-sm" id="history-filter-start">
                        </div>
                        <div class="col-md-3">
                            <label>Sampai Tanggal</label>
                            <input type="date" class="form-control form-control-sm" id="history-filter-end">
                        </div>
                        <div class="col-md-3 d-flex align-items-end">
                            <button class="btn btn-info btn-sm" id="btn-filter-history">
                                <i class="fas fa-search mr-1"></i>Filter
                            </button>
                            <button class="btn btn-secondary btn-sm ml-2" id="btn-reset-filter">
                                <i class="fas fa-undo mr-1"></i>Reset
                            </button>
                        </div>
                    </div>

                    <!-- Loading -->
                    <div id="history-loading" class="text-center py-4 d-none">
                        <div class="spinner-border text-primary" role="status"></div>
                        <p class="mt-2 text-muted">Memuat riwayat...</p>
                    </div>

                    <!-- History Table -->
                    <div class="table-responsive" id="history-table-container">
                        <table class="table table-bordered table-hover table-sm">
                            <thead class="thead-light">
                                <tr>
                                    <th>Tanggal Upload</th>
                                    <th>Tanggal USG</th>
                                    <th>Lokasi</th>
                                    <th>File ZIP</th>
                                    <th>Hasil</th>
                                    <th>Diupload Oleh</th>
                                    <th>Detail</th>
                                </tr>
                            </thead>
                            <tbody id="history-tbody">
                                <tr>
                                    <td colspan="7" class="text-center text-muted">Belum ada data</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <!-- Pagination -->
                    <div id="history-pagination" class="d-flex justify-content-between align-items-center mt-3">
                        <span class="text-muted" id="history-info">Menampilkan 0 dari 0 data</span>
                        <div>
                            <button class="btn btn-sm btn-outline-secondary" id="btn-prev-page" disabled>
                                <i class="fas fa-chevron-left"></i> Sebelumnya
                            </button>
                            <button class="btn btn-sm btn-outline-secondary ml-2" id="btn-next-page" disabled>
                                Berikutnya <i class="fas fa-chevron-right"></i>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Detail Modal -->
        <div class="modal fade" id="history-detail-modal" tabindex="-1" role="dialog">
            <div class="modal-dialog modal-lg" role="document">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title">
                            <i class="fas fa-list mr-2"></i>Detail Upload
                        </h5>
                        <button type="button" class="close" data-dismiss="modal">
                            <span>&times;</span>
                        </button>
                    </div>
                    <div class="modal-body" id="history-detail-body">
                        <!-- Content will be loaded here -->
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Tutup</button>
                    </div>
                </div>
            </div>
        </div>
    `;
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
    // Hospital selector
    const hospitalSelect = document.getElementById('hospital-select');
    hospitalSelect?.addEventListener('change', (e) => {
        selectedHospital = e.target.value;
        const hospitalBadge = document.getElementById('selected-hospital-badge');
        const uploadZone = document.getElementById('upload-zone');

        if (selectedHospital) {
            const hospital = hospitals.find(h => h.value === selectedHospital);
            hospitalBadge.textContent = hospital?.label || selectedHospital;
            hospitalBadge.className = 'badge badge-success';
            uploadZone.style.opacity = '1';
            uploadZone.style.pointerEvents = 'auto';
        } else {
            hospitalBadge.textContent = 'Pilih Lokasi';
            hospitalBadge.className = 'badge badge-info';
            uploadZone.style.opacity = '0.5';
            uploadZone.style.pointerEvents = 'none';
        }
    });

    // Initialize upload zone as disabled
    const uploadZone = document.getElementById('upload-zone');
    if (uploadZone) {
        uploadZone.style.opacity = '0.5';
        uploadZone.style.pointerEvents = 'none';
    }

    // File input
    const fileInput = document.getElementById('zip-file-input');
    const btnSelectFile = document.getElementById('btn-select-file');

    btnSelectFile?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!selectedHospital) {
            window.showError('Pilih lokasi rumah sakit terlebih dahulu');
            return;
        }
        fileInput?.click();
    });

    uploadZone?.addEventListener('click', () => {
        if (!selectedHospital) {
            window.showError('Pilih lokasi rumah sakit terlebih dahulu');
            return;
        }
        fileInput?.click();
    });

    fileInput?.addEventListener('change', (e) => {
        if (e.target.files?.[0]) {
            handleFileSelect(e.target.files[0]);
        }
    });

    // Drag and drop
    uploadZone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        uploadZone.classList.add('bg-light');
    });

    uploadZone?.addEventListener('dragleave', () => {
        uploadZone.classList.remove('bg-light');
    });

    uploadZone?.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadZone.classList.remove('bg-light');
        if (e.dataTransfer.files?.[0]) {
            handleFileSelect(e.dataTransfer.files[0]);
        }
    });

    // Clear file
    document.getElementById('btn-clear-file')?.addEventListener('click', clearFile);

    // Preview button
    document.getElementById('btn-preview')?.addEventListener('click', previewUpload);

    // Cancel button
    document.getElementById('btn-cancel-upload')?.addEventListener('click', resetToUpload);

    // Execute upload
    document.getElementById('btn-execute-upload')?.addEventListener('click', executeUpload);

    // Upload again
    document.getElementById('btn-upload-again')?.addEventListener('click', resetToUpload);

    // Select all checkbox
    document.getElementById('select-all-folders')?.addEventListener('change', (e) => {
        document.querySelectorAll('.folder-checkbox').forEach(cb => {
            if (!cb.disabled) cb.checked = e.target.checked;
        });
    });

    // History button
    document.getElementById('btn-view-history')?.addEventListener('click', showHistory);
    document.getElementById('btn-back-to-upload')?.addEventListener('click', hideHistory);
    document.getElementById('btn-filter-history')?.addEventListener('click', () => loadHistory(0));
    document.getElementById('btn-reset-filter')?.addEventListener('click', resetHistoryFilter);
    document.getElementById('btn-prev-page')?.addEventListener('click', () => loadHistory(currentHistoryOffset - historyLimit));
    document.getElementById('btn-next-page')?.addEventListener('click', () => loadHistory(currentHistoryOffset + historyLimit));
}

/**
 * Handle file selection
 */
function handleFileSelect(file) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
        window.showError('Hanya file ZIP yang diizinkan');
        return;
    }

    currentZipFile = file;

    document.getElementById('file-name').textContent = file.name;
    document.getElementById('file-size').textContent = formatFileSize(file.size);
    document.getElementById('file-info').classList.remove('d-none');
    document.getElementById('preview-btn-container').classList.remove('d-none');
    document.getElementById('upload-zone').classList.add('d-none');
}

/**
 * Clear selected file
 */
function clearFile() {
    currentZipFile = null;
    currentPreviewData = null;
    document.getElementById('zip-file-input').value = '';
    document.getElementById('file-info').classList.add('d-none');
    document.getElementById('preview-btn-container').classList.add('d-none');
    document.getElementById('upload-zone').classList.remove('d-none');
    document.getElementById('preview-results').classList.add('d-none');
}

/**
 * Reset to upload state
 */
function resetToUpload() {
    clearFile();
    selectedHospital = null;
    document.getElementById('hospital-select').value = '';
    document.getElementById('selected-hospital-badge').textContent = 'Pilih Lokasi';
    document.getElementById('selected-hospital-badge').className = 'badge badge-info';
    document.getElementById('upload-zone').style.opacity = '0.5';
    document.getElementById('upload-zone').style.pointerEvents = 'none';
    document.getElementById('upload-progress').classList.add('d-none');
    document.getElementById('upload-results').classList.add('d-none');
}

/**
 * Preview upload - send ZIP to server for analysis
 */
async function previewUpload() {
    if (!currentZipFile || previewInFlight) return;

    if (!selectedHospital) {
        window.showError('Pilih lokasi rumah sakit terlebih dahulu');
        return;
    }

    const loadingEl = document.getElementById('loading-preview');
    const previewBtnEl = document.getElementById('preview-btn-container');
    const statusEl = document.getElementById('preview-status');
    const uploadDate = document.getElementById('upload-date').value;
    if (!uploadDate) {
        window.showError('Pilih tanggal USG terlebih dahulu');
        return;
    }

    previewInFlight = true;
    loadingEl.classList.remove('d-none');
    previewBtnEl.classList.add('d-none');
    statusEl.textContent = 'Membaca daftar berkas ZIP di perangkat...';

    try {
        let entries;
        try {
            entries = await readZipDirectory(currentZipFile);
        } catch (error) {
            if (error.code !== 'ZIP_DIRECTORY_UNSUPPORTED') throw error;
        }

        let data;
        if (entries) {
            statusEl.textContent = 'Mencocokkan pasien dari daftar berkas; foto belum dikirim...';
            data = await staffApiRequest(`${API_URL}/usg-bulk-upload/preview-manifest`, {
                method: 'POST', timeoutMs: 30000, retries: 0,
                body: JSON.stringify({ entries, hospital: selectedHospital, date: uploadDate })
            });
        } else {
            // Preserve support for ZIP64/unusual archives using the existing server parser.
            statusEl.textContent = 'Format ZIP khusus: mengirim ZIP untuk dibaca server. Waktu bergantung ukuran file dan koneksi...';
            const formData = new FormData();
            formData.append('zipFile', currentZipFile);
            formData.append('hospital', selectedHospital);
            formData.append('date', uploadDate);
            data = await staffApiRequest(`${API_URL}/usg-bulk-upload/preview`, {
                method: 'POST', timeoutMs: 180000, retries: 0, body: formData
            });
        }

        if (!data.success) {
            throw new Error(data.message || 'Preview failed');
        }

        currentPreviewData = data;
        renderPreview(data);

    } catch (error) {
        console.error('Preview error:', error);
        const message = error.name === 'TimeoutError' || error.name === 'AbortError'
            ? 'Batas waktu preview habis. Periksa koneksi lalu tekan Preview kembali; foto belum disimpan.'
            : error.message;
        window.showError('Gagal memproses file: ' + message);
        previewBtnEl.classList.remove('d-none');
    } finally {
        previewInFlight = false;
        loadingEl.classList.add('d-none');
    }
}

/**
 * Render preview results
 */
function renderPreview(data) {
    document.getElementById('file-info').classList.add('d-none');
    document.getElementById('preview-results').classList.remove('d-none');

    // Date and Hospital
    document.getElementById('preview-date').textContent = `${data.hospitalName || ''} - ${formatDate(data.date)}`;

    // Summary
    document.getElementById('preview-summary').innerHTML = `
        <span class="badge badge-success mr-1">${data.summary.uniqueMatches} cocok</span>
        <span class="badge badge-warning mr-1">${data.summary.matched - data.summary.uniqueMatches} perlu dipilih</span>
        <span class="badge badge-warning mr-1">${data.summary.noMatch} tidak cocok</span>
        <span class="badge badge-info">${data.summary.totalFiles} foto</span>
    `;

    // Table body
    const tbody = document.getElementById('preview-tbody');
    tbody.innerHTML = '';

    for (const folder of data.folders) {
        const isMatched = folder.status === 'matched';
        const hasMultiple = folder.status === 'multiple_matches';
        const isNoMatch = folder.status === 'no_match';
        const isDateMismatch = folder.status === 'date_mismatch';

        let patientSelect = '';
        if (hasMultiple) {
            const suggested = new Set(folder.matchedPatients.map(p => String(p.patient_id)));
            const others = (data.allPatients || []).filter(p => !suggested.has(String(p.patient_id)));
            patientSelect = `
                <select class="form-control form-control-sm patient-select" data-folder="${folder.folderName}">
                    <option value="">-- Pilih Pasien --</option>
                    <optgroup label="Nama mirip">${folder.matchedPatients.map(p => `
                        <option value="${p.patient_id}" data-mr="${p.mr_id || ''}" data-scr="${p.scr_id || ''}">${p.full_name} (${p.mr_id || 'No MR'})</option>
                    `).join('')}</optgroup>
                    ${others.length ? `<optgroup label="Pasien lain hari itu">${others.map(p => `
                        <option value="${p.patient_id}" data-mr="${p.mr_id || ''}" data-scr="${p.scr_id || ''}">${p.full_name} (${p.mr_id || 'No MR'})</option>
                    `).join('')}</optgroup>` : ''}
                </select>
                <small class="d-block mt-1" style="color:#8a5300;">${folder.reason || ''}</small>
            `;
        } else if (isMatched && folder.matchedPatients[0]) {
            const p = folder.matchedPatients[0];
            patientSelect = `
                <span class="text-success">
                    <i class="fas fa-check mr-1"></i>${p.full_name}
                    <br><small class="text-muted">${p.mr_id || 'No MR'}</small>
                </span>
                <input type="hidden" class="selected-patient" value="${p.patient_id}" data-mr="${p.mr_id || ''}" data-scr="${p.scr_id || ''}">
            `;
        } else if (isNoMatch && data.allPatients?.length > 0) {
            patientSelect = `
                <select class="form-control form-control-sm patient-select" data-folder="${folder.folderName}">
                    <option value="">-- Pilih Manual --</option>
                    ${data.allPatients.map(p => `
                        <option value="${p.patient_id}" data-mr="${p.mr_id || ''}" data-scr="${p.scr_id || ''}">${p.full_name} (${p.mr_id || 'No MR'})</option>
                    `).join('')}
                </select>
            `;
        } else if (isDateMismatch) {
            patientSelect = `<span class="text-danger">${folder.reason || 'Tanggal folder berbeda'}</span>`;
        } else {
            patientSelect = '<span class="text-danger">Tidak ada pasien</span>';
        }

        let statusBadge = '';
        if (isMatched) {
            statusBadge = '<span class="badge badge-success">Cocok</span>';
        } else if (hasMultiple) {
            statusBadge = '<span class="badge badge-warning">Pilih Pasien</span>';
        } else if (isDateMismatch) {
            statusBadge = '<span class="badge badge-danger">Tanggal Berbeda</span>';
        } else {
            statusBadge = '<span class="badge badge-danger">Tidak Cocok</span>';
        }

        const row = document.createElement('tr');
        row.innerHTML = `
            <td>
                <input type="checkbox" class="folder-checkbox"
                       data-folder="${folder.folderName}"
                       ${isMatched ? 'checked' : ''}
                       ${(isNoMatch && !data.allPatients?.length) || isDateMismatch ? 'disabled' : ''}>
            </td>
            <td>
                <code>${folder.folderName}</code>
            </td>
            <td><strong>${folder.extractedName || '-'}</strong></td>
            <td>${folder.files.length} foto</td>
            <td>${patientSelect}</td>
            <td>${statusBadge}</td>
        `;
        // A chosen patient ticks the folder; otherwise the folder would be left out without notice.
        row.querySelector('.patient-select')?.addEventListener('change', (event) => {
            row.querySelector('.folder-checkbox').checked = Boolean(event.target.value);
        });
        tbody.appendChild(row);
    }
}

/**
 * Folders that staff are about to save into one visit: [{ patientName, folders }]
 */
function foldersSharingVisit(mappings) {
    const byVisit = new Map();
    for (const { scr_id, folderName, patientName } of mappings) {
        if (!byVisit.has(scr_id)) byVisit.set(scr_id, { patientName, folders: [] });
        byVisit.get(scr_id).folders.push(folderName);
    }
    return [...byVisit.values()].filter(group => group.folders.length > 1);
}

/**
 * Execute the upload
 */
async function executeUpload() {
    if (!currentZipFile || !currentPreviewData) return;

    // Collect mappings
    const mappings = [];
    document.querySelectorAll('.folder-checkbox:checked').forEach(cb => {
        const folderName = cb.dataset.folder;
        const folder = currentPreviewData.folders.find(f => f.folderName === folderName);
        if (!folder) return;

        let patient_id = null;
        let mr_id = null;
        let scr_id = null;

        // Check for selected patient (hidden input or select)
        const row = cb.closest('tr');
        const hiddenInput = row.querySelector('.selected-patient');
        const selectInput = row.querySelector('.patient-select');

        if (hiddenInput) {
            patient_id = hiddenInput.value;
            mr_id = hiddenInput.dataset.mr;
            scr_id = hiddenInput.dataset.scr;
        } else if (selectInput && selectInput.value) {
            patient_id = selectInput.value;
            mr_id = selectInput.options[selectInput.selectedIndex].dataset.mr;
            scr_id = selectInput.options[selectInput.selectedIndex].dataset.scr;
        }

        if (patient_id && mr_id && scr_id) {
            mappings.push({
                folderName,
                patient_id,
                mr_id,
                scr_id,
                files: folder.files
            });
        }
    });

    if (mappings.length === 0) {
        window.showError('Tidak ada folder yang dapat diupload. Pastikan ada pasien yang cocok.');
        return;
    }

    const shared = foldersSharingVisit(mappings.map(mapping => ({
        ...mapping,
        patientName: currentPreviewData.allPatients?.find(p => String(p.patient_id) === String(mapping.patient_id))?.full_name || mapping.mr_id
    })));
    if (shared.length) {
        // showConfirm renders its message as HTML.
        const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
        const list = shared.map(group => `<strong>${escapeHtml(group.patientName)}</strong>: ${group.folders.map(escapeHtml).join(', ')}`).join('<br>');
        const agreed = await window.showConfirm(
            `Beberapa folder akan masuk ke pasien yang sama. Pastikan nama di foto memang pasien ini.<br><br>${list}`,
            'Folder untuk pasien yang sama'
        );
        if (!agreed) return;
    }

    // Show progress
    document.getElementById('preview-results').classList.add('d-none');
    document.getElementById('upload-progress').classList.remove('d-none');

    const progressBar = document.getElementById('upload-progress-bar');
    const statusText = document.getElementById('upload-status');

    progressBar.style.width = '10%';
    progressBar.textContent = '10%';
    statusText.textContent = 'Mengupload file...';

    try {
        const token = await getIdToken();
        const formData = new FormData();
        formData.append('zipFile', currentZipFile);
        formData.append('mappings', JSON.stringify(mappings));
        formData.append('date', currentPreviewData.date);
        if (shared.length) formData.append('allowSharedPatient', 'true');
        formData.append('hospital', currentPreviewData.hospital || selectedHospital);

        progressBar.style.width = '30%';
        progressBar.textContent = '30%';

        const response = await fetch(`${API_URL}/usg-bulk-upload/execute`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`
            },
            body: formData
        });

        progressBar.style.width = '80%';
        progressBar.textContent = '80%';

        const data = await response.json();

        progressBar.style.width = '100%';
        progressBar.textContent = '100%';

        if (!data.success) {
            throw new Error(data.message || 'Upload failed');
        }

        // Show results
        setTimeout(() => {
            document.getElementById('upload-progress').classList.add('d-none');
            document.getElementById('upload-results').classList.remove('d-none');

            document.getElementById('upload-result-summary').textContent =
                `${data.summary.success} folder berhasil diupload, ${data.summary.skipped} dilewati, ${data.summary.errors} error`;

            // Details table
            let detailsHtml = '<table class="table table-sm"><thead><tr><th>Folder</th><th>Status</th><th>Keterangan</th></tr></thead><tbody>';
            for (const result of data.results) {
                const statusClass = result.status === 'success' ? 'success' : (result.status === 'skipped' ? 'warning' : 'danger');
                const statusText = result.status === 'success' ? `${result.photosUploaded} foto${result.duplicatesSkipped ? `, ${result.duplicatesSkipped} sudah ada dilewati` : ''}` : (result.reason || result.status);
                detailsHtml += `
                    <tr>
                        <td><code>${result.folder}</code></td>
                        <td><span class="badge badge-${statusClass}">${result.status}</span></td>
                        <td>${statusText}</td>
                    </tr>
                `;
            }
            detailsHtml += '</tbody></table>';
            document.getElementById('upload-result-details').innerHTML = detailsHtml;

            window.showSuccess(`Upload selesai! ${data.summary.success} folder berhasil.`);
        }, 500);

    } catch (error) {
        console.error('Upload error:', error);
        window.showError('Gagal upload: ' + error.message);
        document.getElementById('upload-progress').classList.add('d-none');
        document.getElementById('preview-results').classList.remove('d-none');
    }
}

/**
 * Format file size
 */
function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * Format date
 */
function formatDate(dateStr) {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return DibyaDateTime.date(date, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });
}

/**
 * Show history section
 */
function showHistory() {
    document.querySelector('.card:not(#upload-history-section .card)').classList.add('d-none');
    document.getElementById('upload-history-section').classList.remove('d-none');
    loadHistory(0);
}

/**
 * Hide history section
 */
function hideHistory() {
    document.getElementById('upload-history-section').classList.add('d-none');
    document.querySelector('.card:not(#upload-history-section .card)').classList.remove('d-none');
}

/**
 * Reset history filter
 */
function resetHistoryFilter() {
    document.getElementById('history-filter-hospital').value = '';
    document.getElementById('history-filter-start').value = '';
    document.getElementById('history-filter-end').value = '';
    loadHistory(0);
}

/**
 * Load history data
 */
async function loadHistory(offset = 0) {
    const loadingEl = document.getElementById('history-loading');
    const tableContainer = document.getElementById('history-table-container');

    loadingEl.classList.remove('d-none');
    tableContainer.style.opacity = '0.5';

    try {
        const token = await getIdToken();
        const hospital = document.getElementById('history-filter-hospital').value;
        const startDate = document.getElementById('history-filter-start').value;
        const endDate = document.getElementById('history-filter-end').value;

        let url = `${API_URL}/usg-bulk-upload/history?limit=${historyLimit}&offset=${offset}`;
        if (hospital) url += `&hospital=${hospital}`;
        if (startDate) url += `&startDate=${startDate}`;
        if (endDate) url += `&endDate=${endDate}`;

        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        const data = await response.json();

        if (!data.success) {
            throw new Error(data.message || 'Failed to load history');
        }

        historyData = data.history;
        historyTotal = data.total;
        currentHistoryOffset = offset;

        renderHistory();

    } catch (error) {
        console.error('Load history error:', error);
        window.showError('Gagal memuat riwayat: ' + error.message);
    } finally {
        loadingEl.classList.add('d-none');
        tableContainer.style.opacity = '1';
    }
}

/**
 * Render history table
 */
function renderHistory() {
    const tbody = document.getElementById('history-tbody');

    if (historyData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">Tidak ada data</td></tr>`;
    } else {
        tbody.innerHTML = historyData.map(row => `
            <tr>
                <td>${formatDateTime(row.created_at)}</td>
                <td>${formatDate(row.upload_date)}</td>
                <td><span class="badge badge-info">${row.hospital_name}</span></td>
                <td><code>${row.zip_filename || '-'}</code></td>
                <td>
                    <span class="badge badge-success">${row.success_count} sukses</span>
                    ${row.skipped_count > 0 ? `<span class="badge badge-warning">${row.skipped_count} skip</span>` : ''}
                    ${row.error_count > 0 ? `<span class="badge badge-danger">${row.error_count} error</span>` : ''}
                </td>
                <td>${row.uploaded_by || '-'}</td>
                <td>
                    <button class="btn btn-xs btn-outline-info" onclick="window.showHistoryDetail(${row.id})">
                        <i class="fas fa-eye"></i>
                    </button>
                </td>
            </tr>
        `).join('');
    }

    // Update pagination info
    const start = historyTotal > 0 ? currentHistoryOffset + 1 : 0;
    const end = Math.min(currentHistoryOffset + historyLimit, historyTotal);
    document.getElementById('history-info').textContent = `Menampilkan ${start}-${end} dari ${historyTotal} data`;

    // Update pagination buttons
    document.getElementById('btn-prev-page').disabled = currentHistoryOffset === 0;
    document.getElementById('btn-next-page').disabled = currentHistoryOffset + historyLimit >= historyTotal;
}

/**
 * Show history detail modal
 */
window.showHistoryDetail = function(id) {
    const row = historyData.find(r => r.id === id);
    if (!row) return;

    const details = row.details || [];
    const detailBody = document.getElementById('history-detail-body');

    detailBody.innerHTML = `
        <div class="mb-3">
            <strong>Tanggal Upload:</strong> ${formatDateTime(row.created_at)}<br>
            <strong>Tanggal USG:</strong> ${formatDate(row.upload_date)}<br>
            <strong>Lokasi:</strong> ${row.hospital_name}<br>
            <strong>File:</strong> ${row.zip_filename || '-'}<br>
            <strong>Diupload oleh:</strong> ${row.uploaded_by || '-'}
        </div>
        <hr>
        <h6>Detail per Folder:</h6>
        <div class="table-responsive">
            <table class="table table-sm table-bordered">
                <thead class="thead-light">
                    <tr>
                        <th>Folder</th>
                        <th>Status</th>
                        <th>Pasien/MR</th>
                        <th>Keterangan</th>
                    </tr>
                </thead>
                <tbody>
                    ${details.map(d => `
                        <tr>
                            <td><code>${d.folder}</code></td>
                            <td>
                                <span class="badge badge-${d.status === 'success' ? 'success' : (d.status === 'skipped' ? 'warning' : 'danger')}">
                                    ${d.status}
                                </span>
                            </td>
                            <td>${d.mr_id || '-'}</td>
                            <td>${d.status === 'success' ? `${d.photosUploaded} foto` : (d.reason || '-')}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;

    $('#history-detail-modal').modal('show');
};

/**
 * Format datetime
 */
function formatDateTime(dateStr) {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return DibyaDateTime.date(date, {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

// Export for module loading
export { };
