/**
 * Pemeriksaan Penunjang Component
 * Laboratory and supporting examination results with AI interpretation
 *
 * Features:
 * - Upload lab result images/PDFs
 * - AI interpretation using OpenAI GPT-4o Vision
 * - Professional display with clinic logo
 */

import stateManager from '../../utils/state-manager.js';
import apiClient from '../../utils/api-client.js';
import { getIdToken } from '../../../vps-auth-v2.js';
import { escapeHtml } from '../../../safe-render.js';
import { linkAttributes } from '../../../protected-media.js';

export default {
    /**
     * Render the Penunjang form
     */
    async render(state) {
        // Try to load from medicalRecords (database) first, then fallback to recordData
        const penunjangFromDb = state.medicalRecords?.byType?.penunjang?.data || {};
        const penunjangFromState = state.recordData?.penunjang || {};

        // Merge database and state data (state takes priority for real-time updates)
        const penunjang = {
            ...penunjangFromDb,
            ...penunjangFromState
        };

        const uploadedFiles = penunjang.files || [];
        const interpretation = penunjang.interpretation || '';

        // Get saved datetime or default to current time
        const now = new Date();
        const defaultDatetime = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const recordDatetime = penunjang.record_datetime || defaultDatetime;

        // Get metadata for display
        const { getMedicalRecordContext, renderRecordMeta } = await import('../../utils/helpers.js');
        const context = getMedicalRecordContext(state, 'penunjang');
        const metaHtml = context ? renderRecordMeta(context, 'penunjang') : '';

        const escapeHtml = (str) => {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        };

        return `
            <div class="sc-section">
                <div class="sc-section-header">
                    <h3>Pemeriksaan Penunjang</h3>
                </div>
                ${metaHtml}
                <div class="form-group mb-3 sc-form-limit-md">
                    <label class="font-weight-bold text-primary">
                        <i class="fas fa-clock mr-1"></i>Tanggal & Jam Pemeriksaan <span class="text-danger">*</span>
                    </label>
                    <input type="datetime-local"
                           class="form-control"
                           id="penunjang-datetime"
                           value="${escapeHtml(recordDatetime)}"
                           autocomplete="off"
                           required>
                </div>
                <div class="sc-card">
                    <!-- Upload Section -->
                    <div class="form-group">
                        <label>Upload Hasil Laboratorium</label>
                        <div class="custom-file mb-3">
                            <input
                                type="file"
                                class="custom-file-input"
                                id="penunjang-file-upload"
                                accept="image/*,.pdf"
                                multiple
                            >
                            <label class="custom-file-label" for="penunjang-file-upload">
                                Pilih file...
                            </label>
                        </div>
                        <small class="form-text text-muted">
                            Format: JPG, PNG, PDF. Maksimal 10MB per file.
                        </small>
                    </div>

                    <!-- Uploaded Files List -->
                    <div id="penunjang-structured-lab" class="mb-3"></div>
                    <div id="penunjang-files-list" class="mb-3">
                        ${this.renderFilesList(uploadedFiles)}
                    </div>

                    <!-- AI Interpretation Button -->
                    ${uploadedFiles.length > 0 ? `
                        <button
                            type="button"
                            class="btn btn-info btn-block mb-3"
                            id="penunjang-interpret-btn"
                            ${interpretation ? 'disabled' : ''}
                        >
                            <i class="fas fa-robot"></i>
                            ${interpretation ? 'Sudah Diinterpretasi' : 'Interpretasi dengan AI'}
                        </button>
                    ` : ''}

                    <!-- AI Interpretation Display -->
                    <div id="penunjang-interpretation-display">
                        ${interpretation ? this.renderInterpretation(interpretation) : ''}
                    </div>

                    <!-- Hidden field to store interpretation -->
                    <input
                        type="hidden"
                        id="penunjang-interpretation"
                        name="penunjang[interpretation]"
                        value="${interpretation}"
                    >

                    <!-- Hidden field to store file paths -->
                    <input
                        type="hidden"
                        id="penunjang-files"
                        name="penunjang[files]"
                        value="${JSON.stringify(uploadedFiles).replace(/"/g, '&quot;')}"
                    >
                </div>
            </div>
        `;
    },

    /**
     * Render uploaded files list
     */
    renderFilesList(files) {
        if (!files || files.length === 0) {
            return '<p class="text-muted">Belum ada file yang diupload</p>';
        }

        return `
            <div class="list-group">
                ${files.map((file, index) => `
                    <div class="list-group-item d-flex justify-content-between align-items-center">
                        <div>
                            <i class="fas fa-file-${this.getFileIcon(file.type)}"></i>
                            <a ${linkAttributes(file.url)} class="ml-2">
                                ${file.name}
                            </a>
                            <small class="text-muted ml-2">(${this.formatFileSize(file.size)})</small>
                        </div>
                        <button
                            type="button"
                            class="btn btn-sm btn-danger penunjang-remove-file"
                            data-index="${index}"
                        >
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                `).join('')}
            </div>
        `;
    },

    /**
     * Render AI interpretation with professional formatting
     */
    renderInterpretation(interpretation) {
        return `
            <div class="interpretation-result border rounded p-3 bg-light">
                <div class="d-flex align-items-center mb-3">
                    <img
                        src="/staff/public/images/db-black.svg"
                        alt="Dokter Dibya"
                        style="height: 40px;"
                        class="mr-3"
                    >
                    <div>
                        <h6 class="mb-0">Interpretasi Hasil Laboratorium</h6>
                        <small class="text-muted">Diinterpretasi oleh AI Medical Assistant</small>
                    </div>
                </div>
                <div class="interpretation-content" style="white-space: pre-wrap; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;">
${interpretation}
                </div>
                <hr>
                <small class="text-muted">
                    <i class="fas fa-info-circle"></i>
                    Interpretasi ini dihasilkan oleh AI dan harus diverifikasi oleh tenaga medis profesional.
                </small>
            </div>
        `;
    },

    /**
     * Get file icon based on type
     */
    getFileIcon(type) {
        if (type?.startsWith('image/')) return 'image';
        if (type?.includes('pdf')) return 'pdf';
        return 'alt';
    },

    /**
     * Format file size for display
     */
    formatFileSize(bytes) {
        if (!bytes) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
    },

    /**
     * Initialize event handlers
     */
    async loadStructuredLabReports(state) {
        const container = document.getElementById('penunjang-structured-lab');
        const mrId = state.currentMrId || state.recordData?.mrId || state.recordData?.mr_id;
        const patientId = state.derived?.patientId || state.recordData?.patientId || state.patientData?.id;
        const location = state.recordData?.record?.visitLocation || state.recordData?.record?.visit_location;
        if (!container || !mrId || (location && location !== 'klinik_private') || !window.hasAccountPermission?.('lab_exam.view')) return;
        try {
            const token = await getIdToken();
            const response = await fetch(`/api/lab-reports?${new URLSearchParams({ mr_id: mrId, patient_id: patientId || '' })}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
            if (!response.ok) throw new Error('Laporan lab belum termuat.');
            const result = await response.json();
            if (!container.isConnected || (stateManager.getState().currentMrId && stateManager.getState().currentMrId !== mrId)) return;
            container.innerHTML = `<div class="card card-outline card-info"><div class="card-body"><h6>Hasil Lab Terstruktur</h6>${result.reports.map(report => `<button type="button" class="btn btn-light btn-sm mb-2 mr-2" data-lab-report-id="${Number(report.id)}">${escapeHtml(report.lab_number || 'Draf lab')} · ${escapeHtml(report.examined_at ? DibyaDateTime.dateTime(report.examined_at) : '')}</button>`).join('')}${window.hasAccountPermission?.('lab_exam.create') ? '<button type="button" class="btn btn-outline-info btn-sm" data-open-laboratorium>Kelola Laboratorium</button>' : ''}</div></div>`;
            container.querySelectorAll('[data-lab-report-id]').forEach(button => button.addEventListener('click', () => window.showLaboratoriumPage?.({ reportId: Number(button.dataset.labReportId) })));
            container.querySelector('[data-open-laboratorium]')?.addEventListener('click', () => window.showLaboratoriumPage?.({ mrId, patientId }));
        } catch (_) { if (container.isConnected) container.textContent = 'Hasil lab terstruktur belum termuat.'; }
    },

    async initHandlers(state) {
        this.loadStructuredLabReports(state);
        console.log('[Penunjang] initHandlers called');

        // File upload handler
        const fileInput = document.getElementById('penunjang-file-upload');
        console.log('[Penunjang] fileInput found:', !!fileInput);

        if (fileInput) {
            fileInput.addEventListener('change', async (e) => {
                console.log('[Penunjang] File selected:', e.target.files);
                await this.handleFileUpload(e, state);
            });
        }

        // Interpret button handler
        const interpretBtn = document.getElementById('penunjang-interpret-btn');
        if (interpretBtn) {
            interpretBtn.addEventListener('click', async () => {
                await this.handleInterpretation(state);
            });
        }

        // Remove file handlers
        document.querySelectorAll('.penunjang-remove-file').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.removeFile(index, state);
            });
        });

        // Custom file input label update
        if (fileInput) {
            fileInput.addEventListener('change', function() {
                const fileName = this.files.length > 1
                    ? `${this.files.length} files selected`
                    : (this.files[0]?.name || 'Pilih file...');
                const label = this.nextElementSibling;
                label.textContent = fileName;
            });
        }
    },

    /**
     * Handle file upload
     */
    async handleFileUpload(event, state) {
        const files = Array.from(event.target.files);
        if (files.length === 0) return;

        // Validate file size (10MB max per file)
        const maxSize = 10 * 1024 * 1024;
        for (const file of files) {
            if (file.size > maxSize) {
                window.showToast('error', `File ${file.name} terlalu besar. Maksimal 10MB.`);
                return;
            }
        }

        try {
            const formData = new FormData();
            files.forEach(file => formData.append('files', file));

            const token = window.getToken?.() || '';
            const response = await fetch('/api/lab-results/upload', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`
                },
                body: formData
            });

            if (!response.ok) {
                throw new Error('Upload failed');
            }

            const result = await response.json();

            // Get current state from stateManager (not local copy)
            const currentState = stateManager.getState();
            const recordData = currentState.recordData || {};
            const penunjang = recordData.penunjang || {};

            // Merge new files with existing
            const updatedFiles = [...(penunjang.files || []), ...result.files];

            // Update recordData with new penunjang files
            recordData.penunjang = {
                ...penunjang,
                files: updatedFiles
            };

            // Update stateManager directly
            stateManager.setState({ recordData: recordData });

            // Save to database
            await this.savePenunjangToDatabase(updatedFiles, penunjang.interpretation || '');

            // Re-render component with updated state
            await this.refresh(stateManager.getState());

            window.showToast('error', 'File berhasil diupload!');
        } catch (error) {
            console.error('Upload error:', error);
            window.showToast('error', 'Gagal upload file. Silakan coba lagi.');
        }
    },

    /**
     * Save penunjang data to database
     */
    async savePenunjangToDatabase(files, interpretation, recordDatetime = null) {
        try {
            // Get datetime from field if not provided
            if (!recordDatetime) {
                recordDatetime = document.getElementById('penunjang-datetime')?.value || '';
            }

            // Validate datetime is filled
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                return false;
            }

            const state = stateManager.getState();
            const patientId = state.derived?.patientId ||
                             state.recordData?.patientId ||
                             state.patientData?.id;

            // Get the current MR ID (visit ID) for proper record association
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id;

            console.log('[Penunjang] Saving to database:', { patientId, mrId, filesCount: files.length });

            if (!patientId) {
                console.warn('[Penunjang] Patient ID not found, skipping database save');
                return;
            }

            const token = window.getToken?.() || '';
            if (!token) {
                console.warn('[Penunjang] No auth token, skipping database save');
                return;
            }

            await apiClient.saveSection(mrId, 'penunjang', {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                files,
                interpretation
            });
            return true;
        } catch (error) {
            console.error('[Penunjang] Error saving to database:', error);
            window.showToast?.('error', error.message || 'Gagal menyimpan pemeriksaan penunjang');
            return false;
        }
    },

    /**
     * Handle AI interpretation
     */
    async handleInterpretation(state) {
        const btn = document.getElementById('penunjang-interpret-btn');
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menginterpretasi...';

        try {
            // Get current state from stateManager
            const currentState = stateManager.getState();
            const recordData = currentState.recordData || {};
            const penunjang = recordData.penunjang || {};
            const files = penunjang.files || [];

            if (files.length === 0) {
                window.showToast('warning', 'Tidak ada file untuk diinterpretasi');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-robot"></i> Interpretasi dengan AI';
                return;
            }

            const token = window.getToken?.() || '';
            const response = await fetch('/api/lab-results/interpret', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ files })
            });

            if (!response.ok) {
                throw new Error('Interpretation failed');
            }

            const result = await response.json();

            // Update recordData with interpretation
            recordData.penunjang = {
                ...penunjang,
                interpretation: result.interpretation
            };

            // Update stateManager directly
            stateManager.setState({ recordData: recordData });

            // Save to database
            await this.savePenunjangToDatabase(files, result.interpretation);

            // Re-render component with updated state
            await this.refresh(stateManager.getState());

        } catch (error) {
            console.error('Interpretation error:', error);
            window.showToast('error', 'Gagal menginterpretasi hasil lab. Silakan coba lagi.');
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-robot"></i> Interpretasi dengan AI';
        }
    },

    /**
     * Remove uploaded file
     */
    async removeFile(index, state) {
        if (!confirm('Hapus file ini?')) return;

        // Get current state from stateManager
        const currentState = stateManager.getState();
        const recordData = currentState.recordData || {};
        const penunjang = recordData.penunjang || {};
        const files = [...(penunjang.files || [])];

        // Remove the file at index
        files.splice(index, 1);

        // Update recordData
        recordData.penunjang = {
            ...penunjang,
            files: files
        };

        // Update stateManager
        stateManager.setState({ recordData: recordData });

        // Save to database
        await this.savePenunjangToDatabase(files, penunjang.interpretation || '');

        // Refresh with updated state
        await this.refresh(stateManager.getState());
    },

    /**
     * Refresh component display
     */
    async refresh(state) {
        // IMPORTANT: Find the outer .sc-section container first to avoid duplicate headers
        // The render() method outputs the full section including header, so we must replace the whole section
        let container = document.querySelector('.sc-section:has(#penunjang-file-upload)');

        if (!container) {
            container = document.querySelector('[data-section="penunjang"]');
        }

        if (container) {
            const html = await this.render(state);
            container.outerHTML = html;
            await this.initHandlers(state);
        } else {
            console.warn('[Penunjang] Container not found for refresh');
        }
    },

    /**
     * Collect form data for saving
     */
    async collectData() {
        const interpretation = document.getElementById('penunjang-interpretation')?.value || '';
        const filesJson = document.getElementById('penunjang-files')?.value || '[]';
        const files = JSON.parse(filesJson.replace(/&quot;/g, '"'));
        const recordDatetime = document.getElementById('penunjang-datetime')?.value || '';

        return {
            record_datetime: recordDatetime,
            record_date: recordDatetime ? (recordDatetime.split('T')[0] || '') : '',
            record_time: recordDatetime ? (recordDatetime.split('T')[1] || '') : '',
            interpretation,
            files
        };
    },

    /**
     * Validate form data
     */
    async validate() {
        // Penunjang is optional
        return { valid: true, errors: [] };
    },

    /**
     * Save current penunjang state, including existing uploaded files.
     * This lets "buka lalu simpan" re-trigger portal sync for legacy data.
     */
    async save(state) {
        try {
            const data = await this.collectData();
            const existingPenunjang = state?.medicalRecords?.byType?.penunjang?.data || state?.recordData?.penunjang || {};
            const hasFiles = Array.isArray(data.files) && data.files.length > 0;
            const hasInterpretation = Boolean((data.interpretation || '').trim());
            const hadExistingFiles = Array.isArray(existingPenunjang.files) && existingPenunjang.files.length > 0;
            const hadExistingInterpretation = Boolean((existingPenunjang.interpretation || '').trim());

            if (!hasFiles && !hasInterpretation && !hadExistingFiles && !hadExistingInterpretation) {
                return { success: true, skipped: true };
            }

            const recordDatetime = data.record_datetime || existingPenunjang.record_datetime || null;
            const saveResult = await this.savePenunjangToDatabase(data.files, data.interpretation, recordDatetime);

            if (saveResult === false) {
                return { success: false, error: 'Penunjang save returned false' };
            }

            return {
                success: true,
                data
            };
        } catch (error) {
            console.error('[Penunjang] Save failed:', error);
            return {
                success: false,
                error: error.message
            };
        }
    },

    /**
     * Called after component is rendered to DOM
     */
    async afterRender(state) {
        console.log('[Penunjang] afterRender called');
        await this.initHandlers(state);
    }
};
