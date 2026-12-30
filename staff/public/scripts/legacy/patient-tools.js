    function hasPatientToolsPermission(permission) {
        return typeof window.hasAccountPermission !== 'function' || window.hasAccountPermission(permission);
    }

    // "Sudah Lahir" / "Kehamilan Berakhir" close a pregnancy: dokter/bidan only (the backend enforces it).
    // When the role helper or the user is not known yet, show the button and let the server answer.
    function canClosePregnancy() {
        if (!hasPatientToolsPermission('patients.edit')) return false;
        const user = window.currentStaffUser;
        if (typeof window.isPregnancyCloserUser !== 'function' || !user) return true;
        return window.isPregnancyCloserUser(user);
    }

    function onPatientToolsReady(callback) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', callback, { once: true });
            return;
        }
        callback();
    }

    function syncPatientResetAction() {
        document.querySelectorAll('[onclick="fixPatientNames()"]')
            .forEach(button => { button.hidden = !hasPatientToolsPermission('patients.reset'); });
    }

    onPatientToolsReady(syncPatientResetAction);
    window.addEventListener('staff:access-changed', syncPatientResetAction);

    function hideLegacyStaffPages() {
        if (typeof window.hideAllPages === 'function') {
            window.hideAllPages();
            return;
        }

        document.querySelectorAll([
            '[id$="-page"]',
            '[data-page-fragment]',
            '#content-support-chat-page',
            '#content-staff-points',
            '#content-staff-briefing',
            '#content-staff-payroll',
            '#content-kantor-saya'
        ].join(',')).forEach(page => page.classList.add('d-none'));
    }

    // Socket.IO is now initialized via initRealtimeSync() which handles user registration
    // The socket is available as window.socket after initRealtimeSync completes

    // Helper function to get valid token
    window.getValidToken = function() {
        const token = (window.getAuthToken ? window.getAuthToken() : '');
        if (!token) {
            console.error('[ERROR] No authentication token found');
            alert('Sesi Anda telah habis. Silakan login kembali.');
            window.location.replace('login.html');
            return null;
        }
        return token;
    };

    // Safe fetch wrapper with token validation
    window.safeFetch = async function(url, options = {}) {
        try {
            const token = window.getValidToken();
            if (!token) return null;

            // Add auth header if not already present
            if (!options.headers) options.headers = {};
            if (!options.headers['Authorization']) {
                options.headers['Authorization'] = `Bearer ${token}`;
            }

            const response = await fetch(url, options);

            if (response.status === 401) {
                console.error('[ERROR] Unauthorized - token expired');
                localStorage.removeItem(window.TOKEN_KEY);
                sessionStorage.removeItem(window.TOKEN_KEY);
                alert('Token Anda telah kadaluarsa. Silakan login kembali.');
                window.location.replace('login.html');
                return null;
            }

            if (!response.ok) {
                throw new Error(`API Error: ${response.status} ${response.statusText}`);
            }

            return response;
        } catch (error) {
            console.error('[ERROR] Fetch error:', error);
            throw error;
        }
    };
    // Manage Web Patients Page Functions
    window.showManagePatientsPage = async function() {
        const enhancementPromise = Promise.allSettled(
            typeof window.ensureStaffFeature === 'function' ? [
                window.ensureStaffFeature('dataTables'),
                window.ensureStaffFeature('patientSearchDetail')
            ] : []
        );
        try { sessionStorage.setItem('lastStaffNavId', 'nav-kelola-pasien'); } catch (_storageError) {}
        document.documentElement.classList.remove('kantor-saya-active');
        document.body.classList.remove('kantor-saya-active');
        document.documentElement.style.overflowY = 'auto';
        document.body.style.overflowY = 'auto';

        // Hide all pages
        hideLegacyStaffPages();

        // Show manage patients page
        document.getElementById('manage-patients-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        const kelolaPasienNav = document.querySelector('#nav-kelola-pasien .nav-link');
        if (kelolaPasienNav) {
            kelolaPasienNav.classList.add('active');
        }

        const titleEl = document.getElementById('page-title');
        if (titleEl) {
            titleEl.textContent = 'Kelola Pasien';
        }
        window.dispatchStaffPageChanged?.('kelola-pasien');

        // Start the critical request immediately while table assets load in parallel.
        // Rows are painted only once, already in their final DataTables layout.
        const patientLoadPromise = loadWebPatients(enhancementPromise);

        // HPL panels are useful secondary information. Load them after the main
        // patient rows so they do not compete with the first useful result.
        patientLoadPromise.finally(() => {
            const loadHplPanels = () => window.loadHplRiskPatients?.();
            if (typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(loadHplPanels, { timeout: 1200 });
            } else {
                setTimeout(loadHplPanels, 50);
            }
        });
    };

    // ==================== Medical Import Functions ====================
    let parsedImportData = null;

    window.openImportModal = function() {
        resetImportModal();
        $('#import-medical-modal').modal('show');
    };

    window.openBulkImportModal = function() {
        resetBulkImportModal();
        $('#bulk-import-modal').modal('show');
    };

    // Auto-fix patient names to proper title case
    window.fixPatientNames = async function() {
        if (!hasPatientToolsPermission('patients.reset')) return;
        const confirmed = await Swal.fire({
            title: 'Auto-Fix Nama Pasien?',
            html: `
                <p>Fungsi ini akan memperbaiki kapitalisasi nama pasien:</p>
                <ul class="text-left" style="font-size: 0.9rem;">
                    <li><strong>RAHAYU</strong> -> <strong>Rahayu</strong></li>
                    <li><strong>perama indah hapsari</strong> -> <strong>Perama Indah Hapsari</strong></li>
                    <li><strong>sITI AMINAH</strong> -> <strong>Siti Aminah</strong></li>
                </ul>
                <p class="text-warning mt-2"><i class="fas fa-exclamation-triangle"></i> Proses ini tidak bisa dibatalkan!</p>
            `,
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: '<i class="fas fa-magic mr-1"></i>Ya, Perbaiki',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#f0ad4e'
        });

        if (!confirmed.isConfirmed) return;

        // Show loading
        Swal.fire({
            title: 'Memproses...',
            html: 'Memperbaiki nama pasien...',
            allowOutsideClick: false,
            showConfirmButton: false,
            didOpen: () => Swal.showLoading()
        });

        try {
            const token = getAuthToken();
            const response = await fetch('/api/patients/fix-names', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                }
            });

            const data = await response.json();

            if (data.success) {
                // Show results
                let changesHtml = '';
                if (data.changes && data.changes.length > 0) {
                    changesHtml = `
                        <div class="mt-3" style="max-height: 200px; overflow-y: auto; text-align: left; font-size: 0.85rem;">
                            <table class="table table-sm table-bordered">
                                <thead><tr><th>ID</th><th>Sebelum</th><th>Sesudah</th></tr></thead>
                                <tbody>
                                    ${data.changes.map(c => `<tr><td>${c.id}</td><td>${c.before}</td><td class="text-success">${c.after}</td></tr>`).join('')}
                                </tbody>
                            </table>
                            ${data.updatedCount > 50 ? `<p class="text-muted">...dan ${data.updatedCount - 50} lainnya</p>` : ''}
                        </div>
                    `;
                }

                await Swal.fire({
                    title: 'Berhasil!',
                    html: `<p>${data.message}</p>${changesHtml}`,
                    icon: 'success',
                    confirmButtonText: 'OK'
                });

                // Reload patient list if function exists
                if (typeof loadPatientsForManage === 'function') {
                    loadPatientsForManage();
                }
            } else {
                throw new Error(data.message || 'Failed to fix names');
            }
        } catch (error) {
            console.error('Fix names error:', error);
            Swal.fire({
                title: 'Gagal!',
                text: error.message || 'Terjadi kesalahan saat memperbaiki nama',
                icon: 'error'
            });
        }
    };

    function resetImportModal() {
        const categoryEl = document.getElementById('import-category');
        const textEl = document.getElementById('import-text');
        const fileEl = document.getElementById('import-file');
        const step1 = document.getElementById('import-step-1');
        const step2 = document.getElementById('import-step-2');
        const parseBtn = document.getElementById('btn-import-parse');
        const backBtn = document.getElementById('btn-import-back');
        const applyBtn = document.getElementById('btn-import-apply');

        if (categoryEl) categoryEl.value = '';
        if (textEl) textEl.value = '';
        if (fileEl) fileEl.value = '';
        if (step1) step1.style.display = 'block';
        if (step2) step2.style.display = 'none';
        if (parseBtn) parseBtn.style.display = 'inline-block';
        if (backBtn) backBtn.style.display = 'none';
        if (applyBtn) applyBtn.style.display = 'none';
        parsedImportData = null;
    }

    function resetBulkImportModal() {
        const filesInput = document.getElementById('bulk-import-files');
        if (filesInput) filesInput.value = '';
        const resultsContainer = document.getElementById('bulk-import-results');
        if (resultsContainer) resultsContainer.innerHTML = '';
        const progressContainer = document.getElementById('bulk-import-progress');
        if (progressContainer) progressContainer.style.display = 'none';
        window.bulkImportResults = null;
    }

    window.importMedicalParse = async function() {
        const category = document.getElementById('import-category').value;
        const text = document.getElementById('import-text').value.trim();

        if (!category) { alert('Silakan pilih kategori terlebih dahulu'); return; }
        if (!text) { alert('Silakan masukkan teks catatan medis atau upload file'); return; }

        const parseBtn = document.getElementById('btn-import-parse');
        const originalText = parseBtn.innerHTML;
        parseBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Parsing...';
        parseBtn.disabled = true;

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch('/api/medical-import/parse', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ text, category })
            });
            const result = await response.json();
            parseBtn.innerHTML = originalText;
            parseBtn.disabled = false;

            if (!result.success) { alert('Gagal parsing: ' + result.message); return; }

            parsedImportData = result.data;
            showImportPreview(result.data);
        } catch (error) {
            console.error('Import error:', error);
            alert('Error: ' + error.message);
            parseBtn.innerHTML = originalText;
            parseBtn.disabled = false;
        }
    };

    function showImportPreview(data) {
        const template = data.template;

        // Load patients for selector
        loadPatientsForImport();

        renderVisitInfoSection(data);
        document.getElementById('preview-identitas').innerHTML = renderPreviewSection(template.identitas, {
            nama: 'Nama', jenis_kelamin: 'Jenis Kelamin', tanggal_lahir: 'Tanggal Lahir', alamat: 'Alamat', no_hp: 'No HP'
        });
        document.getElementById('preview-anamnesa').innerHTML = renderPreviewSection(template.anamnesa, {
            keluhan_utama: 'Keluhan Utama', riwayat_penyakit_sekarang: 'RPS', riwayat_penyakit_dahulu: 'RPD'
        });
        document.getElementById('preview-pemeriksaan').innerHTML = renderPreviewSection(template.pemeriksaan_fisik, {
            keadaan_umum: 'Keadaan Umum', tekanan_darah: 'Tekanan Darah', nadi: 'Nadi', suhu: 'Suhu'
        });
        document.getElementById('preview-diagnosis').innerHTML = renderPreviewSection(template.diagnosis, {
            diagnosis_utama: 'Diagnosis'
        });

        const confidence = data.confidence;
        const confidenceEl = document.getElementById('import-confidence');
        confidenceEl.textContent = `Confidence: ${confidence.percentage}% (${confidence.score}/${confidence.total} fields)`;
        confidenceEl.className = `badge ${confidence.percentage >= 70 ? 'badge-success' : confidence.percentage >= 40 ? 'badge-warning' : 'badge-danger'}`;

        document.getElementById('import-step-1').style.display = 'none';
        document.getElementById('import-step-2').style.display = 'block';
        document.getElementById('btn-import-parse').style.display = 'none';
        document.getElementById('btn-import-back').style.display = 'inline-block';
        document.getElementById('btn-import-apply').style.display = 'inline-block';
    }

    function renderVisitInfoSection(data) {
        const container = document.getElementById('preview-visit-info');
        if (!container) return;
        const locationOptions = {
            'klinik_private': 'Klinik Privat', 'rsia_melinda': 'RSIA Melinda',
            'rsud_gambiran': 'RSUD Gambiran', 'rs_bhayangkara': 'RS Bhayangkara'
        };
        // Default to today's date if not detected
        const today = formatDateLocal(new Date());
        const visitDate = data.visit_date || today;

        let html = '<div class="row">';
        // Date
        html += '<div class="col-md-4"><div class="form-group mb-2">';
        html += '<label class="small font-weight-bold"><i class="fas fa-calendar-alt mr-1"></i>Tanggal';
        html += data.visit_date_detected ? ' <span class="badge badge-success badge-sm">Terdeteksi</span>' : '';
        html += `</label><input type="date" class="form-control form-control-sm" id="import-visit-date" value="${visitDate}">`;
        html += '</div></div>';
        // Time
        html += '<div class="col-md-3"><div class="form-group mb-2">';
        html += '<label class="small font-weight-bold"><i class="fas fa-clock mr-1"></i>Jam</label>';
        html += '<input type="time" class="form-control form-control-sm" id="import-visit-time" value="09:00">';
        html += '</div></div>';
        // Location
        html += '<div class="col-md-5"><div class="form-group mb-2">';
        html += '<label class="small font-weight-bold"><i class="fas fa-hospital mr-1"></i>Lokasi';
        html += data.visit_location_detected ? ' <span class="badge badge-success badge-sm">Terdeteksi</span>' : '';
        html += '</label><select class="form-control form-control-sm" id="import-visit-location">';
        for (const [v, l] of Object.entries(locationOptions)) {
            html += `<option value="${v}" ${data.visit_location === v ? 'selected' : ''}>${l}</option>`;
        }
        html += '</select></div></div></div>';
        container.innerHTML = html;
    }

    // Load patients for import selector
    async function loadPatientsForImport() {
        const select = document.getElementById('import-patient-select');
        if (!select) return;

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const { loadAllPatientPages } = await import('../patient-list-pages.js');
            const result = await loadAllPatientPages('/api/patients', url => fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            }));

            if (result.success && result.data) {
                const patients = result.data.patients || result.data;
                select.innerHTML = '<option value="">-- Pilih Pasien --</option>';

                patients.forEach(p => {
                    const patientId = p.id || p.patient_id;
                    const name = p.full_name || p.name || 'Unknown';
                    const option = document.createElement('option');
                    option.value = patientId;
                    option.textContent = `${patientId} - ${name}`;
                    select.appendChild(option);
                });
            }
        } catch (error) {
            console.error('Error loading patients for import:', error);
            select.innerHTML = '<option value="">-- Gagal memuat pasien --</option>';
        }
    }

    function renderPreviewSection(data, labels) {
        if (!data) return '<p class="text-muted small">Tidak ada data</p>';
        let html = '<div class="preview-fields">';
        let hasData = false;
        for (const [key, label] of Object.entries(labels)) {
            const value = data[key];
            if (value !== null && value !== undefined && value !== '') {
                hasData = true;
                const escaped = String(value).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                html += `<div class="custom-control custom-checkbox mb-1">
                    <input type="checkbox" class="custom-control-input" id="import-${key}" checked data-field="${key}">
                    <label class="custom-control-label small" for="import-${key}"><strong>${label}:</strong> ${escaped}</label>
                </div>`;
            }
        }
        html += '</div>';
        return hasData ? html : '<p class="text-muted small">Tidak ada data terdeteksi</p>';
    }

    window.importMedicalBack = function() {
        document.getElementById('import-step-1').style.display = 'block';
        document.getElementById('import-step-2').style.display = 'none';
        document.getElementById('btn-import-parse').style.display = 'inline-block';
        document.getElementById('btn-import-back').style.display = 'none';
        document.getElementById('btn-import-apply').style.display = 'none';
    };

    window.importMedicalApply = async function() {
        if (!parsedImportData) { alert('Tidak ada data untuk diterapkan'); return; }

        const patientSelect = document.getElementById('import-patient-select');
        const patientId = patientSelect?.value;

        if (!patientId) {
            alert('Silakan pilih pasien terlebih dahulu');
            patientSelect?.focus();
            return;
        }

        const visitDate = document.getElementById('import-visit-date')?.value;
        const visitTime = document.getElementById('import-visit-time')?.value || '09:00';
        const visitLocation = document.getElementById('import-visit-location')?.value || 'klinik_private';
        const category = document.getElementById('import-category')?.value || 'obstetri';

        // Get checked fields
        const checkedFields = {};
        document.querySelectorAll('#import-step-2 input[type="checkbox"]:checked').forEach(cb => {
            checkedFields[cb.dataset.field] = true;
        });

        const applyBtn = document.getElementById('btn-import-apply');
        const originalBtnText = applyBtn?.innerHTML;

        try {
            if (applyBtn) {
                applyBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Memeriksa MR...';
                applyBtn.disabled = true;
            }

            // Check for existing DRD - DO NOT create new one (only PERIKSA can create)
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const checkRes = await fetch(`/api/sunday-clinic/check-existing?patient_id=${patientId}&location=${visitLocation}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const checkResult = await checkRes.json();

            let mrId;
            if (checkResult.success && checkResult.existingMrId) {
                // Use existing DRD
                mrId = checkResult.existingMrId;
                console.log('[Import] Using existing DRD:', mrId);
            } else {
                // No existing DRD - show error
                if (applyBtn) {
                    applyBtn.innerHTML = originalBtnText;
                    applyBtn.disabled = false;
                }

                if (window.Swal) {
                    await Swal.fire({
                        icon: 'warning',
                        title: 'Belum Ada DRD',
                        html: 'Pasien belum memiliki rekam medis hari ini.<br><br>Gunakan tombol <b>PERIKSA</b> di halaman Appointment untuk membuat rekam medis baru terlebih dahulu.',
                        confirmButtonText: 'OK'
                    });
                } else {
                    alert('Pasien belum memiliki rekam medis hari ini.\n\nGunakan tombol PERIKSA di halaman Appointment untuk membuat rekam medis baru terlebih dahulu.');
                }
                return;
            }

            // Store parsed data in sessionStorage to apply after navigation
            const importDataToApply = {
                template: parsedImportData.template,
                checkedFields: checkedFields,
                visitDate: visitDate,
                visitTime: visitTime,
                visitLocation: visitLocation
            };
            sessionStorage.setItem('pendingImportData', JSON.stringify(importDataToApply));

            // Close modal
            $('#import-medical-modal').modal('hide');
            resetImportModal();

            // Show info and navigate
            if (window.Swal) {
                await Swal.fire({
                    icon: 'info',
                    title: 'Menggunakan MR yang Ada',
                    html: `MR ID: <strong>${mrId}</strong><br>Mengalihkan ke form rekam medis...`,
                    timer: 1500,
                    showConfirmButton: false
                });
            }

            // Navigate to sunday-clinic with the existing MR
            window.location.href = window.buildSundayClinicAppUrl
                ? window.buildSundayClinicAppUrl(mrId, 'identity')
                : `/staff/public/index-adminlte.html?page=sunday-clinic&mr=${encodeURIComponent(mrId)}&section=identity`;

        } catch (error) {
            console.error('Import apply error:', error);
            if (applyBtn) {
                applyBtn.innerHTML = originalBtnText;
                applyBtn.disabled = false;
            }
            alert('Error: ' + error.message);
        }
    };

    // Bulk import functions
    window.handleBulkFilesSelect = async function(event) {
        const files = Array.from(event.target.files);
        if (files.length === 0) return;
        if (files.length > 50) { alert('Maksimal 50 file'); return; }

        const category = document.getElementById('bulk-import-category')?.value || 'obstetri';
        const defaultLocation = document.getElementById('bulk-import-location')?.value || '';
        const progressContainer = document.getElementById('bulk-import-progress');
        const progressBar = document.getElementById('bulk-import-progress-bar');
        const progressText = document.getElementById('bulk-import-progress-text');

        if (progressContainer) progressContainer.style.display = 'block';

        const records = [];
        for (let i = 0; i < files.length; i++) {
            const text = await readFileAsText(files[i]);
            records.push({ text, filename: files[i].name, category });
            if (progressBar) progressBar.style.width = `${((i + 1) / files.length) * 50}%`;
            if (progressText) progressText.textContent = `Membaca file ${i + 1}/${files.length}...`;
        }

        if (progressText) progressText.textContent = 'Memproses data...';

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch('/api/medical-import/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ records, default_category: category, default_location: defaultLocation })
            });
            const result = await response.json();
            if (progressBar) progressBar.style.width = '100%';
            if (progressText) progressText.textContent = 'Selesai!';
            if (!result.success) { alert('Gagal: ' + result.message); return; }
            window.bulkImportResults = result.data;
            displayBulkImportResults(result.data, files);
        } catch (error) {
            console.error('Bulk import error:', error);
            alert('Error: ' + error.message);
        }
    };

    function readFileAsText(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = e => resolve(e.target.result);
            reader.onerror = reject;
            reader.readAsText(file);
        });
    }

    function displayBulkImportResults(data, files) {
        const container = document.getElementById('bulk-import-results');
        if (!container) return;
        const locationLabels = { 'klinik_private': 'Klinik Privat', 'rsia_melinda': 'RSIA Melinda', 'rsud_gambiran': 'RSUD Gambiran', 'rs_bhayangkara': 'RS Bhayangkara' };
        let html = `<div class="alert alert-info"><strong>Hasil:</strong> ${data.successful} berhasil, ${data.failed} gagal dari ${data.total} file</div>`;
        html += '<div class="table-responsive"><table class="table table-sm table-bordered"><thead class="thead-light"><tr>';
        html += '<th><input type="checkbox" id="bulk-select-all" checked onchange="toggleBulkSelectAll(this)"></th>';
        html += '<th>File</th><th>Nama Pasien</th><th>Tanggal</th><th>Lokasi</th><th>Confidence</th></tr></thead><tbody>';
        data.results.forEach((r, idx) => {
            const fname = files[r.index]?.name || `Record ${r.index + 1}`;
            const dateClass = r.visit_date_detected ? 'text-success' : 'text-warning';
            const locClass = r.visit_location_detected ? 'text-success' : 'text-warning';
            html += `<tr><td><input type="checkbox" class="bulk-item-check" data-index="${idx}" checked></td>`;
            html += `<td class="small">${fname}</td><td>${r.patient_name || '-'}</td>`;
            html += `<td><input type="date" class="form-control form-control-sm bulk-visit-date" data-index="${idx}" value="${r.visit_date || ''}" style="max-width:130px;"><small class="${dateClass}">${r.visit_date_detected ? '(auto)' : '(manual)'}</small></td>`;
            html += `<td><select class="form-control form-control-sm bulk-visit-location" data-index="${idx}" style="max-width:130px;"><option value="">--</option>`;
            for (const [v, l] of Object.entries(locationLabels)) html += `<option value="${v}" ${r.visit_location === v ? 'selected' : ''}>${l}</option>`;
            html += `</select><small class="${locClass}">${r.visit_location_detected ? '(auto)' : '(manual)'}</small></td>`;
            html += `<td><span class="badge ${r.confidence.percentage >= 70 ? 'badge-success' : r.confidence.percentage >= 40 ? 'badge-warning' : 'badge-danger'}">${r.confidence.percentage}%</span></td></tr>`;
        });
        html += '</tbody></table></div>';
        html += '<div class="mt-3"><button class="btn btn-success" onclick="applyBulkImport()"><i class="fas fa-check mr-1"></i>Terapkan Terpilih</button></div>';
        container.innerHTML = html;
    }

    window.toggleBulkSelectAll = function(checkbox) {
        document.querySelectorAll('.bulk-item-check').forEach(cb => cb.checked = checkbox.checked);
    };

    window.applyBulkImport = function() {
        if (!window.bulkImportResults) { alert('Tidak ada data'); return; }
        const selected = [];
        document.querySelectorAll('.bulk-item-check:checked').forEach(cb => {
            const idx = parseInt(cb.dataset.index);
            const r = window.bulkImportResults.results[idx];
            if (r) {
                const dateInput = document.querySelector(`.bulk-visit-date[data-index="${idx}"]`);
                const locSelect = document.querySelector(`.bulk-visit-location[data-index="${idx}"]`);
                selected.push({ ...r, visit_date: dateInput?.value || r.visit_date, visit_location: locSelect?.value || r.visit_location });
            }
        });
        if (selected.length === 0) { alert('Pilih minimal 1 item'); return; }
        console.log('Selected records:', selected);
        $('#bulk-import-modal').modal('hide');
        resetBulkImportModal();
        if (window.Swal) {
            Swal.fire({ icon: 'success', title: 'Berhasil', text: `${selected.length} catatan berhasil di-parse.`, timer: 2000, showConfirmButton: false });
        } else {
            alert(`${selected.length} catatan berhasil di-parse`);
        }
    };

    // File input label update and file reading
    document.addEventListener('change', function(e) {
        if (e.target.classList.contains('custom-file-input')) {
            const label = e.target.nextElementSibling;
            if (label && e.target.files.length > 0) {
                label.textContent = e.target.files.length > 1 ? `${e.target.files.length} files selected` : e.target.files[0].name;
            }

            // Read file content into textarea for single import
            if (e.target.id === 'import-file' && e.target.files.length > 0) {
                const file = e.target.files[0];
                const reader = new FileReader();
                reader.onload = function(ev) {
                    document.getElementById('import-text').value = ev.target.result;
                };
                reader.onerror = function() {
                    alert('Gagal membaca file');
                };
                reader.readAsText(file);
            }
        }
    });
    // ==================== End Medical Import Functions ====================

    // Registrasi Pasien Page Functions
    let newPatientsCurrentPage = 1;
    let newPatientsTotalPages = 1;

    window.showRegistrasiPasienPage = function() {
        // Hide all pages
        hideLegacyStaffPages();

        // Show registrasi pasien page
        document.getElementById('registrasi-pasien-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        const regPasienNav = document.querySelector('#nav-registrasi-pasien .nav-link');
        if (regPasienNav) {
            regPasienNav.classList.add('active');
        }

        const titleEl = document.getElementById('page-title');
        if (titleEl) {
            titleEl.textContent = 'Registrasi Pasien';
        }
        window.dispatchStaffPageChanged?.('registrasi-pasien');

        // Load new patients
        loadNewPatients();
    };

    async function loadNewPatients(page = 1) {
        const tbody = document.getElementById('new-patients-tbody');
        if (!tbody) return;

        try {
            newPatientsCurrentPage = page;
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch(`/api/patients?view=basic&last_visit_location=no_visit&sort=recent&limit=10&page=${page}&fresh=1`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to load patients');

            const data = await response.json();

            // Update pagination info
            const pagination = data.pagination || { total: 0, page: 1, totalPages: 1 };
            newPatientsTotalPages = pagination.totalPages;
            const start = data.data && data.data.length > 0 ? ((page - 1) * 10) + 1 : 0;
            const end = start > 0 ? start + data.data.length - 1 : 0;

            const paginationInfo = document.getElementById('new-patients-pagination-info');
            if (paginationInfo) {
                paginationInfo.textContent = `Menampilkan ${start}-${end} dari ${pagination.total}`;
            }

            // Update button states
            const prevBtn = document.getElementById('new-patients-prev-btn');
            const nextBtn = document.getElementById('new-patients-next-btn');
            if (prevBtn) prevBtn.disabled = page <= 1;
            if (nextBtn) nextBtn.disabled = page >= newPatientsTotalPages;

            if (!data.data || data.data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted">Belum ada pasien terdaftar</td></tr>';
                return;
            }

            tbody.innerHTML = data.data.map(patient => {
                const regDate = patient.created_at ? (() => { const d = new Date(patient.created_at); return DibyaDateTime.date(d); })() : '-';

                return `
                    <tr>
                        <td><code class="font-weight-bold">${escapeHtmlSafe(patient.id)}</code></td>
                        <td>${escapeHtmlSafe(patient.full_name || '-')}</td>
                        <td>${escapeHtmlSafe(patient.whatsapp || patient.phone || '-')}</td>
                        <td>${regDate}</td>
                        <td>
                            <button class="btn btn-xs btn-info" onclick="${onclickCall('viewPatientDetail', [patient.id])}" title="Lihat Detail">
                                <i class="fas fa-eye"></i>
                            </button>
                        </td>
                    </tr>
                `;
            }).join('');

        } catch (error) {
            console.error('Load new patients error:', error);
            const tbody = document.getElementById('new-patients-tbody');
            if (tbody) {
                tbody.innerHTML = '<tr><td colspan="5" class="text-center text-danger">Gagal memuat data</td></tr>';
            }
        }
    }
    window.loadNewPatients = loadNewPatients;

    // Format patient type from last visit for display
    function formatPatientType(type) {
        if (!type) return '<span class="badge badge-light">-</span>';
        const typeMap = {
            'obstetri': '<span class="badge badge-info">Obstetri</span>',
            'gyn_repro': '<span class="badge badge-purple" style="background:#9c27b0;color:#fff">Gyn Repro</span>',
            'gyn_special': '<span class="badge badge-warning">Gyn</span>'
        };
        return typeMap[type] || `<span class="badge badge-secondary">${escapeHtmlSafe(type)}</span>`;
    }
    window.formatPatientType = formatPatientType;

    function escapeHtmlSafe(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getPatientDrdSortKey(value) {
        const text = String(value || '').trim();
        const match = /^DRD0*(\d+)$/i.exec(text);
        return {
            isDrd: Boolean(match),
            number: match ? Number.parseInt(match[1], 10) : Number.POSITIVE_INFINITY,
            text
        };
    }

    function sortPatientDrdRecordsAscending(records) {
        return [...(records || [])].sort((left, right) => {
            const leftKey = getPatientDrdSortKey(left?.mr_id);
            const rightKey = getPatientDrdSortKey(right?.mr_id);
            if (leftKey.isDrd !== rightKey.isDrd) return leftKey.isDrd ? -1 : 1;
            if (leftKey.number !== rightKey.number) return leftKey.number - rightKey.number;
            return leftKey.text.localeCompare(rightKey.text, 'id', { numeric: true, sensitivity: 'base' });
        });
    }

    async function fetchPatientMergeJson(url, options = {}) {
        const token = (window.getAuthToken ? window.getAuthToken() : '');
        const response = await fetch(url, {
            ...options,
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                'Cache-Control': 'no-cache',
                ...(options.headers || {})
            }
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) {
            const error = new Error(payload.message || 'Proses merge pasien gagal');
            error.details = payload.details || null;
            throw error;
        }
        return payload;
    }

    async function searchPatientMergeCandidates(search = '') {
        const params = new URLSearchParams({ limit: '100' });
        if (String(search || '').trim()) params.set('search', String(search).trim());
        const payload = await fetchPatientMergeJson(`/api/patients/merge/candidates?${params.toString()}`);
        return payload.data || [];
    }

    function renderPatientMergeTargetOptions(candidates, selectedId = '') {
        const options = candidates.map(patient => {
            const unavailable = patient.status !== 'active' || patient.is_quarantined;
            const meta = [
                patient.id,
                `${patient.drd_count || 0} DRD`,
                patient.has_account ? 'ada login' : 'tanpa login',
                patient.is_quarantined ? 'quarantine' : patient.status
            ].join(' · ');
            return `<option value="${escapeHtmlSafe(patient.id)}" ${patient.id === selectedId ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${escapeHtmlSafe(patient.full_name || '-')} — ${escapeHtmlSafe(meta)}</option>`;
        }).join('');
        return `<option value="">Pilih akun tujuan...</option>${options}`;
    }

    function renderPatientMergeSourceList(candidates, targetPatientId, selectedSources) {
        const available = candidates.filter(patient => patient.id !== targetPatientId);
        if (available.length === 0) {
            return '<div class="text-muted text-center py-3">Pasien sumber tidak ditemukan</div>';
        }

        return available.map(patient => {
            const checked = selectedSources.has(patient.id) ? 'checked' : '';
            const quarantineBadge = patient.is_quarantined
                ? '<span class="badge badge-warning ml-1">Quarantine</span>'
                : '';
            return `
                <label class="d-flex align-items-start border rounded p-2 mb-2 text-left" style="cursor:pointer; gap:10px;">
                    <input type="checkbox" class="patient-merge-source-check mt-1" value="${escapeHtmlSafe(patient.id)}" ${checked}>
                    <span class="flex-grow-1">
                        <strong>${escapeHtmlSafe(patient.full_name || '-')}</strong>${quarantineBadge}
                        <span class="d-block text-muted small">${escapeHtmlSafe(patient.id)} · ${Number(patient.drd_count || 0)} DRD · ${patient.has_account ? 'ada login' : 'tanpa login'}</span>
                    </span>
                </label>`;
        }).join('');
    }

    function renderPatientMergeSelectedSources(selectedSources, candidateCache) {
        const selected = [...selectedSources].map(patientId => candidateCache.get(patientId)).filter(Boolean);
        const container = document.getElementById('patient-merge-selected-sources');
        if (!container) return;
        container.innerHTML = selected.length === 0
            ? '<span class="text-muted">Belum ada pasien sumber dipilih</span>'
            : selected.map(patient => `<span class="badge badge-info mr-1 mb-1">${escapeHtmlSafe(patient.full_name || patient.id)} (${escapeHtmlSafe(patient.id)})</span>`).join('');
    }

    function uniquePatientMergeDrds(records) {
        const seen = new Set();
        return sortPatientDrdRecordsAscending(records).filter(record => {
            const mrId = String(record?.mr_id || '').trim().toUpperCase();
            if (!mrId || seen.has(mrId)) return false;
            seen.add(mrId);
            return true;
        });
    }

    window.openPatientMergeModal = async function() {
        if (!hasPatientToolsPermission('patients.merge')) return;
        try {
            const initialCandidates = await searchPatientMergeCandidates('');
            const candidateCache = new Map(initialCandidates.map(patient => [String(patient.id), patient]));

            const targetResult = await Swal.fire({
                title: 'Pilih Akun Tujuan',
                html: `
                    <p class="text-muted text-left">Nama, biodata, dan login akun tujuan akan dipertahankan.</p>
                    <input id="patient-merge-target-search" class="form-control mb-2" placeholder="Cari nama atau ID pasien...">
                    <select id="patient-merge-target-select" class="form-control">
                        ${renderPatientMergeTargetOptions(initialCandidates)}
                    </select>`,
                icon: 'info',
                showCancelButton: true,
                confirmButtonText: 'Lanjut Pilih Sumber',
                cancelButtonText: 'Batal',
                width: 650,
                didOpen: () => {
                    const searchInput = document.getElementById('patient-merge-target-search');
                    const select = document.getElementById('patient-merge-target-select');
                    let timer = null;
                    searchInput?.addEventListener('input', () => {
                        clearTimeout(timer);
                        timer = setTimeout(async () => {
                            const previousValue = select.value;
                            try {
                                const candidates = await searchPatientMergeCandidates(searchInput.value);
                                candidates.forEach(patient => candidateCache.set(String(patient.id), patient));
                                select.innerHTML = renderPatientMergeTargetOptions(candidates, previousValue);
                            } catch (error) {
                                Swal.showValidationMessage(error.message);
                            }
                        }, 300);
                    });
                },
                preConfirm: () => {
                    const targetPatientId = document.getElementById('patient-merge-target-select')?.value;
                    if (!targetPatientId) {
                        Swal.showValidationMessage('Pilih satu akun pasien tujuan.');
                        return false;
                    }
                    return targetPatientId;
                }
            });
            if (!targetResult.isConfirmed) return;

            const targetPatientId = String(targetResult.value);
            const selectedSources = new Set();
            let visibleSources = initialCandidates;
            const sourceResult = await Swal.fire({
                title: 'Pilih Pasien Sumber',
                html: `
                    <div class="alert alert-warning text-left py-2">
                        <i class="fas fa-exclamation-triangle mr-1"></i>
                        Seluruh DRD pasien sumber akan dipindahkan dan akun sumber akan dihapus permanen.
                    </div>
                    <input id="patient-merge-source-search" class="form-control mb-2" placeholder="Cari nama atau ID pasien sumber...">
                    <div id="patient-merge-selected-sources" class="small text-left mb-2"></div>
                    <div id="patient-merge-source-list" style="max-height:330px; overflow-y:auto;">
                        ${renderPatientMergeSourceList(initialCandidates, targetPatientId, selectedSources)}
                    </div>`,
                showCancelButton: true,
                confirmButtonText: 'Tinjau Seluruh DRD',
                cancelButtonText: 'Batal',
                width: 720,
                didOpen: () => {
                    const searchInput = document.getElementById('patient-merge-source-search');
                    const sourceList = document.getElementById('patient-merge-source-list');
                    let timer = null;
                    const bindSourceChecks = () => {
                        sourceList.querySelectorAll('.patient-merge-source-check').forEach(input => {
                            input.addEventListener('change', () => {
                                if (input.checked) selectedSources.add(input.value);
                                else selectedSources.delete(input.value);
                                renderPatientMergeSelectedSources(selectedSources, candidateCache);
                            });
                        });
                    };
                    bindSourceChecks();
                    renderPatientMergeSelectedSources(selectedSources, candidateCache);
                    searchInput?.addEventListener('input', () => {
                        clearTimeout(timer);
                        timer = setTimeout(async () => {
                            try {
                                visibleSources = await searchPatientMergeCandidates(searchInput.value);
                                visibleSources.forEach(patient => candidateCache.set(String(patient.id), patient));
                                sourceList.innerHTML = renderPatientMergeSourceList(visibleSources, targetPatientId, selectedSources);
                                bindSourceChecks();
                            } catch (error) {
                                Swal.showValidationMessage(error.message);
                            }
                        }, 300);
                    });
                },
                preConfirm: () => {
                    if (selectedSources.size === 0) {
                        Swal.showValidationMessage('Pilih minimal satu pasien sumber.');
                        return false;
                    }
                    return [...selectedSources];
                }
            });
            if (!sourceResult.isConfirmed) return;

            Swal.fire({
                title: 'Menyusun Pratinjau...',
                allowOutsideClick: false,
                showConfirmButton: false,
                didOpen: () => Swal.showLoading()
            });
            const previewPayload = await fetchPatientMergeJson('/api/patients/merge/preview', {
                method: 'POST',
                body: JSON.stringify({
                    target_patient_id: targetPatientId,
                    source_patient_ids: sourceResult.value
                })
            });
            const preview = previewPayload.data;
            const sourceDrds = uniquePatientMergeDrds(preview.source_drds || []);
            const resultingDrds = uniquePatientMergeDrds(preview.resulting_drds || []);
            const confirmationText = `MERGE ${preview.target.id}`;
            const sourceRows = (preview.sources || []).map(source => `
                <tr>
                    <td>${escapeHtmlSafe(source.full_name || '-')}</td>
                    <td>${escapeHtmlSafe(source.id)}</td>
                    <td class="text-center">${Number(preview.drd_counts_by_source?.[source.id] || 0)}</td>
                </tr>`).join('');
            const drdBadges = sourceDrds.length > 0
                ? sourceDrds.map(record => `<span class="badge badge-primary mr-1 mb-1">${escapeHtmlSafe(String(record.mr_id || '').toUpperCase())}</span>`).join('')
                : '<span class="text-muted">Tidak ada DRD pada pasien sumber</span>';

            const confirmation = await Swal.fire({
                title: 'Konfirmasi Merge Permanen',
                html: `
                    <div class="text-left">
                        <div class="alert alert-danger py-2"><strong>Tindakan ini tidak dapat dibatalkan dari aplikasi.</strong></div>
                        <p class="mb-2">Akun tujuan: <strong>${escapeHtmlSafe(preview.target.full_name || '-')} (${escapeHtmlSafe(preview.target.id)})</strong></p>
                        <div class="table-responsive"><table class="table table-sm table-bordered">
                            <thead><tr><th>Pasien sumber</th><th>ID</th><th>DRD</th></tr></thead>
                            <tbody>${sourceRows}</tbody>
                        </table></div>
                        <p class="mb-1"><strong>DRD yang dipindahkan (${sourceDrds.length}), urut kecil ke besar:</strong></p>
                        <div class="border rounded p-2 mb-2" style="max-height:130px; overflow-y:auto;">${drdBadges}</div>
                        <p class="small text-muted mb-0">Setelah merge, akun tujuan memiliki ${resultingDrds.length} DRD unik.</p>
                        <p class="mt-3 mb-1">Ketik <strong>${escapeHtmlSafe(confirmationText)}</strong> untuk melanjutkan:</p>
                    </div>`,
                input: 'text',
                inputPlaceholder: confirmationText,
                showCancelButton: true,
                confirmButtonText: 'Merge dan Hapus Sumber',
                cancelButtonText: 'Batal',
                confirmButtonColor: '#dc3545',
                width: 760,
                preConfirm: value => {
                    if (String(value || '').trim() !== confirmationText) {
                        Swal.showValidationMessage(`Ketik persis: ${confirmationText}`);
                        return false;
                    }
                    return true;
                }
            });
            if (!confirmation.isConfirmed) return;

            Swal.fire({
                title: 'Menggabungkan Pasien...',
                html: 'Jangan menutup halaman sampai transaksi selesai.',
                allowOutsideClick: false,
                allowEscapeKey: false,
                showConfirmButton: false,
                didOpen: () => Swal.showLoading()
            });
            const mergePayload = await fetchPatientMergeJson('/api/patients/merge', {
                method: 'POST',
                body: JSON.stringify({
                    target_patient_id: targetPatientId,
                    source_patient_ids: sourceResult.value
                })
            });

            await Swal.fire({
                icon: 'success',
                title: 'Merge Berhasil',
                html: `<p>${escapeHtmlSafe(mergePayload.message)}</p><p class="small text-muted mb-0">Batch: ${escapeHtmlSafe(mergePayload.data.merge_batch_id)}</p>`,
                confirmButtonText: 'Lihat Daftar DRD'
            });
            await loadWebPatients();
            const target = mergePayload.data.target;
            await window.showPatientMRList(target.id, target.full_name || target.id);
        } catch (error) {
            console.error('Patient merge failed:', error);
            const remaining = error.details?.remaining_references || [];
            const detailsHtml = remaining.length > 0
                ? `<div class="text-left small mt-2"><strong>Relasi yang belum aman:</strong><ul>${remaining.map(item => `<li>${escapeHtmlSafe(item.table)}.${escapeHtmlSafe(item.column)} (${Number(item.count || 0)})</li>`).join('')}</ul></div>`
                : '';
            await Swal.fire({
                icon: 'error',
                title: 'Merge Dibatalkan',
                html: `<p>${escapeHtmlSafe(error.message || 'Proses merge pasien gagal')}</p>${detailsHtml}`
            });
        }
    };

    function formatControlDate(value) {
        if (!value) return '-';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return escapeHtmlSafe(value);
        return DibyaDateTime.dateTime(d);
    }

    function formatHplDate(value) {
        if (!value) return '-';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return escapeHtmlSafe(value);
        return DibyaDateTime.date(d);
    }

    const PREGNANCY_OUTCOME_LABELS = { keguguran: 'Keguguran', lahir_mati: 'Lahir Mati', selesai: 'Kehamilan selesai' };

    function jsStringEscape(value) {
        return String(value || '')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
            .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
    }

    // Safe onclick attribute value: each argument is JS-string-escaped, then the whole
    // call is HTML-escaped (the browser HTML-decodes the attribute before running it).
    function onclickCall(fnName, args, suffix = '') {
        const argList = args.map(arg => `'${jsStringEscape(arg)}'`).join(', ');
        return escapeHtmlSafe(`${fnName}(${argList}${suffix})`);
    }

    function localDateString(date) {
        const d = date || new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function pregnancyEndOnclick(patientId, patientName) {
        return escapeHtmlSafe(`markPregnancyEnded('${jsStringEscape(patientId)}', '${jsStringEscape(patientName)}', this)`);
    }

    function buildPregnancyOutcomeBadge(patientId, patientName, pregnancyEnd) {
        const label = PREGNANCY_OUTCOME_LABELS[pregnancyEnd.type] || 'Kehamilan Berakhir';
        const payload = jsStringEscape(JSON.stringify({
            id: pregnancyEnd.id || null,
            type: pregnancyEnd.type,
            date: pregnancyEnd.date || '',
            note: pregnancyEnd.note || ''
        }));
        // escapeHtmlSafe also protects the attribute: the browser HTML-decodes it before the JS runs
        const onclick = escapeHtmlSafe(`showPregnancyOutcome('${jsStringEscape(patientId)}', '${jsStringEscape(patientName)}', '${payload}')`);
        return `<span class="badge badge-secondary" role="button" style="cursor:pointer" title="Tanggal: ${escapeHtmlSafe(pregnancyEnd.date || '-')}" onclick="${onclick}"><i class="fas fa-ribbon mr-1"></i>${escapeHtmlSafe(label)}</span>`;
    }

    function renderHplRiskRows(items, tbodyId, riskType) {
        const tbody = document.getElementById(tbodyId);
        if (!tbody) return;

        if (!Array.isArray(items) || items.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted">Tidak ada pasien.</td></tr>';
            return;
        }

        tbody.innerHTML = items.map(patient => {
            const fullNameRaw = String(patient.full_name || '-');
            const patientName = escapeHtmlSafe(fullNameRaw);
            const patientIdRaw = String(patient.patient_id || '');
            const phone = escapeHtmlSafe(patient.contact_phone || patient.whatsapp || patient.phone || '-');
            const diagnosis = escapeHtmlSafe(patient.last_diagnosis || '-');
            const diagnosisShort = diagnosis.length > 90 ? `${diagnosis.slice(0, 90)}...` : diagnosis;
            const lastControlDate = formatControlDate(patient.last_visit);
            const hplDate = formatHplDate(patient.hpl);
            const riskBadge = riskType === 'overdue'
                ? `<span class="badge badge-danger ml-1">Lewat HPL ${hplDate}</span>`
                : `<span class="badge badge-warning ml-1">Mendekati HPL ${hplDate}</span>`;
            const actionButton = canClosePregnancy()
                ? `<button type="button" class="btn btn-xs btn-success" data-hpht="${escapeHtmlSafe(patient.hpht || '')}" data-pregnancy-id="${escapeHtmlSafe(patient.pregnancy_id || '')}" onclick="${onclickCall('markAsDelivered', [patientIdRaw, fullNameRaw], ', this')}" title="Tandai Sudah Melahirkan"><i class="fas fa-baby"></i> Sudah Lahir</button>`
                    + ` <button type="button" class="btn btn-xs btn-secondary" onclick="${pregnancyEndOnclick(patientIdRaw, fullNameRaw)}" title="Kehamilan Berakhir (keguguran / lahir mati)"><i class="fas fa-ribbon"></i></button>`
                : '';

            return `
                <tr>
                    <td>
                        <a href="#" onclick="${onclickCall('showPatientMRList', [patientIdRaw, fullNameRaw])}; return false;">${patientName}</a>
                        ${riskBadge}
                        <div class="small text-muted"><i class="fas fa-phone-alt mr-1"></i>${phone}</div>
                    </td>
                    <td title="${diagnosis}">${diagnosisShort}</td>
                    <td>${lastControlDate}</td>
                    <td class="text-nowrap">${actionButton}</td>
                </tr>
            `;
        }).join('');
    }

    // ─── Kehamilan sebelumnya (Kelola Pasien) + panel "Riwayat perlu dicek" ───
    const EARLIER_OUTCOME_LABELS = { lahir_hidup: 'Lahir hidup', lahir_mati: 'Lahir mati', abortus: 'Abortus', ektopik: 'Ektopik', unknown: 'Tidak diketahui' };

    function renderEarlierPregnanciesHtml(pregnancies) {
        const list = (Array.isArray(pregnancies) ? pregnancies : []).filter(p => p && p.status !== 'ongoing');
        if (list.length === 0) return '';
        const rows = list.map(p => {
            const yearSource = p.year || (p.ended_on ? String(p.ended_on).slice(0, 4) : '');
            const outcome = EARLIER_OUTCOME_LABELS[p.outcome] || 'Tidak diketahui';
            const method = [p.delivery_method, p.delivery_indication].filter(Boolean).join(' - ');
            const place = p.delivery_place ? `, di ${p.delivery_place}` : '';
            const reported = (p.ended_by_patient ? ' (dilaporkan pasien)' : '') + (p.patient_birth_report_at ? ' (dilengkapi pasien)' : '');
            const comps = Array.isArray(p.complications) ? p.complications : [];
            const sourceBadge = p.source === 'external'
                ? '<span class="badge badge-secondary ml-1">Luar</span>'
                : '<span class="badge badge-info ml-1">Klinik</span>';
            const reviewBadge = p.needs_review ? '<span class="badge badge-warning ml-1">Perlu dicek</span>' : '';
            const resumeMrId = p.latest_resume_mr_id || p.latest_mr_id;
            const resumeBtn = (p.source !== 'external' && resumeMrId)
                ? ` <button type="button" class="btn btn-xs btn-outline-primary ml-1" onclick="${onclickCall('showPregnancyResume', [resumeMrId])}"><i class="fas fa-file-medical mr-1"></i>Lihat resume</button>`
                : '';
            return `<li class="mb-1"><strong>${escapeHtmlSafe(yearSource || '-')}</strong> - ${escapeHtmlSafe(outcome)}`
                + escapeHtmlSafe(reported)
                + (method ? ` (${escapeHtmlSafe(method)})` : '')
                + escapeHtmlSafe(place)
                + (comps.length ? `, komplikasi: ${comps.length}` : '')
                + `${sourceBadge}${reviewBadge}${resumeBtn}</li>`;
        }).join('');
        return `<div class="mb-3"><h6 class="mb-1"><i class="fas fa-baby mr-1"></i>Kehamilan sebelumnya</h6><ul class="pl-3 mb-0 small">${rows}</ul></div>`;
    }
    window.renderEarlierPregnanciesHtml = renderEarlierPregnanciesHtml;

    window.loadEarlierPregnancies = async function(patientId) {
        const box = document.getElementById('patient-earlier-pregnancies');
        if (!box) return;
        // Stale-response guard: the modal may show another patient by the time this returns.
        const owner = String(patientId);
        if (box.dataset) box.dataset.patientId = owner;
        const current = () => {
            const el = document.getElementById('patient-earlier-pregnancies');
            return el && el.dataset && el.dataset.patientId === owner ? el : null;
        };
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const res = await fetch(`/api/pregnancies/patient/${encodeURIComponent(patientId)}?_=${Date.now()}`, {
                headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || !body.success) throw new Error('gagal');
            const target = current();
            if (target) target.innerHTML = renderEarlierPregnanciesHtml(body.data && body.data.pregnancies);
        } catch (error) {
            const target = current();
            if (target) target.innerHTML = '';
        }
    };

    window.showPregnancyResume = async function(mrId) {
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const res = await fetch(`/api/medical-records/resume/${encodeURIComponent(mrId)}?_=${Date.now()}`, {
                headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || !body.success) throw new Error('Gagal memuat resume');
            const text = body.data && body.data.resume ? String(body.data.resume) : '';
            const html = text
                ? `<pre style="white-space:pre-wrap;text-align:left;font-family:inherit">${escapeHtmlSafe(text)}</pre>`
                : '<p>Belum ada resume</p>';
            await Swal.fire({ title: 'Resume Medis', html, width: 700, confirmButtonText: 'Tutup' });
        } catch (error) {
            await Swal.fire({ icon: 'error', title: 'Gagal', text: error.message || 'Gagal memuat resume' });
        }
    };

    function renderPregnancyReviewRows(items) {
        if (!Array.isArray(items) || items.length === 0) {
            return '<tr><td colspan="2" class="text-center text-muted">Tidak ada riwayat yang perlu dicek.</td></tr>';
        }
        return items.map(item => {
            const name = item.full_name || item.patient_id;
            const onclick = onclickCall('showPatientMRList', [item.patient_id, name]);
            // Watch rows (can_close): probably delivered, pregnancy still ongoing.
            const actions = item.can_close && canClosePregnancy()
                ? `<div class="mt-1"><button type="button" class="btn btn-xs btn-success" data-pregnancy-id="${escapeHtmlSafe(item.pregnancy_id || '')}" onclick="${onclickCall('markAsDelivered', [item.patient_id, name], ', this')}"><i class="fas fa-baby mr-1"></i>Sudah Lahir</button>`
                    + ` <button type="button" class="btn btn-xs btn-outline-secondary" onclick="${onclickCall('markStillPregnant', [item.patient_id, item.pregnancy_id], ', this')}">Masih hamil</button></div>`
                : '';
            return `<tr><td><a href="#" onclick="${onclick}; return false;">${escapeHtmlSafe(name)}</a></td><td>${escapeHtmlSafe(item.reason || 'Perlu dicek')}${actions}</td></tr>`;
        }).join('');
    }
    window.renderPregnancyReviewRows = renderPregnancyReviewRows;

    // The form script can fail to load on its own (see patientTools in feature-loader.js).
    function birthFormReady() {
        if (window.BirthForm) return true;
        Swal.fire({ icon: 'error', title: 'Gagal', text: 'Formulir gagal dimuat. Muat ulang halaman.' });
        return false;
    }

    // "Masih hamil": hides the signs of this pregnancy for 7 days (server side).
    window.markStillPregnant = async function(patientId, pregnancyId, btnEl) {
        if (!canClosePregnancy()) return;
        if (!birthFormReady()) return;
        if (btnEl) btnEl.disabled = true;
        try {
            await window.BirthForm.stillPregnant(patientId, pregnancyId);
            window.loadPregnancyReviewList();
        } catch (error) {
            if (btnEl) btnEl.disabled = false;
            Swal.fire({ icon: 'error', title: 'Gagal', text: error.message });
        }
    };

    window.loadPregnancyReviewList = async function() {
        const tbody = document.getElementById('pregnancy-review-tbody');
        const count = document.getElementById('pregnancy-review-count');
        if (!tbody) return;
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const res = await fetch(`/api/pregnancies/needs-review?_=${Date.now()}`, {
                headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || !body.success) throw new Error('gagal');
            const items = body.data || [];
            if (count) count.textContent = String(items.length);
            tbody.innerHTML = renderPregnancyReviewRows(items);
        } catch (error) {
            if (count) count.textContent = '0';
            tbody.innerHTML = '<tr><td colspan="2" class="text-center text-muted">Riwayat tidak dapat dimuat.</td></tr>';
        }
    };
    window.loadHplRiskPatients = async function() {
        const nearTbody = document.getElementById('near-hpl-patients-tbody');
        const overdueTbody = document.getElementById('overdue-hpl-patients-tbody');
        const nearCount = document.getElementById('near-hpl-count');
        const overdueCount = document.getElementById('overdue-hpl-count');

        if (typeof window.loadPregnancyReviewList === 'function') window.loadPregnancyReviewList();

        if (!nearTbody || !overdueTbody) return;

        nearTbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted"><i class="fas fa-spinner fa-spin mr-1"></i>Memuat data...</td></tr>';
        overdueTbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted"><i class="fas fa-spinner fa-spin mr-1"></i>Memuat data...</td></tr>';

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const headers = { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' };

            const [nearRes, overdueRes] = await Promise.all([
                fetch(`/api/patients/near-due-pregnancies?_=${Date.now()}`, { headers }),
                fetch(`/api/patients/overdue-pregnancies?_=${Date.now()}`, { headers })
            ]);

            const nearData = await nearRes.json().catch(() => ({ success: false, data: [] }));
            const overdueData = await overdueRes.json().catch(() => ({ success: false, data: [] }));

            if (!nearRes.ok || !nearData.success) {
                throw new Error(nearData.message || 'Gagal memuat pasien mendekati HPL');
            }
            if (!overdueRes.ok || !overdueData.success) {
                throw new Error(overdueData.message || 'Gagal memuat pasien lewat HPL');
            }

            const nearItems = nearData.data || [];
            const overdueItems = overdueData.data || [];

            if (nearCount) nearCount.textContent = String(nearItems.length);
            if (overdueCount) overdueCount.textContent = String(overdueItems.length);

            renderHplRiskRows(nearItems, 'near-hpl-patients-tbody', 'near');
            renderHplRiskRows(overdueItems, 'overdue-hpl-patients-tbody', 'overdue');
        } catch (error) {
            console.error('Error loading HPL risk patients:', error);
            nearTbody.innerHTML = `<tr><td colspan="4" class="text-center text-danger">${escapeHtmlSafe(error.message || 'Gagal memuat data')}</td></tr>`;
            overdueTbody.innerHTML = `<tr><td colspan="4" class="text-center text-danger">${escapeHtmlSafe(error.message || 'Gagal memuat data')}</td></tr>`;
            if (nearCount) nearCount.textContent = '0';
            if (overdueCount) overdueCount.textContent = '0';
        }
    };

    // ─── Shared row renderer for #manage-patients-tbody ──────────────────────
    // Used by BOTH loadWebPatients() and performAdvancedSearch() to keep the
    // template consistent and avoid the dual-render bug (AGENTS.md rule #24).
    function getPatientTableDateValue(value) {
        if (!value) return null;
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    function formatPatientTableDate(value) {
        const date = getPatientTableDateValue(value);
        if (!date) return '-';
        return DibyaDateTime.date(date);
    }

    function getPatientTableDateSort(value) {
        const date = getPatientTableDateValue(value);
        return date ? String(date.getTime()) : '0';
    }

    function getManagePatientDataTableOptions(extraOptions = {}) {
        return Object.assign({
            "pageLength": 25,
            "searching": false,
            "autoWidth": false,
            "columnDefs": [
                {
                    "targets": [3, 5, 6],
                    "orderDataType": "dokterdibya-data-order-date",
                    "type": "num"
                }
            ]
        }, extraOptions);
    }

    function enhanceManagePatientTable(savedPage = 0) {
        if (!window.jQuery || !$.fn.DataTable) return null;
        if ($.fn.DataTable.isDataTable('#manage-patients-table')) {
            return $('#manage-patients-table').DataTable();
        }

        const dt = $('#manage-patients-table').DataTable(getManagePatientDataTableOptions({
            "order": [[6, 'desc']]
        }));
        if (savedPage > 0) dt.page(savedPage).draw('page');
        bindBulkDeleteTableDrawSync();
        return dt;
    }

    function enhanceManagePatientTableImmediately(savedPage = 0) {
        if (!document.querySelector('#manage-patients-tbody .btn-view-patient')) return null;
        const dataTable = enhanceManagePatientTable(savedPage);
        bindManagePatientDetailButtons();
        return dataTable;
    }

    function bindManagePatientDetailButtons() {
        if (typeof window.installPatientViewButtons !== 'function') return;
        window.installPatientViewButtons({ onView: viewPatientDetail });
    }

    const bulkDeletePatientSelection = new Map();

    function getBulkDeletePageCheckboxes() {
        return [...document.querySelectorAll('#manage-patients-tbody .patient-bulk-delete-check')];
    }

    function syncBulkDeletePatientUi() {
        const button = document.getElementById('bulk-delete-patients-btn');
        const selectAll = document.getElementById('bulk-delete-select-all');
        const pageCheckboxes = getBulkDeletePageCheckboxes();
        pageCheckboxes.forEach(checkbox => {
            checkbox.checked = bulkDeletePatientSelection.has(String(checkbox.dataset.patientId || ''));
        });

        const selectedOnPage = pageCheckboxes.filter(checkbox => checkbox.checked).length;
        if (selectAll) {
            selectAll.checked = pageCheckboxes.length > 0 && selectedOnPage === pageCheckboxes.length;
            selectAll.indeterminate = selectedOnPage > 0 && selectedOnPage < pageCheckboxes.length;
        }
        if (button) {
            const count = bulkDeletePatientSelection.size;
            button.disabled = count === 0;
            button.innerHTML = `<i class="fas fa-trash-alt mr-1"></i>Hapus Terpilih${count > 0 ? ` (${count})` : ''}`;
        }
    }

    function clearBulkDeletePatientSelection() {
        bulkDeletePatientSelection.clear();
        syncBulkDeletePatientUi();
    }

    function bindBulkDeleteTableDrawSync() {
        if (!window.jQuery || !$.fn.DataTable) return;
        $('#manage-patients-table')
            .off('draw.dt.bulkPatientDelete')
            .on('draw.dt.bulkPatientDelete', syncBulkDeletePatientUi);
        syncBulkDeletePatientUi();
    }

    window.togglePatientBulkSelection = function(checkbox) {
        const patientId = String(checkbox?.dataset?.patientId || '').trim();
        const patientName = String(checkbox?.dataset?.patientName || patientId).trim();
        if (!patientId) return;

        if (checkbox.checked) {
            if (bulkDeletePatientSelection.size >= 50 && !bulkDeletePatientSelection.has(patientId)) {
                checkbox.checked = false;
                Swal.fire({ icon: 'warning', title: 'Batas 50 Pasien', text: 'Maksimal 50 pasien dapat dihapus dalam satu transaksi.' });
            } else {
                bulkDeletePatientSelection.set(patientId, { id: patientId, full_name: patientName });
            }
        } else {
            bulkDeletePatientSelection.delete(patientId);
        }
        syncBulkDeletePatientUi();
    };

    window.toggleAllManagePatientsForBulkDelete = function(selectAll) {
        const checkboxes = getBulkDeletePageCheckboxes();
        let limitReached = false;
        checkboxes.forEach(checkbox => {
            const patientId = String(checkbox.dataset.patientId || '').trim();
            const patientName = String(checkbox.dataset.patientName || patientId).trim();
            if (!patientId) return;
            if (!selectAll.checked) {
                bulkDeletePatientSelection.delete(patientId);
                checkbox.checked = false;
                return;
            }
            if (bulkDeletePatientSelection.has(patientId) || bulkDeletePatientSelection.size < 50) {
                bulkDeletePatientSelection.set(patientId, { id: patientId, full_name: patientName });
                checkbox.checked = true;
            } else {
                checkbox.checked = false;
                limitReached = true;
            }
        });
        syncBulkDeletePatientUi();
        if (limitReached) {
            Swal.fire({ icon: 'warning', title: 'Batas 50 Pasien', text: 'Hanya 50 pasien pertama yang dipilih. Hapus batch ini sebelum memilih pasien lain.' });
        }
    };

    async function fetchBulkPatientDeleteJson(url, options = {}) {
        const response = await fetch(url, {
            ...options,
            headers: {
                'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`,
                'Content-Type': 'application/json',
                'Cache-Control': 'no-cache',
                ...(options.headers || {})
            }
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) {
            const error = new Error(payload.message || 'Gagal menghapus pasien terpilih');
            error.details = payload.details || null;
            throw error;
        }
        return payload;
    }

    window.openBulkPatientDeleteModal = async function() {
        if (!hasPatientToolsPermission('patients.bulk_delete')) return;
        const patientIds = [...bulkDeletePatientSelection.keys()];
        if (patientIds.length === 0) {
            await Swal.fire({ icon: 'info', title: 'Belum Ada Pilihan', text: 'Centang pasien yang ingin dihapus terlebih dahulu.' });
            return;
        }

        try {
            Swal.fire({
                title: 'Menyiapkan Pratinjau...',
                allowOutsideClick: false,
                showConfirmButton: false,
                didOpen: () => Swal.showLoading()
            });
            const previewPayload = await fetchBulkPatientDeleteJson('/api/patients/bulk-delete/preview', {
                method: 'POST',
                body: JSON.stringify({ patient_ids: patientIds })
            });
            const preview = previewPayload.data;
            const rows = preview.patients.map(patient => `
                <tr>
                    <td>${escapeHtmlSafe(patient.full_name || '-')}</td>
                    <td>${escapeHtmlSafe(patient.id)}</td>
                    <td class="text-center">${Number(patient.drd_count || 0)}</td>
                    <td>${escapeHtmlSafe(patient.status || '-')}</td>
                </tr>`).join('');

            const confirmation = await Swal.fire({
                title: 'Hapus Pasien Terpilih?',
                html: `
                    <div class="text-left">
                        <div class="alert alert-danger py-2">
                            <strong>${preview.count} pasien dan ${preview.total_drd_count} DRD akan dihapus permanen.</strong>
                            Seluruh batch akan rollback bila satu penghapusan gagal.
                        </div>
                        <div class="table-responsive" style="max-height:300px; overflow-y:auto;">
                            <table class="table table-sm table-bordered">
                                <thead><tr><th>Nama</th><th>ID</th><th>DRD</th><th>Status</th></tr></thead>
                                <tbody>${rows}</tbody>
                            </table>
                        </div>
                        <p class="mt-3 mb-1">Ketik <strong>${escapeHtmlSafe(preview.confirmation_phrase)}</strong> untuk melanjutkan:</p>
                    </div>`,
                input: 'text',
                inputPlaceholder: preview.confirmation_phrase,
                showCancelButton: true,
                confirmButtonText: `Hapus ${preview.count} Pasien`,
                cancelButtonText: 'Batal',
                confirmButtonColor: '#dc3545',
                width: 760,
                preConfirm: value => {
                    if (String(value || '').trim() !== preview.confirmation_phrase) {
                        Swal.showValidationMessage(`Ketik persis: ${preview.confirmation_phrase}`);
                        return false;
                    }
                    return String(value).trim();
                }
            });
            if (!confirmation.isConfirmed) return;

            Swal.fire({
                title: 'Menghapus Pasien...',
                html: 'Jangan menutup halaman sampai seluruh transaksi selesai.',
                allowOutsideClick: false,
                allowEscapeKey: false,
                showConfirmButton: false,
                didOpen: () => Swal.showLoading()
            });
            const resultPayload = await fetchBulkPatientDeleteJson('/api/patients/bulk-delete', {
                method: 'POST',
                body: JSON.stringify({
                    patient_ids: preview.patient_ids,
                    confirmation: confirmation.value
                })
            });

            clearBulkDeletePatientSelection();
            await Swal.fire({
                icon: 'success',
                title: 'Penghapusan Berhasil',
                text: `${resultPayload.data.deleted_count} pasien telah dihapus dalam satu transaksi.`
            });
            await loadWebPatients();
            if (typeof window.loadHplRiskPatients === 'function') await window.loadHplRiskPatients();
            if (typeof window.reloadAppointmentPatients === 'function') await window.reloadAppointmentPatients();
            if (window.klinikPrivate && typeof window.klinikPrivate.reload === 'function') await window.klinikPrivate.reload();
        } catch (error) {
            console.error('Bulk patient deletion failed:', error);
            const missing = error.details?.missing_patient_ids || [];
            const missingText = missing.length > 0 ? `<p class="small text-muted">ID tidak ditemukan: ${missing.map(escapeHtmlSafe).join(', ')}</p>` : '';
            await Swal.fire({
                icon: 'error',
                title: 'Penghapusan Dibatalkan',
                html: `<p>${escapeHtmlSafe(error.message || 'Gagal menghapus pasien terpilih')}</p>${missingText}`
            });
        }
    };

    const NIK_STATUS_BADGES = {
        kosong: ['light border', 'NIK kosong'],
        belum_dicek: ['secondary', 'NIK belum dicek'],
        cocok_bpjs: ['info', 'NIK cocok BPJS'],
        beda_bpjs: ['danger', 'Data berbeda, cek KTP'],
        dicek: ['success', 'NIK ✓'],
        tanpa_nik: ['warning', 'Tanpa NIK'],
        perlu_diganti: ['warning', 'NIK ibu, perlu diganti']
    };
    // No status = the NIK feature is closed or could not be read: no mark at all.
    function nikStatusBadge(status) {
        const badge = NIK_STATUS_BADGES[status];
        return badge ? `<span class="badge badge-${badge[0]}">${badge[1]}</span>` : '';
    }
    // The NIK was changed or checked in Detail Pasien: the row in the list follows.
    document.addEventListener('patient-nik-status', event => {
        const { patientId, status } = event.detail;
        document.querySelectorAll('#manage-patients-tbody [data-nik-status]').forEach(mark => {
            if (mark.dataset.nikStatus === String(patientId)) mark.innerHTML = nikStatusBadge(status);
        });
    });

    function renderManagePatientRow(patient) {
        const registeredAt = patient.registration_date || patient.created_at;
        const registerDate = formatPatientTableDate(registeredAt);
        const registerDateSort = getPatientTableDateSort(registeredAt);
        const visitDate = formatPatientTableDate(patient.last_visit);
        const visitDateSort = getPatientTableDateSort(patient.last_visit);
        const hplDateSort = getPatientTableDateSort(patient.hpl);
        const resumeStatusMap = {
            'sudah_kirim_usg_resume': '<span class="badge badge-success">USG + Resume OK</span>',
            'sudah_kirim_resume': '<span class="badge badge-info">Resume OK</span>',
            'sudah_simpan': '<span class="badge badge-warning">Tersimpan</span>',
            'belum_generate': '<span class="badge badge-secondary">Belum Generate</span>'
        };
        const resumeStatusBadge = resumeStatusMap[patient.resume_status] || '<span class="badge badge-light">Belum ada resume</span>';
        const visitHistoryBadgeMap = {
            sudah_ada_drd: '',
            pernah_kontrol_tanpa_drd: '<span class="badge badge-info mt-1">Pernah kontrol, belum ada DRD</span>',
            belum_pernah_kontrol: '<span class="d-inline-block border bg-white mt-1" style="width: 10px; height: 10px; border-radius: 2px;" title="Belum pernah kontrol" aria-label="Belum pernah kontrol"></span>'
        };
        const visitHistoryBadge = visitHistoryBadgeMap[patient.visit_history_status] ?? visitHistoryBadgeMap.belum_pernah_kontrol;
        const statusBadge = patient.status === 'active' ?
            '<span class="badge badge-success">Aktif</span>' :
            '<span class="badge badge-secondary">Nonaktif</span>';
        const accessBlockBadge = (patient.is_access_blocked === true || Number(patient.is_access_blocked) === 1)
            ? '<span class="badge badge-danger ml-1"><i class="fas fa-ban mr-1"></i>Blocked</span>'
            : '';
        const suspension = patient.account_suspension || null;
        const suspensionBadge = suspension
            ? `<span class="badge badge-danger ml-1" title="${escapeHtmlSafe(`Ditangguhkan${suspension.suspended_by_name ? ' oleh ' + suspension.suspended_by_name : ''}: ${suspension.reason || '-'}`)}"><i class="fas fa-user-lock mr-1"></i>Ditangguhkan</span>`
            : '';
        const locationLabels = { 'klinik_private': 'Prv', 'rsia_melinda': 'Mel', 'rsud_gambiran': 'Gmb', 'rs_bhayangkara': 'Bhy' };
        const locationBadge = patient.visit_location
            ? `<span class="badge badge-sm badge-info ml-1">${locationLabels[patient.visit_location] || '?'}</span>` : '';
        const patientIdRaw = String(patient.id || '');
        const patientNameRaw = String(patient.full_name || '');
        const safePatientId = escapeHtmlSafe(patientIdRaw);
        const safeMrId = escapeHtmlSafe(String(patient.mr_id || '').toUpperCase());
        const mrIdUrl = window.buildSundayClinicAppUrl
            ? escapeHtmlSafe(window.buildSundayClinicAppUrl(patient.mr_id, 'identitas'))
            : escapeHtmlSafe(`/staff/public/index-adminlte.html?page=sunday-clinic&mr=${encodeURIComponent(patient.mr_id)}&section=identitas`);
        const mrIdCell = patient.mr_id
            ? `<div><a href="${mrIdUrl}" class="text-primary" title="Buka Rekam Medis"><small>${safeMrId}</small></a>${locationBadge}</div>${visitHistoryBadge}`
            : `<span class="text-muted">-</span>${visitHistoryBadge ? `<div>${visitHistoryBadge}</div>` : ''}`;
        const nameMeta = patient.mr_id
            ? `${safePatientId} - <a href="${mrIdUrl}" class="text-primary" title="Buka Rekam Medis"><small>${safeMrId}</small></a>${locationBadge}`
            : `${safePatientId}${visitHistoryBadge ? ` - ${visitHistoryBadge}` : ''}`;
        const nameCell = `<div><a href="#" class="text-primary font-weight-semibold" onclick="${onclickCall('showPatientMRList', [patientIdRaw, patientNameRaw])}; return false;" title="Lihat Daftar Rekam Medis">${escapeHtmlSafe(patientNameRaw || '-')}</a></div><div class="small text-muted">${nameMeta}</div><div data-nik-status="${safePatientId}">${nikStatusBadge(patient.nik_status)}</div>`;
        let hplCell = '-';
        if (patient.is_obstetri && patient.hpl && !patient.pregnancy_end) {
            const hplDate = new Date(patient.hpl);
            const hplFormatted = DibyaDateTime.date(hplDate);
            const weeksPregnant = Math.floor(patient.days_pregnant / 7);
            let bgClass = '', textClass = '', icon = '';
            if (patient.days_pregnant >= 280) { bgClass = 'bg-danger'; textClass = 'text-white'; icon = '<i class="fas fa-exclamation-triangle mr-1"></i>'; }
            else if (patient.days_pregnant >= 259) { bgClass = 'bg-warning'; icon = '<i class="fas fa-clock mr-1"></i>'; }
            hplCell = `<span class="${bgClass} ${textClass} px-1 rounded" title="Usia kehamilan: ${weeksPregnant} minggu">${icon}${hplFormatted}</span>`;
        } else if (patient.pregnancy_end && patient.pregnancy_end.type === 'birth') {
            hplCell = '<span class="badge badge-success"><i class="fas fa-baby mr-1"></i>Sudah Lahir</span>';
        } else if (patient.pregnancy_end) {
            hplCell = buildPregnancyOutcomeBadge(patient.id, patient.full_name, patient.pregnancy_end);
        }
        const canEdit = hasPatientToolsPermission('patients.edit');
        const canDelete = hasPatientToolsPermission('patients.delete');
        const canBulkDelete = hasPatientToolsPermission('patients.bulk_delete');
        let deliveryButton = '';
        if (canClosePregnancy() && patient.is_obstetri && !patient.pregnancy_end) {
            deliveryButton = `<button type="button" class="btn btn-sm btn-success js-delivery-btn" data-account-permission="patients.edit" onclick="${onclickCall('markAsDelivered', [patientIdRaw, patientNameRaw], ', this')}" title="Tandai Sudah Melahirkan"><i class="fas fa-baby"></i></button>`
                + `<button type="button" class="btn btn-sm btn-secondary js-pregnancy-end-btn" data-account-permission="patients.edit" onclick="${pregnancyEndOnclick(patient.id, patient.full_name)}" title="Kehamilan Berakhir (keguguran / lahir mati)"><i class="fas fa-ribbon"></i></button>`;
        }
        const bulkDeleteCheckbox = canBulkDelete
            ? `<input type="checkbox" class="patient-bulk-delete-check mr-1" data-account-permission="patients.bulk_delete" data-patient-id="${escapeHtmlSafe(patient.id)}" data-patient-name="${escapeHtmlSafe(patient.full_name || patient.id)}" onchange="togglePatientBulkSelection(this)" aria-label="Pilih ${escapeHtmlSafe(patient.full_name || patient.id)} untuk dihapus">`
            : '';
        const statusButton = canEdit
            ? `<button type="button" class="btn btn-sm btn-${patient.status === 'active' ? 'warning' : 'success'}" data-account-permission="patients.edit"
                    onclick="${onclickCall('togglePatientStatus', [patientIdRaw, patient.status, patientNameRaw], ', this')}"
                    title="${patient.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}">
                    <i class="fas fa-${patient.status === 'active' ? 'ban' : 'check'}"></i>
                </button>`
            : '';
        const suspendButton = canEdit
            ? `<button type="button" class="btn btn-sm ${suspension ? 'btn-outline-success' : 'btn-outline-danger'}" data-account-permission="patients.edit"
                    onclick="${onclickCall('openPatientAccountSuspension', [patientIdRaw, patientNameRaw])}"
                    title="${suspension ? 'Cabut penangguhan akun' : 'Tangguhkan akun pasien'}">
                    <i class="fas fa-${suspension ? 'user-check' : 'user-lock'}"></i>
                </button>`
            : '';
        const deleteButton = canDelete
            ? `<button type="button" class="btn btn-sm btn-danger" data-account-permission="patients.delete" onclick="${onclickCall('deletePatient', [patientIdRaw, patientNameRaw])}" title="Hapus">
                    <i class="fas fa-trash"></i>
                </button>`
            : '';
        return `
            <tr>
                <td class="text-nowrap">
                    ${bulkDeleteCheckbox}
                    <button type="button" class="btn btn-sm btn-info btn-view-patient" data-patient-id="${safePatientId}" title="Detail">
                        <i class="fas fa-eye"></i>
                    </button>
                    ${deliveryButton}
                    ${statusButton}
                    ${suspendButton}
                    ${deleteButton}
                </td>
                <td>${nameCell}</td>
                <td>${formatPatientType(patient.last_visit_type)}</td>
                <td data-order="${hplDateSort}" data-hpl-cell="1">${hplCell}</td>
                <td>${resumeStatusBadge}</td>
                <td data-order="${registerDateSort}">${registerDate}</td>
                <td data-order="${visitDateSort}">${visitDate}</td>
                <td>${statusBadge}${accessBlockBadge}${suspensionBadge}</td>
            </tr>
        `;
    }
    // ─────────────────────────────────────────────────────────────────────────

    async function loadWebPatients(enhancementPromise = null) {
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            window.staffDebugLog?.('PatientSearch', 'Loading all patients', { hasToken: Boolean(token) });

            // Use unified patients endpoint
            const { loadAllPatientPages } = await import('../patient-list-pages.js');
            const data = await loadAllPatientPages(`/api/patients?_=${Date.now()}`, url => fetch(url, {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Cache-Control': 'no-cache',
                    'Pragma': 'no-cache'
                }
            }));
            window.staffDebugLog?.('PatientSearch', 'Loaded patients', { count: Array.isArray(data.data) ? data.data.length : 0 });
            const tbody = document.getElementById('manage-patients-tbody');
            clearBulkDeletePatientSelection();

            // Keep the loading row visible until DataTables is ready, then render
            // and enhance in the same task so no intermediate table layout is painted.
            if (enhancementPromise) await enhancementPromise;

            if (!data.data || data.data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8" class="text-center">Tidak ada pasien</td></tr>';
                return;
            }

            // Save current DataTable page before destroying so we can restore position
            let savedPage = 0;
            if ($.fn.DataTable && $.fn.DataTable.isDataTable('#manage-patients-table')) {
                savedPage = $('#manage-patients-table').DataTable().page();
                $('#manage-patients-table').DataTable().clear().destroy();
            }

            tbody.innerHTML = data.data.map(renderManagePatientRow).join('');

            enhanceManagePatientTableImmediately(savedPage);

        } catch (error) {
            console.error('Error loading web patients:', error);
            document.getElementById('manage-patients-tbody').innerHTML =
                '<tr><td colspan="8" class="text-center text-danger">Gagal memuat data pasien</td></tr>';
        }
    }

    // Advanced Search Functions
    let advancedSearchActive = false;
    let searchRequestSequence = 0;
    const advancedSearchFields = {
        name: 'adv-search-name',
        mr_id: 'adv-search-drd',
        email: 'adv-search-email',
        phone: 'adv-search-phone',
        visit_date_from: 'adv-search-visit-date-from',
        visit_date_to: 'adv-search-visit-date-to'
    };

    // Debounce function for live search
    let searchDebounceTimer = null;
    function clearAdvancedSearchDateError() {
        const error = document.getElementById('adv-search-date-error');
        if (error) {
            error.hidden = true;
            error.textContent = '';
        }
    }
    function debounceSearch(delay = 300) {
        clearTimeout(searchDebounceTimer);
        searchRequestSequence++;
        searchDebounceTimer = setTimeout(() => {
            performAdvancedSearch();
        }, delay);
    }

    // Handle advanced search form submission and live search
    onPatientToolsReady(function() {
        const advSearchForm = document.getElementById('advanced-search-form');
        if (advSearchForm) {
            advSearchForm.addEventListener('submit', function(e) {
                e.preventDefault();
                performAdvancedSearch();
            });
        }

        // Live search - trigger search on typing (with debounce)
        const searchFields = [
            'adv-search-name',
            'adv-search-drd',
            'adv-search-email',
            'adv-search-phone'
        ];

        searchFields.forEach(fieldId => {
            const field = document.getElementById(fieldId);
            if (field) {
                field.addEventListener('input', function() {
                    // Trigger search after 1 character minimum
                    if (this.value.length >= 1 || this.value.length === 0) {
                        debounceSearch(400); // 400ms delay for smoother UX
                    }
                });
            }
        });

        // Date display controls dispatch change on the original ISO date inputs.
        ['adv-search-visit-date-from', 'adv-search-visit-date-to'].forEach(fieldId => {
            const field = document.getElementById(fieldId);
            if (field) {
                field.addEventListener('input', clearAdvancedSearchDateError);
                field.addEventListener('change', function() {
                    clearAdvancedSearchDateError();
                    debounceSearch(400);
                });
            }
        });
    });

    async function performAdvancedSearch() {
        clearTimeout(searchDebounceTimer);
        const requestSequence = ++searchRequestSequence;
        try {
            const form = document.getElementById('advanced-search-form');
            const dateFrom = document.getElementById('adv-search-visit-date-from');
            const dateTo = document.getElementById('adv-search-visit-date-to');
            clearAdvancedSearchDateError();
            if (form && !form.checkValidity()) {
                form.reportValidity();
                return;
            }
            if (dateFrom?.value && dateTo?.value && dateFrom.value > dateTo.value) {
                const error = document.getElementById('adv-search-date-error');
                if (error) {
                    error.textContent = 'Tanggal sampai harus sama dengan atau setelah tanggal dari.';
                    error.hidden = false;
                }
                return;
            }
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const tbody = document.getElementById('manage-patients-tbody');
            const resultCount = document.getElementById('adv-search-result-count');

            // Show loading
            tbody.innerHTML = '<tr><td colspan="8" class="text-center"><i class="fas fa-spinner fa-spin"></i> Mencari...</td></tr>';

            // Collect search parameters
            const params = new URLSearchParams();

            for (const [parameter, fieldId] of Object.entries(advancedSearchFields)) {
                const value = document.getElementById(fieldId)?.value.trim();
                if (value) params.append(parameter, value);
            }
            const hasFilters = params.size > 0;
            params.append('limit', '100');

            if (!hasFilters) {
                // No filters, load all patients
                loadWebPatients();
                if (resultCount) resultCount.textContent = '';
                advancedSearchActive = false;
                return;
            }

            advancedSearchActive = true;

            const response = await fetch(`/api/patients/search/advanced?${params.toString()}`, {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Cache-Control': 'no-cache'
                }
            });

            if (!response.ok) {
                throw new Error('Search failed');
            }

            const data = await response.json();
            if (requestSequence !== searchRequestSequence) return;
            clearBulkDeletePatientSelection();

            window.staffDebugLog?.('PatientSearch', 'Advanced search response', {
                filters: Object.fromEntries(Object.keys(advancedSearchFields).map(key => [key, params.has(key)])),
                count: Array.isArray(data.data) ? data.data.length : 0
            });

            // Update result count
            if (resultCount) {
                resultCount.textContent = `${data.total || data.count || 0} hasil ditemukan`;
            }

            // IMPORTANT: Destroy DataTable FIRST before modifying DOM
            if ($.fn.DataTable && $.fn.DataTable.isDataTable('#manage-patients-table')) {
                $('#manage-patients-table').DataTable().clear().destroy();
            }

            if (!data.data || data.data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">Tidak ada pasien yang sesuai dengan kriteria pencarian</td></tr>';
                return;
            }

            // Render results - uses shared renderManagePatientRow (same template as loadWebPatients)
            tbody.innerHTML = data.data.map(renderManagePatientRow).join('');

            // Reinitialize DataTable with fresh data
            $('#manage-patients-table').DataTable(getManagePatientDataTableOptions({
                "order": [[1, 'asc']], // Sort by name (column 1)
                "paging": data.data.length > 25, // Only show pagination if more than 25 results
                "info": true
            }));
            bindBulkDeleteTableDrawSync();

            if (typeof window.installPatientViewButtons === 'function') {
                window.installPatientViewButtons({
                    onView: viewPatientDetail
                });
            }

        } catch (error) {
            if (requestSequence !== searchRequestSequence) return;
            console.error('Error in advanced search:', error);
            document.getElementById('manage-patients-tbody').innerHTML =
                '<tr><td colspan="8" class="text-center text-danger">Gagal melakukan pencarian</td></tr>';
        }
    }

    window.resetAdvancedSearch = function() {
        clearTimeout(searchDebounceTimer);
        searchRequestSequence++;
        clearAdvancedSearchDateError();
        // Clear all search fields
        Object.values(advancedSearchFields).forEach(fieldId => {
            const field = document.getElementById(fieldId);
            if (field) {
                field.value = '';
                field.setCustomValidity('');
            }
        });

        // Clear result count
        const resultCount = document.getElementById('adv-search-result-count');
        if (resultCount) resultCount.textContent = '';

        // Reload all patients
        advancedSearchActive = false;
        loadWebPatients();
    };

    window.performAdvancedSearch = performAdvancedSearch;

    window.deletePatient = async function(patientId, patientName, event) {
        if (!hasPatientToolsPermission('patients.delete')) return;

        // Get button reference from event if provided
        const deleteBtn = event ? event.target.closest('button') : null;
        const originalHtml = deleteBtn ? deleteBtn.innerHTML : '';

        // Konfirmasi dengan pesan detail tentang apa yang akan dihapus
        const confirmMessage = `PERINGATAN: Hapus Pasien dan Semua Data Terkait

Anda akan menghapus pasien: "${patientName}"

Data yang akan DIHAPUS PERMANEN:
- Data pasien (profil, email, nomor telepon)
- Riwayat billing dan invoice
- Detail item billing
- Transaksi pembayaran
- Rekam medis (medical records)
- Data pemeriksaan medis
- Riwayat kunjungan
- Janji temu (appointments)
- Form patient intake

PERINGATAN: TINDAKAN INI TIDAK DAPAT DIBATALKAN!

Apakah Anda yakin ingin melanjutkan?`;

        if (!confirm(confirmMessage)) {
            return;
        }

        // Konfirmasi kedua untuk keamanan
        const secondConfirm = prompt('Ketik "HAPUS" (huruf besar) untuk konfirmasi penghapusan:');
        if (secondConfirm !== 'HAPUS') {
            alert('Penghapusan dibatalkan');
            return;
        }

        try {
            // Show loading
            if (deleteBtn) {
                deleteBtn.disabled = true;
                deleteBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            }

            // Use unified patients endpoint
            const response = await fetch(`/api/patients/${patientId}`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`
                }
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.message || 'Failed to delete patient');
            }

            // Show success message with details
            let successMessage = `[OK] Pasien "${patientName}" berhasil dihapus!\n\nData yang dihapus:`;
            if (result.deleted_data) {
                successMessage += `\n- Billing Items: ${result.deleted_data.billing_items || 0}`;
                successMessage += `\n- Payment Transactions: ${result.deleted_data.payment_transactions || 0}`;
                successMessage += `\n- Billings: ${result.deleted_data.billings || 0}`;
                successMessage += `\n- Patient Records: ${result.deleted_data.patient_records || 0}`;
                successMessage += `\n- Medical Records: ${result.deleted_data.medical_records || 0}`;
                successMessage += `\n- Medical Exams: ${result.deleted_data.medical_exams || 0}`;
                successMessage += `\n- Visits: ${result.deleted_data.visits || 0}`;
                successMessage += `\n- Appointments: ${result.deleted_data.appointments || 0}`;
                successMessage += `\n- Intake Submissions: ${result.deleted_data.patient_intake_submissions || 0}`;
            }

            alert(successMessage);
            loadWebPatients(); // Reload the main list
            if (typeof window.loadHplRiskPatients === 'function') {
                window.loadHplRiskPatients();
            }

            // Reload patient list in appointments module
            if (typeof window.reloadAppointmentPatients === 'function') {
                console.log('[INFO] Reloading appointment patients...');
                await window.reloadAppointmentPatients();
            }

            // Reload Klinik Private appointments if available
            if (window.klinikPrivate && typeof window.klinikPrivate.reload === 'function') {
                console.log('[INFO] Reloading Klinik Private appointments...');
                await window.klinikPrivate.reload();
            }

            console.log('[OK] All patient lists refreshed after deletion');

        } catch (error) {
            console.error('Error deleting patient:', error);
            alert('Gagal menghapus pasien:\n' + error.message);

            // Restore button
            if (deleteBtn) {
                deleteBtn.disabled = false;
                deleteBtn.innerHTML = originalHtml;
            }
        }
    };

    // Mark patient as delivered: the birth form asks for the facts, then the pregnancy is closed.
    window.markAsDelivered = async function(patientId, patientName, btnEl) {
        if (!canClosePregnancy()) return;
        if (!birthFormReady()) return;

        const originalHtml = btnEl ? btnEl.innerHTML : '';
        // Only the panel rows know their pregnancy; the main patient list does not.
        const { hpht = null, pregnancyId = null } = (btnEl && btnEl.dataset) || {};
        let refused = false;
        const birth = await window.BirthForm.open({
            patientName,
            hpht: hpht || null,
            // A refused save keeps the form open with the server message.
            onSave: async facts => {
                if (btnEl) {
                    btnEl.disabled = true;
                    btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                }
                try {
                    await window.BirthForm.submit(patientId, facts, { pregnancyId });
                } catch (error) {
                    refused = !error.unknownResult;
                    if (btnEl) {
                        // Unknown result: the save may have arrived, so this row needs a reload first.
                        btnEl.disabled = Boolean(error.unknownResult);
                        btnEl.innerHTML = originalHtml;
                    }
                    throw error;
                }
            }
        });
        if (!birth) {
            // The server refused: this row may be out of date.
            if (refused) window.loadHplRiskPatients?.();
            return;
        }

        // Update the row in-place — no table reload needed
        if (btnEl) {
            const row = btnEl.closest('tr');
            if (row) {
                // Update HPL column (4th cell, index 3) to show "Sudah Lahir"
                const hplCell = row.cells[3];
                if (hplCell) {
                    hplCell.innerHTML = '<span class="badge badge-success"><i class="fas fa-baby mr-1"></i>Sudah Lahir</span>';
                }
                // Remove the delivery and pregnancy-end buttons
                row.querySelectorAll('.js-delivery-btn, .js-pregnancy-end-btn').forEach(el => el.remove());
                btnEl.remove();
            }
        }

        if (typeof window.loadHplRiskPatients === 'function') {
            window.loadHplRiskPatients();
        }

        Swal.fire({ icon: 'success', title: 'Berhasil', text: `${patientName} ditandai sudah melahirkan!`, timer: 2000, showConfirmButton: false });
    };

    // Mark pregnancy as ended without a birth (keguguran / lahir mati). Silent: never notifies the patient.
    window.markPregnancyEnded = async function(patientId, patientName, btnEl) {
        if (!canClosePregnancy()) return;

        const today = localDateString(new Date());
        const confirmResult = await Swal.fire({
            title: 'Kehamilan Berakhir',
            html: `
                <div class="text-left">
                    <p class="mb-2"><strong>${escapeHtmlSafe(patientName)}</strong></p>
                    <p class="small text-muted mb-3">Pasien tidak akan menerima pesan atau notifikasi apa pun.</p>
                    <div class="mb-3">
                        <div class="custom-control custom-radio">
                            <input type="radio" id="pregEndKeguguran" name="pregEndType" value="keguguran" class="custom-control-input">
                            <label class="custom-control-label" for="pregEndKeguguran">Keguguran</label>
                        </div>
                        <div class="custom-control custom-radio">
                            <input type="radio" id="pregEndLahirMati" name="pregEndType" value="lahir_mati" class="custom-control-input">
                            <label class="custom-control-label" for="pregEndLahirMati">Lahir Mati</label>
                        </div>
                    </div>
                    <label for="pregEndDate" class="small mb-1">Tanggal kejadian</label>
                    <input type="date" id="pregEndDate" class="form-control mb-3" value="${today}" max="${today}">
                    <label for="pregEndNote" class="small mb-1">Catatan (opsional)</label>
                    <textarea id="pregEndNote" class="form-control" rows="3" maxlength="500"></textarea>
                </div>`,
            showCancelButton: true,
            confirmButtonText: 'Simpan',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#6c757d',
            focusConfirm: false,
            preConfirm: () => {
                const typeEl = document.querySelector('input[name="pregEndType"]:checked');
                const date = document.getElementById('pregEndDate').value;
                const note = document.getElementById('pregEndNote').value.trim();
                if (!typeEl) { Swal.showValidationMessage('Pilih Keguguran atau Lahir Mati'); return false; }
                if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { Swal.showValidationMessage('Tanggal kejadian wajib diisi'); return false; }
                if (date > today) { Swal.showValidationMessage('Tanggal tidak boleh di masa depan'); return false; }
                return { outcome_type: typeEl.value, event_date: date, note };
            }
        });

        if (!confirmResult.isConfirmed || !confirmResult.value) return;

        const body = { outcome_type: confirmResult.value.outcome_type, event_date: confirmResult.value.event_date };
        if (confirmResult.value.note) body.note = confirmResult.value.note;

        const originalHtml = btnEl ? btnEl.innerHTML : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        }

        try {
            const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/pregnancy-outcome`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body)
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.success === false) {
                throw new Error(result.message || 'Gagal menyimpan penandaan');
            }

            const saved = result.data || {};
            const row = btnEl ? btnEl.closest('tr') : null;
            if (row) {
                const hplCell = row.querySelector('[data-hpl-cell]');
                if (hplCell) {
                    hplCell.innerHTML = buildPregnancyOutcomeBadge(patientId, patientName, {
                        id: saved.id,
                        type: saved.outcome_type || body.outcome_type,
                        date: saved.event_date || body.event_date,
                        note: body.note || ''
                    });
                }
                row.querySelectorAll('.js-delivery-btn, .js-pregnancy-end-btn').forEach(el => el.remove());
            }
            if (btnEl && btnEl.isConnected) btnEl.remove();

            if (typeof window.loadHplRiskPatients === 'function') {
                window.loadHplRiskPatients();
            }

            if (result.warning) {
                Swal.fire({ icon: 'info', title: 'Penandaan disimpan', text: result.warning });
            } else {
                Swal.fire({ icon: 'success', title: 'Penandaan disimpan', timer: 2000, showConfirmButton: false });
            }
        } catch (error) {
            console.error('Error marking pregnancy ended:', error);
            Swal.fire({ icon: 'error', title: 'Gagal', text: error.message });
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = originalHtml;
            }
        }
    };

    // Show a recorded pregnancy outcome; staff with patients.edit may cancel the marking.
    window.showPregnancyOutcome = async function(patientId, patientName, outcomeJson) {
        let outcome = {};
        try { outcome = typeof outcomeJson === 'string' ? JSON.parse(outcomeJson) : (outcomeJson || {}); } catch (_) { outcome = {}; }
        const label = PREGNANCY_OUTCOME_LABELS[outcome.type] || 'Kehamilan Berakhir';
        const canEdit = Boolean(canClosePregnancy() && outcome.id);

        const result = await Swal.fire({
            title: 'Kehamilan Berakhir',
            html: `
                <div class="text-left">
                    <p class="mb-2"><strong>${escapeHtmlSafe(patientName)}</strong></p>
                    <p class="mb-1"><span class="text-muted">Jenis:</span> ${escapeHtmlSafe(label)}</p>
                    <p class="mb-1"><span class="text-muted">Tanggal:</span> ${escapeHtmlSafe(outcome.date || '-')}</p>
                    <p class="mb-0"><span class="text-muted">Catatan:</span> ${escapeHtmlSafe(outcome.note || '-')}</p>
                </div>`,
            showCancelButton: canEdit,
            showConfirmButton: canEdit,
            confirmButtonText: 'Batalkan penandaan',
            cancelButtonText: 'Tutup',
            confirmButtonColor: '#dc3545',
            showCloseButton: true
        });

        if (!canEdit || !result.isConfirmed) return;

        const confirmCancel = await Swal.fire({
            title: 'Batalkan penandaan?',
            text: 'Pasien akan kembali dihitung sebagai hamil.',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Ya, batalkan',
            cancelButtonText: 'Kembali',
            confirmButtonColor: '#dc3545'
        });
        if (!confirmCancel.isConfirmed) return;

        try {
            const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/pregnancy-outcome/${encodeURIComponent(outcome.id)}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}` }
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.success === false) {
                throw new Error(body.message || 'Gagal membatalkan penandaan');
            }
            await loadWebPatients();
            if (typeof window.loadHplRiskPatients === 'function') {
                window.loadHplRiskPatients();
            }
            Swal.fire({ icon: 'success', title: 'Penandaan dibatalkan', timer: 2000, showConfirmButton: false });
        } catch (error) {
            console.error('Error cancelling pregnancy outcome:', error);
            Swal.fire({ icon: 'error', title: 'Gagal', text: error.message });
        }
    };

    window.togglePatientStatus = async function(patientId, currentStatus, patientName, btnEl) {
        if (!hasPatientToolsPermission('patients.edit')) return;

        const newStatus = currentStatus === 'active' ? 'inactive' : 'active';
        const action = newStatus === 'active' ? 'mengaktifkan' : 'menonaktifkan';

        const confirmResult = await Swal.fire({
            title: `${action.charAt(0).toUpperCase() + action.slice(1)} pasien?`,
            text: `Apakah Anda yakin ingin ${action} pasien "${patientName}"?`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Ya',
            cancelButtonText: 'Batal'
        });

        if (!confirmResult.isConfirmed) return;

        const originalHtml = btnEl ? btnEl.innerHTML : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        }

        try {
            const response = await fetch(`/api/patients/${patientId}/status`, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ status: newStatus })
            });

            if (!response.ok) {
                throw new Error('Failed to update status');
            }

            // Update the row in-place
            if (btnEl) {
                const row = btnEl.closest('tr');
                if (row) {
                    const statusCell = row.cells[7];
                    if (statusCell) {
                        statusCell.innerHTML = newStatus === 'active'
                            ? '<span class="badge badge-success">Aktif</span>'
                            : '<span class="badge badge-secondary">Nonaktif</span>';
                    }
                    btnEl.disabled = false;
                    btnEl.className = `btn btn-sm btn-${newStatus === 'active' ? 'warning' : 'success'}`;
                    // setAttribute takes the raw value (no HTML decoding), so only JS-string escaping is needed
                    btnEl.setAttribute('onclick', `togglePatientStatus('${jsStringEscape(patientId)}', '${jsStringEscape(newStatus)}', '${jsStringEscape(patientName)}', this)`);
                    btnEl.setAttribute('title', newStatus === 'active' ? 'Nonaktifkan' : 'Aktifkan');
                    btnEl.innerHTML = `<i class="fas fa-${newStatus === 'active' ? 'ban' : 'check'}"></i>`;
                }
            }

            Swal.fire({ icon: 'success', title: 'Berhasil', text: `Status diubah menjadi ${newStatus === 'active' ? 'aktif' : 'nonaktif'}`, timer: 2000, showConfirmButton: false });

        } catch (error) {
            console.error('Error updating patient status:', error);
            Swal.fire({ icon: 'error', title: 'Gagal', text: 'Gagal mengubah status pasien' });
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = originalHtml;
            }
        }
    };

    // ==================== Account Suspension (Penangguhan Akun) ====================
    const SUSPENSION_REASON_PRESETS = [
        'Tidak memakai nama asli sesuai KTP',
        'Data pribadi tidak benar atau memakai identitas orang lain',
        'Akun ganda / duplikat',
        'Melanggar tata tertib komunitas atau portal'
    ];

    function suspensionRequest(url, options = {}) {
        return fetch(url, {
            ...options,
            headers: {
                'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`,
                'Content-Type': 'application/json',
                'Cache-Control': 'no-cache'
            }
        }).then(async (response) => {
            const data = await response.json().catch(() => ({}));
            if (!response.ok || data.success === false) throw new Error(data.message || `HTTP ${response.status}`);
            return data;
        });
    }

    function formatSuspensionTime(value) {
        if (!value) return '-';
        return window.DibyaDateTime?.dateTime ? window.DibyaDateTime.dateTime(value) : String(value);
    }

    function renderSuspensionHistory(history) {
        if (!Array.isArray(history) || history.length === 0) {
            return '<div class="text-muted small">Belum ada riwayat penangguhan.</div>';
        }
        return `<div class="small" style="max-height:160px;overflow-y:auto;">${history.map(item => `
            <div class="border-bottom py-1">
                <span class="badge badge-${item.action === 'suspend' ? 'danger' : 'success'}">${item.action === 'suspend' ? 'Ditangguhkan' : 'Diaktifkan'}</span>
                <span class="text-muted">${escapeHtmlSafe(formatSuspensionTime(item.created_at))} oleh ${escapeHtmlSafe(item.staff_name || '-')}</span>
                ${item.reason ? `<div>${escapeHtmlSafe(item.reason)}</div>` : ''}
            </div>`).join('')}</div>`;
    }

    window.openPatientAccountSuspension = async function(patientId, patientName) {
        if (!hasPatientToolsPermission('patients.edit')) return;

        let detail;
        try {
            Swal.fire({ title: 'Memuat...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            detail = (await suspensionRequest(`/api/patients/${encodeURIComponent(patientId)}/account-suspension?_=${Date.now()}`)).data;
        } catch (error) {
            Swal.fire({ icon: 'error', title: 'Gagal', text: error.message || 'Gagal memuat status akun' });
            return;
        }

        const historyHtml = `<div class="text-left mt-3"><label class="font-weight-bold small mb-1">Riwayat</label>${renderSuspensionHistory(detail.history)}</div>`;
        const safeName = escapeHtmlSafe(patientName || patientId);

        if (detail.is_suspended) {
            const current = detail.suspension || {};
            const result = await Swal.fire({
                title: 'Cabut penangguhan akun?',
                html: `
                    <div class="text-left">
                        <p class="mb-2"><strong>${safeName}</strong> sedang ditangguhkan.</p>
                        <div class="alert alert-danger py-2 small mb-2">
                            <div><strong>Alasan:</strong> ${escapeHtmlSafe(current.reason || '-')}</div>
                            <div><strong>Oleh:</strong> ${escapeHtmlSafe(current.suspended_by_name || '-')} &middot; ${escapeHtmlSafe(formatSuspensionTime(current.suspended_at))}</div>
                        </div>
                        <label for="suspension-note" class="small font-weight-bold mb-1">Catatan pengaktifan (opsional)</label>
                        <textarea id="suspension-note" class="form-control" rows="2" maxlength="500" placeholder="Mis. nama sudah diperbaiki sesuai KTP"></textarea>
                    </div>${historyHtml}`,
                icon: 'question',
                showCancelButton: true,
                confirmButtonText: 'Aktifkan Kembali',
                confirmButtonColor: '#28a745',
                cancelButtonText: 'Batal',
                showLoaderOnConfirm: true,
                allowOutsideClick: () => !Swal.isLoading(),
                preConfirm: () => suspensionRequest(`/api/patients/${encodeURIComponent(patientId)}/account-suspension`, {
                    method: 'DELETE',
                    body: JSON.stringify({ note: document.getElementById('suspension-note')?.value || '' })
                }).catch(error => Swal.showValidationMessage(error.message))
            });
            if (!result.isConfirmed) return;
            Swal.fire({ icon: 'success', title: 'Berhasil', text: result.value?.message || 'Akun aktif kembali', timer: 2000, showConfirmButton: false });
        } else {
            const result = await Swal.fire({
                title: 'Tangguhkan akun pasien?',
                html: `
                    <div class="text-left">
                        <p class="mb-2"><strong>${safeName}</strong> tidak bisa memakai fitur portal selama ditangguhkan. Pasien tetap bisa login dan membalas lewat menu Pesan.</p>
                        <label for="suspension-preset" class="small font-weight-bold mb-1">Alasan</label>
                        <select id="suspension-preset" class="form-control mb-2">
                            ${SUSPENSION_REASON_PRESETS.map(reason => `<option value="${escapeHtmlSafe(reason)}">${escapeHtmlSafe(reason)}</option>`).join('')}
                            <option value="">Lainnya (tulis sendiri)</option>
                        </select>
                        <textarea id="suspension-reason" class="form-control" rows="2" maxlength="500" placeholder="Detail tambahan yang akan dilihat pasien (opsional jika memilih alasan di atas)"></textarea>
                        <div class="small text-muted mt-1">Alasan ini ditampilkan ke pasien di popup portal.</div>
                    </div>${historyHtml}`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Tangguhkan',
                confirmButtonColor: '#dc3545',
                cancelButtonText: 'Batal',
                showLoaderOnConfirm: true,
                allowOutsideClick: () => !Swal.isLoading(),
                preConfirm: () => {
                    const preset = document.getElementById('suspension-preset')?.value || '';
                    const extra = (document.getElementById('suspension-reason')?.value || '').trim();
                    const reason = [preset, extra].filter(Boolean).join('. ');
                    if (reason.length < 5) {
                        Swal.showValidationMessage('Tulis alasan penangguhan (minimal 5 karakter).');
                        return false;
                    }
                    return suspensionRequest(`/api/patients/${encodeURIComponent(patientId)}/account-suspension`, {
                        method: 'POST',
                        body: JSON.stringify({ reason })
                    }).catch(error => Swal.showValidationMessage(error.message));
                }
            });
            if (!result.isConfirmed) return;
            Swal.fire({ icon: 'success', title: 'Berhasil', text: result.value?.message || 'Akun ditangguhkan', timer: 2000, showConfirmButton: false });
        }

        if (advancedSearchActive && typeof window.performAdvancedSearch === 'function') {
            window.performAdvancedSearch();
        } else {
            loadWebPatients();
        }
    };

    window.viewPatientDetail = async function(patientId) {
        // Redirect to showPatientDetail which has "Mulai Kunjungan" feature
        if (typeof window.showPatientDetail === 'function') {
            return window.showPatientDetail(patientId);
        }

        // Fallback to old implementation if showPatientDetail not available
        try {
            window.staffDebugLog?.('PatientDetail', 'Fallback detail loader called', {
                patientId,
                hasToken: Boolean(window.getAuthToken ? window.getAuthToken() : '')
            });

            const response = await fetch(`/api/admin/web-patients/${patientId}`, {
                headers: {
                    'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`
                }
            });

            if (!response.ok) {
                console.error('Failed to load patient details, status:', response.status);
                throw new Error('Failed to load patient details');
            }

            const data = await response.json();
            window.staffDebugLog?.('PatientDetail', 'Fallback detail response received', {
                hasPatient: Boolean(data?.data?.patient),
                hasIntake: Boolean(data?.data?.intake)
            });
            const patient = data.data.patient;
            const intake = data.data.intake;

            // Create modal for patient details
            const modal = `
                <div class="modal fade" id="patientDetailModal" tabindex="-1" role="dialog">
                    <div class="modal-dialog modal-xl" role="document">
                        <div class="modal-content">
                            <div class="modal-header bg-info">
                                <h4 class="modal-title">
                                    <i class="fas fa-user-circle"></i> Detail Pasien
                                </h4>
                                <button type="button" class="close" data-dismiss="modal">&times;</button>
                            </div>
                            <div class="modal-body">
                                <div class="row">
                                    <div class="col-md-6">
                                        <table class="table table-bordered">
                                            <tr>
                                                <th width="40%">ID Pasien</th>
                                                <td>${patient.id}</td>
                                            </tr>
                                            <tr>
                                                <th>Nama Lengkap</th>
                                                <td><strong>${patient.fullname}</strong></td>
                                            </tr>
                                            <tr>
                                                <th>Email</th>
                                                <td>${patient.email}</td>
                                            </tr>
                                            <tr>
                                                <th>Telepon</th>
                                                <td>${patient.phone || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Tanggal Lahir</th>
                                                <td>${patient.birth_date ? DibyaDateTime.date(new Date(patient.birth_date), {year: 'numeric', month: 'long', day: 'numeric'}) : '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Usia</th>
                                                <td>${patient.age || '-'} tahun</td>
                                            </tr>
                                        </table>
                                    </div>
                                    <div class="col-md-6">
                                        <table class="table table-bordered">
                                            <tr>
                                                <th width="40%">Foto Profil</th>
                                                <td>
                                                    ${patient.photo_url ?
                                                        `<img src="${patient.photo_url}" alt="Photo" style="max-width: 100px; border-radius: 50%;">` :
                                                        '<span class="text-muted">Tidak ada foto</span>'}
                                                </td>
                                            </tr>
                                            <tr>
                                                <th>Google ID</th>
                                                <td>${patient.google_id || '<span class="text-muted">Email registration</span>'}</td>
                                            </tr>
                                            <tr>
                                                <th>Profil Lengkap</th>
                                                <td>${patient.profile_completed ?
                                                    '<span class="badge badge-success"><i class="fas fa-check"></i> Ya</span>' :
                                                    '<span class="badge badge-warning"><i class="fas fa-times"></i> Belum</span>'}</td>
                                            </tr>
                                            <tr>
                                                <th>Status</th>
                                                <td>${patient.status === 'active' ?
                                                    '<span class="badge badge-success">Aktif</span>' :
                                                    '<span class="badge badge-secondary">Nonaktif</span>'}</td>
                                            </tr>
                                            <tr>
                                                <th>Tgl Registrasi</th>
                                                <td>${DibyaDateTime.dateTime(new Date(patient.registration_date), {
                                                    year: 'numeric', month: 'long', day: 'numeric',
                                                    hour: '2-digit', minute: '2-digit'
                                                })}</td>
                                            </tr>
                                            <tr>
                                                <th>Terakhir Update</th>
                                                <td>${patient.updated_at ? DibyaDateTime.dateTime(new Date(patient.updated_at), {
                                                    year: 'numeric', month: 'long', day: 'numeric',
                                                    hour: '2-digit', minute: '2-digit'
                                                }) : '-'}</td>
                                            </tr>
                                        </table>
                                    </div>
                                </div>

                                ${intake ? `
                                <hr>
                                <h5 class="mb-3">
                                    <i class="fas fa-file-medical"></i> Formulir Rekam Medis Awal
                                    <span class="badge badge-${intake.highRisk ? 'danger' : 'success'} ml-2">
                                        ${intake.highRisk ? 'High Risk' : 'Normal'}
                                    </span>
                                </h5>
                                <div class="row">
                                    <div class="col-md-6">
                                        <table class="table table-sm table-bordered">
                                            <tr>
                                                <th width="40%">Nama Lengkap</th>
                                                <td>${intake.payload.full_name || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Tanggal Lahir</th>
                                                <td>${intake.payload.dob ? DibyaDateTime.date(new Date(intake.payload.dob), {day: 'numeric', month: 'long', year: 'numeric'}) : '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Usia</th>
                                                <td>${intake.payload.age || '-'} tahun</td>
                                            </tr>
                                            <tr>
                                                <th>Telepon</th>
                                                <td>${intake.payload.phone || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>NIK</th>
                                                <td>${intake.payload.nik || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Alamat</th>
                                                <td>${intake.payload.address || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Status Pernikahan</th>
                                                <td>${intake.payload.marital_status || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Pekerjaan Suami</th>
                                                <td>${intake.payload.husband_job || '-'}</td>
                                            </tr>
                                        </table>
                                    </div>
                                    <div class="col-md-6">
                                        <table class="table table-sm table-bordered">
                                            <tr>
                                                <th width="40%">Gravida</th>
                                                <td>${intake.payload.gravida || '0'}</td>
                                            </tr>
                                            <tr>
                                                <th>Para</th>
                                                <td>${intake.payload.para || '0'}</td>
                                            </tr>
                                            <tr>
                                                <th>Abortus</th>
                                                <td>${intake.payload.abortus || '0'}</td>
                                            </tr>
                                            <tr>
                                                <th>Anak Hidup</th>
                                                <td>${intake.payload.living_children || '0'}</td>
                                            </tr>
                                            <tr>
                                                <th>HPHT</th>
                                                <td>${intake.payload.lmp ? DibyaDateTime.date(new Date(intake.payload.lmp), {day: 'numeric', month: 'long', year: 'numeric'}) : '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>HPL</th>
                                                <td>${intake.payload.edd || '-'}</td>
                                            </tr>
                                            <tr>
                                                <th>Status</th>
                                                <td><span class="badge badge-${intake.status === 'verified' ? 'success' : 'warning'}">${intake.status}</span></td>
                                            </tr>
                                        </table>
                                    </div>
                                </div>
                                ${intake.payload.medications && intake.payload.medications.length > 0 ? `
                                <div class="mt-2">
                                    <strong>Obat-obatan:</strong>
                                    <ul class="mb-0">
                                        ${intake.payload.medications.map(m => `<li>${m.name || m}</li>`).join('')}
                                    </ul>
                                </div>
                                ` : ''}
                                ${intake.payload.allergies ? `
                                <div class="mt-2">
                                    <strong>Alergi:</strong> ${intake.payload.allergies}
                                </div>
                                ` : ''}
                                <div class="mt-2 text-muted small">
                                    <i class="far fa-clock"></i> Diisi: ${DibyaDateTime.dateTime(new Date(intake.createdAt))}
                                    ${intake.updatedAt ? ` | Diperbarui: ${DibyaDateTime.dateTime(new Date(intake.updatedAt))}` : ''}
                                </div>
                                ` : '<div class="alert alert-info"><i class="fas fa-info-circle"></i> Belum ada formulir rekam medis awal</div>'}
                            </div>
                            <div class="modal-footer">
                                <button type="button" class="btn btn-secondary" data-dismiss="modal">Tutup</button>
                            </div>
                        </div>
                    </div>
                </div>
            `;

            // Remove existing modal if any
            $('#patientDetailModal').remove();

            // Add and show modal
            $('body').append(modal);
            $('#patientDetailModal').modal('show');

            // Clean up modal after close
            $('#patientDetailModal').on('hidden.bs.modal', function () {
                $(this).remove();
            });

        } catch (error) {
            console.error('Error viewing patient detail:', error);
            console.error('Error stack:', error.stack);
            alert('Gagal memuat detail pasien: ' + error.message);
        }
    };

    /**
     * Show patient's medical records list in a modal
     * @param {string} patientId - Patient ID
     * @param {string} patientName - Patient name
     */
    window.showPatientMRList = async function(patientId, patientName) {
        try {
            // Show loading modal first
            const loadingModal = `
                <div class="modal fade" id="patientMRListModal" tabindex="-1" role="dialog">
                    <div class="modal-dialog modal-lg" role="document">
                        <div class="modal-content">
                            <div class="modal-header bg-primary">
                                <h5 class="modal-title text-white">
                                    <i class="fas fa-notes-medical mr-2"></i>
                                    Daftar Rekam Medis - ${patientName || patientId}
                                </h5>
                                <button type="button" class="close text-white" data-dismiss="modal">
                                    <span>&times;</span>
                                </button>
                            </div>
                            <div class="modal-body text-center py-5">
                                <i class="fas fa-spinner fa-spin fa-3x text-primary mb-3"></i>
                                <p>Memuat data rekam medis...</p>
                            </div>
                        </div>
                    </div>
                </div>
            `;

            // Remove existing modal if any
            $('#patientMRListModal').remove();
            $('body').append(loadingModal);
            $('#patientMRListModal').modal('show');

            // Fetch medical records for this patient
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch(`/api/sunday-clinic/patient-visits/${patientId}`, {
                headers: {
                    'Authorization': `Bearer ${token}`
                }
            });

            if (!response.ok) {
                throw new Error('Gagal memuat data rekam medis');
            }

            const result = await response.json();
            const records = result.data || [];
            const sortedRecords = sortPatientDrdRecordsAscending(records);

            // Build records table
            let recordsHtml = '';
            const escapedPatientName = (patientName || '').replace(/'/g, "\\'");
            if (sortedRecords.length === 0) {
                recordsHtml = `
                    <div class="text-center py-4">
                        <i class="fas fa-folder-open fa-3x text-muted mb-3"></i>
                        <p class="text-muted mb-0">Belum ada rekam medis untuk pasien ini</p>
                    </div>
                `;
            } else {
                recordsHtml = `
                    <div class="table-responsive">
                        <table class="table table-bordered table-hover">
                            <thead class="thead-light">
                                <tr>
                                    <th>MR ID</th>
                                    <th>Tanggal Kunjungan</th>
                                    <th>Lokasi</th>
                                    <th>Kategori</th>
                                    <th>Status</th>
                                    <th>Aksi</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${sortedRecords.map(record => {
                                    const visitDate = record.visit_date ? DibyaDateTime.date(new Date(record.visit_date), {
                                        weekday: 'short',
                                        day: 'numeric',
                                        month: 'short',
                                        year: 'numeric'
                                    }) : '-';
                                    const category = record.mr_category || '-';
                                    const statusBadge = record.status === 'finalized'
                                        ? '<span class="badge badge-success">Selesai</span>'
                                        : record.status === 'in_progress'
                                        ? '<span class="badge badge-warning">Dalam Proses</span>'
                                        : '<span class="badge badge-secondary">Draft</span>';

                                    return `
                                        <tr>
                                            <td>
                                                <strong class="text-primary">${record.mr_id ? record.mr_id.toUpperCase() : '-'}</strong>
                                            </td>
                                            <td>${visitDate}</td>
                                            <td><small>${record.location_short || record.visit_location || '-'}</small></td>
                                            <td><small>${category}</small></td>
                                            <td>${statusBadge}</td>
                                            <td>
                                                                <a href="${window.buildSundayClinicAppUrl ? window.buildSundayClinicAppUrl(record.mr_id, 'identitas') : `/staff/public/index-adminlte.html?page=sunday-clinic&mr=${encodeURIComponent(record.mr_id)}&section=identitas`}"
                                                   class="btn btn-sm btn-info" title="Buka Rekam Medis">
                                                    <i class="fas fa-external-link-alt"></i>
                                                </a>
                                                <button class="btn btn-sm ${record.status === 'finalized' ? 'btn-outline-danger' : 'btn-danger'} ml-1"
                                                        onclick="deleteMedicalRecord('${record.mr_id}', ${record.status === 'finalized'})"
                                                        title="${record.status === 'finalized' ? 'Hapus (Finalized - konfirmasi ekstra)' : 'Hapus Rekam Medis'}">
                                                    <i class="fas fa-trash"></i>
                                                </button>
                                            </td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                `;
            }

            // Update modal body content only (don't replace entire modal to avoid Bootstrap state issues)
            const modalBodyContent = `
                <p class="text-muted mb-3">
                    <i class="fas fa-user mr-1"></i> ID Pasien: <strong>${patientId}</strong>
                    <span class="badge badge-info ml-2">${sortedRecords.length} rekam medis</span>
                </p>
                <div id="patient-earlier-pregnancies"></div>
                ${recordsHtml}
            `;

            // Update only the modal body
            $('#patientMRListModal .modal-body').html(modalBodyContent);
            if (typeof window.loadEarlierPregnancies === 'function') window.loadEarlierPregnancies(patientId);

            // Add footer if not exists
            if ($('#patientMRListModal .modal-footer').length === 0) {
                $('#patientMRListModal .modal-content').append(`
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-dismiss="modal">Tutup</button>
                    </div>
                `);
            }

            // Clean up modal after close
            $('#patientMRListModal').on('hidden.bs.modal', function () {
                $(this).remove();
                $('.modal-backdrop').remove();
            });

        } catch (error) {
            console.error('Error loading patient MR list:', error);

            // Update modal with error
            $('#patientMRListModal .modal-body').html(`
                <div class="text-center py-4">
                    <i class="fas fa-exclamation-triangle fa-3x text-danger mb-3"></i>
                    <p class="text-danger">${error.message || 'Gagal memuat data rekam medis'}</p>
                    <button type="button" class="btn btn-secondary" data-dismiss="modal">Tutup</button>
                </div>
            `);
        }
    };

    window.syncWebPatients = async function() {
        if (!confirm('Apakah Anda yakin ingin menyinkronkan semua pasien web yang sudah lengkap profil ke tabel Data Pasien?\n\nIni akan membuat ID pasien baru (P###) untuk setiap pasien web yang belum ada di Data Pasien.')) {
            return;
        }

        const syncBtn = document.getElementById('sync-web-patients-btn');
        const originalText = syncBtn.innerHTML;

        try {
            // Disable button and show loading
            syncBtn.disabled = true;
            syncBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Menyinkronkan...';

            const response = await fetch('/api/admin/sync-web-patients', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${(window.getAuthToken ? window.getAuthToken() : '')}`
                }
            });

            if (!response.ok) {
                const error = await response.json();
                throw new Error(error.message || 'Failed to sync patients');
            }

            const data = await response.json();
            const result = data.data;

            let message = `Sinkronisasi selesai!\n\n`;
            message += `OK Berhasil disinkronkan: ${result.syncedCount} pasien\n`;
            message += `- Dilewati (sudah ada): ${result.skippedCount} pasien\n`;
            if (result.errorsCount > 0) {
                message += `X Gagal: ${result.errorsCount} pasien\n\n`;
                if (result.errors && result.errors.length > 0) {
                    message += 'Error pertama:\n';
                    result.errors.slice(0, 3).forEach(err => {
                        message += `- ${err.email}: ${err.error}\n`;
                    });
                }
            }

            alert(message);

            // Reload the web patients list
            loadWebPatients();

        } catch (error) {
            console.error('Error syncing web patients:', error);
            alert('Gagal menyinkronkan pasien: ' + error.message);
        } finally {
            // Re-enable button
            syncBtn.disabled = false;
            syncBtn.innerHTML = originalText;
        }
    };

    // Kelola Obat Page Function
    window.showKelolaObatPage = async function() {
        // Hide all pages
        hideLegacyStaffPages();

        // Show kelola obat page
        document.getElementById('kelola-obat-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector('#management-nav-kelola-obat .nav-link').classList.add('active');

        // Always load the latest kelola-obat module with current asset version.
        try {
            const v = window.__assetVersion || Date.now().toString();
            const module = await import('./scripts/kelola-obat.js?v=' + encodeURIComponent(v));
            if (module?.initKelolaObat) {
                module.initKelolaObat();
            }
        } catch (error) {
            console.error('Failed to load kelola-obat.js:', error);
        }
    };

    // Kelola Supplier Page Function
    window.showKelolaSupplierPage = function() {
        // Hide all pages
        hideLegacyStaffPages();

        // Show kelola supplier page
        document.getElementById('kelola-supplier-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector('#management-nav-kelola-supplier .nav-link')?.classList.add('active');

        // Load suppliers
        loadSuppliers();
    };

    // Activity Log Page Function
    window.showActivityLogPage = async function() {
        await window.staffPageRegistry?.ensureLoaded('activity-log');
        // Hide all pages
        hideLegacyStaffPages();

        // Show activity log page
        document.getElementById('activity-log-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector('#management-nav-activity-log .nav-link')?.classList.add('active');

        // Set default date range (last 7 days) - use local timezone
        const today = new Date();
        const weekAgo = new Date(today);
        weekAgo.setDate(weekAgo.getDate() - 7);

        // Format as YYYY-MM-DD in local timezone (not UTC)
        const formatLocalDate = (date) => {
            const year = date.getFullYear();
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const day = String(date.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        };

        document.getElementById('activity-log-start-date').value = formatLocalDate(weekAgo);
        document.getElementById('activity-log-end-date').value = formatLocalDate(today);

        // Load activity log
        loadActivityLog();
    };

    // ============================================
    // Activity Log Functions
    // ============================================
    let activityLogPage = 0;
    const activityLogLimit = 50;

    window.loadActivityLog = async function(page = 0) {
        activityLogPage = page;
        const tbody = document.getElementById('activity-log-body');

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const startDate = document.getElementById('activity-log-start-date').value;
            const endDate = document.getElementById('activity-log-end-date').value;
            const movementType = document.getElementById('activity-log-type').value;
            const createdBy = document.getElementById('activity-log-user').value;
            const search = document.getElementById('activity-log-search').value;

            let url = `/api/inventory/activity-log?limit=${activityLogLimit}&offset=${page * activityLogLimit}`;
            if (startDate) url += `&start_date=${startDate}`;
            if (endDate) url += `&end_date=${endDate}`;
            if (movementType) url += `&movement_type=${movementType}`;
            if (createdBy) url += `&created_by=${encodeURIComponent(createdBy)}`;

            const response = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to load activity log');

            const result = await response.json();
            const data = result.data || [];
            const pagination = result.pagination || {};
            const filters = result.filters || {};

            // Populate user filter dropdown
            const userSelect = document.getElementById('activity-log-user');
            const currentUser = userSelect.value;
            userSelect.innerHTML = '<option value="">Semua User</option>';
            (filters.users || []).forEach(u => {
                userSelect.innerHTML += `<option value="${u}" ${u === currentUser ? 'selected' : ''}>${u}</option>`;
            });

            // Filter by search if provided
            let filteredData = data;
            if (search) {
                const searchLower = search.toLowerCase();
                filteredData = data.filter(d => d.obat_name?.toLowerCase().includes(searchLower));
            }

            // Calculate summaries
            let totalIn = 0, totalOut = 0, totalAdjust = 0, totalValue = 0;
            filteredData.forEach(d => {
                const qty = Math.abs(d.quantity);
                const unitPrice = parseFloat(d.display_price ?? d.cost_price ?? 0);
                const value = qty * unitPrice;
                if (d.movement_type === 'purchase') {
                    totalIn += qty;
                    totalValue += value;
                } else if (d.movement_type === 'sale') {
                    totalOut += qty;
                    totalValue += value;
                } else if (d.movement_type === 'adjustment') {
                    totalAdjust += Math.abs(d.quantity);
                    totalValue += value;
                }
            });

            document.getElementById('activity-total-in').textContent = totalIn.toLocaleString('id-ID');
            document.getElementById('activity-total-out').textContent = totalOut.toLocaleString('id-ID');
            document.getElementById('activity-total-adjust').textContent = totalAdjust.toLocaleString('id-ID');
            document.getElementById('activity-total-value').textContent = 'Rp ' + totalValue.toLocaleString('id-ID');
            document.getElementById('activity-log-count').textContent = pagination.total + ' records';

            if (filteredData.length === 0) {
                tbody.innerHTML = '<tr><td colspan="10" class="text-center text-muted py-4"><i class="fas fa-inbox fa-2x mb-2"></i><p class="mb-0">Tidak ada data aktivitas</p></td></tr>';
                document.getElementById('activity-log-pagination-info').textContent = 'No data';
                document.getElementById('activity-log-pagination').innerHTML = '';
                return;
            }

            tbody.innerHTML = filteredData.map(d => {
                const date = new Date(d.created_at);
                const dateStr = DibyaDateTime.date(date, { day: '2-digit', month: 'short', year: 'numeric' });
                const timeStr = DibyaDateTime.time(date, { hour: '2-digit', minute: '2-digit' });

                let typeBadge = '';
                let qtyClass = '';
                if (d.movement_type === 'purchase') {
                    typeBadge = '<span class="badge badge-success">MASUK</span>';
                    qtyClass = 'text-success';
                } else if (d.movement_type === 'sale') {
                    typeBadge = '<span class="badge badge-danger">KELUAR</span>';
                    qtyClass = 'text-danger';
                } else if (d.movement_type === 'adjustment') {
                    typeBadge = '<span class="badge badge-warning">ADJUST</span>';
                    qtyClass = d.quantity > 0 ? 'text-success' : 'text-danger';
                }

                const qty = d.quantity > 0 ? '+' + d.quantity : d.quantity;
                const price = parseFloat(d.display_price ?? d.cost_price ?? 0);
                const total = Math.abs(d.quantity) * price;

                return `<tr>
                    <td><small>${dateStr}<br><span class="text-muted">${timeStr}</span></small></td>
                    <td><strong>${d.obat_name}</strong><br><small class="text-muted">${d.obat_code}</small></td>
                    <td class="text-center">${typeBadge}</td>
                    <td class="text-center ${qtyClass}"><strong>${qty}</strong></td>
                    <td class="text-right">Rp ${price.toLocaleString('id-ID')}</td>
                    <td class="text-right">Rp ${total.toLocaleString('id-ID')}</td>
                    <td><code>${d.batch_number || '-'}</code></td>
                    <td><small>${d.supplier_name || '-'}</small></td>
                    <td>${d.created_by || '-'}</td>
                    <td><small>${d.notes || '-'}</small></td>
                </tr>`;
            }).join('');

            // Pagination info
            const start = page * activityLogLimit + 1;
            const end = Math.min((page + 1) * activityLogLimit, pagination.total);
            document.getElementById('activity-log-pagination-info').textContent = `Showing ${start}-${end} of ${pagination.total}`;

            // Pagination buttons
            const paginationEl = document.getElementById('activity-log-pagination');
            let paginationHtml = '';
            if (page > 0) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadActivityLog(${page - 1}); return false;">Prev</a></li>`;
            }
            for (let i = 0; i < pagination.pages && i < 5; i++) {
                const startPage = Math.max(0, page - 2);
                const pageNum = startPage + i;
                if (pageNum >= pagination.pages) break;
                paginationHtml += `<li class="page-item ${pageNum === page ? 'active' : ''}"><a class="page-link" href="#" onclick="loadActivityLog(${pageNum}); return false;">${pageNum + 1}</a></li>`;
            }
            if (page < pagination.pages - 1) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadActivityLog(${page + 1}); return false;">Next</a></li>`;
            }
            paginationEl.innerHTML = paginationHtml;

        } catch (error) {
            console.error('Load activity log error:', error);
            tbody.innerHTML = '<tr><td colspan="10" class="text-center text-danger py-4"><i class="fas fa-exclamation-triangle fa-2x mb-2"></i><p class="mb-0">Gagal memuat data</p></td></tr>';
        }
    };

    // ============================================
    // Staff Activity Log Functions (Login/Logout Audit)
    // ============================================
    let staffActivityPage = 0;
    const staffActivityLimit = 50;

    // Keep the shell's lazy modular handler when patient tools load first from another menu.
    window.showStaffActivityPage ||= function() {
        // Hide all pages
        hideLegacyStaffPages();

        // Show staff activity page
        document.getElementById('staff-activity-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector('#nav-staff-activity .nav-link')?.classList.add('active');

        // Load data
        loadStaffActivityLogs();
    };

    window.loadStaffActivityLogs ||= async function(page = 0) {
        staffActivityPage = page;
        const tbody = document.getElementById('staff-activity-body');

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const userFilter = document.getElementById('staff-activity-user-filter')?.value || '';
            const actionFilter = document.getElementById('staff-activity-action-filter')?.value || '';
            const startDate = document.getElementById('staff-activity-start-date')?.value || '';
            const endDate = document.getElementById('staff-activity-end-date')?.value || '';

            let url = `/api/logs?limit=${staffActivityLimit}&offset=${page * staffActivityLimit}`;
            if (userFilter) url += `&user_id=${encodeURIComponent(userFilter)}`;
            if (actionFilter) url += `&action=${encodeURIComponent(actionFilter)}`;
            if (startDate) url += `&start_date=${startDate}`;
            if (endDate) url += `&end_date=${endDate}`;

            const response = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to load staff activity logs');

            const result = await response.json();
            const data = result.data || [];

            // Load summary
            loadStaffActivitySummary();

            // Load filter options
            loadStaffActivityFilters();

            if (data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4"><i class="fas fa-inbox fa-2x mb-2"></i><p class="mb-0">Tidak ada log aktivitas</p></td></tr>';
                document.getElementById('staff-activity-pagination-info').textContent = 'No data';
                document.getElementById('staff-activity-pagination').innerHTML = '';
                return;
            }

            tbody.innerHTML = data.map(d => {
                const date = new Date(d.timestamp);
                const dateStr = DibyaDateTime.date(date, { day: '2-digit', month: 'short', year: 'numeric' });
                const timeStr = DibyaDateTime.time(date, { hour: '2-digit', minute: '2-digit' });

                let actionBadge = '<span class="badge badge-secondary">' + d.action + '</span>';
                if (d.action === 'Login') {
                    actionBadge = '<span class="badge badge-success"><i class="fas fa-sign-in-alt mr-1"></i>Login</span>';
                } else if (d.action === 'Logout') {
                    actionBadge = '<span class="badge badge-warning"><i class="fas fa-sign-out-alt mr-1"></i>Logout</span>';
                } else if (d.action.includes('Create') || d.action.includes('Add')) {
                    actionBadge = '<span class="badge badge-primary"><i class="fas fa-plus mr-1"></i>' + d.action + '</span>';
                } else if (d.action.includes('Update') || d.action.includes('Edit')) {
                    actionBadge = '<span class="badge badge-info"><i class="fas fa-edit mr-1"></i>' + d.action + '</span>';
                } else if (d.action.includes('Delete')) {
                    actionBadge = '<span class="badge badge-danger"><i class="fas fa-trash mr-1"></i>' + d.action + '</span>';
                }

                return `<tr>
                    <td><small>${dateStr}<br><span class="text-muted">${timeStr}</span></small></td>
                    <td><strong>${d.user_name}</strong><br><small class="text-muted">${d.user_id}</small></td>
                    <td>${actionBadge}</td>
                    <td><small>${d.details || '-'}</small></td>
                </tr>`;
            }).join('');

            // Pagination info
            const total = result.count || data.length;
            const start = page * staffActivityLimit + 1;
            const end = Math.min((page + 1) * staffActivityLimit, total);
            document.getElementById('staff-activity-pagination-info').textContent = `Showing ${start}-${end} of ${total}`;

            // Pagination buttons
            const totalPages = Math.ceil(total / staffActivityLimit);
            const paginationEl = document.getElementById('staff-activity-pagination');
            let paginationHtml = '';
            if (page > 0) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadStaffActivityLogs(${page - 1}); return false;">Prev</a></li>`;
            }
            for (let i = 0; i < totalPages && i < 5; i++) {
                const startPage = Math.max(0, page - 2);
                const pageNum = startPage + i;
                if (pageNum >= totalPages) break;
                paginationHtml += `<li class="page-item ${pageNum === page ? 'active' : ''}"><a class="page-link" href="#" onclick="loadStaffActivityLogs(${pageNum}); return false;">${pageNum + 1}</a></li>`;
            }
            if (page < totalPages - 1) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadStaffActivityLogs(${page + 1}); return false;">Next</a></li>`;
            }
            paginationEl.innerHTML = paginationHtml;

        } catch (error) {
            console.error('Load staff activity log error:', error);
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-danger py-4"><i class="fas fa-exclamation-triangle fa-2x mb-2"></i><p class="mb-0">Gagal memuat data</p></td></tr>';
        }
    };

    async function loadStaffActivitySummary() {
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch('/api/logs/summary?days=7', {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) return;

            const result = await response.json();
            const data = result.data || {};

            document.getElementById('staff-activity-total').textContent = data.total_activities || 0;
            document.getElementById('staff-activity-users').textContent = data.unique_users || 0;

            // Top users
            const topUsersEl = document.getElementById('staff-activity-top-users');
            if (data.most_active_users && data.most_active_users.length > 0) {
                topUsersEl.innerHTML = data.most_active_users.slice(0, 5).map(u => `
                    <div class="d-flex justify-content-between small mb-1">
                        <span>${u.user_name}</span>
                        <span class="badge badge-primary">${u.action_count}</span>
                    </div>
                `).join('');
            } else {
                topUsersEl.innerHTML = '<p class="text-muted small mb-0">No data</p>';
            }
        } catch (error) {
            console.error('Load staff activity summary error:', error);
        }
    }

    async function loadStaffActivityFilters() {
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');

            // Load unique actions
            const actionsResponse = await fetch('/api/logs/actions', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (actionsResponse.ok) {
                const actionsData = await actionsResponse.json();
                const actionSelect = document.getElementById('staff-activity-action-filter');
                const currentAction = actionSelect.value;
                actionSelect.innerHTML = '<option value="">Semua Aksi</option>';
                (actionsData.data || []).forEach(a => {
                    actionSelect.innerHTML += `<option value="${a}" ${a === currentAction ? 'selected' : ''}>${a}</option>`;
                });
            }

            // Load unique users from logs
            const logsResponse = await fetch('/api/logs?limit=1000', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (logsResponse.ok) {
                const logsData = await logsResponse.json();
                const users = [...new Set((logsData.data || []).map(l => l.user_id))];
                const userNames = {};
                (logsData.data || []).forEach(l => { userNames[l.user_id] = l.user_name; });

                const userSelect = document.getElementById('staff-activity-user-filter');
                const currentUser = userSelect.value;
                userSelect.innerHTML = '<option value="">Semua Staff</option>';
                users.forEach(uid => {
                    userSelect.innerHTML += `<option value="${uid}" ${uid === currentUser ? 'selected' : ''}>${userNames[uid] || uid}</option>`;
                });
            }
        } catch (error) {
            console.error('Load staff activity filters error:', error);
        }
    }

    // ============================================
    // Patient Activity Functions
    // ============================================
    let patientActivityPage = 0;
    const patientActivityLimit = 50;
    let patientActivitySearchTimeout = null;

    function escapePatientActivityHtml(value) {
        const div = document.createElement('div');
        div.textContent = value == null ? '' : String(value);
        return div.innerHTML;
    }

    window.showPatientActivityPage = async function() {
        await window.staffPageRegistry?.ensureLoaded('patient-activity');
        if (typeof window.updateStaffPageRoute === 'function') {
            window.updateStaffPageRoute('patient-activity', 'nav-patient-activity');
        }
        document.documentElement.classList.remove('kantor-saya-active');
        document.body.classList.remove('kantor-saya-active');
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';

        // Hide all pages
        hideLegacyStaffPages();

        // Show patient activity page
        document.getElementById('patient-activity-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        const patientActivityNav = document.getElementById('nav-patient-activity');
        if (patientActivityNav && !patientActivityNav.classList.contains('sidebar-widgetized')) {
            patientActivityNav.removeAttribute('hidden');
            patientActivityNav.classList.remove('d-none');
        }
        patientActivityNav?.querySelector('.nav-link')?.classList.add('active');

        const titleEl = document.getElementById('page-title');
        if (titleEl) {
            titleEl.textContent = 'Aktivitas Pasien';
        }
        window.dispatchStaffPageChanged?.('patient-activity');

        // Set default date range (last 30 days)
        const today = new Date();
        const thirtyDaysAgo = new Date(today);
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        document.getElementById('pa-filter-from').value = formatDateLocal(thirtyDaysAgo);
        document.getElementById('pa-filter-to').value = formatDateLocal(today);

        // Load data
        loadPatientActivity();
    };

    window.debouncePatientActivitySearch = function() {
        clearTimeout(patientActivitySearchTimeout);
        patientActivitySearchTimeout = setTimeout(() => loadPatientActivity(), 500);
    };

    window.loadPatientActivity = async function(page = 0) {
        patientActivityPage = page;
        const tbody = document.getElementById('patient-activity-body');

        tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4"><i class="fas fa-spinner fa-spin fa-2x mb-2"></i><p class="mb-0">Memuat data...</p></td></tr>';

        try {
            const token = typeof getAuthToken === 'function' ? getAuthToken() : '';
            const typeFilter = document.getElementById('pa-filter-type')?.value || '';
            const fromDate = document.getElementById('pa-filter-from')?.value || '';
            const toDate = document.getElementById('pa-filter-to')?.value || '';
            const search = document.getElementById('pa-filter-search')?.value || '';

            let url = `/api/patient-activity?limit=${patientActivityLimit}&offset=${page * patientActivityLimit}`;
            if (typeFilter) url += `&type=${encodeURIComponent(typeFilter)}`;
            if (fromDate) url += `&from=${fromDate}`;
            if (toDate) url += `&to=${toDate}`;
            if (search) url += `&search=${encodeURIComponent(search)}`;

            const response = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to load patient activity');

            const result = await response.json();
            const data = result.data || [];
            const stats = result.stats || {};

            // Update stats
            document.getElementById('pa-stat-appointments').textContent = stats.appointments || 0;
            document.getElementById('pa-stat-intakes').textContent = stats.intakes || 0;
            document.getElementById('pa-stat-registrations').textContent = stats.registrations || 0;
            document.getElementById('pa-stat-total-patients').textContent = stats.totalPatients || 0;
            document.getElementById('pa-stat-logins').textContent = stats.logins || 0;
            document.getElementById('pa-stat-page-views').textContent = stats.pageViews || 0;
            document.getElementById('pa-stat-payments').textContent = stats.payments || 0;
            document.getElementById('pa-stat-community-chats').textContent = stats.communityChats || 0;
            document.getElementById('pa-stat-bug-reports').textContent = stats.bugReports || 0;
            document.getElementById('pa-stat-support-chats').textContent = stats.supportChats || 0;
            document.getElementById('pa-stat-doctor-questions').textContent = stats.doctorQuestions || 0;
            document.getElementById('pa-stat-tool-usage').textContent = stats.toolUsage || 0;
            document.getElementById('pa-stat-my-corner').textContent = stats.myCorner || 0;

            if (data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4"><i class="fas fa-inbox fa-2x mb-2"></i><p class="mb-0">Tidak ada aktivitas pasien</p></td></tr>';
                document.getElementById('patient-activity-pagination-info').textContent = 'No data';
                document.getElementById('patient-activity-pagination').innerHTML = '';
                return;
            }

            tbody.innerHTML = data.map(d => {
                const date = new Date(d.timestamp);
                const dateStr = DibyaDateTime.date(date, { day: '2-digit', month: 'short', year: 'numeric' });
                const timeStr = DibyaDateTime.time(date, { hour: '2-digit', minute: '2-digit' });

                let typeBadge = '<span class="badge badge-secondary">' + escapePatientActivityHtml(d.type || '-') + '</span>';
                if (d.type === 'booking') {
                    typeBadge = '<span class="badge badge-info"><i class="fas fa-calendar-check mr-1"></i>Booking</span>';
                } else if (d.type === 'intake') {
                    typeBadge = '<span class="badge badge-success"><i class="fas fa-file-medical mr-1"></i>Intake</span>';
                } else if (d.type === 'registration') {
                    typeBadge = '<span class="badge badge-warning"><i class="fas fa-user-plus mr-1"></i>Registrasi</span>';
                } else if (d.type === 'login') {
                    typeBadge = '<span class="badge badge-secondary"><i class="fas fa-sign-in-alt mr-1"></i>Login</span>';
                } else if (d.type === 'view_halaman') {
                    typeBadge = '<span class="badge badge-dark"><i class="fas fa-eye mr-1"></i>Page View</span>';
                } else if (d.type === 'tool_pasien') {
                    typeBadge = '<span class="badge badge-secondary"><i class="fas fa-tools mr-1"></i>Tool Pasien</span>';
                } else if (d.type === 'ruang_saya') {
                    typeBadge = '<span class="badge badge-info"><i class="fas fa-door-open mr-1"></i>Ruang Saya</span>';
                } else if (d.type === 'pembayaran') {
                    typeBadge = '<span class="badge badge-danger"><i class="fas fa-credit-card mr-1"></i>Pembayaran</span>';
                } else if (d.type === 'community_chat') {
                    typeBadge = '<span class="badge badge-info"><i class="fas fa-comments mr-1"></i>Chat Komunitas</span>';
                } else if (d.type === 'bug_report') {
                    typeBadge = '<span class="badge badge-danger"><i class="fas fa-bug mr-1"></i>Bug/Error</span>';
                } else if (d.type === 'support_chat') {
                    typeBadge = '<span class="badge badge-success"><i class="fas fa-headset mr-1"></i>Support Chat</span>';
                } else if (d.type === 'tanya_dokter') {
                    typeBadge = '<span class="badge badge-primary"><i class="fas fa-user-md mr-1"></i>Tanya Dokter</span>';
                }

                const patientName = escapePatientActivityHtml(d.patient_name || '-');
                const patientMeta = escapePatientActivityHtml(d.patient_email || d.patient_phone || '-');
                const details = escapePatientActivityHtml(d.details || '-');

                return `<tr>
                    <td><small>${dateStr}<br><span class="text-muted">${timeStr}</span></small></td>
                    <td><strong>${patientName}</strong><br><small class="text-muted">${patientMeta}</small></td>
                    <td>${typeBadge}</td>
                    <td><small>${details}</small></td>
                </tr>`;
            }).join('');

            // Pagination info
            const total = result.count || data.length;
            const start = page * patientActivityLimit + 1;
            const end = Math.min((page + 1) * patientActivityLimit, total);
            document.getElementById('patient-activity-pagination-info').textContent = `Showing ${start}-${end} of ${total}`;

            // Pagination buttons
            const totalPages = Math.ceil(total / patientActivityLimit);
            const paginationEl = document.getElementById('patient-activity-pagination');
            let paginationHtml = '';
            if (page > 0) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadPatientActivity(${page - 1}); return false;">Prev</a></li>`;
            }
            for (let i = 0; i < totalPages && i < 5; i++) {
                const startPage = Math.max(0, page - 2);
                const pageNum = startPage + i;
                if (pageNum >= totalPages) break;
                paginationHtml += `<li class="page-item ${pageNum === page ? 'active' : ''}"><a class="page-link" href="#" onclick="loadPatientActivity(${pageNum}); return false;">${pageNum + 1}</a></li>`;
            }
            if (page < totalPages - 1) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadPatientActivity(${page + 1}); return false;">Next</a></li>`;
            }
            paginationEl.innerHTML = paginationHtml;

        } catch (error) {
            console.error('Load patient activity error:', error);
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-danger py-4"><i class="fas fa-exclamation-triangle fa-2x mb-2"></i><p class="mb-0">Gagal memuat data</p></td></tr>';
        }
    };

    // ============================================
    // Guest / Demo Activity Functions
    // ============================================
    let guestActivityPage = 0;
    const guestActivityLimit = 50;
    let guestActivitySearchTimeout = null;

    function escapeGuestActivityHtml(value) {
        const div = document.createElement('div');
        div.textContent = value == null ? '' : String(value);
        return div.innerHTML;
    }

    function formatGuestActivityType(type) {
        const badges = {
            guest_start: '<span class="badge badge-info"><i class="fas fa-play mr-1"></i>Mulai Demo</span>',
            page_view: '<span class="badge badge-dark"><i class="fas fa-eye mr-1"></i>Page View</span>',
            demo_navigation: '<span class="badge badge-success"><i class="fas fa-compass mr-1"></i>Navigasi</span>',
            upgrade_prompt: '<span class="badge badge-warning"><i class="fas fa-lock mr-1"></i>Prompt Login</span>',
            login_redirect: '<span class="badge badge-primary"><i class="fas fa-right-to-bracket mr-1"></i>Masuk / Daftar</span>'
        };
        return badges[type] || '<span class="badge badge-secondary">' + escapeGuestActivityHtml(type || '-') + '</span>';
    }

    window.showGuestActivityPage = function() {
        if (typeof window.updateStaffPageRoute === 'function') {
            window.updateStaffPageRoute('guest-activity', 'nav-guest-activity');
        }
        document.documentElement.classList.remove('kantor-saya-active');
        document.body.classList.remove('kantor-saya-active');
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';

        hideLegacyStaffPages();
        document.getElementById('guest-activity-page')?.classList.remove('d-none');

        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        const guestActivityNav = document.getElementById('nav-guest-activity');
        if (guestActivityNav && !guestActivityNav.classList.contains('sidebar-widgetized')) {
            guestActivityNav.removeAttribute('hidden');
            guestActivityNav.classList.remove('d-none');
        }
        guestActivityNav?.querySelector('.nav-link')?.classList.add('active');

        const titleEl = document.getElementById('page-title');
        if (titleEl) {
            titleEl.textContent = 'Aktivitas Demo';
        }
        window.dispatchStaffPageChanged?.('guest-activity');

        const today = new Date();
        const thirtyDaysAgo = new Date(today);
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        const fromEl = document.getElementById('ga-filter-from');
        const toEl = document.getElementById('ga-filter-to');
        if (fromEl && !fromEl.value) fromEl.value = formatDateLocal(thirtyDaysAgo);
        if (toEl && !toEl.value) toEl.value = formatDateLocal(today);

        loadGuestActivity();
    };

    window.debounceGuestActivitySearch = function() {
        clearTimeout(guestActivitySearchTimeout);
        guestActivitySearchTimeout = setTimeout(() => loadGuestActivity(), 500);
    };

    window.loadGuestActivity = async function(page = 0) {
        guestActivityPage = page;
        const tbody = document.getElementById('guest-activity-body');
        if (!tbody) return;

        tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4"><i class="fas fa-spinner fa-spin fa-2x mb-2"></i><p class="mb-0">Memuat data...</p></td></tr>';

        try {
            const token = typeof getAuthToken === 'function' ? getAuthToken() : '';
            const typeFilter = document.getElementById('ga-filter-type')?.value || '';
            const fromDate = document.getElementById('ga-filter-from')?.value || '';
            const toDate = document.getElementById('ga-filter-to')?.value || '';
            const search = document.getElementById('ga-filter-search')?.value || '';

            let url = `/api/guest-activity?limit=${guestActivityLimit}&offset=${page * guestActivityLimit}`;
            if (typeFilter) url += `&type=${encodeURIComponent(typeFilter)}`;
            if (fromDate) url += `&from=${fromDate}`;
            if (toDate) url += `&to=${toDate}`;
            if (search) url += `&search=${encodeURIComponent(search)}`;

            const response = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!response.ok) throw new Error('Failed to load guest activity');

            const result = await response.json();
            const data = result.data || [];
            const stats = result.stats || {};

            document.getElementById('ga-stat-sessions-today').textContent = stats.sessionsToday || 0;
            document.getElementById('ga-stat-sessions').textContent = stats.sessions || 0;
            document.getElementById('ga-stat-page-views').textContent = stats.pageViews || 0;
            document.getElementById('ga-stat-upgrade-prompts').textContent = stats.upgradePrompts || 0;

            if (data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4"><i class="fas fa-inbox fa-2x mb-2"></i><p class="mb-0">Belum ada aktivitas guest/demo</p></td></tr>';
                document.getElementById('guest-activity-pagination-info').textContent = 'No data';
                document.getElementById('guest-activity-pagination').innerHTML = '';
                return;
            }

            tbody.innerHTML = data.map(d => {
                const date = new Date(d.timestamp);
                const dateStr = DibyaDateTime.date(date, { day: '2-digit', month: 'short', year: 'numeric' });
                const timeStr = DibyaDateTime.time(date, { hour: '2-digit', minute: '2-digit' });
                const session = escapeGuestActivityHtml(d.session_id || '-');
                const shortSession = session.length > 18 ? session.slice(0, 18) + '...' : session;
                const path = escapeGuestActivityHtml(d.page_path || '-');
                const title = escapeGuestActivityHtml(d.page_title || 'Demo portal');
                const details = escapeGuestActivityHtml(d.details || '-');
                const userAgent = escapeGuestActivityHtml(d.user_agent || '-');
                return `<tr>
                    <td><small>${dateStr}<br><span class="text-muted">${timeStr}</span></small></td>
                    <td><strong title="${session}">${shortSession}</strong><br><small class="text-muted">${escapeGuestActivityHtml(d.ip_address || '-')}</small></td>
                    <td>${formatGuestActivityType(d.type)}</td>
                    <td><small><strong>${title}</strong><br><span class="text-muted">${path}</span><br>${details}<br><span class="text-muted" title="${userAgent}">${userAgent}</span></small></td>
                </tr>`;
            }).join('');

            const total = result.count || data.length;
            const start = page * guestActivityLimit + 1;
            const end = Math.min((page + 1) * guestActivityLimit, total);
            document.getElementById('guest-activity-pagination-info').textContent = `Showing ${start}-${end} of ${total}`;

            const totalPages = Math.ceil(total / guestActivityLimit);
            const paginationEl = document.getElementById('guest-activity-pagination');
            let paginationHtml = '';
            if (page > 0) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadGuestActivity(${page - 1}); return false;">Prev</a></li>`;
            }
            for (let i = 0; i < totalPages && i < 5; i++) {
                const startPage = Math.max(0, page - 2);
                const pageNum = startPage + i;
                if (pageNum >= totalPages) break;
                paginationHtml += `<li class="page-item ${pageNum === page ? 'active' : ''}"><a class="page-link" href="#" onclick="loadGuestActivity(${pageNum}); return false;">${pageNum + 1}</a></li>`;
            }
            if (page < totalPages - 1) {
                paginationHtml += `<li class="page-item"><a class="page-link" href="#" onclick="loadGuestActivity(${page + 1}); return false;">Next</a></li>`;
            }
            paginationEl.innerHTML = paginationHtml;
        } catch (error) {
            console.error('Load guest activity error:', error);
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-danger py-4"><i class="fas fa-exclamation-triangle fa-2x mb-2"></i><p class="mb-0">Gagal memuat data</p></td></tr>';
        }
    };

    // ============================================
    // Patient Activity Statistics
    // ============================================
    let paStatsLoaded = false;

    window.togglePatientStats = function() {
        const body = document.getElementById('pa-stats-body');
        const icon = document.getElementById('pa-stats-toggle-icon');
        if (body.style.display === 'none') {
            body.style.display = '';
            icon.className = 'fas fa-chevron-up';
            if (!paStatsLoaded) loadPatientStats();
        } else {
            body.style.display = 'none';
            icon.className = 'fas fa-chevron-down';
        }
    };

    window.loadPatientStats = async function() {
        const content = document.getElementById('pa-stats-content');
        content.innerHTML = '<div class="text-center py-4 w-100 text-muted"><i class="fas fa-spinner fa-spin fa-lg"></i><p class="mb-0 mt-2">Memuat statistik...</p></div>';

        try {
            const token = typeof getAuthToken === 'function' ? getAuthToken() : '';
            const response = await fetch('/api/patient-activity/stats?days=30', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!response.ok) throw new Error('Failed to load stats');
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Error');

            paStatsLoaded = true;
            document.getElementById('pa-stats-period').textContent = result.days + ' hari terakhir';

            // Event type labels
            const eventLabels = {
                login: 'Login',
                view_halaman: 'Page View',
                tool_pasien: 'Tool Pasien',
                ruang_saya: 'Ruang Saya',
                booking: 'Booking',
                pembayaran: 'Pembayaran',
                community_chat: 'Chat Komunitas',
                bug_report: 'Bug/Error',
                support_chat: 'Support Chat',
                tanya_dokter: 'Tanya Dokter'
            };

            const eventIcons = {
                login: 'fas fa-sign-in-alt text-secondary',
                view_halaman: 'fas fa-eye text-dark',
                tool_pasien: 'fas fa-tools text-secondary',
                ruang_saya: 'fas fa-door-open text-info',
                booking: 'fas fa-calendar-check text-info',
                pembayaran: 'fas fa-credit-card text-danger',
                community_chat: 'fas fa-comments text-info',
                bug_report: 'fas fa-bug text-danger',
                support_chat: 'fas fa-headset text-success',
                tanya_dokter: 'fas fa-user-md text-primary'
            };

            // Build HTML for all stats panels
            let html = '';

            // --- Column 1: Top Pages + Event Breakdown ---
            html += '<div class="col-lg-4 col-12 mb-3">';

            // Top Pages
            html += '<h6 class="font-weight-bold"><i class="fas fa-file-alt mr-1 text-primary"></i> Halaman Terpopuler</h6>';
            if (result.topPages && result.topPages.length > 0) {
                html += '<table class="table table-sm table-borderless mb-3"><tbody>';
                const maxViews = result.topPages[0].views;
                result.topPages.forEach(function(p, i) {
                    const pct = Math.round((p.views / maxViews) * 100);
                    html += '<tr>' +
                        '<td class="py-1" style="width:20px;"><small class="text-muted">' + (i + 1) + '.</small></td>' +
                        '<td class="py-1"><small>' + escapePatientActivityHtml(p.page_name || '-') + '</small>' +
                        '<div class="progress" style="height:4px;"><div class="progress-bar bg-primary" style="width:' + pct + '%"></div></div></td>' +
                        '<td class="py-1 text-right" style="width:40px;"><strong>' + p.views + '</strong></td>' +
                        '</tr>';
                });
                html += '</tbody></table>';
            } else {
                html += '<p class="text-muted small">Belum ada data page view</p>';
            }

            // Event Breakdown
            html += '<h6 class="font-weight-bold mt-3"><i class="fas fa-chart-pie mr-1 text-success"></i> Breakdown Event</h6>';
            if (result.eventBreakdown && result.eventBreakdown.length > 0) {
                var totalEvents = result.eventBreakdown.reduce(function(s, e) { return s + e.count; }, 0);
                html += '<table class="table table-sm table-borderless mb-0"><tbody>';
                result.eventBreakdown.forEach(function(e) {
                    var pct = totalEvents > 0 ? Math.round((e.count / totalEvents) * 100) : 0;
                    var icon = eventIcons[e.event_type] || 'fas fa-circle text-muted';
                    var label = eventLabels[e.event_type] || e.event_type;
                    html += '<tr>' +
                        '<td class="py-1"><i class="' + icon + ' mr-1"></i><small>' + escapePatientActivityHtml(label) + '</small></td>' +
                        '<td class="py-1 text-right"><strong>' + e.count + '</strong> <small class="text-muted">(' + pct + '%)</small></td>' +
                        '</tr>';
                });
                html += '<tr class="border-top"><td class="py-1"><small class="font-weight-bold">Total</small></td><td class="py-1 text-right"><strong>' + totalEvents + '</strong></td></tr>';
                html += '</tbody></table>';
            } else {
                html += '<p class="text-muted small">Belum ada data</p>';
            }

            html += '<h6 class="font-weight-bold mt-3"><i class="fas fa-layer-group mr-1 text-primary"></i> Interaksi Fitur</h6>';
            if (result.featureBreakdown && result.featureBreakdown.length > 0) {
                var totalFeatures = result.featureBreakdown.reduce(function(s, e) { return s + e.count; }, 0);
                html += '<table class="table table-sm table-borderless mb-0"><tbody>';
                result.featureBreakdown.forEach(function(e) {
                    var pct = totalFeatures > 0 ? Math.round((e.count / totalFeatures) * 100) : 0;
                    var icon = eventIcons[e.feature_type] || 'fas fa-circle text-muted';
                    var label = eventLabels[e.feature_type] || e.feature_type;
                    html += '<tr>' +
                        '<td class="py-1"><i class="' + icon + ' mr-1"></i><small>' + escapePatientActivityHtml(label) + '</small></td>' +
                        '<td class="py-1 text-right"><strong>' + e.count + '</strong> <small class="text-muted">(' + pct + '%)</small></td>' +
                        '</tr>';
                });
                html += '</tbody></table>';
            } else {
                html += '<p class="text-muted small">Belum ada interaksi fitur tambahan</p>';
            }

            html += '</div>';

            // --- Column 2: Login Trend ---
            html += '<div class="col-lg-4 col-12 mb-3">';
            html += '<h6 class="font-weight-bold"><i class="fas fa-chart-line mr-1 text-info"></i> Tren Login Harian</h6>';
            if (result.loginTrend && result.loginTrend.length > 0) {
                var maxLogin = Math.max.apply(null, result.loginTrend.map(function(d) { return d.count; }));
                html += '<div style="max-height:280px; overflow-y:auto;">';
                html += '<table class="table table-sm table-borderless mb-0"><tbody>';
                result.loginTrend.forEach(function(d) {
                    var dt = new Date(d.date);
                    var dayStr = DibyaDateTime.date(dt, { weekday: 'short', day: '2-digit', month: 'short' });
                    var pct = maxLogin > 0 ? Math.round((d.count / maxLogin) * 100) : 0;
                    html += '<tr>' +
                        '<td class="py-1" style="width:100px;"><small>' + dayStr + '</small></td>' +
                        '<td class="py-1"><div class="progress" style="height:14px;"><div class="progress-bar bg-info" style="width:' + pct + '%; font-size:10px; line-height:14px;">' + (pct > 20 ? d.count : '') + '</div></div></td>' +
                        '<td class="py-1 text-right" style="width:30px;"><strong>' + d.count + '</strong></td>' +
                        '</tr>';
                });
                html += '</tbody></table></div>';
            } else {
                html += '<p class="text-muted small">Belum ada data login</p>';
            }

            // Hourly Pattern
            html += '<h6 class="font-weight-bold mt-3"><i class="fas fa-clock mr-1 text-warning"></i> Jam Aktif</h6>';
            if (result.hourlyPattern && result.hourlyPattern.length > 0) {
                var maxHour = Math.max.apply(null, result.hourlyPattern.map(function(h) { return h.count; }));
                html += '<div style="display:flex; align-items:flex-end; gap:2px; height:60px; margin-bottom:4px;">';
                for (var h = 0; h < 24; h++) {
                    var found = result.hourlyPattern.find(function(x) { return x.hour === h; });
                    var cnt = found ? found.count : 0;
                    var barH = maxHour > 0 ? Math.max(2, Math.round((cnt / maxHour) * 55)) : 2;
                    var color = cnt === maxHour && cnt > 0 ? '#28a745' : (cnt > 0 ? '#17a2b8' : '#e9ecef');
                    html += '<div title="' + String(h).padStart(2, '0') + ':00 - ' + cnt + ' event" style="flex:1; height:' + barH + 'px; background:' + color + '; border-radius:2px 2px 0 0;"></div>';
                }
                html += '</div>';
                html += '<div style="display:flex; justify-content:space-between;"><small class="text-muted">00</small><small class="text-muted">06</small><small class="text-muted">12</small><small class="text-muted">18</small><small class="text-muted">23</small></div>';
            } else {
                html += '<p class="text-muted small">Belum ada data</p>';
            }

            html += '</div>';

            // --- Column 3: Top Active Patients ---
            html += '<div class="col-lg-4 col-12 mb-3">';
            html += '<h6 class="font-weight-bold"><i class="fas fa-users mr-1 text-purple"></i> Pasien Paling Aktif</h6>';
            if (result.topPatients && result.topPatients.length > 0) {
                html += '<table class="table table-sm table-hover mb-0"><thead><tr>' +
                    '<th class="py-1"><small>Pasien</small></th>' +
                    '<th class="py-1 text-center" title="Login"><small><i class="fas fa-sign-in-alt"></i></small></th>' +
                    '<th class="py-1 text-center" title="Page View"><small><i class="fas fa-eye"></i></small></th>' +
                    '<th class="py-1 text-center" title="Booking"><small><i class="fas fa-calendar-check"></i></small></th>' +
                    '<th class="py-1 text-center" title="Bayar"><small><i class="fas fa-credit-card"></i></small></th>' +
                    '<th class="py-1 text-right"><small>Total</small></th>' +
                    '</tr></thead><tbody>';
                result.topPatients.forEach(function(pt) {
                    var name = pt.full_name || pt.patient_id;
                    html += '<tr>' +
                        '<td class="py-1"><small>' + name + '</small></td>' +
                        '<td class="py-1 text-center"><small>' + (pt.logins || 0) + '</small></td>' +
                        '<td class="py-1 text-center"><small>' + (pt.page_views || 0) + '</small></td>' +
                        '<td class="py-1 text-center"><small>' + (pt.bookings || 0) + '</small></td>' +
                        '<td class="py-1 text-center"><small>' + (pt.payments || 0) + '</small></td>' +
                        '<td class="py-1 text-right"><strong>' + pt.total_events + '</strong></td>' +
                        '</tr>';
                });
                html += '</tbody></table>';
            } else {
                html += '<p class="text-muted small">Belum ada data</p>';
            }
            html += '</div>';

            content.innerHTML = html;

        } catch (error) {
            console.error('Load patient stats error:', error);
            content.innerHTML = '<div class="text-center py-4 w-100 text-danger"><i class="fas fa-exclamation-triangle fa-lg"></i><p class="mb-0 mt-2">Gagal memuat statistik</p></div>';
        }
    };

    // ============================================
    // Supplier Management Functions
    // ============================================
    let suppliersCache = [];

    async function loadSuppliers() {
        const tbody = document.getElementById('kelola-supplier-list-body');
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch('/api/suppliers?active=true', {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to load suppliers');

            const data = await response.json();
            suppliersCache = data.data || [];

            if (suppliersCache.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted">Belum ada supplier</td></tr>';
                return;
            }

            tbody.innerHTML = suppliersCache.map((s, i) => `
                <tr>
                    <td><code>${s.code}</code></td>
                    <td>${s.name}</td>
                    <td>${s.phone || '-'}</td>
                    <td>${s.address || '-'}</td>
                    <td class="text-center">
                        ${hasPatientToolsPermission('suppliers.edit') ? `<button class="btn btn-xs btn-warning" onclick="editSupplier(${s.id})" title="Edit">
                            <i class="fas fa-edit"></i>
                        </button>` : ''}
                        ${hasPatientToolsPermission('suppliers.delete') ? `<button class="btn btn-xs btn-danger" onclick="deleteSupplier(${s.id})" title="Hapus">
                            <i class="fas fa-trash"></i>
                        </button>` : ''}
                    </td>
                </tr>
            `).join('');
        } catch (error) {
            console.error('Load suppliers error:', error);
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-danger">Gagal memuat data</td></tr>';
        }
    }

    window.resetSupplierForm = function() {
        document.getElementById('kelola-supplier-id').value = '';
        document.getElementById('kelola-supplier-name').value = '';
        document.getElementById('kelola-supplier-phone').value = '';
        document.getElementById('kelola-supplier-address').value = '';
        document.querySelector('#kelola-supplier-form button[type="submit"]').innerHTML = '<i class="fas fa-plus mr-1"></i>Tambah';
    };

    window.editSupplier = function(id) {
        if (!hasPatientToolsPermission('suppliers.edit')) return;
        const supplier = suppliersCache.find(s => s.id === id);
        if (!supplier) return;

        document.getElementById('kelola-supplier-id').value = supplier.id;
        document.getElementById('kelola-supplier-name').value = supplier.name;
        document.getElementById('kelola-supplier-phone').value = supplier.phone || '';
        document.getElementById('kelola-supplier-address').value = supplier.address || '';
        document.querySelector('#kelola-supplier-form button[type="submit"]').innerHTML = '<i class="fas fa-save mr-1"></i>Update';
    };

    window.deleteSupplier = async function(id) {
        if (!hasPatientToolsPermission('suppliers.delete')) return;
        if (!confirm('Hapus supplier ini?')) return;

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            const response = await fetch(`/api/suppliers/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Gagal menghapus');

            showSuccess('Supplier berhasil dihapus');
            loadSuppliers();
        } catch (error) {
            showError('Error: ' + error.message);
        }
    };

    // Supplier form submit handler
    onPatientToolsReady(function() {
        const supplierForm = document.getElementById('kelola-supplier-form');
        if (supplierForm) {
            supplierForm.addEventListener('submit', async function(e) {
                e.preventDefault();

                const id = document.getElementById('kelola-supplier-id').value;
                const requiredPermission = id ? 'suppliers.edit' : 'suppliers.create';
                if (!hasPatientToolsPermission(requiredPermission)) return;
                const name = document.getElementById('kelola-supplier-name').value.trim();
                const phone = document.getElementById('kelola-supplier-phone').value.trim();
                const address = document.getElementById('kelola-supplier-address').value.trim();

                if (!name) {
                    showWarning('Nama supplier harus diisi');
                    return;
                }

                try {
                    const token = (window.getAuthToken ? window.getAuthToken() : '');
                    const method = id ? 'PUT' : 'POST';
                    const url = id ? `/api/suppliers/${id}` : '/api/suppliers';

                    const response = await fetch(url, {
                        method,
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${token}`
                        },
                        body: JSON.stringify({ name, phone, address })
                    });

                    if (!response.ok) throw new Error('Gagal menyimpan');

                    showSuccess(id ? 'Supplier berhasil diupdate' : 'Supplier berhasil ditambahkan');
                    resetSupplierForm();
                    loadSuppliers();
                } catch (error) {
                    showError('Error: ' + error.message);
                }
            });
        }
    });

    // ============================================
    // Purchase Stock (Tambah Stok) Functions
    // ============================================

    window.openPurchaseModal = async function(obatId, obatName, obatUnit) {
        if (!hasPatientToolsPermission('inventory.purchase')) return;
        // Set obat info
        document.getElementById('purchase-obat-id').value = obatId;
        document.getElementById('purchase-obat-name').value = obatName;

        // Set default date to today
        document.getElementById('purchase-date').value = formatDateLocal(new Date());

        // Clear other fields
        document.getElementById('purchase-supplier').value = '';
        document.getElementById('purchase-quantity').value = '';
        purchaseUnit = obatUnit || '';
        getPurchaseCostField()?.setValue(null);
        document.getElementById('purchase-total-cost').value = '';
        const readbackEl = document.getElementById('purchase-cost-readback');
        if (readbackEl) readbackEl.textContent = '';
        document.getElementById('purchase-expiry-date').value = '';
        document.getElementById('purchase-batch-number').value = '';
        document.getElementById('purchase-invoice').value = '';
        document.getElementById('purchase-notes').value = '';
        setupPurchaseStockExtras();
        setPurchaseNoExpiry(false);

        // Load suppliers for dropdown and existing batches
        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');

            // Load suppliers
            const suppliersRes = await fetch('/api/suppliers?active=true', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const suppliersData = await suppliersRes.json();

            const select = document.getElementById('purchase-supplier');
            select.innerHTML = '<option value="">-- Pilih Supplier --</option>';
            (suppliersData.data || []).forEach(s => {
                select.innerHTML += `<option value="${s.id}">${s.name}</option>`;
            });

            await loadPurchaseExistingBatches(obatId, token);
        } catch (error) {
            console.error('Load data error:', error);
            document.getElementById('existing-batches-container').innerHTML = '<p class="text-danger small mb-0">Gagal memuat data</p>';
        }

        $('#purchaseStockModal').modal('show');
    };

    // "Tidak ada tanggal" and "Simpan & tambah batch lain" are added here: index-adminlte.html has a byte budget.
    function setupPurchaseStockExtras() {
        const expiryInput = document.getElementById('purchase-expiry-date');
        if (expiryInput && !document.getElementById('purchase-no-expiry')) {
            const label = expiryInput.closest('.form-group')?.querySelector('label');
            if (label) label.innerHTML = 'Tanggal Kadaluarsa <span class="text-danger">*</span>';
            expiryInput.insertAdjacentHTML('afterend',
                '<div class="custom-control custom-checkbox mt-1"><input type="checkbox" class="custom-control-input" id="purchase-no-expiry">' +
                '<label class="custom-control-label small" for="purchase-no-expiry">Tidak ada tanggal</label></div>');
            document.getElementById('purchase-no-expiry').addEventListener('change', function() {
                setPurchaseNoExpiry(this.checked);
            });
        }
        const submitBtn = document.getElementById('purchase-submit-btn');
        if (submitBtn && !document.getElementById('purchase-submit-more-btn')) {
            submitBtn.insertAdjacentHTML('beforebegin',
                '<button type="button" class="btn btn-outline-success" id="purchase-submit-more-btn" onclick="submitPurchaseStockAndAdd()">' +
                '<i class="fas fa-plus mr-1"></i>Simpan &amp; tambah batch lain</button>');
        }
    }

    function setPurchaseNoExpiry(checked) {
        const box = document.getElementById('purchase-no-expiry');
        const expiryInput = document.getElementById('purchase-expiry-date');
        if (box) box.checked = checked;
        if (expiryInput) {
            expiryInput.disabled = checked;
            if (checked) expiryInput.value = '';
        }
    }

    // ============================================
    // Purchase price field, batch table and batch price correction: start
    // Price rules live in scripts/rupiah-input.js (window.RupiahInput).
    // ============================================

    let purchaseCostField = null;
    let purchaseUnit = '';
    let purchaseBatches = new Map();
    let correctionCostField = null;
    let correctionBatch = null;
    let correctionPreview = null; // { cost, data } of the price now in the field
    let correctionSeq = 0; // a preview answer for an older value is dropped
    let correctionTimer = null;
    let correctionSubmitting = false;

    const purchaseAuthHeaders = () => ({ 'Authorization': `Bearer ${window.getAuthToken ? window.getAuthToken() : ''}` });
    // Old batch prices may carry decimals (5,65): show them as they are.
    const purchaseRupiahExact = (value) => `Rp${Number(value).toLocaleString('id-ID', { maximumFractionDigits: 2 })}`;
    const purchaseRupiahWhole = (value) => `Rp${Math.round(value).toLocaleString('id-ID')}`;

    // attach() must run once per element; the field is reset with setValue(null), never input.value.
    function getPurchaseCostField() {
        if (purchaseCostField) return purchaseCostField;
        const input = document.getElementById('purchase-cost-price');
        const warningEl = document.getElementById('purchase-cost-warning');
        if (!input || !warningEl || !window.RupiahInput) return null;
        purchaseCostField = window.RupiahInput.attach(input, { warningEl, onChange: updatePurchaseTotal });
        return purchaseCostField;
    }

    function updatePurchaseTotal() {
        const field = getPurchaseCostField();
        if (!field) return;
        const price = field.getValue();
        const quantity = Math.max(parseInt(document.getElementById('purchase-quantity').value, 10) || 0, 0);
        document.getElementById('purchase-total-cost').value =
            price && quantity ? `Rp${window.RupiahInput.formatDigits(String(price * quantity))}` : '';
        document.getElementById('purchase-cost-readback').textContent =
            window.RupiahInput.readback(price, quantity, purchaseUnit);
    }

    onPatientToolsReady(function() {
        getPurchaseCostField();
        document.getElementById('purchase-quantity')?.addEventListener('input', updatePurchaseTotal);
    });

    // Without the list the table still works: the server refuses a second pending request.
    async function loadPendingCorrections() {
        try {
            const res = await fetch('/api/inventory/cost-corrections?status=pending&limit=200', { headers: purchaseAuthHeaders() });
            const body = await res.json();
            return new Map((body.data || []).map(row => [String(row.batch_id), row]));
        } catch (error) {
            console.error('Load pending cost corrections error:', error);
            return new Map();
        }
    }

    function batchCorrectionCell(batch, request) {
        const id = escapeHtmlSafe(String(batch.id));
        if (!request) {
            return `<button type="button" class="btn btn-xs btn-outline-warning batch-correct-btn" data-batch-id="${id}">Koreksi harga</button>`;
        }
        const mine = String(request.requested_by_id) === String(window.currentStaffUser?.id);
        const cancel = mine
            ? ` <button type="button" class="btn btn-xs btn-outline-secondary batch-cancel-btn" data-batch-id="${id}" data-correction-id="${escapeHtmlSafe(String(request.id))}">Batalkan</button>`
            : '';
        return `<span class="badge badge-warning">Koreksi menunggu</span>${cancel}`;
    }

    async function loadPurchaseExistingBatches(obatId, token) {
        const batchesContainer = document.getElementById('existing-batches-container');
        batchesContainer.innerHTML = '<p class="text-muted small mb-0">Memuat batch...</p>';

        const batchesRes = await fetch(`/api/inventory/batches/${obatId}?include_empty=true`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const batchesData = await batchesRes.json();
        const batches = batchesData.data || [];
        const canCorrect = hasPatientToolsPermission('inventory.purchase');
        const pending = canCorrect && batches.length ? await loadPendingCorrections() : new Map();
        // The modal may have been reopened for another drug while this was loading.
        if (document.getElementById('purchase-obat-id').value !== String(obatId)) return;
        purchaseBatches = new Map(batches.map(b => [String(b.id), b]));

        if (batches.length === 0) {
            batchesContainer.innerHTML = '<p class="text-muted small mb-0"><i class="fas fa-info-circle mr-1"></i>Belum ada batch tercatat untuk obat ini</p>';
            return;
        }
        let html = '<table class="table table-sm table-bordered mb-0"><thead class="bg-light"><tr><th>Batch</th><th>Supplier</th><th class="text-center">Sisa</th><th>Harga Beli</th><th>Kadaluarsa</th>' +
            (canCorrect ? '<th>Koreksi</th>' : '') + '</tr></thead><tbody>';
        batches.forEach(b => {
            const expDate = b.expiry_date ? DibyaDateTime.date(new Date(b.expiry_date)) : '-';
            const daysLeft = b.expiry_date ? Math.ceil((new Date(b.expiry_date) - new Date()) / (1000 * 60 * 60 * 24)) : null;
            let expBadge = '';
            if (daysLeft !== null) {
                if (daysLeft <= 0) expBadge = '<span class="badge badge-danger ml-1">Expired</span>';
                else if (daysLeft <= 30) expBadge = '<span class="badge badge-warning ml-1">' + daysLeft + ' hari</span>';
                else if (daysLeft <= 60) expBadge = '<span class="badge badge-info ml-1">' + daysLeft + ' hari</span>';
            }
            html += `<tr>
                <td><code>${escapeHtmlSafe(b.batch_number || '-')}</code></td>
                <td>${escapeHtmlSafe(b.supplier_name || '-')}</td>
                <td class="text-center"><strong>${escapeHtmlSafe(String(b.quantity_remaining))}</strong></td>
                <td>${escapeHtmlSafe(purchaseRupiahExact(b.cost_price))}</td>
                <td>${escapeHtmlSafe(expDate)}${expBadge}</td>
                ${canCorrect ? `<td class="text-nowrap">${batchCorrectionCell(b, pending.get(String(b.id)))}</td>` : ''}
            </tr>`;
        });
        batchesContainer.innerHTML = html + '</tbody></table>';
        batchesContainer.onclick = onBatchTableClick;
    }

    async function reloadPurchaseBatches() {
        const obatId = document.getElementById('purchase-obat-id').value;
        try {
            await loadPurchaseExistingBatches(obatId, window.getAuthToken ? window.getAuthToken() : '');
        } catch (error) {
            console.error('Reload batches error:', error);
            document.getElementById('existing-batches-container').innerHTML = '<p class="text-danger small mb-0">Gagal memuat data</p>';
        }
    }

    function onBatchTableClick(event) {
        const button = event.target.closest('button[data-batch-id]');
        if (!button) return;
        if (button.classList.contains('batch-cancel-btn')) {
            cancelBatchCorrection(button);
            return;
        }
        const batch = purchaseBatches.get(button.dataset.batchId);
        if (batch) openBatchCostCorrection(batch);
    }

    async function cancelBatchCorrection(button) {
        button.disabled = true;
        try {
            const res = await fetch(`/api/inventory/cost-corrections/${button.dataset.correctionId}/cancel`, {
                method: 'POST',
                headers: purchaseAuthHeaders()
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.message || 'Gagal membatalkan pengajuan');
            showSuccess('Pengajuan koreksi dibatalkan.');
        } catch (error) {
            showError(escapeHtmlSafe('Error: ' + error.message));
        }
        await reloadPurchaseBatches();
    }

    // Forget the preview of the previous value, including any answer still on its way.
    function clearCorrectionPreview() {
        correctionSeq += 1;
        clearTimeout(correctionTimer);
        correctionPreview = null;
        document.getElementById('correction-preview').innerHTML = '';
    }

    function updateCorrectionSubmit() {
        const reason = document.getElementById('correction-reason').value.trim();
        document.getElementById('correction-submit-btn').disabled = correctionSubmitting
            || correctionCostField.hasCommaWarning()
            || !correctionPreview
            || correctionPreview.cost !== correctionCostField.getValue()
            || reason.length < 5;
    }

    function onCorrectionCostChange() {
        clearCorrectionPreview();
        const cost = correctionCostField.getValue();
        document.getElementById('correction-cost-readback').textContent =
            window.RupiahInput.readback(cost, correctionBatch.quantity_purchased, purchaseUnit);
        updateCorrectionSubmit();
        if (cost === null) return;
        const seq = correctionSeq;
        correctionTimer = setTimeout(() => loadCorrectionPreview(cost, seq), 400);
    }

    function correctionImpactHtml(data) {
        const unit = data.batch.unit || 'satuan';
        const movements = data.movements || [];
        const purchases = movements.filter(m => m.movement_type === 'purchase').length;
        // Stock coming in (purchase, or the adjustment that added the batch) is not stock that left.
        const out = movements.filter(m => m.movement_type !== 'purchase'
            && !(m.movement_type === 'adjustment' && Number(m.quantity) > 0)).length;
        const lines = [`${purchases} pembelian, ${out} stok keluar (${data.units_out} ${unit}), ${data.sales.length} penjualan obat`];
        const hpp = Math.round(data.hpp_delta);
        if (hpp) {
            lines.push(`HPP ${hpp > 0 ? 'naik' : 'turun'} ${purchaseRupiahWhole(Math.abs(hpp))}`);
        }
        // The profit report counts sales only, so its change is not the HPP change.
        const profit = Math.round(Number(data.report_profit_delta) || 0);
        if (profit) lines.push(`Laba laporan ${profit < 0 ? 'turun' : 'naik'} ${purchaseRupiahWhole(Math.abs(profit))}`);
        lines.push(`${data.batch.quantity_remaining} ${unit} sisa ikut harga baru`);
        if (data.default_cost_follows) lines.push(`Harga dasar obat ikut menjadi ${purchaseRupiahExact(data.new_cost)}`);

        let html = lines.map(line => `<div>${escapeHtmlSafe(line)}</div>`).join('');
        html += (data.warnings || []).map(w => `<div class="text-warning">${escapeHtmlSafe(w.message)}</div>`).join('');
        const odd = data.odd_price;
        if (odd) {
            html += `<div class="alert alert-warning mt-2 mb-0">
                <div>${escapeHtmlSafe(`Harga jauh ${odd.direction} ${odd.label} ${purchaseRupiahExact(odd.cost)}.`)}</div>
                <div class="custom-control custom-checkbox">
                    <input type="checkbox" class="custom-control-input" id="correction-confirm-price">
                    <label class="custom-control-label" for="correction-confirm-price">Saya sudah mencocokkan dengan faktur</label>
                </div>
            </div>`;
        }
        return html;
    }

    async function loadCorrectionPreview(cost, seq) {
        const box = document.getElementById('correction-preview');
        box.innerHTML = '<div class="text-muted">Menghitung dampak...</div>';
        try {
            const res = await fetch(`/api/inventory/batches/${correctionBatch.id}/cost-correction/preview`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...purchaseAuthHeaders() },
                body: JSON.stringify({ new_cost: cost })
            });
            const body = await res.json().catch(() => ({}));
            if (seq !== correctionSeq) return;
            if (!res.ok || !body.data) throw new Error(body.message || 'Gagal menghitung dampak');
            box.innerHTML = correctionImpactHtml(body.data);
            correctionPreview = { cost, data: body.data };
        } catch (error) {
            if (seq !== correctionSeq) return;
            box.innerHTML = `<div class="text-danger">${escapeHtmlSafe(error.message)}</div>`;
        }
        updateCorrectionSubmit();
    }

    // First use only: the price wiring and the listeners of the correction modal.
    function setupCorrectionModal() {
        if (correctionCostField) return true;
        const input = document.getElementById('correction-new-cost');
        const warningEl = document.getElementById('correction-cost-warning');
        if (!input || !warningEl || !window.RupiahInput) return false;
        correctionCostField = window.RupiahInput.attach(input, { warningEl, onChange: onCorrectionCostChange });
        // A refused comma or paste changes no value, so onChange does not run. Added after attach: it runs second.
        ['keydown', 'input', 'paste'].forEach(type => input.addEventListener(type, updateCorrectionSubmit));
        document.getElementById('correction-reason').addEventListener('input', updateCorrectionSubmit);
        document.getElementById('correction-submit-btn').addEventListener('click', submitBatchCostCorrection);
        $('#batchCostCorrectionModal').on('hidden.bs.modal', function() {
            clearCorrectionPreview();
            // Bootstrap 4 drops modal-open although Tambah Stok is still open underneath.
            if ($('#purchaseStockModal').hasClass('show')) $('body').addClass('modal-open');
        });
        return true;
    }

    function openBatchCostCorrection(batch) {
        if (!hasPatientToolsPermission('inventory.purchase')) return;
        if (!setupCorrectionModal()) {
            showError('Kolom harga belum siap. Muat ulang halaman.');
            return;
        }
        correctionBatch = batch;
        document.getElementById('correction-obat-name').value = document.getElementById('purchase-obat-name').value;
        document.getElementById('correction-batch-number').value = batch.batch_number || '-';
        document.getElementById('correction-invoice').value = batch.invoice_number || '-';
        document.getElementById('correction-old-cost').value = purchaseRupiahExact(batch.cost_price);
        correctionCostField.setValue(null);
        document.getElementById('correction-reason').value = '';
        document.getElementById('correction-cost-readback').textContent = '';
        clearCorrectionPreview();
        updateCorrectionSubmit();
        $('#batchCostCorrectionModal').modal('show');
    }

    async function submitBatchCostCorrection() {
        if (correctionSubmitting || !correctionPreview) return;
        if (correctionCostField.hasCommaWarning()) {
            showWarning(escapeHtmlSafe(window.RupiahInput.COMMA_WARNING));
            return;
        }
        const batch = correctionBatch;
        const payload = {
            new_cost: correctionPreview.cost,
            reason: document.getElementById('correction-reason').value.trim(),
            confirm_price: !!document.getElementById('correction-confirm-price')?.checked
        };
        correctionSubmitting = true;
        updateCorrectionSubmit();
        try {
            const res = await fetch(`/api/inventory/batches/${batch.id}/cost-corrections`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...purchaseAuthHeaders() },
                body: JSON.stringify(payload)
            });
            const body = await res.json().catch(() => ({}));
            const stillOpen = correctionBatch === batch;
            if (!res.ok) {
                showError(escapeHtmlSafe(body.message || 'Gagal mengirim pengajuan'));
                if (body.code === 'CORRECTION_PENDING') {
                    if (stillOpen) $('#batchCostCorrectionModal').modal('hide');
                    await reloadPurchaseBatches();
                } else if (body.code === 'PRICE_OUT_OF_RANGE' && stillOpen) {
                    // Preview again so the confirmation checkbox matches what the server sees now.
                    onCorrectionCostChange();
                }
                return;
            }
            showSuccess('Pengajuan koreksi dikirim. Harga berubah setelah disetujui dokter.');
            if (stillOpen) $('#batchCostCorrectionModal').modal('hide');
            await reloadPurchaseBatches();
        } catch (error) {
            showError(escapeHtmlSafe('Error: ' + error.message));
        } finally {
            correctionSubmitting = false;
            updateCorrectionSubmit();
        }
    }
    // Batch price correction: end

    window.submitPurchaseStockAndAdd = function() {
        return window.submitPurchaseStock({ keepOpen: true });
    };

    window.submitPurchaseStock = async function(options) {
        if (!hasPatientToolsPermission('inventory.purchase')) return;
        const keepOpen = !!(options && options.keepOpen);
        const submitBtn = document.getElementById(keepOpen ? 'purchase-submit-more-btn' : 'purchase-submit-btn');
        const otherBtn = document.getElementById(keepOpen ? 'purchase-submit-btn' : 'purchase-submit-more-btn');
        if (submitBtn?.dataset.submitting === '1' || otherBtn?.dataset.submitting === '1') return;
        const cancelBtn = document.getElementById('purchase-cancel-btn');
        if (submitBtn?.dataset.submitting === '1') return;

        const obatId = document.getElementById('purchase-obat-id').value;
        const supplierId = document.getElementById('purchase-supplier').value;
        const quantity = document.getElementById('purchase-quantity').value;
        const costPrice = getPurchaseCostField()?.getValue() ?? null;
        const purchaseDate = document.getElementById('purchase-date').value;
        const expiryDate = document.getElementById('purchase-expiry-date').value;
        const batchNumber = document.getElementById('purchase-batch-number').value.trim();
        const invoiceNumber = document.getElementById('purchase-invoice').value;
        const notes = document.getElementById('purchase-notes').value;
        const noExpiry = !!document.getElementById('purchase-no-expiry')?.checked;

        // Validation
        if (!quantity || quantity <= 0) {
            showWarning('Jumlah harus diisi');
            return;
        }
        if (getPurchaseCostField()?.hasCommaWarning()) {
            showWarning(window.RupiahInput.COMMA_WARNING);
            return;
        }
        if (!costPrice) {
            showWarning('Harga beli harus diisi');
            return;
        }
        if (!purchaseDate) {
            showWarning('Tanggal pembelian harus diisi');
            return;
        }
        if (!batchNumber) {
            showWarning('No. batch wajib diisi');
            return;
        }
        if (!expiryDate && !noExpiry) {
            showWarning('Tanggal kedaluwarsa harus diisi, atau centang "Tidak ada tanggal".');
            return;
        }

        const originalBtnHTML = submitBtn ? submitBtn.innerHTML : '';
        if (submitBtn) {
            submitBtn.dataset.submitting = '1';
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm mr-1" role="status" aria-hidden="true"></span>Menyimpan...';
        }
        if (cancelBtn) cancelBtn.disabled = true;
        if (otherBtn) otherBtn.disabled = true;
        showPurchaseStockLoading(true);

        try {
            const token = (window.getAuthToken ? window.getAuthToken() : '');
            // The server asks one question at a time: odd price first, then duplicate batch.
            const confirmed = { confirm_price: false, confirm_duplicate: false };
            const flagFor = { PRICE_OUT_OF_RANGE: 'confirm_price', DUPLICATE_BATCH: 'confirm_duplicate' };
            const send = () => fetch('/api/inventory/purchase', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    obat_id: obatId,
                    supplier_id: supplierId || null,
                    quantity: parseInt(quantity),
                    cost_price: costPrice,
                    purchase_date: purchaseDate,
                    expiry_date: expiryDate || null,
                    no_expiry: noExpiry,
                    confirm_price: confirmed.confirm_price,
                    confirm_duplicate: confirmed.confirm_duplicate,
                    batch_number: batchNumber,
                    invoice_number: invoiceNumber || null,
                    notes: notes || null
                })
            });

            let response = await send();
            while (response.status === 409) {
                const conflict = await response.json().catch(() => ({}));
                const flag = flagFor[conflict.code];
                if (!flag || confirmed[flag]) throw new Error(conflict.message || 'Gagal menyimpan');
                showPurchaseStockLoading(false);
                if (!window.confirm(conflict.message)) return;
                showPurchaseStockLoading(true);
                confirmed[flag] = true;
                response = await send();
            }

            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.message || 'Gagal menyimpan');
            }

            showSuccess('Stok berhasil ditambahkan');
            if (keepOpen) {
                // Drug, supplier, invoice, purchase date and price stay; the next batch needs its own quantity, number and expiry.
                document.getElementById('purchase-quantity').value = '';
                // Keep the price, drop a warning raised by typing while the save was running.
                getPurchaseCostField()?.setValue(getPurchaseCostField().getValue());
                updatePurchaseTotal();
                document.getElementById('purchase-batch-number').value = '';
                document.getElementById('purchase-expiry-date').value = '';
                setPurchaseNoExpiry(false);
                await loadPurchaseExistingBatches(obatId, token).catch(() => {});
                document.getElementById('purchase-quantity').focus();
            } else {
                $('#purchaseStockModal').modal('hide');
            }

            // Reload obat list
            if (typeof window.loadKelolaObatList === 'function') {
                window.loadKelolaObatList();
            } else {
                // Fallback: reload kelola-obat module if available
                const v = window.__assetVersion || Date.now().toString();
                const { initKelolaObat } = await import('./scripts/kelola-obat.js?v=' + encodeURIComponent(v));
                if (initKelolaObat) initKelolaObat();
            }
        } catch (error) {
            showError('Error: ' + error.message);
        } finally {
            if (submitBtn) {
                submitBtn.dataset.submitting = '0';
                submitBtn.disabled = false;
                submitBtn.innerHTML = originalBtnHTML;
            }
            if (cancelBtn) cancelBtn.disabled = false;
            if (otherBtn) otherBtn.disabled = false;
            showPurchaseStockLoading(false);
        }
    };

    function showPurchaseStockLoading(show) {
        let overlay = document.getElementById('purchase-stock-loading-overlay');
        if (show) {
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.id = 'purchase-stock-loading-overlay';
                overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:20000;display:flex;align-items:center;justify-content:center;';
                overlay.innerHTML = '<div style="background:#fff;padding:24px 32px;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,0.25);display:flex;flex-direction:column;align-items:center;gap:12px;min-width:200px;"><div class="spinner-border text-success" role="status" style="width:3rem;height:3rem;"></div><div style="font-weight:500;color:#333;">Menyimpan...</div><div style="font-size:12px;color:#888;">Mohon tunggu, jangan tutup</div></div>';
                document.body.appendChild(overlay);
            }
            overlay.style.display = 'flex';
        } else if (overlay) {
            overlay.style.display = 'none';
        }
    }

    // Kelola Tindakan (Pengaturan) Page Function
    window.showPengaturanPage = function() {
        // Hide all pages
        hideLegacyStaffPages();

        // Show pengaturan page
        document.getElementById('pengaturan-page').classList.remove('d-none');

        // Update active nav
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector('#nav-pengaturan .nav-link')?.classList.add('active');

    };

    // Download Tindakan Price List PDF
    window.downloadTindakanPriceList = async function() {
        try {
            const token = await getIdToken();
            if (!token) {
                alert('Anda tidak terautentikasi. Silakan login kembali.');
                return;
            }

            const apiBase = ['localhost', '127.0.0.1'].includes(window.location.hostname)
                ? 'http://localhost:3001'
                : window.location.origin.replace(/\/$/, '');

            // Show loading
            const btn = event.target.closest('button');
            const originalHtml = btn.innerHTML;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            btn.disabled = true;

            const response = await fetch(`${apiBase}/api/tindakan/download/price-list`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to generate PDF');

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Daftar_Harga_Tindakan_${formatDateLocal(new Date())}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            a.remove();

            btn.innerHTML = originalHtml;
            btn.disabled = false;
        } catch (error) {
            console.error('Error downloading PDF:', error);
            alert('Gagal mengunduh PDF: ' + error.message);
            if (btn) {
                btn.innerHTML = originalHtml;
                btn.disabled = false;
            }
        }
    };

    // Download Obat Price List PDF
    window.downloadObatPriceList = async function() {
        try {
            const token = await getIdToken();
            if (!token) {
                alert('Anda tidak terautentikasi. Silakan login kembali.');
                return;
            }

            const apiBase = ['localhost', '127.0.0.1'].includes(window.location.hostname)
                ? 'http://localhost:3001'
                : window.location.origin.replace(/\/$/, '');

            // Show loading
            const btn = event.target.closest('button');
            const originalHtml = btn.innerHTML;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            btn.disabled = true;

            const response = await fetch(`${apiBase}/api/obat/download/price-list`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) throw new Error('Failed to generate PDF');

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Daftar_Harga_Obat_${formatDateLocal(new Date())}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            a.remove();

            btn.innerHTML = originalHtml;
            btn.disabled = false;
        } catch (error) {
            console.error('Error downloading PDF:', error);
            alert('Gagal mengunduh PDF: ' + error.message);
            if (btn) {
                btn.innerHTML = originalHtml;
                btn.disabled = false;
            }
        }
    };
