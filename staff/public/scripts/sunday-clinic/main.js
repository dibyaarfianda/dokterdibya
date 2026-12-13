/**
 * Sunday Clinic Main Router
 * Dynamically loads components based on MR category
 */

import { MR_CATEGORIES, SECTIONS } from './utils/constants.js';
import apiClient from './utils/api-client.js';
import stateManager from './utils/state-manager.js';
import { isSuperadminUser } from '../role-constants.js';
import { auth, hasPermission } from '../vps-auth-v2.js';

function applySundayClinicPwaPrimitives(container) {
    if (!container) return;

    container.querySelectorAll('.sc-card, .form-section, .clinical-section').forEach((element) => {
        element.classList.add('sc-pwa-card');
    });
    container.querySelectorAll('.form-row, .sc-grid.two, .row.form-grid').forEach((element) => {
        element.classList.add('sc-pwa-form-grid');
    });
    container.querySelectorAll('.button-group, .form-actions, .action-row, .sc-billing-actions, #resume-button-group').forEach((element) => {
        element.classList.add('sc-pwa-action-row');
    });
    container.querySelectorAll('.sc-billing-table tbody tr, #billing-items-table tbody tr, .additional-billing-table tbody tr').forEach((element) => {
        element.classList.add('sc-pwa-mobile-data-card');
    });
    container.querySelectorAll('button').forEach((button) => {
        const text = (button.textContent || '').trim();
        if (!text && (button.getAttribute('aria-label') || button.getAttribute('title'))) {
            button.classList.add('sc-pwa-icon-button');
        }
    });
}
import { getGMT7Timestamp } from './utils/helpers.js';
import BillingNotifications from './utils/billing-notifications.js';
import SendToPatient from './components/shared/send-to-patient.js';
import { applyPendingImportData } from './utils/medical-import.js';
import patientSidebar from './components/patient-history-sidebar.js';
import {
    buildDocBoardScheduleRequest,
    createScheduleIdempotencyKey,
    hasUnsavedPlanning,
    validateDocBoardSchedule
} from './utils/docboard-planning.js';
import { loadPlannedSc } from './utils/planned-sc.js';
import { refreshBirthSignalLine } from './components/shared/birth-signal-line.js';
import { computeKontrolDate } from './utils/kontrol-schedule.js';

const QUEUE_STATUS_TIMEOUT_MS = 12000;

// Expose stateManager to window for cross-module access (used by medical-import.js)
window.stateManager = stateManager;

/**
 * Global Toast Notification System
 * Used by showSuccess/showError and all components
 */
window.showSundayClinicNotice = function(type, message, duration = 3000) {
    let container = document.getElementById('sc-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'sc-toast-container';
        container.className = 'sc-toast-stack';
        container.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
        container.setAttribute('aria-atomic', 'false');
        document.body.appendChild(container);
    }

    const normalizedType = ['success', 'error', 'warning', 'info'].includes(type)
        ? type
        : 'info';
    const icons = {
        success: 'fa-check-circle',
        error: 'fa-times-circle',
        warning: 'fa-exclamation-triangle',
        info: 'fa-info-circle'
    };

    const toast = document.createElement('div');
    toast.className = `sc-toast-notification sc-toast-${normalizedType}`;
    toast.setAttribute('role', normalizedType === 'error' ? 'alert' : 'status');

    const icon = document.createElement('i');
    icon.className = `fas ${icons[normalizedType]}`;
    icon.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = String(message || '');

    toast.append(icon, text);

    while (container.childElementCount >= 3) {
        container.firstElementChild?.remove();
    }
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('is-leaving');
        setTimeout(() => toast.remove(), 250);
    }, duration);

    return toast;
};

window.showToast = function(type, message) {
    return window.showSundayClinicNotice(type, message, 3000);
};

function resetStartExaminationButton(btn) {
    if (!btn) return;
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-stethoscope"></i> Periksa Pasien';
}

class SundayClinicApp {
    constructor() {
        this.currentMrId = null;
        this.currentCategory = null;
        this.currentLocation = null; // Track visit location for UI context
        this.components = {};
        this.initialized = false;
        this.billingNotifications = null;
        this.beforeUnloadBound = false;
        this.softRefreshTimer = null;
        this.softRefreshInFlight = false;
        this.recordSocket = null;
        this.recordSocketHandler = null;
        this.queueSocketHandler = null;
        this.recordSocketReadyHandler = null;
        this.recordPollingUnregister = null;
        this.recordDirtyUnsubscribe = null;
        this.currentRecordSignature = null;
        this.currentBillingSignature = null;
        this.pendingRealtimeRefresh = false;
        this.recordInvalidationTimer = null;
        this.recordInvalidationPending = false;
        this.recordVisibilityHandler = null;
        this.billingRefreshTimer = null;
        this.formDirtyTrackingBound = false;
        this.docBoardScheduleState = null;
        this.docBoardScheduleSubmitting = false;
        // Every section save goes through the api client, from this file and from the components.
        apiClient.onSectionSaved = mrId => {
            if (mrId === this.currentMrId) this.refreshBirthSignal();
        };
    }

    isMedifyLocation(location = this.currentLocation) {
        return location === 'rsia_melinda' || location === 'rsud_gambiran';
    }

    async requireAccountPermission(permission, message = 'Akses ditolak untuk tindakan ini.') {
        const allowed = await hasPermission(permission);
        const user = auth.currentUser;
        const usesAccountPolicy = user?.access_mode === 'account' && !user?.is_doctor_protected;
        if (!usesAccountPolicy || allowed) return true;
        this.showError(message);
        return false;
    }

    sectionWritePermission(section) {
        const permissions = {
            [SECTIONS.ANAMNESA]: 'anamnesa.edit',
            [SECTIONS.PHYSICAL_EXAM]: 'physical_exam.edit',
            [SECTIONS.PEMERIKSAAN_OBSTETRI]: 'physical_exam.edit',
            [SECTIONS.PEMERIKSAAN_GINEKOLOGI]: 'physical_exam.edit',
            [SECTIONS.USG]: 'usg_exam.edit',
            [SECTIONS.PENUNJANG]: 'lab_exam.edit',
            [SECTIONS.DIAGNOSIS]: 'medical_records.edit',
            [SECTIONS.PLAN]: 'medical_records.edit',
            [SECTIONS.RESUME_MEDIS]: 'medical_records.edit'
        };
        return permissions[section] || null;
    }

    async applyActiveSectionAccess(section, container) {
        // hasPermission also refreshes /api/access/me when the module was opened directly.
        await hasPermission('medical_records.view');
        const user = auth.currentUser;
        if (user?.access_mode !== 'account' || user?.is_doctor_protected) return;

        const writePermission = this.sectionWritePermission(section);
        if (writePermission && !await hasPermission(writePermission)) {
            container.querySelectorAll('input, textarea, select').forEach(field => {
                field.disabled = true;
                field.setAttribute('aria-readonly', 'true');
            });
            container.querySelectorAll(
                '.section-container .btn-primary, .section-container .btn-warning, '
                + '.section-container button[id^="save-"], .section-container button[id^="btn-save"], '
                + '.section-container button[id^="btn-update"]'
            ).forEach(button => {
                if (!button.hasAttribute('data-account-permission')) button.hidden = true;
            });
        }

        const exactActions = [
            ['.sc-category-edit', ['medical_records.edit']],
            ['.sc-category-delete', ['medical_records.delete']],
            ['#btn-generate-resume', ['medical_records.export', 'medical_records.edit', 'medical_records.finalize']],
            ['#btn-download-pdf', ['medical_records.export']],
            ['#btn-send-whatsapp', ['patient_documents.share']],
            ['#btn-send-to-patient', ['patient_documents.create']],
            ['#btn-reset-resume', ['medical_records.reset_section']]
        ];
        for (const [selector, permissions] of exactActions) {
            const allowed = (await Promise.all(permissions.map(permission => hasPermission(permission))))
                .every(Boolean);
            container.querySelectorAll(selector).forEach(element => {
                element.hidden = !allowed;
                element.classList.toggle('d-none', !allowed);
            });
        }
    }

    getImportSourceLabel() {
        const importSourceLabels = {
            simrs_melinda: 'SIMRS Melinda',
            simrs_gambiran: 'SIMRS Gambiran',
            simrs_bhayangkara: 'SIMRS Bhayangkara'
        };

        return importSourceLabels[this.importSource] || 'Import SIMRS';
    }

    resetExaminationActionState() {
        const btn = document.getElementById('btn-periksa-pasien');
        const bar = document.getElementById('exam-action-bar');
        if (bar) {
            bar.classList.remove('show-bar');
            bar.style.display = 'none';
        }
        if (btn) {
            resetStartExaminationButton(btn);
            btn.style.display = 'none';
        }
        this.syncExaminationActionBar();
    }

    syncExaminationActionBar() {
        const header = document.getElementById('sunday-clinic-header');
        const context = document.getElementById('summary-cards-container');
        const bar = document.getElementById('exam-action-bar');
        const btn = document.getElementById('btn-periksa-pasien');
        const stopwatch = document.getElementById('exam-stopwatch');
        const hasContext = Array.from(context?.children || []).some((element) => (
            !element.hidden && window.getComputedStyle(element).display !== 'none'
        ));
        const hasExamAction = [btn, stopwatch].some((element) => (
            element && element.style.display !== 'none' && !element.hidden
        ));

        if (bar) {
            bar.classList.toggle('show-bar', hasExamAction);
            bar.style.display = hasExamAction ? 'flex' : 'none';
        }
        if (header) {
            header.style.setProperty(
                'display',
                hasContext || hasExamAction ? 'flex' : 'none',
                'important'
            );
        }
    }

    /**
     * Initialize the application
     */
    async init(mrId, activeSection = SECTIONS.IDENTITY) {
        try {
            console.log('[SundayClinic] Initializing with MR ID:', mrId, 'Section:', activeSection);

            // Show loading state
            this.showLoading();
            this.resetExaminationActionState();

            // Fetch record data
            const response = await apiClient.getRecord(mrId);

            if (!response.success) {
                throw new Error(response.message || 'Failed to load record');
            }

            // Load into state manager
            await stateManager.loadRecord(response.data);
            this.currentRecordSignature = this.getRecordSignature(response.data);

            // Update header with patient name
            this.updateHeaderTitle();

            // Get category and location
            this.currentMrId = mrId;
            this.currentCategory = response.data.record.mr_category ||
                                  response.data.intake?.summary?.intakeCategory ||
                                  MR_CATEGORIES.OBSTETRI;
            this.currentLocation = response.data.record.visit_location || 'klinik_private';
            this.importSource = response.data.record.import_source || null;
            patientSidebar.setCurrentLocation(this.currentLocation);

            // Restore live queue state (stopwatch, button visibility)
            this._restoreQueueState(mrId).catch(() => {});

            console.log('[SundayClinic] Category detected:', this.currentCategory);
            console.log('[SundayClinic] Location detected:', this.currentLocation);
            console.log('[SundayClinic] Import source:', this.importSource);

            await this.applyMedifyPrefillIfNeeded(mrId);

            // Update sidebar based on category
            this.updateSidebarForCategory();

            // Update UI based on visit location (logo, billing visibility)
            this.updateUIForLocation();

            // Update mobile nav visibility (for ?mobile=1 mode)
            if (window.updateMobileNavVisibility) {
                window.updateMobileNavVisibility(this.currentCategory, this.currentLocation);
            }

            // Load template-specific components
            await this.loadComponents();

            // Check if documents were sent for this visit
            await this.checkSentDocumentsStatus();

            // Render the application with active section
            await this.render(activeSection);
            this.setupFormDirtyTracking();

            // Initialize real-time billing notifications
            this.initializeBillingNotifications();

            // Initialize send to patient modal
            this.initializeSendToPatientModal();

            // Initialize patient history sidebar
            await patientSidebar.init();
            this.setupRealtimeRecordUpdates();
            this.setupLiveRecordPolling();

            this.initialized = true;

            console.log('[SundayClinic] Initialization complete');

            // Apply pending import data if any (from Import modal)
            await applyPendingImportData();

        } catch (error) {
            console.error('[SundayClinic] Initialization failed:', error);
            this.showError(error.message);
        }
    }

    /**
     * Determine component paths based on category
     */
    getComponentPaths() {
        const basePath = '/staff/public/scripts/sunday-clinic/components';

        // Shared components (same for all templates)
        const shared = [
            { section: SECTIONS.IDENTITY, path: `${basePath}/shared/identity-section.js` },
            { section: SECTIONS.PHYSICAL_EXAM, path: `${basePath}/shared/physical-exam.js` },
            { section: SECTIONS.PENUNJANG, path: `${basePath}/shared/penunjang.js` },
            { section: SECTIONS.DIAGNOSIS, path: `${basePath}/shared/diagnosis.js` },
            { section: SECTIONS.PLAN, path: `${basePath}/shared/plan.js` },
            { section: SECTIONS.RESUME_MEDIS, path: `${basePath}/shared/resume-medis.js` },
            { section: SECTIONS.BILLING, path: `${basePath}/shared/billing.js` }
        ];

        // Template-specific components (vary by category)
        const categoryFolder = this.currentCategory;
        const specific = [
            { section: SECTIONS.ANAMNESA, path: `${basePath}/${categoryFolder}/anamnesa-${categoryFolder}.js` }
        ];

        // Category-specific components
        if (this.currentCategory === MR_CATEGORIES.OBSTETRI) {
            // Obstetri: Pemeriksaan Obstetri + USG Obstetri
            specific.push(
                { section: SECTIONS.PEMERIKSAAN_OBSTETRI, path: `${basePath}/obstetri/pemeriksaan-obstetri.js` },
                { section: SECTIONS.USG, path: `${basePath}/obstetri/usg-obstetri.js` }
            );
        } else if (this.currentCategory === MR_CATEGORIES.GYN_REPRO ||
                   this.currentCategory === MR_CATEGORIES.GYN_SPECIAL) {
            // Gynecology: Pemeriksaan Ginekologi + USG Ginekologi (both text areas)
            specific.push(
                { section: SECTIONS.PEMERIKSAAN_GINEKOLOGI, path: `${basePath}/shared/pemeriksaan-ginekologi.js` },
                { section: SECTIONS.USG, path: `${basePath}/shared/usg-ginekologi.js` }
            );
        }

        return [...shared, ...specific];
    }

    /**
     * Dynamically load component modules
     */
    async loadComponents() {
        const componentPaths = this.getComponentPaths();
        // Keep component modules aligned with the staff deploy cache version.
        const componentVersion = encodeURIComponent(window.STAFF_CACHE_VERSION || 'dev');
        const cacheBuster = `?v=${componentVersion}`;

        const loaders = componentPaths.map(async ({ section, path }) => {
            try {
                const module = await import(path + cacheBuster);
                return { section, component: module.default || module };
            } catch (error) {
                console.error(`[SundayClinic] Failed to load component ${section}:`, error);
                return { section, component: this.createPlaceholderComponent(section) };
            }
        });

        const loadedComponents = await Promise.all(loaders);
        loadedComponents.forEach(({ section, component }) => {
            this.components[section] = component;
            console.log(`[SundayClinic] Loaded component: ${section}`);
        });
    }

    /**
     * Create placeholder component for missing modules
     */
    createPlaceholderComponent(section) {
        return {
            render: (data) => {
                return `
                    <div class="alert alert-warning">
                        <i class="fas fa-construction"></i>
                        <strong>Section: ${section}</strong>
                        <p>Component under development</p>
                    </div>
                `;
            },
            save: async () => {
                console.warn(`[${section}] Save not implemented`);
                return { success: true };
            }
        };
    }

    /**
     * Render specific section (one at a time)
     */
    async render(activeSection = SECTIONS.IDENTITY) {
        const container = document.getElementById('sunday-clinic-content');
        if (!container) {
            console.error('[SundayClinic] Container not found');
            return;
        }

        const state = stateManager.getState();
        let html = '';

        // Render category badge
        html += this.renderCategoryBadge(activeSection);

        // "Sudah lahir?" (filled by refreshBirthSignal below)
        html += '<div id="birth-signal-line"></div>';

        // Render ONLY the active section
        const component = this.components[activeSection];
        if (component) {
            try {
                const sectionHtml = await component.render(state);
                html += `
                    <div class="section-container" data-section="${activeSection}">
                        ${sectionHtml}
                    </div>
                `;
            } catch (error) {
                console.error(`[SundayClinic] Error rendering ${activeSection}:`, error);
                html += `
                    <div class="alert alert-danger">
                        <i class="fas fa-exclamation-triangle"></i>
                        Error rendering section: ${activeSection}
                    </div>
                `;
            }
        } else {
            html += `
                <div class="alert alert-warning">
                    <i class="fas fa-info-circle"></i>
                    Section not found: ${activeSection}
                </div>
            `;
        }

        console.log('[SundayClinic] Setting container HTML, length:', html.length);
        console.log('[SundayClinic] Container element:', container);
        container.innerHTML = html;
        this.refreshBirthSignal();
        applySundayClinicPwaPrimitives(container);
        console.log('[SundayClinic] Container innerHTML after set:', container.innerHTML.length);

        // Call afterRender if available (after DOM is updated)
        if (component && component.afterRender) {
            setTimeout(() => {
                try {
                    component.afterRender(state);
                    console.log('[SundayClinic] afterRender called for:', activeSection);
                } catch (err) {
                    console.error(`[SundayClinic] Error in afterRender for ${activeSection}:`, err);
                }
            }, 100);
        }

        // Attach event listeners
        this.attachEventListeners();
        await this.applyActiveSectionAccess(activeSection, container);

        // Store current section
        stateManager.setActiveSection(activeSection);

        // Hide loading
        this.hideLoading();
    }

    /**
     * "Kehamilan masih tercatat berjalan. Sudah lahir?" above the section. Never awaited, never throws.
     */
    refreshBirthSignal() {
        const mrId = this.currentMrId;
        const { recordData, patientData } = stateManager.getState();
        refreshBirthSignalLine({
            patientId: recordData?.patientId || recordData?.patient_id || patientData?.id,
            mrId,
            category: this.currentCategory,
            patientName: patientData?.fullName || patientData?.full_name || patientData?.name || '',
            isCurrent: () => this.currentMrId === mrId
        });
    }

    setupFormDirtyTracking() {
        if (this.formDirtyTrackingBound) return;

        const container = document.getElementById('sunday-clinic-content');
        if (!container) return;

        const markFormDirty = (event) => {
            const field = event.target;
            if (!field?.matches?.('input, textarea, select')) return;
            if (field.dataset.realtimeIgnore === 'true' || field.disabled) return;
            stateManager.markDirty();
        };

        container.addEventListener('input', markFormDirty, true);
        container.addEventListener('change', markFormDirty, true);
        this.formDirtyTrackingBound = true;
    }

    /**
     * Render category badge
     * Order: MR ID → Category → Edit → Delete
     */
    renderCategoryBadge(activeSection) {
        const categoryLabels = {
            [MR_CATEGORIES.OBSTETRI]: { label: 'Obstetri', color: 'primary' },
            [MR_CATEGORIES.GYN_REPRO]: { label: 'Ginekologi Reproduksi', color: 'success' },
            [MR_CATEGORIES.GYN_SPECIAL]: { label: 'Ginekologi Khusus', color: 'info' }
        };

        const category = categoryLabels[this.currentCategory] || categoryLabels[MR_CATEGORIES.OBSTETRI];

        // Check if user is dokter/superadmin for delete button
        const isDokter = isSuperadminUser(window.currentStaffIdentity);

        // Get record ID from state
        const state = stateManager.getState();
        const recordId = state.recordData?.record?.id || state.recordData?.id || null;

        // Edit category button
        const editCategoryBtn = `
            <button type="button" class="btn btn-outline-secondary btn-sm sc-category-action-btn sc-category-edit"
                    data-account-permission="medical_records.edit"
                    onclick="window.SundayClinicApp.editCategory()" title="Ubah Kategori"
                    data-record-id="${recordId || ''}">
                <i class="fas fa-pencil-alt"></i>
                <span class="sc-category-action-label">Ubah</span>
            </button>
        `;

        // Legacy non-doctors keep the button hidden; account mode may reveal it by exact grant.
        const deleteBtn = `
            <button type="button" class="btn btn-outline-danger btn-sm sc-category-action-btn sc-category-delete ${isDokter ? '' : 'd-none'}"
                    data-account-permission="medical_records.delete"
                    onclick="window.SundayClinicApp.deleteMedicalRecord('${this.currentMrId}')"
                    title="Hapus Rekam Medis">
                <i class="fas fa-trash"></i>
                <span class="sc-category-action-label">Hapus</span>
            </button>
        `;

        // Current section label (shown only on mobile)
        const activeSec = activeSection || state.activeSection || null;
        const SECTION_LABELS = {
            'identity':               'Identitas Pasien',
            'anamnesa':               'Anamnesa',
            'physical-exam':          'Pemeriksaan Fisik',
            'pemeriksaan-obstetri':   'Pem. Obstetri',
            'pemeriksaan-ginekologi': 'Pem. Ginekologi',
            'usg':                    'USG',
            'penunjang':              'Penunjang',
            'diagnosis':              'Diagnosis',
            'plan':                   'Planning',
            'resume-medis':           'Resume Medis',
            'billing':                'Tagihan'
        };
        const sectionLabel = activeSec ? (SECTION_LABELS[activeSec] || '') : '';

        return `
            <div class="sc-mobile-badge-row">
                <div class="sc-mobile-badge-left">
                    ${sectionLabel ? `<div class="sc-section-inline-title">${sectionLabel}</div>` : ''}
                    <div class="d-flex align-items-center" style="gap:4px;">
                        <span class="badge badge-${category.color} sc-badge-category">
                            ${category.label}
                        </span>
                    </div>
                </div>
                <div class="sc-mobile-badge-right">
                    ${editCategoryBtn}
                    ${deleteBtn}
                </div>
            </div>
        `;
    }

    /**
     * Update header with patient name
     */
    updateHeaderTitle() {
        const state = stateManager.getState();
        const patientData = state.patientData;
        const patientName = patientData?.fullName || patientData?.full_name || patientData?.name || '';

        const staffNameDisplay = document.getElementById('staff-name-display');
        if (staffNameDisplay && patientName) {
            staffNameDisplay.textContent = patientName;
        }
    }

    hasMeaningfulData(sectionData) {
        if (!sectionData || typeof sectionData !== 'object') {
            return false;
        }

        const ignoredKeys = new Set(['record_datetime', 'record_date', 'record_time', 'saved_at', 'updated_at']);

        for (const [key, value] of Object.entries(sectionData)) {
            if (ignoredKeys.has(key)) {
                continue;
            }

            if (Array.isArray(value) && value.length > 0) {
                return true;
            }

            if (value && typeof value === 'object' && Object.keys(value).length > 0) {
                return true;
            }

            if (value !== null && value !== undefined && String(value).trim() !== '') {
                return true;
            }
        }

        return false;
    }

    hasMeaningfulValue(value) {
        if (value === null || value === undefined) {
            return false;
        }

        if (typeof value === 'string') {
            const normalized = value.trim();
            return normalized !== '' && normalized !== '-';
        }

        if (Array.isArray(value)) {
            return value.length > 0;
        }

        if (typeof value === 'object') {
            return Object.keys(value).length > 0;
        }

        return true;
    }

    mergeMedifyPatientData(currentPatient, incomingPatient) {
        const existingPatient = currentPatient || {};
        const medifyPatient = incomingPatient || {};
        const mergedPatient = { ...existingPatient };
        let appliedCount = 0;

        Object.entries(medifyPatient).forEach(([key, value]) => {
            if (!this.hasMeaningfulValue(value)) {
                return;
            }

            if (this.hasMeaningfulValue(mergedPatient[key])) {
                return;
            }

            mergedPatient[key] = value;
            appliedCount += 1;
        });

        return {
            mergedPatient,
            applied: appliedCount > 0
        };
    }

    isDiagnosisHeaderArtifact(text) {
        const normalized = String(text || '')
            .replace(/\s+/g, ' ')
            .trim();

        return /^(?:ICD\s*10(?:\s+Tipe)?|ICD\s*10\s+Tipe)\b/i.test(normalized);
    }

    shouldForceReplaceMedifySection(sectionKey) {
        const importSource = String(this.importSource || '');
        const isLegacyMedifyImport = /^(?:simrs_|medify_|rsia_|rsud_|rs_)/i.test(importSource);

        if (!this.isMedifyLocation() && !isLegacyMedifyImport) {
            return false;
        }

        return [
            'anamnesa',
            'physical_exam',
            'pemeriksaan_obstetri',
            'usg',
            'diagnosis',
            'planning'
        ].includes(sectionKey);
    }

    shouldReplaceWithMedifyPrefill(sectionKey, currentSection, incomingSection) {
        if (!this.hasMeaningfulData(currentSection)) {
            return true;
        }

        if (this.shouldForceReplaceMedifySection(sectionKey)) {
            return true;
        }

        if (sectionKey !== 'diagnosis') {
            return false;
        }

        const currentDiagnosis = currentSection?.diagnosis_utama || currentSection?.diagnosis || '';
        const incomingDiagnosis = incomingSection?.diagnosis_utama || incomingSection?.diagnosis || '';

        return this.isDiagnosisHeaderArtifact(currentDiagnosis)
            && !this.isDiagnosisHeaderArtifact(incomingDiagnosis)
            && String(incomingDiagnosis || '').trim() !== '';
    }

    async applyMedifyPrefillIfNeeded(mrId) {
        if (!this.isMedifyLocation()) {
            return;
        }

        const stateBefore = stateManager.getState();
        const existingRecordData = stateBefore.recordData || {};
        const existingPatientData = stateBefore.patientData || {};

        const token = window.getToken();
        if (!token) {
            return;
        }

        try {
            const response = await fetch(`/api/sunday-clinic/records/${encodeURIComponent(mrId)}/prefill/medify`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Cache-Control': 'no-cache'
                }
            });

            if (!response.ok) {
                return;
            }

            const result = await response.json();
            const prefill = result?.data;

            if (!result?.success || !prefill) {
                return;
            }

            const appliedSections = [];

            if (prefill?.identity && typeof prefill.identity === 'object') {
                const { mergedPatient, applied } = this.mergeMedifyPatientData(existingPatientData, prefill.identity);
                if (applied) {
                    stateManager.setState({ patientData: mergedPatient });
                    appliedSections.push('identitas');
                }
            }

            if (!prefill?.sections || !prefill.hasData) {
                if (appliedSections.length > 0 && typeof window.showToast === 'function') {
                    window.showToast('info', `Prefill Medify diterapkan: ${appliedSections.join(', ')}`);
                }
                return;
            }

            const sectionMap = [
                { stateKey: 'anamnesa', payloadKey: 'anamnesa' },
                { stateKey: 'physical_exam', payloadKey: 'physical_exam' },
                { stateKey: 'pemeriksaan_obstetri', payloadKey: 'pemeriksaan_obstetri' },
                { stateKey: 'usg', payloadKey: 'usg' },
                { stateKey: 'diagnosis', payloadKey: 'diagnosis' },
                { stateKey: 'planning', payloadKey: 'planning' }
            ];

            for (const mapItem of sectionMap) {
                const currentSection = existingRecordData[mapItem.stateKey] || {};
                const incomingSection = prefill.sections[mapItem.payloadKey] || {};

                if (!this.hasMeaningfulData(incomingSection)) {
                    continue;
                }

                if (!this.shouldReplaceWithMedifyPrefill(mapItem.stateKey, currentSection, incomingSection)) {
                    continue;
                }

                const mergedData = {
                    ...incomingSection,
                    record_datetime: incomingSection.record_datetime || this.getCurrentDateTimeLocal()
                };

                stateManager.updateSectionData(mapItem.stateKey, mergedData);
                appliedSections.push(mapItem.stateKey);
            }

            if (appliedSections.length > 0) {
                console.log('[SundayClinic] Medify prefill applied:', appliedSections);
                if (typeof window.showToast === 'function') {
                    window.showToast('info', `Prefill Medify diterapkan: ${appliedSections.join(', ')}`);
                }
            }
        } catch (error) {
            console.warn('[SundayClinic] Failed to apply Medify prefill:', error.message);
        }
    }

    /**
     * Delete medical record (Dokter/Superadmin only)
     */
    async deleteMedicalRecord(mrId) {
        if (!await this.requireAccountPermission('medical_records.delete', 'Akses ditolak untuk menghapus rekam medis.')) return;

        const state = stateManager.getState();
        const recordStatus = state.recordData?.record?.status || state.recordData?.status || 'draft';
        const isFinalized = recordStatus === 'finalized';

        let confirmMessage = `Apakah Anda yakin ingin menghapus rekam medis ${mrId}?\n\nData yang dihapus tidak dapat dikembalikan.`;

        if (isFinalized) {
            confirmMessage = `⚠️ PERINGATAN: Rekam medis ${mrId} sudah FINALIZED!\n\nMenghapus rekam medis yang sudah finalized akan menghapus semua data termasuk billing.\n\nApakah Anda YAKIN ingin melanjutkan?`;
        }

        if (!confirm(confirmMessage)) {
            return;
        }

        // Extra confirmation for finalized records
        if (isFinalized) {
            const extraConfirm = prompt(`Ketik "${mrId}" untuk konfirmasi penghapusan:`);
            if (extraConfirm !== mrId) {
                this.showError('Penghapusan dibatalkan - konfirmasi tidak cocok');
                return;
            }
        }

        try {
            const { getIdToken } = await import('../vps-auth-v2.js');
            const token = await getIdToken();

            const forceParam = isFinalized ? '?force=true' : '';
            const response = await fetch(`/api/sunday-clinic/records/${mrId}${forceParam}`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                }
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.message || 'Gagal menghapus rekam medis');
            }

            this.showSuccess(`Rekam medis ${mrId} berhasil dihapus`);

            // Get patient info from state to reopen modal after redirect
            const patientData = state.patientData;
            const patientId = patientData?.id || state.recordData?.patient_id;
            const patientName = patientData?.full_name || patientData?.name || '';

            // Redirect to main admin page with params to reopen patient MR modal
            setTimeout(() => {
                const params = new URLSearchParams();
                if (patientId) {
                    params.set('showMRList', patientId);
                    if (patientName) {
                        params.set('patientName', patientName);
                    }
                }
                const url = '/staff/public/index-adminlte.html' + (params.toString() ? '?' + params.toString() : '');
                window.location.href = url;
            }, 1500);

        } catch (error) {
            console.error('[SundayClinic] Delete failed:', error);
            this.showError(error.message);
        }
    }

    /**
     * Edit category - show dropdown to select new category
     */
    async editCategory(recordId = null) {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk mengubah rekam medis.')) return;

        const state = stateManager.getState();
        const resolvedRecordId = recordId
            || state.recordData?.record?.id
            || state.recordData?.id
            || null;

        console.log('[SundayClinic] editCategory record id:', resolvedRecordId);

        if (!resolvedRecordId) {
            this.showError('Record ID tidak ditemukan');
            return;
        }

        const categoryOptions = [
            { value: 'obstetri', label: 'Obstetri' },
            { value: 'gyn_repro', label: 'Ginekologi Reproduksi' },
            { value: 'gyn_special', label: 'Ginekologi Khusus' }
        ];

        // Create dropdown HTML
        const optionsHtml = categoryOptions.map(opt =>
            `<option value="${opt.value}" ${opt.value === this.currentCategory ? 'selected' : ''}>${opt.label}</option>`
        ).join('');

        // Use SweetAlert if available, otherwise fallback to prompt
        if (typeof Swal !== 'undefined') {
            const { value: newCategory } = await Swal.fire({
                title: 'Ubah Kategori',
                html: `
                    <select id="swal-category" class="form-control">
                        ${optionsHtml}
                    </select>
                `,
                showCancelButton: true,
                confirmButtonText: 'Simpan',
                cancelButtonText: 'Batal',
                preConfirm: () => {
                    return document.getElementById('swal-category').value;
                }
            });

            if (newCategory && newCategory !== this.currentCategory) {
                await this.updateCategory(resolvedRecordId, newCategory);
            }
        } else {
            // Fallback to simple prompt
            const categoryMap = { '1': 'obstetri', '2': 'gyn_repro', '3': 'gyn_special' };
            const currentNum = Object.keys(categoryMap).find(k => categoryMap[k] === this.currentCategory) || '1';
            const input = prompt(
                `Pilih kategori:\n1. Obstetri\n2. Ginekologi Reproduksi\n3. Ginekologi Khusus\n\nMasukkan angka (1-3):`,
                currentNum
            );

            if (input && categoryMap[input] && categoryMap[input] !== this.currentCategory) {
                await this.updateCategory(resolvedRecordId, categoryMap[input]);
            }
        }
    }

    /**
     * Update category via API
     */
    async updateCategory(recordId, newCategory) {
        try {
            const { getIdToken } = await import('../vps-auth-v2.js');
            const token = await getIdToken();

            const response = await fetch(`/api/sunday-clinic/records/${recordId}/category`, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ category: newCategory })
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.message || 'Gagal mengubah kategori');
            }

            this.showSuccess(result.message || 'Kategori berhasil diubah');

            // Reload page to reflect changes
            setTimeout(() => {
                window.location.reload();
            }, 1000);

        } catch (error) {
            console.error('[SundayClinic] Update category failed:', error);
            this.showError(error.message);
        }
    }

    /**
     * Update sidebar menu based on category
     * Hide/show menu items that are category-specific
     */
    updateSidebarForCategory() {
        console.log('[SundayClinic] Updating sidebar for category:', this.currentCategory);

        const isObstetri = this.currentCategory === MR_CATEGORIES.OBSTETRI;
        const isGynecology = this.currentCategory === MR_CATEGORIES.GYN_REPRO ||
                            this.currentCategory === MR_CATEGORIES.GYN_SPECIAL;

        // Pemeriksaan Obstetri - only show for obstetri category
        const menuObstetri = document.getElementById('menu-pemeriksaan-obstetri');
        if (menuObstetri) {
            menuObstetri.style.display = isObstetri ? '' : 'none';
            console.log('[SundayClinic] Pemeriksaan Obstetri:', isObstetri ? 'show' : 'hide');
        }

        // Pemeriksaan Ginekologi - only show for gyn_repro and gyn_special
        const menuGinekologi = document.getElementById('menu-pemeriksaan-ginekologi');
        if (menuGinekologi) {
            menuGinekologi.style.display = isGynecology ? '' : 'none';
            console.log('[SundayClinic] Pemeriksaan Ginekologi:', isGynecology ? 'show' : 'hide');
        }

        // Update USG label and icon based on category
        const usgMenu = document.getElementById('menu-usg');
        if (usgMenu) {
            const usgLink = usgMenu.querySelector('.sc-nav-link');
            const icon = usgLink?.querySelector('.nav-icon');
            const label = usgLink?.querySelector('p');

            if (isObstetri) {
                if (icon) icon.className = 'nav-icon fas fa-baby';
                if (label) label.textContent = 'USG Obstetri';
            } else {
                if (icon) icon.className = 'nav-icon fas fa-venus';
                if (label) label.textContent = 'USG Ginekologi';
            }
        }
    }

    /**
     * Update UI based on visit location
     * - Updates sidebar logo/branding based on hospital/clinic
     * - Hides billing menu for hospital visits (billing only for private clinic)
     */
    updateUIForLocation() {
        console.log('[SundayClinic] Updating UI for location:', this.currentLocation);

        const isPrivateClinic = this.currentLocation === 'klinik_private';

        // Location branding configuration
        const locationConfig = {
            'klinik_private': {
                logo: '/staff/public/images/db-black.svg',
                name: 'Klinik Privat dr. Dibya',
                shortName: 'Privat',
                tooltip: 'Keluar dari Klinik Privat',
                color: '#3c8dbc', // info blue
                icon: 'fas fa-clinic-medical'
            },
            'rsia_melinda': {
                logo: '/images/melinda-logo.png',
                name: 'RSIA Melinda',
                shortName: 'RSIA Melinda',
                tooltip: 'Keluar dari RSIA Melinda',
                color: '#e91e63', // pink
                icon: 'fas fa-hospital'
            },
            'rsud_gambiran': {
                logo: '/images/gambiran-logo.png',
                name: 'RSUD Gambiran',
                shortName: 'RSUD Gambiran',
                tooltip: 'Keluar dari RSUD Gambiran',
                color: '#17a2b8', // cyan
                icon: 'fas fa-hospital'
            },
            'rs_bhayangkara': {
                logo: '/images/bhayangkara-logo.png',
                name: 'RS Bhayangkara',
                shortName: 'RS Bhayangkara',
                tooltip: 'Keluar dari RS Bhayangkara',
                color: '#28a745', // green
                icon: 'fas fa-hospital-alt'
            }
        };

        const config = locationConfig[this.currentLocation] || locationConfig['klinik_private'];

        if (!window.__sundayClinicEmbedded) {
            // Update sidebar logo container in standalone Sunday Clinic only.
            const sidebarLogo = document.getElementById('sidebar-logo');
            const logoContainer = sidebarLogo?.parentElement;

            if (logoContainer) {
                if (isPrivateClinic) {
                    // Show original logo for private clinic
                    if (sidebarLogo) {
                        sidebarLogo.style.display = '';
                        sidebarLogo.src = config.logo;
                    }
                    // Remove hospital badge if exists
                    const hospitalBadge = logoContainer.querySelector('.hospital-brand-badge');
                    if (hospitalBadge) hospitalBadge.remove();
                } else {
                    // Hide logo and show hospital brand badge
                    if (sidebarLogo) {
                        sidebarLogo.style.display = 'none';
                    }
                    // Remove existing badge
                    const existingBadge = logoContainer.querySelector('.hospital-brand-badge');
                    if (existingBadge) existingBadge.remove();

                    // Add hospital brand badge
                    let badgeContent;
                    if (config.logo) {
                        // Use logo image
                        badgeContent = `
                            <img src="${config.logo}" alt="${config.name}" style="max-width: 120px; max-height: 80px; object-fit: contain;">
                        `;
                    } else {
                        // Icon-based badge (fallback)
                        badgeContent = `
                            <div style="background: ${config.color}; color: white; padding: 15px; border-radius: 10px;">
                                <i class="${config.icon}" style="font-size: 2rem;"></i>
                                <div style="font-weight: bold; margin-top: 8px; font-size: 0.85rem;">${config.shortName}</div>
                            </div>
                        `;
                    }

                    const badgeHtml = `
                        <div class="hospital-brand-badge text-center" style="padding: 10px; cursor: pointer;" data-tooltip="${config.tooltip}">
                            ${badgeContent}
                        </div>
                    `;
                    logoContainer.insertAdjacentHTML('beforeend', badgeHtml);

                    // Add click handler for navigation to main admin page
                    const badge = logoContainer.querySelector('.hospital-brand-badge');
                    if (badge) {
                        badge.addEventListener('click', () => {
                            window.location.href = '/staff/public/index-adminlte.html';
                        });
                    }

                    console.log('[SundayClinic] Hospital brand badge shown for:', config.name);
                }
            }
        }

        // Hide/show billing menu based on location
        // Billing is only available for private clinic
        const billingMenuItem = document.querySelector('.sc-nav-link[data-section="tagihan"]');
        if (billingMenuItem) {
            const menuItem = billingMenuItem.closest('.nav-item');
            if (menuItem) {
                if (isPrivateClinic) {
                    menuItem.style.display = '';
                    console.log('[SundayClinic] Billing menu shown (private clinic)');
                } else {
                    menuItem.style.display = 'none';
                    console.log('[SundayClinic] Billing menu hidden (hospital visit)');
                }
            }
        }

        // Add a location indicator badge in the header if not private clinic
        this.updateLocationBadge(config, isPrivateClinic);

        // Update page title based on location
        document.title = config.name;
    }

    /**
     * Update/add location badge in header for hospital visits
     */
    updateLocationBadge(config, isPrivateClinic) {
        const existingBadge = document.getElementById('location-context-badge');

        if (isPrivateClinic) {
            // Remove badge if exists
            if (existingBadge) {
                existingBadge.remove();
            }
            this.syncExaminationActionBar();
            return;
        }

        // Add or update location badge for hospital visits
        const headerContainer = document.getElementById('summary-cards-container');
        if (!headerContainer) return;

        // Check if this is an imported record (import_source exists)
        const importSourceBadge = this.importSource
            ? `<span class="badge badge-info ml-2" style="font-size: 0.85rem;">
                   <i class="fas fa-file-import mr-1"></i>${this.getImportSourceLabel()}
               </span>`
            : '';

        const badgeHtml = `
            <div id="location-context-badge" class="mr-3 d-flex align-items-center">
                <span class="badge badge-warning badge-lg" style="font-size: 0.9rem;">
                    <i class="fas fa-hospital mr-1"></i>${config.name}
                </span>${importSourceBadge}
                <small class="text-muted ml-2">(Billing tidak tersedia)</small>
            </div>
        `;

        if (existingBadge) {
            existingBadge.outerHTML = badgeHtml;
        } else {
            headerContainer.insertAdjacentHTML('afterbegin', badgeHtml);
        }
        this.syncExaminationActionBar();
    }

    /**
     * Attach global event listeners
     */
    attachEventListeners() {
        const bindOnce = (element, flag, handler) => {
            if (!element) return;
            const key = `bound${flag}`;
            if (element.dataset[key] === '1') return;
            element.addEventListener('click', handler);
            element.dataset[key] = '1';
        };

        // Save button
        const saveBtn = document.getElementById('save-record-btn');
        bindOnce(saveBtn, 'SaveAll', () => this.saveAll());

        // Section navigation
        document.querySelectorAll('[data-section-nav]').forEach(btn => {
            bindOnce(btn, 'SectionNav', (e) => {
                const section = e.currentTarget.dataset.sectionNav;
                this.scrollToSection(section);
            });
        });

        // Planning buttons (for old format obstetri category)
        const inputTindakanBtn = document.getElementById('btn-input-tindakan');
        const inputTerapiBtn = document.getElementById('btn-input-terapi');
        const resetTindakanBtn = document.getElementById('btn-reset-tindakan');
        const resetTerapiBtn = document.getElementById('btn-reset-terapi');
        const savePlanBtn = document.getElementById('save-plan');
        const docBoardPlanBtn = document.getElementById('btn-planning-docboard');

        console.log('[SundayClinic] Planning buttons found:', {
            inputTindakan: !!inputTindakanBtn,
            inputTerapi: !!inputTerapiBtn,
            resetTindakan: !!resetTindakanBtn,
            resetTerapi: !!resetTerapiBtn,
            savePlan: !!savePlanBtn,
            docBoard: !!docBoardPlanBtn
        });

        console.log('[SundayClinic] Planning functions available:', {
            openTindakanModal: typeof window.openTindakanModal,
            openTerapiModal: typeof window.openTerapiModal,
            resetTindakan: typeof window.resetTindakan,
            resetTerapi: typeof window.resetTerapi
        });

        // Note: openTindakanModal and openTerapiModal are now called via onclick in plan.js template
        // No need to add addEventListener here (was causing duplicate calls)
        if (resetTindakanBtn && window.resetTindakan) {
            console.log('[SundayClinic] Attaching resetTindakan listener');
            bindOnce(resetTindakanBtn, 'ResetTindakan', window.resetTindakan);
        }
        if (resetTerapiBtn && window.resetTerapi) {
            console.log('[SundayClinic] Attaching resetTerapi listener');
            bindOnce(resetTerapiBtn, 'ResetTerapi', window.resetTerapi);
        }
        if (savePlanBtn) {
            console.log('[SundayClinic] Attaching savePlanningObstetri listener');
            bindOnce(savePlanBtn, 'SavePlanning', () => this.savePlanningObstetri());
        }
        if (docBoardPlanBtn) {
            bindOnce(docBoardPlanBtn, 'DocBoardSchedule', () => this.openDocBoardSchedule());
        }

        // Render terapi items list if container exists
        if (document.getElementById('terapi-items-container') && window.renderTerapiItemsList) {
            console.log('[SundayClinic] Rendering terapi items list');
            window.renderTerapiItemsList();
        }

        // Render tindakan items list if container exists
        if (document.getElementById('tindakan-items-container') && window.renderTindakanItemsList) {
            console.log('[SundayClinic] Rendering tindakan items list');
            window.renderTindakanItemsList();
        }

        // Physical Exam save button (for old format obstetri category)
        const savePhysicalExamBtn = document.getElementById('save-physical-exam');
        if (savePhysicalExamBtn) {
            console.log('[SundayClinic] Attaching savePhysicalExam listener');
            bindOnce(savePhysicalExamBtn, 'SavePhysicalExam', () => this.savePhysicalExam());
        }

        // USG save button (for old format obstetri category)
        /* const saveUSGBtn = document.getElementById('save-usg');
        if (saveUSGBtn) {
            console.log('[SundayClinic] Attaching saveUSGExam listener');
            saveUSGBtn.addEventListener('click', () => this.saveUSGExam());
        } */

        // Warn before leaving if there are unsaved changes
        if (!this.beforeUnloadBound) {
            window.addEventListener('beforeunload', (e) => {
                if (stateManager.hasUnsavedChanges()) {
                    e.preventDefault();
                    e.returnValue = 'You have unsaved changes. Are you sure you want to leave?';
                    return e.returnValue;
                }
            });
            this.beforeUnloadBound = true;
        }
    }

    scheduleMetadataRefresh(delay = 1200) {
        if (!this.currentMrId) {
            return;
        }

        if (this.softRefreshTimer) {
            clearTimeout(this.softRefreshTimer);
        }

        this.softRefreshTimer = setTimeout(async () => {
            if (this.softRefreshInFlight || stateManager.hasUnsavedChanges()) {
                return;
            }

            this.softRefreshInFlight = true;
            try {
                await this.fetchRecord(this.currentMrId, { silent: true, rerender: false });
            } catch (error) {
                console.warn('[SundayClinic] Background metadata refresh skipped:', error.message);
            } finally {
                this.softRefreshInFlight = false;
                if (this.recordInvalidationPending && !stateManager.hasUnsavedChanges()) {
                    this.scheduleRealtimeRecordRefresh(stateManager.getState().activeSection);
                }
            }
        }, delay);
    }

    /**
     * Save all sections
     */
    async saveAll() {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk menyimpan rekam medis.')) return;

        try {
            this.showLoading('Menyimpan...');

            const sections = Object.keys(this.components);
            const savePromises = [];

            for (const section of sections) {
                const component = this.components[section];
                if (component.save) {
                    savePromises.push(
                        component.save(stateManager.getState())
                            .catch(error => {
                                console.error(`Failed to save ${section}:`, error);
                                return { success: false, section, error: error.message };
                            })
                    );
                }
            }

            const results = await Promise.all(savePromises);

            // Check if all successful
            const failures = results.filter(r => !r.success);

            if (failures.length > 0) {
                throw new Error(`Failed to save: ${failures.map(f => f.section).join(', ')}`);
            }

            // Mark as clean
            stateManager.markClean();

            this.showSuccess('Data berhasil disimpan!');

        } catch (error) {
            console.error('[SundayClinic] Save failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
        }
    }

    /**
     * Save Planning for obstetri category (old format)
     */
    getPlanningFormData() {
        const recordDatetime = document.getElementById('planning-datetime')?.value || '';
        const recordDate = recordDatetime.split('T')[0] || '';
        // Both kontrol keys are always emitted ('' when unset) so the unsaved-planning check stays symmetric.
        const kontrolInterval = document.getElementById('planning-kontrol-interval')?.value || '';
        const kontrolManual = document.getElementById('planning-kontrol-date-manual')?.value || '';
        return {
            record_datetime: recordDatetime,
            record_date: recordDate,
            record_time: recordDatetime.split('T')[1] || '',
            tindakan: document.getElementById('planning-tindakan')?.value || '',
            terapi: document.getElementById('planning-terapi')?.value || '',
            rencana: document.getElementById('planning-rencana')?.value || '',
            kontrol_interval: kontrolInterval,
            kontrol_date: computeKontrolDate(recordDate, kontrolInterval, kontrolManual)
        };
    }

    getPersistedPlanningData() {
        return stateManager.get('persistedMedicalRecords')?.byType?.planning?.data || {};
    }

    escapeDocBoardHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    showDocBoardModal() {
        const modal = document.getElementById('drd-docboard-modal');
        if (!modal) throw new Error('Modal DocBoard belum tersedia. Buka ulang bagian Planning.');
        const jquery = window.jQuery || window.$;
        if (!jquery?.fn?.modal) throw new Error('Komponen modal belum siap. Muat ulang halaman.');
        jquery(modal).modal({ backdrop: 'static', keyboard: false, show: true });
        return modal;
    }

    setDocBoardModalContent(bodyHtml, footerHtml = '') {
        const body = document.getElementById('drd-docboard-modal-body');
        const footer = document.getElementById('drd-docboard-modal-footer');
        if (!body || !footer) return false;
        body.innerHTML = bodyHtml;
        footer.innerHTML = footerHtml;
        return true;
    }

    async openDocBoardSchedule() {
        if (!await this.requireAccountPermission('docboard.view', 'Akses ditolak untuk membuka DocBoard.')) return;
        try {
            this.docBoardScheduleState = null;
            this.docBoardScheduleSubmitting = false;
            this.showDocBoardModal();
            const currentPlanning = this.getPlanningFormData();
            const persistedPlanning = this.getPersistedPlanningData();
            if (hasUnsavedPlanning(currentPlanning, persistedPlanning)) {
                this.setDocBoardModalContent(`
                    <div class="sc-docboard-save-prompt">
                        <div class="sc-docboard-prompt-icon"><i class="fas fa-save"></i></div>
                        <h6>Planning belum disimpan</h6>
                        <p class="mb-0">DocBoard hanya membaca Rencana resmi yang sudah tersimpan pada DRD. Simpan Planning terlebih dahulu untuk melanjutkan.</p>
                    </div>
                `, `
                    <button type="button" class="btn btn-light" data-dismiss="modal">Batal</button>
                    <button type="button" class="btn btn-primary" id="save-planning-then-docboard">
                        <i class="fas fa-save mr-1"></i>Simpan Planning &amp; lanjut
                    </button>
                `);
                document.getElementById('save-planning-then-docboard')?.addEventListener('click', async (event) => {
                    const button = event.currentTarget;
                    button.disabled = true;
                    button.innerHTML = '<span class="spinner-border spinner-border-sm mr-1"></span>Menyimpan...';
                    const saved = await this.savePlanningObstetri({ successMessage: 'Planning tersimpan. Memuat DocBoard...' });
                    if (saved) await this.loadDocBoardPreview();
                    else {
                        button.disabled = false;
                        button.innerHTML = '<i class="fas fa-save mr-1"></i>Simpan Planning &amp; lanjut';
                    }
                }, { once: true });
                return;
            }
            await this.loadDocBoardPreview();
        } catch (error) {
            console.error('[SundayClinic] Open DocBoard schedule failed:', error);
            this.showError(error.message || 'Gagal membuka jadwal DocBoard.');
        }
    }

    async loadDocBoardPreview(scheduleDate = '', preserveForm = false) {
        const state = stateManager.getState();
        const mrId = state.currentMrId;
        if (!mrId) throw new Error('DRD tidak ditemukan.');
        const prior = preserveForm ? this.docBoardScheduleState?.form : null;
        this.setDocBoardModalContent(`
            <div class="sc-docboard-loading">
                <span class="spinner-border text-info" role="status"></span>
                <span>Membaca data resmi DRD...</span>
            </div>
        `);
        try {
            const response = await apiClient.post('/api/docboard/from-drd/preview', {
                mr_id: mrId,
                ...(scheduleDate ? { schedule_date: scheduleDate } : {})
            });
            const preview = response.preview;
            const suggestions = preview.suggestions || {};
            this.docBoardScheduleState = {
                preview,
                idempotencyKey: this.docBoardScheduleState?.idempotencyKey || createScheduleIdempotencyKey(mrId),
                form: prior ? {
                    ...prior,
                    schedule_date: scheduleDate || prior.schedule_date
                } : {
                    kind: suggestions.kind || 'surgery',
                    schedule_date: suggestions.scheduleDate || '',
                    schedule_time: suggestions.scheduleTime || '',
                    location: suggestions.location || '',
                    procedure_category: suggestions.procedureCategory || '',
                    operation_type_ids: Array.isArray(suggestions.operationTypeIds)
                        ? suggestions.operationTypeIds.map(Number)
                        : [],
                    operation_type_other: ''
                }
            };
            this.renderDocBoardScheduleForm();
        } catch (error) {
            console.error('[SundayClinic] DRD DocBoard preview failed:', error);
            this.setDocBoardModalContent(`
                <div class="alert alert-danger mb-0" role="alert">
                    <i class="fas fa-exclamation-circle mr-1"></i>${this.escapeDocBoardHtml(error.message || 'Gagal memuat data DRD.')}
                </div>
            `, `
                <button type="button" class="btn btn-light" data-dismiss="modal">Tutup</button>
                <button type="button" class="btn btn-outline-primary" id="retry-docboard-preview">Coba lagi</button>
            `);
            document.getElementById('retry-docboard-preview')?.addEventListener('click', () => this.loadDocBoardPreview(scheduleDate, preserveForm), { once: true });
        }
    }

    renderDocBoardScheduleForm() {
        const state = this.docBoardScheduleState;
        if (!state?.preview || !state.form) return;
        const { preview, form } = state;
        const escape = value => this.escapeDocBoardHtml(value);
        const operationTypes = preview.options?.operation_types || [];
        const procedureCategories = preview.options?.procedure_categories || [];
        const locations = preview.options?.locations || [];
        const selectedIds = new Set((form.operation_type_ids || []).map(Number));
        const warnings = preview.warnings || [];

        const operationHtml = form.kind === 'surgery' ? `
            <div class="form-group">
                <label class="font-weight-bold">Jenis operasi <span class="text-danger">*</span></label>
                <small class="text-muted d-block mb-2">Bisa memilih lebih dari satu.</small>
                <input type="search" class="form-control form-control-sm mb-2" id="drd-docboard-operation-search"
                       placeholder="Cari SC, kuret, TAH, BSO, dan lainnya">
                <div class="sc-docboard-operation-list" id="drd-docboard-operation-list">
                    ${operationTypes.map(type => {
                        const label = type.code || type.name_id || type.name || '';
                        const search = [type.code, type.name_id, type.name, type.category].filter(Boolean).join(' ');
                        return `<button type="button" class="sc-docboard-operation-chip${selectedIds.has(Number(type.id)) ? ' selected' : ''}"
                                    data-operation-id="${escape(type.id)}" data-operation-search="${escape(search.toLowerCase())}">
                                    ${escape(label)}
                                </button>`;
                    }).join('')}
                </div>
            </div>
            <div class="form-group">
                <label for="drd-docboard-operation-other">Operasi lain yang belum ada di daftar</label>
                <textarea class="form-control" rows="2" id="drd-docboard-operation-other"
                          placeholder="Satu jenis per baris">${escape(form.operation_type_other)}</textarea>
            </div>
        ` : `
            <div class="form-group">
                <label class="font-weight-bold" for="drd-docboard-procedure">Jenis tindakan <span class="text-danger">*</span></label>
                <select class="form-control" id="drd-docboard-procedure">
                    <option value="">Pilih tindakan</option>
                    ${procedureCategories.map(category => `<option value="${escape(category)}"${form.procedure_category === category ? ' selected' : ''}>${escape(category)}</option>`).join('')}
                </select>
            </div>
        `;

        this.setDocBoardModalContent(`
            <div class="sc-docboard-readonly-grid">
                <div><span>Pasien</span><strong>${escape(preview.patient?.name || '-')}</strong></div>
                <div><span>DRD</span><strong>${escape(preview.mr_id)}</strong></div>
                <div><span>Kunjungan</span><strong>${escape(preview.visit?.location || '-')}</strong></div>
            </div>
            <div class="form-group mt-3">
                <label class="font-weight-bold">Diagnosis dari DRD</label>
                <textarea class="form-control sc-docboard-readonly" rows="4" readonly>${escape(preview.diagnosis || 'Diagnosis belum tersimpan')}</textarea>
                <small class="text-muted">Untuk mengoreksi diagnosis, simpan perubahan terlebih dahulu pada bagian Diagnosis DRD.</small>
            </div>
            ${warnings.length ? `<div class="alert alert-warning py-2"><ul class="mb-0 pl-3">${warnings.map(item => `<li>${escape(item)}</li>`).join('')}</ul></div>` : ''}
            <div class="sc-docboard-kind" role="radiogroup" aria-label="Jenis jadwal DocBoard">
                <label class="${form.kind === 'surgery' ? 'selected' : ''}">
                    <input type="radio" name="drd-docboard-kind" value="surgery"${form.kind === 'surgery' ? ' checked' : ''}> Operasi
                </label>
                <label class="${form.kind === 'procedure' ? 'selected' : ''}">
                    <input type="radio" name="drd-docboard-kind" value="procedure"${form.kind === 'procedure' ? ' checked' : ''}> Tindakan
                </label>
            </div>
            ${operationHtml}
            <div class="form-row">
                <div class="form-group col-md-4">
                    <label class="font-weight-bold" for="drd-docboard-date">Tanggal <span class="text-danger">*</span></label>
                    <input type="date" class="form-control" id="drd-docboard-date" min="${escape(preview.today)}" value="${escape(form.schedule_date)}">
                </div>
                <div class="form-group col-md-4">
                    <label class="font-weight-bold" for="drd-docboard-time">Jam <span class="text-danger">*</span></label>
                    <input type="time" class="form-control" id="drd-docboard-time" value="${escape(form.schedule_time)}">
                </div>
                <div class="form-group col-md-4">
                    <label class="font-weight-bold" for="drd-docboard-location">Lokasi <span class="text-danger">*</span></label>
                    <select class="form-control" id="drd-docboard-location">
                        <option value="">Pilih lokasi</option>
                        ${locations.map(location => `<option value="${escape(location.value)}"${form.location === location.value ? ' selected' : ''}>${escape(location.label)}</option>`).join('')}
                    </select>
                </div>
            </div>
        `, `
            <button type="button" class="btn btn-light" data-dismiss="modal">Batal</button>
            <button type="button" class="btn btn-info" id="submit-drd-docboard"${preview.can_create ? '' : ' disabled'}>
                <i class="fas fa-calendar-check mr-1"></i>Simpan ke DocBoard
            </button>
        `);
        this.bindDocBoardScheduleForm();
    }

    bindDocBoardScheduleForm() {
        const state = this.docBoardScheduleState;
        if (!state) return;
        document.querySelectorAll('input[name="drd-docboard-kind"]').forEach(input => {
            input.addEventListener('change', event => {
                state.form.kind = event.currentTarget.value;
                this.renderDocBoardScheduleForm();
            });
        });
        document.getElementById('drd-docboard-date')?.addEventListener('change', event => {
            state.form.schedule_date = event.currentTarget.value;
            this.loadDocBoardPreview(state.form.schedule_date, true);
        });
        document.getElementById('drd-docboard-time')?.addEventListener('input', event => {
            state.form.schedule_time = event.currentTarget.value;
        });
        document.getElementById('drd-docboard-location')?.addEventListener('change', event => {
            state.form.location = event.currentTarget.value;
        });
        document.getElementById('drd-docboard-procedure')?.addEventListener('change', event => {
            state.form.procedure_category = event.currentTarget.value;
        });
        document.getElementById('drd-docboard-operation-other')?.addEventListener('input', event => {
            state.form.operation_type_other = event.currentTarget.value;
        });
        document.querySelectorAll('[data-operation-id]').forEach(button => {
            button.addEventListener('click', event => {
                const operationId = Number(event.currentTarget.dataset.operationId);
                const selected = new Set((state.form.operation_type_ids || []).map(Number));
                if (selected.has(operationId)) selected.delete(operationId);
                else selected.add(operationId);
                state.form.operation_type_ids = [...selected];
                this.renderDocBoardScheduleForm();
            });
        });
        document.getElementById('drd-docboard-operation-search')?.addEventListener('input', event => {
            const query = event.currentTarget.value.toLowerCase().trim();
            document.querySelectorAll('[data-operation-search]').forEach(button => {
                button.hidden = Boolean(query) && !button.dataset.operationSearch.includes(query);
            });
        });
        document.getElementById('submit-drd-docboard')?.addEventListener('click', () => this.submitDocBoardSchedule());
    }

    async submitDocBoardSchedule() {
        if (this.docBoardScheduleSubmitting) return;
        if (!await this.requireAccountPermission('docboard.write', 'Akses ditolak untuk membuat jadwal DocBoard.')) return;
        const state = this.docBoardScheduleState;
        if (!state?.preview?.can_create) {
            this.showError('Diagnosis DRD belum disimpan. Simpan bagian Diagnosis terlebih dahulu.');
            return;
        }
        const errors = validateDocBoardSchedule(state.form, {
            today: state.preview.today,
            procedureCategories: state.preview.options?.procedure_categories || [],
            operationTypeIds: (state.preview.options?.operation_types || []).map(type => Number(type.id))
        });
        if (errors.length) {
            this.showError(errors[0]);
            return;
        }

        const button = document.getElementById('submit-drd-docboard');
        this.docBoardScheduleSubmitting = true;
        if (button) {
            button.disabled = true;
            button.innerHTML = '<span class="spinner-border spinner-border-sm mr-1"></span>Menyimpan...';
        }
        try {
            const payload = buildDocBoardScheduleRequest(
                state.form,
                state.preview.mr_id,
                state.idempotencyKey
            );
            const result = await apiClient.post('/api/docboard/from-drd', payload);
            const planningRoot = document.querySelector('#sunday-clinic-content [data-planning-mr-id]');
            if (planningRoot?.dataset.planningMrId === state.preview.mr_id) {
                loadPlannedSc(stateManager.getState(), planningRoot);
            }
            const typeLabel = result.kind === 'surgery' ? 'Operasi' : 'Tindakan';
            const status = document.getElementById('planning-docboard-status');
            if (status) {
                status.textContent = result.created
                    ? `${typeLabel} sudah masuk DocBoard.`
                    : `${typeLabel} yang sama sudah ada di DocBoard.`;
                status.className = 'text-success';
            }
            this.setDocBoardModalContent(`
                <div class="sc-docboard-result">
                    <div class="sc-docboard-result-icon"><i class="fas fa-check"></i></div>
                    <h5>${result.created ? 'Jadwal berhasil dibuat' : 'Jadwal sudah tersedia'}</h5>
                    <p>${this.escapeDocBoardHtml(typeLabel)} untuk ${this.escapeDocBoardHtml(state.preview.patient?.name || '')}</p>
                    <dl>
                        <dt>Tanggal</dt><dd>${this.escapeDocBoardHtml(state.form.schedule_date)}</dd>
                        <dt>Jam</dt><dd>${this.escapeDocBoardHtml(state.form.schedule_time)}</dd>
                        <dt>DRD</dt><dd>${this.escapeDocBoardHtml(state.preview.mr_id)}</dd>
                    </dl>
                </div>
            `, `
                <button type="button" class="btn btn-light" data-dismiss="modal">Tutup</button>
                <a class="btn btn-info" href="${this.escapeDocBoardHtml(result.href)}" target="_blank" rel="noopener">
                    <i class="fas fa-external-link-alt mr-1"></i>Buka di DocBoard
                </a>
            `);
            this.showSuccess(result.created ? 'Jadwal berhasil dimasukkan ke DocBoard.' : 'Jadwal yang sama sudah tersedia di DocBoard.');
        } catch (error) {
            console.error('[SundayClinic] Create DocBoard schedule failed:', error);
            this.showError(error.message || 'Gagal membuat jadwal DocBoard.');
            if (button) {
                button.disabled = false;
                button.innerHTML = '<i class="fas fa-calendar-check mr-1"></i>Simpan ke DocBoard';
            }
        } finally {
            this.docBoardScheduleSubmitting = false;
        }
    }

    async savePlanningObstetri(options = {}) {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk menyimpan planning.')) return false;

        // Prevent double submission
        if (this._savingPlanning) {
            console.warn('[SundayClinic] Planning save already in progress, ignoring duplicate call');
            return false;
        }
        this._savingPlanning = true;

        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('planning-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                this._savingPlanning = false;
                return false;
            }

            this.showLoading('Menyimpan Planning...');

            const data = {
                ...this.getPlanningFormData(),
                saved_at: new Date().toISOString()
            };

            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id;

            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            if (typeof window.savePlanningTerapiEdits !== 'function') {
                throw new Error('Form resep belum siap. Muat ulang halaman sebelum menyimpan Planning.');
            }
            await window.savePlanningTerapiEdits(mrId);
            if (stateManager.getState().currentMrId !== mrId) {
                throw new Error('Kunjungan berubah. Buka kembali Planning yang ingin disimpan.');
            }

            const result = await apiClient.saveSection(mrId, 'planning', data);
            console.log('[SundayClinic] Planning saved successfully:', result);

            this.showSuccess(options.successMessage || 'Planning berhasil disimpan!');

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();
            return true;

        } catch (error) {
            console.error('[SundayClinic] Save Planning failed:', error);
            this.showError(error.message);
            return false;
        } finally {
            this.hideLoading();
            this._savingPlanning = false;
        }
    }

    /**
     * Save Pemeriksaan Obstetri
     */
    async savePemeriksaanObstetri() {
        if (!await this.requireAccountPermission('physical_exam.edit', 'Akses ditolak untuk menyimpan pemeriksaan.')) return;

        // Prevent double submission
        if (this._savingPemeriksaanObstetri) {
            console.warn('[SundayClinic] Pemeriksaan Obstetri save already in progress, ignoring duplicate call');
            return;
        }
        this._savingPemeriksaanObstetri = true;
        
        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('pemeriksaan-obstetri-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                this._savingPemeriksaanObstetri = false;
                return;
            }

            this.showLoading('Menyimpan Pemeriksaan Obstetri...');

            const data = {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                findings: document.getElementById('pemeriksaan-obstetri-findings')?.value || '',
                saved_at: new Date().toISOString()
            };

            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id;

            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            // Send to API using sunday-clinic endpoint with mrId
            const result = await apiClient.saveSection(mrId, 'pemeriksaan_obstetri', data);
            console.log('[SundayClinic] Pemeriksaan Obstetri saved successfully:', result);

            this.showSuccess('Pemeriksaan Obstetri berhasil disimpan!');

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

        } catch (error) {
            console.error('[SundayClinic] Save Pemeriksaan Obstetri failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
            this._savingPemeriksaanObstetri = false;
        }
    }

    /**
     * Save USG for obstetri category
     */
    async saveUSGExam() {
        if (!await this.requireAccountPermission('usg_exam.edit', 'Akses ditolak untuk menyimpan USG.')) return;

        // Prevent double submission
        if (this._savingUSG) {
            console.warn('[SundayClinic] USG save already in progress, ignoring duplicate call');
            return;
        }
        this._savingUSG = true;

        const saveBtn = document.getElementById('btn-save-usg');
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Menyimpan...';
        }

        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('usg-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Simpan USG';
                }
                this._savingUSG = false;
                return;
            }

            this.showLoading('Menyimpan USG...');

            // Detect active trimester
            const activeTrimesterInput = document.querySelector('.trimester-selector .btn.active input');
            const trimester = activeTrimesterInput ? activeTrimesterInput.value : 'first';

            // Collect USG data directly from DOM
            // Collect contraception for trimester 3
            const contraception = [];
            ['steril', 'iud', 'iud_mirena', 'implant', 'injection', 'pill', 'condom', 'vasectomy', 'none'].forEach(method => {
                if (document.querySelector(`[name="t3_contra_${method}"]`)?.checked) {
                    contraception.push(method);
                }
            });

            // Collect screening checkboxes
            const screeningCheckboxes = [
                'hemisphere', 'lateral_vent', 'cavum', 'profile', 'nasal_bone', 'upper_lip',
                '4chamber', 'heart_left', 'apex', 'heart_size', 'vertebra', 'skin',
                'upper_limbs', 'lower_limbs', 'stomach', 'liver', 'kidneys', 'bladder', 'cord', 'abdominal_wall',
                'no_anomaly', 'suspect'
            ];
            const screeningData = {
                date: document.querySelector('[name="scr_date"]')?.value || '',
                gender: document.querySelector('input[name="scr_gender"]:checked')?.value || '',
                suspect_notes: document.querySelector('[name="scr_suspect_notes"]')?.value || ''
            };
            screeningCheckboxes.forEach(name => {
                screeningData[name] = document.querySelector(`[name="scr_${name}"]`)?.checked || false;
            });

            // Get existing photos data
            let photos = [];
            try {
                const photosDataEl = document.getElementById('usg-photos-data');
                if (photosDataEl && photosDataEl.value) {
                    photos = JSON.parse(photosDataEl.value.replace(/&quot;/g, '"') || '[]');
                }
            } catch (e) { photos = []; }

            // Twins have their own fields (Embrio/Janin A and B), read by the form component.
            const usgForm = this.components[SECTIONS.USG];
            const isMultiple = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value === 'multiple';

            const data = {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                current_trimester: trimester,
                trimester_1: {
                    date: document.querySelector('[name="t1_date"]')?.value || '',
                    embryo_count: document.querySelector('input[name="t1_embryo_count"]:checked')?.value || '',
                    embryos: isMultiple('t1_embryo_count') ? usgForm.collectTwinFirstTrimesterData('t1') : undefined,
                    gs: document.querySelector('[name="t1_gs"]')?.value || '',
                    crl: document.querySelector('[name="t1_crl"]')?.value || '',
                    ga_weeks: document.querySelector('[name="t1_ga_weeks"]')?.value || '',
                    heart_rate: document.querySelector('[name="t1_heart_rate"]')?.value || '',
                    implantation: document.querySelector('input[name="t1_implantation"]:checked')?.value || '',
                    edd: document.querySelector('[name="t1_edd"]')?.value || '',
                    lmp: document.querySelector('[name="t1_lmp"]')?.value || '',
                    ga_from_edd: document.getElementById('t1-ga-calculated')?.value || '',
                    nt: document.querySelector('[name="t1_nt"]')?.value || '',
                    notes: document.querySelector('[name="t1_notes"]')?.value || ''
                },
                trimester_2: {
                    date: document.querySelector('[name="t2_date"]')?.value || '',
                    fetus_count: document.querySelector('input[name="t2_fetus_count"]:checked')?.value || '',
                    fetuses: isMultiple('t2_fetus_count') ? usgForm.collectTwinFetusData('t2') : undefined,
                    gender: document.querySelector('input[name="t2_gender"]:checked')?.value || '',
                    fetus_lie: document.querySelector('input[name="t2_fetus_lie"]:checked')?.value || '',
                    presentation: document.querySelector('input[name="t2_presentation"]:checked')?.value || '',
                    bpd: document.querySelector('[name="t2_bpd"]')?.value || '',
                    ac: document.querySelector('[name="t2_ac"]')?.value || '',
                    fl: document.querySelector('[name="t2_fl"]')?.value || '',
                    heart_rate: document.querySelector('[name="t2_heart_rate"]')?.value || '',
                    placenta: document.querySelector('input[name="t2_placenta"]:checked')?.value || '',
                    placenta_previa: document.querySelector('[name="t2_placenta_previa"]')?.value || '',
                    afi: document.querySelector('[name="t2_afi"]')?.value || '',
                    efw: document.querySelector('[name="t2_efw"]')?.value || '',
                    edd: document.querySelector('[name="t2_edd"]')?.value || '',
                    lmp: document.querySelector('[name="t2_lmp"]')?.value || '',
                    ga_from_edd: document.getElementById('t2-ga-calculated')?.value || '',
                    notes: document.querySelector('[name="t2_notes"]')?.value || ''
                },
                screening: screeningData,
                trimester_3: {
                    date: document.querySelector('[name="t3_date"]')?.value || '',
                    fetus_count: document.querySelector('input[name="t3_fetus_count"]:checked')?.value || '',
                    fetuses: isMultiple('t3_fetus_count') ? usgForm.collectTwinFetusData('t3') : undefined,
                    gender: document.querySelector('input[name="t3_gender"]:checked')?.value || '',
                    fetus_lie: document.querySelector('input[name="t3_fetus_lie"]:checked')?.value || '',
                    presentation: document.querySelector('input[name="t3_presentation"]:checked')?.value || '',
                    bpd: document.querySelector('[name="t3_bpd"]')?.value || '',
                    ac: document.querySelector('[name="t3_ac"]')?.value || '',
                    fl: document.querySelector('[name="t3_fl"]')?.value || '',
                    heart_rate: document.querySelector('[name="t3_heart_rate"]')?.value || '',
                    placenta: document.querySelector('input[name="t3_placenta"]:checked')?.value || '',
                    placenta_previa: document.querySelector('[name="t3_placenta_previa"]')?.value || '',
                    afi: document.querySelector('[name="t3_afi"]')?.value || '',
                    efw: document.querySelector('[name="t3_efw"]')?.value || '',
                    edd: document.querySelector('[name="t3_edd"]')?.value || '',
                    lmp: document.querySelector('[name="t3_lmp"]')?.value || '',
                    ga_from_edd: document.getElementById('t3-ga-calculated')?.value || '',
                    membrane_sweep: document.querySelector('input[name="t3_membrane_sweep"]:checked')?.value || '',
                    contraception: contraception
                },
                photos: photos,
                saved_at: new Date().toISOString()
            };

            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id;

            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            // Send to API using sunday-clinic endpoint with mrId
            const result = await apiClient.saveSection(mrId, 'usg', data);
            console.log('[SundayClinic] USG saved successfully:', result);

            this.showSuccess('Data USG berhasil disimpan!');

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

            // Auto-generate and persist diagnosis from latest local state.
            await this.autoGenerateAndPersistDiagnosis({ usg: data });

        } catch (error) {
            console.error('[SundayClinic] Save USG failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
            this._savingUSG = false;

            // Re-enable button
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Simpan USG';
            }
        }
    }

    /**
     * Save Physical Exam for obstetri category (old format)
     */
    async savePhysicalExam() {
        if (!await this.requireAccountPermission('physical_exam.edit', 'Akses ditolak untuk menyimpan pemeriksaan fisik.')) return;

        // Prevent double submission
        if (this._savingPhysicalExam) {
            console.warn('[SundayClinic] Physical Exam save already in progress, ignoring duplicate call');
            return;
        }
        
        this._savingPhysicalExam = true;
        
        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('physical-exam-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                this._savingPhysicalExam = false;
                return;
            }

            this.showLoading('Menyimpan Pemeriksaan Fisik...');

            const data = {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                tekanan_darah: document.getElementById('pe-tekanan-darah')?.value || '',
                nadi: document.getElementById('pe-nadi')?.value || '',
                suhu: document.getElementById('pe-suhu')?.value || '',
                respirasi: document.getElementById('pe-respirasi')?.value || '',
                tinggi_badan: document.getElementById('pe-tinggi-badan')?.value || '',
                berat_badan: document.getElementById('pe-berat-badan')?.value || '',
                imt: document.getElementById('pe-imt')?.value || '',
                kategori_imt: document.getElementById('pe-kategori-imt')?.value || '',
                kepala_leher: document.getElementById('pe-kepala-leher')?.value || '',
                thorax: document.getElementById('pe-thorax')?.value || '',
                abdomen: document.getElementById('pe-abdomen')?.value || '',
                ekstremitas: document.getElementById('pe-ekstremitas')?.value || ''
            };

            const state = stateManager.getState();

            // Patient ID is in derived state
            const patientId = state.derived?.patientId ||
                             state.recordData?.patientId ||
                             state.patientData?.id;

            if (!patientId) {
                throw new Error('Patient ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            // Get MR ID from state
            const mrId = state.currentMrId || state.recordData?.mrId || state.recordData?.mr_id;
            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            // Use the new section save endpoint with mr_id
            const result = await apiClient.saveSection(mrId, 'physical_exam', data);
            console.log('[SundayClinic] Physical Exam saved successfully:', result);

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

            this.showSuccess('Pemeriksaan Fisik berhasil disimpan!');

        } catch (error) {
            console.error('[SundayClinic] Save Physical Exam failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
            this._savingPhysicalExam = false;
        }
    }

    /**
     * Navigate to specific section (one section per page)
     */
    async navigateToSection(section) {
        console.log('[SundayClinic] Navigating to section:', section);

        // Re-render with only the selected section
        await this.render(section);

        // Sync mobile footer nav (for ?mobile=1 mode)
        if (window.syncMobileNavSection) {
            window.syncMobileNavSection(section);
        }
    }

    /**
     * Show loading overlay
     */
    showLoading(message = 'Memuat...') {
        const overlay = document.getElementById('loading-overlay');
        if (overlay) {
            overlay.querySelector('.loading-message').textContent = message;
            overlay.style.display = 'flex';
        }
    }

    /**
     * Hide loading overlay
     */
    hideLoading() {
        const overlay = document.getElementById('loading-overlay');
        if (overlay) {
            overlay.style.display = 'none';
        }
    }

    /**
     * Save Anamnesa
     */
    async saveAnamnesa() {
        if (!await this.requireAccountPermission('anamnesa.edit', 'Akses ditolak untuk menyimpan anamnesa.')) return;

        // Prevent double submission
        if (this._savingAnamnesa) {
            console.warn('[SundayClinic] Anamnesa save already in progress, ignoring duplicate call');
            return;
        }
        this._savingAnamnesa = true;
        
        const btn = document.getElementById('btn-update-anamnesa');
        if (!btn) {
            this._savingAnamnesa = false;
            return;
        }

        // Disable button
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';

        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('anamnesa-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-save"></i> Simpan';
                this._savingAnamnesa = false;
                return;
            }

            // Collect all field values
            const data = {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                keluhan_utama: document.getElementById('anamnesa-keluhan-utama')?.value || '',
                riwayat_kehamilan_saat_ini: document.getElementById('anamnesa-riwayat-kehamilan')?.value || '',
                hpht: document.getElementById('anamnesa-hpht')?.value || '',
                hpl: document.getElementById('anamnesa-hpl')?.value || '',
                usia_kehamilan: document.getElementById('anamnesa-usia-kehamilan-display')?.value || '',
                detail_riwayat_penyakit: document.getElementById('anamnesa-detail-riwayat')?.value || '',
                riwayat_keluarga: document.getElementById('anamnesa-riwayat-keluarga')?.value || '',
                alergi_obat: document.getElementById('anamnesa-alergi-obat')?.value || '',
                alergi_makanan: document.getElementById('anamnesa-alergi-makanan')?.value || '',
                alergi_lingkungan: document.getElementById('anamnesa-alergi-lingkungan')?.value || '',
                gravida: document.getElementById('anamnesa-gravida')?.value || '',
                para: document.getElementById('anamnesa-para')?.value || '',
                abortus: document.getElementById('anamnesa-abortus')?.value || '',
                anak_hidup: document.getElementById('anamnesa-anak-hidup')?.value || '',
                usia_menarche: document.getElementById('anamnesa-usia-menarche')?.value || '',
                lama_siklus: document.getElementById('anamnesa-lama-siklus')?.value || '',
                siklus_teratur: document.getElementById('anamnesa-siklus-teratur')?.value || '',
                metode_kb_terakhir: document.getElementById('anamnesa-metode-kb')?.value || '',
                kegagalan_kb: document.getElementById('anamnesa-kegagalan-kb')?.value || '',
                jenis_kb_gagal: document.getElementById('anamnesa-jenis-kb-gagal')?.value || ''
            };

            // Collect riwayat persalinan data if available
            if (typeof window.collectRiwayatPersalinanData === 'function') {
                const rpData = window.collectRiwayatPersalinanData();
                if (rpData) {
                    data.riwayat_persalinan = rpData.riwayat_persalinan || [];
                    data.riwayat_ektopik = rpData.riwayat_ektopik || '';
                    data.ektopik_kehamilan_ke = rpData.ektopik_kehamilan_ke || null;
                }
            }

            // Get MR ID and token from state
            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id;

            if (!mrId) {
                this.showError('MR ID tidak ditemukan');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-save"></i> Simpan';
                return;
            }

            // Get token
            const token = window.getToken();
            if (!token) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-save"></i> Simpan';
                return;
            }

            // Set by the patient's own form; no field shows it, so it is handed back as loaded.
            if (state.recordData?.anamnesa?.pasca_salin === true) data.pasca_salin = true;

            // Add saved timestamp
            data.saved_at = new Date().toISOString();

            // Send to API using sunday-clinic endpoint with mrId
            const result = await apiClient.saveSection(mrId, 'anamnesa', data);
            console.log('[SundayClinic] Anamnesa saved successfully:', result);

            // Show success message
            this.showSuccess('Anamnesa berhasil disimpan!');

            // The anamnesa is saved: restore the button now, so it does not keep saying
            // "Menyimpan..." while the "Lengkapi kehamilan sebelumnya" dialog waits for staff.
            // _savingAnamnesa stays set until the finally block, so a second click is still ignored.
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-save"></i> Simpan';

            // Update live queue status (fire-and-forget)
            this.updateQueueStatusSafe('anamnesa').catch(() => {});

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

            // Pregnancy episodes: only after a successful save, obstetri visits only.
            // Failures here never undo or hide the saved anamnesa. This runs BEFORE the diagnosis:
            // runAfterSave clears window.__pregnancyHistoryTotals and the card's re-mount republishes
            // it, so the diagnosis never uses a snapshot taken before the new pregnancy was created.
            // If the step fails or is cancelled the holder stays cleared (per-visit/form logic).
            if (this.currentCategory === MR_CATEGORIES.OBSTETRI && window.PregnancyHistoryCard) {
                try {
                    await window.PregnancyHistoryCard.runAfterSave(stateManager.getState());
                } catch (pregnancyError) {
                    console.error('[SundayClinic] Pregnancy resolve failed:', pregnancyError);
                    if (typeof window.PregnancyHistoryCard.clearTotals === 'function') window.PregnancyHistoryCard.clearTotals();
                }
                // This step can close the previous pregnancy or start a new one.
                this.refreshBirthSignal();
            }

            // Auto-generate diagnosis from latest local state.
            await this.autoGenerateAndPersistDiagnosis({ anamnesa: data });

            // Re-enable button
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-save"></i> Simpan';

        } catch (error) {
            console.error('Error saving anamnesa:', error);
            this.showError('Gagal menyimpan anamnesa: ' + error.message);

            // Re-enable button
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-save"></i> Simpan';
        } finally {
            this._savingAnamnesa = false;
        }
    }

    /**
     * Fetch and reload record data
     */
    async fetchRecord(mrId, options = {}) {
        const { silent = false, rerender = true } = options;
        const refreshRevision = stateManager.get('dirtyRevision') || 0;
        const token = window.getToken();
        if (!token) {
            return;
        }

        const normalizedMr = mrId ? String(mrId).trim() : '';
        if (!normalizedMr) {
            if (!silent) {
                this.showError('MR ID tidak ditemukan');
            }
            return;
        }

        if (!silent) {
            this.showLoading('Memuat data rekam medis...');
        }

        try {
            // Use apiClient instead of direct fetch to ensure consistent data structure
            const response = await apiClient.getRecord(normalizedMr);

            if (!response.success) {
                throw new Error(response.message || 'Failed to load record');
            }

            if (!response.data) {
                throw new Error('Data rekam medis Sunday Clinic kosong.');
            }

            if (silent && (stateManager.hasUnsavedChanges() ||
                (stateManager.get('dirtyRevision') || 0) !== refreshRevision)) {
                this.pendingRealtimeRefresh = true;
                return;
            }

            const activeSectionBeforeRefresh = stateManager.getState().activeSection || SECTIONS.IDENTITY;

            // Load record data into state manager
            await stateManager.loadRecord(response.data);
            this.currentRecordSignature = this.getRecordSignature(response.data);
            this.currentLocation = response.data.record?.visit_location || this.currentLocation || 'klinik_private';
            this.importSource = response.data.record?.import_source || this.importSource || null;

            await this.applyMedifyPrefillIfNeeded(normalizedMr);

            // Re-render only when explicitly requested by caller.
            if (rerender) {
                await this.render(activeSectionBeforeRefresh);
            }

        } catch (error) {
            console.error('Sunday Clinic: gagal memuat rekam medis', error);
            if (!silent) {
                this.showError('Terjadi kesalahan saat memuat data rekam medis Sunday Clinic.');
            }
            throw error;
        } finally {
            if (!silent) {
                this.hideLoading();
            }
        }
    }

    /**
     * Save Diagnosis
     */
    async saveDiagnosis() {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk menyimpan diagnosis.')) return;

        // Prevent double submission
        if (this._savingDiagnosis) {
            console.warn('[SundayClinic] Diagnosis save already in progress, ignoring duplicate call');
            return;
        }
        this._savingDiagnosis = true;

        try {
            // Validate datetime is filled
            const recordDatetime = document.getElementById('diagnosis-datetime')?.value || '';
            if (!recordDatetime) {
                window.showToast('error', 'Tanggal & Jam Pemeriksaan harus diisi');
                this._savingDiagnosis = false;
                return;
            }

            this.showLoading('Menyimpan Diagnosis...');

            const data = {
                record_datetime: recordDatetime,
                record_date: recordDatetime.split('T')[0] || '',
                record_time: recordDatetime.split('T')[1] || '',
                diagnosis_utama: document.getElementById('diagnosis-utama')?.value || '',
                diagnosis_sekunder: document.getElementById('diagnosis-sekunder')?.value || '',
                saved_at: new Date().toISOString()
            };

            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id;

            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            const result = await apiClient.saveSection(mrId, 'diagnosis', data, {
                headers: { 'X-Skip-Medify-Sync': '1' }
            });
            console.log('[SundayClinic] Diagnosis saved successfully:', result);

            this.showSuccess('Diagnosis berhasil disimpan!');

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

        } catch (error) {
            console.error('Error saving diagnosis:', error);
            this.showError('Gagal menyimpan diagnosis: ' + error.message);
        } finally {
            this.hideLoading();
            this._savingDiagnosis = false;
        }
    }

    /**
     * Return current local datetime in datetime-local input format.
     */
    getCurrentDateTimeLocal() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }

    /**
     * Generate obstetric diagnosis from local state and persist it to DB.
     */
    async autoGenerateAndPersistDiagnosis(sectionUpdates = {}) {
        try {
            const { generateObstetricDiagnosis } = await import('./utils/diagnosis-generator.js');
            const freshState = stateManager.getState();
            const mergedRecordData = {
                ...(freshState.recordData || {}),
                ...sectionUpdates
            };
            const stateForGen = {
                ...freshState,
                recordData: mergedRecordData
            };

            const diagText = generateObstetricDiagnosis(stateForGen);
            if (!diagText) {
                return { success: false, reason: 'no_diagnosis_generated' };
            }

            const existingDiagnosis = mergedRecordData.diagnosis || {};
            const sourceDatetime = sectionUpdates.anamnesa?.record_datetime || sectionUpdates.usg?.record_datetime || '';
            const diagnosisDatetime = existingDiagnosis.record_datetime || sourceDatetime || this.getCurrentDateTimeLocal();

            const diagnosisData = {
                record_datetime: diagnosisDatetime,
                record_date: diagnosisDatetime.split('T')[0] || '',
                record_time: diagnosisDatetime.split('T')[1] || '',
                diagnosis_utama: diagText,
                diagnosis_sekunder: existingDiagnosis.diagnosis_sekunder || '',
                saved_at: new Date().toISOString()
            };

            const mrId = freshState.currentMrId ||
                        mergedRecordData?.mrId ||
                        mergedRecordData?.mr_id ||
                        mergedRecordData?.record?.mrId ||
                        mergedRecordData?.record?.mr_id;
            if (!mrId) {
                return { success: false, reason: 'missing_mr_id' };
            }

            const token = window.getToken();
            if (!token) {
                return { success: false, reason: 'missing_token' };
            }

            await apiClient.saveSection(mrId, 'diagnosis', diagnosisData);

            const textarea = document.getElementById('diagnosis-utama');
            if (textarea) textarea.value = diagText;
            console.log('[AutoDiag] Diagnosis generated and persisted:', diagText);
            return { success: true, diagnosis: diagText };
        } catch (error) {
            console.warn('[AutoDiag] Failed to generate/persist diagnosis', error);
            return { success: false, reason: 'error', error: error.message };
        }
    }

    /**
     * Generate Resume Medis using AI
     */
    async generateResumeMedis() {
        for (const permission of ['medical_records.export', 'medical_records.edit', 'medical_records.finalize']) {
            if (!await this.requireAccountPermission(permission, 'Izin membuat dan memfinalisasi resume medis belum diberikan.')) return;
        }

        if (this._generatingResume) {
            console.warn('[SundayClinic] Resume generation already in progress');
            return;
        }
        this._generatingResume = true;

        try {
            this.showLoading('Membuat resume medis dengan AI...');

            const state = stateManager.getState();
            const patientId = state.derived?.patientId;
            
            if (!patientId) {
                throw new Error('Patient ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            const response = await fetch('/api/medical-records/generate-resume', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ 
                    patientId,
                    visitId: this.currentMrId // Only use data from current visit
                })
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({ message: 'Unknown error' }));
                throw new Error(errorData.message || `Server error: ${response.status}`);
            }

            const result = await response.json();
            console.log('[SundayClinic] Resume generated:', result);
            const generatedResume = result.data?.resume || '';

            if (!generatedResume) {
                throw new Error('Resume AI kosong, tidak dapat disimpan otomatis');
            }

            // Auto-save immediately after successful generation.
            await this.saveResumeMedis({
                resumeText: generatedResume,
                silent: true,
                skipLoading: true
            });

            // Auto-complete examination after resume is persisted.
            const completion = await this.completeExaminationStatus({ silent: true });

            // Update display with generated resume
            const resumeContent = document.getElementById('resume-content');
            const resumeDisplay = document.getElementById('resume-display');
            const resumeEmpty = document.getElementById('resume-empty');
            const resumeText = generatedResume;
            const escapedForAttr = resumeText.replace(/"/g, '&quot;').replace(/'/g, '&#039;');

            if (resumeContent && resumeText) {
                resumeContent.textContent = resumeText;
                resumeContent.setAttribute('data-plain-text', resumeText);
            } else if (resumeDisplay && resumeText) {
                resumeDisplay.innerHTML = `
                    <div class="card bg-light">
                        <div class="card-body">
                            <div id="resume-content" data-plain-text="${escapedForAttr}" style="white-space: pre-wrap; line-height: 1.8;">${this.escapeHtml(resumeText)}</div>
                        </div>
                    </div>
                `;
            } else if (resumeEmpty && resumeText) {
                resumeEmpty.outerHTML = `
                    <div class="resume-display" id="resume-display">
                        <div class="card bg-light">
                            <div class="card-body">
                                <div id="resume-content" data-plain-text="${escapedForAttr}" style="white-space: pre-wrap; line-height: 1.8;">${this.escapeHtml(resumeText)}</div>
                            </div>
                        </div>
                    </div>
                `;
            }

            // Show action buttons for saved resume (without manual save / complete buttons).
            const buttonGroup = document.getElementById('resume-button-group');
            if (buttonGroup && !document.getElementById('btn-download-pdf')) {
                buttonGroup.innerHTML = `
                    <button type="button" class="btn btn-primary" id="btn-generate-resume" data-account-permission="medical_records.export" onclick="window.generateResumeMedis()">
                        <i class="fas fa-magic mr-2"></i>Generate Resume AI
                    </button>
                    <button type="button" class="btn btn-danger ml-2" id="btn-download-pdf" data-account-permission="medical_records.export" onclick="window.downloadResumePDF()">
                        <i class="fas fa-file-pdf"></i> PDF
                    </button>
                    <button type="button" class="btn btn-success ml-2" id="btn-send-whatsapp" data-account-permission="patient_documents.share" onclick="window.openWhatsAppModal()">
                        <i class="fab fa-whatsapp"></i> WhatsApp
                    </button>
                    <button type="button" class="btn btn-info ml-2" id="btn-send-to-patient" data-account-permission="patient_documents.create" onclick="window.openSendToPatientModal()">
                        <i class="fas fa-share-alt"></i> Kirim ke Pasien
                    </button>
                    <button type="button" class="btn btn-outline-warning ml-2" id="btn-reset-resume" data-account-permission="medical_records.reset_section" onclick="window.resetResumeMedis()">
                        <i class="fas fa-redo"></i> Reset
                    </button>
                `;
                const content = document.getElementById('sunday-clinic-content');
                if (content) await this.applyActiveSectionAccess(SECTIONS.RESUME_MEDIS, content);
            }

            if (completion.success) {
                this.showSuccess('Resume medis berhasil dibuat, disimpan otomatis, dan status pemeriksaan selesai.');
            } else if (completion.reason === 'already_completed') {
                this.showSuccess('Resume medis berhasil dibuat dan disimpan otomatis. Status pemeriksaan sudah selesai sebelumnya.');
            } else {
                this.showSuccess('Resume medis berhasil dibuat dan disimpan otomatis.');
            }

            // Update live queue status to selesai_periksa (fire-and-forget)
            this.updateQueueStatusSafe('selesai_periksa').catch(() => {});

        } catch (error) {
            console.error('[SundayClinic] Generate resume failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
            this._generatingResume = false;
        }
    }

    /**
     * Save Resume Medis
     */
    async saveResumeMedis(options = {}) {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk menyimpan resume medis.')) return;

        const {
            resumeText = null,
            silent = false,
            skipLoading = false
        } = options;

        if (this._savingResume) {
            console.warn('[SundayClinic] Resume save already in progress');
            return;
        }
        this._savingResume = true;

        try {
            if (!skipLoading) {
                this.showLoading('Menyimpan resume medis...');
            }

            let resumeValue = resumeText;
            if (!resumeValue) {
                const resumeContent = document.getElementById('resume-content');
                if (!resumeContent) {
                    throw new Error('Resume content tidak ditemukan');
                }
                const plainText = resumeContent.getAttribute('data-plain-text');
                resumeValue = plainText || resumeContent.textContent || resumeContent.innerText;
            }

            if (!resumeValue) {
                throw new Error('Resume kosong, tidak dapat disimpan');
            }

            const data = {
                resume: resumeValue,
                saved_at: new Date().toISOString()
            };

            const state = stateManager.getState();
            const mrId = state.currentMrId ||
                        state.recordData?.mrId ||
                        state.recordData?.mr_id ||
                        state.recordData?.record?.mrId ||
                        state.recordData?.record?.mr_id ||
                        this.currentMrId;

            if (!mrId) {
                throw new Error('MR ID tidak ditemukan');
            }

            const token = window.getToken();
            if (!token) {
                throw new Error('Authentication token tidak tersedia');
            }

            const result = await apiClient.saveSection(mrId, 'resume_medis', data);
            console.log('[SundayClinic] Resume saved:', result);

            if (!silent) {
                this.showSuccess('Resume medis berhasil disimpan!');
            }

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

            return { success: true };

        } catch (error) {
            console.error('[SundayClinic] Save resume failed:', error);
            if (!silent) {
                this.showError(error.message);
            }
            throw error;
        } finally {
            if (!skipLoading) {
                this.hideLoading();
            }
            this._savingResume = false;
        }
    }

    /**
     * Set appointment status to completed if still pending.
     */
    async completeExaminationStatus(options = {}) {
        if (!await this.requireAccountPermission('medical_records.finalize', 'Akses ditolak untuk memfinalisasi pemeriksaan.')) {
            return { success: false, reason: 'access_denied' };
        }

        const { silent = false } = options;
        const state = stateManager.getState();
        const appointment = state.appointmentData;

        if (!appointment || !appointment.id) {
            return { success: false, reason: 'no_appointment' };
        }

        if (appointment.status === 'completed') {
            return { success: false, reason: 'already_completed' };
        }

        const token = window.getToken();
        if (!token) {
            throw new Error('Authentication token tidak tersedia');
        }

        const response = await fetch(`/api/sunday-appointments/${appointment.id}/status`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ status: 'completed' })
        });

        const result = await response.json();
        if (!response.ok) {
            throw new Error(result.message || 'Gagal mengupdate status');
        }

        stateManager.setState({
            appointmentData: { ...appointment, status: 'completed' }
        });

        if (!silent && window.showToast) {
            window.showToast('success', 'Pemeriksaan berhasil ditandai selesai');
        }

        return { success: true };
    }

    /**
     * Reset Resume Medis (clear generated content and delete from database)
     */
    async resetResumeMedis() {
        if (!await this.requireAccountPermission('medical_records.reset_section', 'Akses ditolak untuk mereset resume medis.')) return;

        const confirmed = confirm('Apakah Anda yakin ingin mereset resume medis? Semua resume medis untuk visit ini akan dihapus dari database.');
        if (!confirmed) return;

        try {
            this.showLoading('Mereset resume medis...');

            const state = stateManager.getState();
            const mrId = this.currentMrId;
            await apiClient.resetSection(mrId, 'resume_medis');
            const byType = { ...(state.medicalRecords?.byType || {}) };
            delete byType.resume_medis;
            stateManager.set('medicalRecords', { ...state.medicalRecords, byType });
            const persisted = state.persistedMedicalRecords || { byType: {} };
            const persistedByType = { ...(persisted.byType || {}) };
            delete persistedByType.resume_medis;
            stateManager.set('persistedMedicalRecords', { ...persisted, byType: persistedByType });
        

            // Clear the resume display
            const resumeDisplay = document.getElementById('resume-display');
            if (resumeDisplay) {
                resumeDisplay.innerHTML = `
                    <div class="alert alert-warning" id="resume-empty">
                        <i class="fas fa-info-circle mr-2"></i>
                        Resume medis belum dibuat. Klik tombol "Generate Resume AI" untuk membuat resume otomatis dari data pemeriksaan.
                    </div>
                `;
            }

            // Remove save button
            const saveButton = document.getElementById('btn-save-resume');
            if (saveButton) saveButton.remove();
            
            const resetButton = document.getElementById('btn-reset-resume');
            if (resetButton) resetButton.remove();

            this.showSuccess('Resume medis berhasil direset dan dihapus dari database!');

            // Refresh metadata in background to keep save flow snappy.
            this.scheduleMetadataRefresh();

        } catch (error) {
            console.error('[SundayClinic] Reset resume failed:', error);
            this.showError(error.message);
        } finally {
            this.hideLoading();
        }
    }

    /**
     * Escape HTML
     */
    escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    /**
     * Show success message
     */
    showSuccess(message) {
        // Use your existing toast/notification system
        if (window.showToast) {
            window.showToast('success', message);
        } else {
            alert(message);
        }
    }

    /**
     * Show error message
     */
    showError(message) {
        // Use your existing toast/notification system
        if (window.showToast) {
            window.showToast('error', message);
        } else {
            alert('Error: ' + message);
        }
    }

    // ────────────────── LIVE QUEUE ──────────────────

    /**
     * Fire-and-forget queue status update. Never throws.
     */
    async updateQueueStatusSafe(status) {
        const mrId = this.currentMrId;
        if (!mrId) return;
        try {
            const token = window.getToken();
            if (!token) return;
            await fetch(`/api/sunday-clinic/records/${mrId}/queue-status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ status })
            });
            // Refresh stopwatch if entering "diperiksa"
            if (status === 'diperiksa') {
                this._examStartTime = Date.now();
                this._startStopwatchUI();
            } else if (status === 'selesai_periksa' || status === 'lunas') {
                this._stopStopwatchUI();
            }
        } catch (e) {
            console.warn('[Queue] updateQueueStatusSafe failed:', e.message);
        }
    }

    /**
     * "Periksa Pasien" action — sets status to diperiksa and starts stopwatch.
     */
    async startExamination() {
        if (!await this.requireAccountPermission('medical_records.edit', 'Akses ditolak untuk memulai pemeriksaan.')) return;

        const mrId = this.currentMrId;
        if (!mrId) {
            window.showToast && window.showToast('error', 'Buka DRD pasien terlebih dahulu');
            return;
        }
        const isDokter = isSuperadminUser(window.currentStaffIdentity);
        const isDelegatedAccount = auth.currentUser?.access_mode === 'account'
            && !auth.currentUser?.is_doctor_protected;
        if (!isDokter && !isDelegatedAccount) {
            window.showToast && window.showToast('error', 'Hanya dokter yang bisa memulai pemeriksaan');
            return;
        }
        const btn = document.getElementById('btn-periksa-pasien');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memproses...'; }
        let timeoutId = null;
        let controller = null;
        try {
            const token = window.getToken();
            const requestOptions = {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ status: 'diperiksa' })
            };

            if (typeof AbortController !== 'undefined') {
                controller = new AbortController();
                requestOptions.signal = controller.signal;
            }

            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => {
                    if (controller) controller.abort();
                    const error = new Error('Queue status request timed out');
                    error.name = 'TimeoutError';
                    reject(error);
                }, QUEUE_STATUS_TIMEOUT_MS);
            });

            const res = await Promise.race([
                fetch(`/api/sunday-clinic/records/${mrId}/queue-status`, requestOptions),
                timeoutPromise
            ]);
            clearTimeout(timeoutId);
            timeoutId = null;

            const data = await res.json();
            if (data.success) {
                // Stamp start time from server response or now
                this._examStartTime = data.exam_started_at
                    ? new Date(data.exam_started_at).getTime()
                    : Date.now();
                this._startStopwatchUI();
                // Hide button after clicking
                if (btn) btn.style.display = 'none';
                window.showToast && window.showToast('success', 'Pasien sedang diperiksa');
            } else {
                window.showToast && window.showToast('error', data.message || 'Gagal update status');
                resetStartExaminationButton(btn);
            }
        } catch (e) {
            console.error('[Queue] startExamination failed:', e);
            const message = e?.name === 'AbortError' || e?.name === 'TimeoutError'
                ? 'Request memulai pemeriksaan terlalu lama. Coba tekan Periksa Pasien lagi.'
                : 'Gagal memulai pemeriksaan';
            window.showToast && window.showToast('error', message);
            resetStartExaminationButton(btn);
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    }

    setupRealtimeRecordUpdates() {
        if (!this.recordSocketReadyHandler) {
            this.recordSocketReadyHandler = () => this.bindRealtimeRecordSocket();
            window.addEventListener('realtime:socket-ready', this.recordSocketReadyHandler);
            window.addEventListener('realtime:socket-connected', this.recordSocketReadyHandler);
        }
        if (!this.recordVisibilityHandler) {
            this.recordVisibilityHandler = () => {
                if (document.visibilityState === 'visible' && this.recordInvalidationPending) {
                    this.scheduleRealtimeRecordRefresh(stateManager.getState().activeSection);
                }
            };
            document.addEventListener('visibilitychange', this.recordVisibilityHandler);
        }
        this.bindRealtimeRecordSocket();
    }

    bindRealtimeRecordSocket() {
        const socket = window.__realtimeSyncState?.socket || window.socket;
        if (!socket || this.recordSocket === socket) return;
        if (this.recordSocket && this.recordSocketHandler) {
            this.recordSocket.off('medical_record:updated', this.recordSocketHandler);
            this.recordSocket.off('queue:updated', this.queueSocketHandler);
        }
        this.recordSocket = socket;
        this.recordSocketHandler = (event = {}) => {
            if (!this.currentMrId) return;
            // The staff event intentionally carries no clinical identifier. It
            // invalidates the currently open visit, never a locally dirty draft.
            this.recordInvalidationPending = true;
            this.scheduleRealtimeRecordRefresh(event.section);
        };
        socket.on('medical_record:updated', this.recordSocketHandler);
        this.queueSocketHandler = (event = {}) => {
            const eventMrId = event.mrId || event.mr_id;
            if (!this.currentMrId || String(eventMrId) !== String(this.currentMrId)) return;
            this._restoreQueueState(this.currentMrId);
        };
        socket.on('queue:updated', this.queueSocketHandler);
    }

    scheduleRealtimeRecordRefresh(section) {
        if (this.recordInvalidationTimer) return;
        this.recordInvalidationTimer = setTimeout(async () => {
            this.recordInvalidationTimer = null;
            if (!this.currentMrId) { this.recordInvalidationPending = false; return; }
            if (document.visibilityState === 'hidden') {
                this.pendingRealtimeRefresh = true;
                return;
            }
            if (stateManager.hasUnsavedChanges()) {
                this.pendingRealtimeRefresh = true;
                return;
            }
            if (this.softRefreshInFlight) return;
            this.recordInvalidationPending = false;
            await this.refreshCurrentRecordFromRealtime(section);
            if (this.recordInvalidationPending && !stateManager.hasUnsavedChanges()) {
                this.scheduleRealtimeRecordRefresh(section);
            }
        }, 100);
    }

    async refreshCurrentRecordFromRealtime(section, prefetchedResponse = null) {
        if (this.softRefreshInFlight || document.visibilityState === 'hidden' || !this.currentMrId) return;
        if (stateManager.hasUnsavedChanges()) {
            if (!this.pendingRealtimeRefresh && window.showToast) {
                window.showToast('warning', 'Ada pembaruan dari perangkat lain. Simpan form untuk memuat data terbaru.');
            }
            this.pendingRealtimeRefresh = true;
            return;
        }
        const refreshRevision = stateManager.get('dirtyRevision') || 0;
        this.softRefreshInFlight = true;
        try {
            const activeSection = stateManager.getState().activeSection || section || SECTIONS.IDENTITY;
            const response = prefetchedResponse || await apiClient.getRecord(this.currentMrId);
            if (!response.success) return;
            if (stateManager.hasUnsavedChanges() ||
                (stateManager.get('dirtyRevision') || 0) !== refreshRevision) {
                this.pendingRealtimeRefresh = true;
                return;
            }
            const nextSignature = this.getRecordSignature(response.data);
            if (this.currentRecordSignature && nextSignature === this.currentRecordSignature) {
                this.pendingRealtimeRefresh = false;
                return;
            }
            await stateManager.loadRecord(response.data);
            this.currentRecordSignature = nextSignature;
            this.pendingRealtimeRefresh = false;
            this.currentLocation = response.data.record?.visit_location || this.currentLocation;
            await this.render(activeSection);
            await this._restoreQueueState(this.currentMrId);
            if (window.showToast) window.showToast('info', 'Data rekam medis diperbarui dari perangkat lain');
        } catch (error) {
            console.warn('[SundayClinic] Realtime record refresh failed:', error.message);
        } finally {
            this.softRefreshInFlight = false;
            if (this.recordInvalidationPending && !stateManager.hasUnsavedChanges()) {
                this.scheduleRealtimeRecordRefresh(section);
            }
        }
    }

    getRecordSignature(data) {
        const byType = data?.medicalRecords?.byType || {};
        const sectionVersions = Object.keys(byType)
            .sort()
            .map(key => {
                const rawVersion = byType[key]?.version;
                const version = rawVersion != null && Number.isSafeInteger(Number(rawVersion))
                    ? Number(rawVersion) : null;
                return [key, version, byType[key]?.updatedAt || byType[key]?.createdAt || null];
            });
        return JSON.stringify([
            data?.record?.updatedAt || null,
            data?.record?.lastActivityAt || null,
            data?.record?.status || null,
            data?.record?.finalizedAt || null,
            data?.record?.visit_location || null,
            data?.record?.queue_status || null,
            data?.record?.exam_started_at || null,
            data?.medicalRecords?.lastUpdatedAt || null,
            sectionVersions
        ]);
    }

    setupLiveRecordPolling() {
        if (!this.recordPollingUnregister && window.staffPollingCoordinator) {
            this.recordPollingUnregister = window.staffPollingCoordinator.register('sunday-clinic-active-record', {
                page: 'sunday-clinic',
                interval: 20000,
                backoff: 45000,
                immediate: false,
                when: () => Boolean(this.currentMrId),
                run: () => this.reconcileActiveSundayClinicData()
            });
        }

        if (!this.recordDirtyUnsubscribe) {
            this.recordDirtyUnsubscribe = stateManager.subscribe('isDirty', isDirty => {
                if (!isDirty && (this.pendingRealtimeRefresh || this.recordInvalidationPending)) {
                    this.scheduleRealtimeRecordRefresh(stateManager.getState().activeSection);
                }
            });
        }
    }

    async reconcileActiveSundayClinicData() {
        if (!this.currentMrId || stateManager.hasUnsavedChanges()) return;

        const response = await apiClient.getRecord(this.currentMrId);
        if (response?.success) {
            const nextSignature = this.getRecordSignature(response.data);
            if (this.currentRecordSignature && nextSignature !== this.currentRecordSignature) {
                await this.refreshCurrentRecordFromRealtime(stateManager.getState().activeSection, response);
            } else {
                this.currentRecordSignature = nextSignature;
            }
        }

        if (stateManager.getState().activeSection === SECTIONS.BILLING) {
            const billingResponse = await apiClient.getBilling(this.currentMrId);
            const nextBillingSignature = JSON.stringify(billingResponse?.data || billingResponse || null);
            if (this.currentBillingSignature && nextBillingSignature !== this.currentBillingSignature) {
                await this.render(SECTIONS.BILLING);
            }
            this.currentBillingSignature = nextBillingSignature;
        }
    }

    _startStopwatchUI() {
        const sw = document.getElementById('exam-stopwatch');
        if (!sw) return;
        sw.style.display = 'inline';
        this.syncExaminationActionBar();
        if (this._stopwatchInterval) clearInterval(this._stopwatchInterval);
        const tick = () => {
            const elapsed = Math.floor((Date.now() - (this._examStartTime || Date.now())) / 1000);
            const m = String(Math.floor(elapsed / 60)).padStart(2, '0');
            const s = String(elapsed % 60).padStart(2, '0');
            sw.textContent = `${m}:${s}`;
        };
        tick();
        this._stopwatchInterval = setInterval(tick, 1000);
    }

    _stopStopwatchUI() {
        if (this._stopwatchInterval) {
            clearInterval(this._stopwatchInterval);
            this._stopwatchInterval = null;
        }
        const sw = document.getElementById('exam-stopwatch');
        if (sw) sw.style.display = 'none';
        // Also hide the Periksa button (examination is over)
        const btn = document.getElementById('btn-periksa-pasien');
        if (btn) btn.style.display = 'none';
        this.syncExaminationActionBar();
    }

    /**
     * Called when a DRD is loaded — restore stopwatch if patient is mid-exam.
     */
    async _restoreQueueState(mrId) {
        if (!mrId) return;
        try {
            const token = window.getToken();
            const res = await fetch(`/api/sunday-clinic/records/${mrId}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const data = await res.json();
            const rec = data?.data?.record;
            if (!rec) return;
            const qs = rec.queue_status;
            const examStarted = rec.exam_started_at;
            // Show or hide "Periksa Pasien" button
            const btn = document.getElementById('btn-periksa-pasien');
            const isPrivat = rec.visit_location === 'klinik_private';
            if (btn) {
                const isDokter = isSuperadminUser(window.currentStaffIdentity);
                const isDelegatedAccount = auth.currentUser?.access_mode === 'account'
                    && !auth.currentUser?.is_doctor_protected
                    && await hasPermission('medical_records.edit');
                const canStart = isPrivat && (isDokter || isDelegatedAccount)
                    && qs !== 'diperiksa' && qs !== 'selesai_periksa' && qs !== 'lunas';
                if (canStart) {
                    resetStartExaminationButton(btn);
                    btn.style.display = '';
                } else {
                    btn.style.display = 'none';
                }
            }
            // Restore stopwatch if mid-exam
            if (qs === 'diperiksa' && examStarted) {
                this._examStartTime = new Date(examStarted).getTime();
                this._startStopwatchUI();
            } else {
                this.syncExaminationActionBar();
            }
        } catch (e) {
            console.warn('[Queue] _restoreQueueState failed:', e.message);
        }
    }



    /**
     * Reload current record
     */
    async reload() {
        if (this.currentMrId) {
            // Preserve the current active section when reloading
            const currentSection = stateManager.getState().activeSection || SECTIONS.IDENTITY;
            await this.init(this.currentMrId, currentSection);
        }
    }

    /**
     * Navigate to different record
     */
    async navigate(mrId) {
        // Allow navigation without confirmation
        if (stateManager.hasUnsavedChanges()) {
            stateManager.set('isDirty', false);
        }

        // Clear state and load new record
        stateManager.clear();
        await this.init(mrId);
    }

    /**
     * Initialize real-time billing notifications
     */
    initializeBillingNotifications() {
        if (!this.billingNotifications) {
            this.billingNotifications = new BillingNotifications();
            
            // Make it globally available
            window.realtimeSync = this.billingNotifications;
            
            // Setup event listeners for notifications
            this.setupBillingEventListeners();
            
            console.log('[SundayClinic] Real-time billing notifications initialized');
        }
    }

    /**
     * Setup billing event listeners for auto-refresh
     */
    setupBillingEventListeners() {
        console.log('[SundayClinic] Setting up billing event listeners');
        
        // Listen for billing confirmed event
        this.billingNotifications.on('billing_confirmed', (data) => {
            console.log('[SundayClinic] billing_confirmed listener triggered with data:', data);
            const isDokter = isSuperadminUser(window.currentStaffIdentity);

            if (!isDokter) {
                BillingNotifications.showClientNotification(
                    `Dokter telah selesai memeriksa ${data.patientName}. Tagihan terkonfirmasi.`,
                    'success'
                );
            }

            handleBillingUpdated(data);
        });

        const handleBillingUpdated = (data) => {
            const eventMrId = data.mrId || data.mr_id;
            const isSameRecord = eventMrId && this.currentMrId
                && String(eventMrId).toUpperCase() === String(this.currentMrId).toUpperCase();
            if (!isSameRecord || stateManager.getState().activeSection !== SECTIONS.BILLING) return;

            if (stateManager.hasUnsavedChanges()) {
                this.pendingRealtimeRefresh = true;
                if (window.showToast) window.showToast('warning', 'Tagihan berubah di perangkat lain. Simpan perubahan untuk memuat data terbaru.');
                return;
            }

            if (this.billingRefreshTimer) clearTimeout(this.billingRefreshTimer);
            this.billingRefreshTimer = setTimeout(() => {
                this.currentBillingSignature = null;
                this.render(SECTIONS.BILLING).catch(error => {
                    console.warn('[SundayClinic] Billing live refresh failed:', error.message);
                });
            }, 250);
        };
        this.billingNotifications.on('billing_updated', handleBillingUpdated);
        this.billingNotifications.on('billing_paid', handleBillingUpdated);
        this.billingNotifications.on('payment_received', handleBillingUpdated);

        // Listen for revision requested event (with deduplication guard)
        let lastRevisionId = null;
        let revisionDialogShowing = false;

        this.billingNotifications.on('revision_requested', (data) => {
            console.log('[SundayClinic] revision_requested listener triggered with data:', data);

            // Prevent duplicate dialogs for the same revision
            if (data.revisionId === lastRevisionId || revisionDialogShowing) {
                console.log('[SundayClinic] Skipping duplicate revision notification');
                return;
            }

            const isDokter = isSuperadminUser(window.currentStaffIdentity);

            if (isDokter) {
                console.log('[SundayClinic] Dokter confirmed, showing dialog');
                lastRevisionId = data.revisionId;
                revisionDialogShowing = true;

                // Use custom modal instead of native confirm (native may be blocked)
                this.showRevisionDialog(data).finally(() => {
                    revisionDialogShowing = false;
                });
            }
        });
    }

    /**
     * Check if documents were sent for this visit (persists across refresh)
     */
    async checkSentDocumentsStatus() {
        if (!this.currentMrId) return;

        try {
            const token = window.getToken();
            if (!token) return;

            const response = await fetch(`/api/patient-documents/check-sent/${this.currentMrId}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) return;

            const result = await response.json();
            if (result.success && result.hasSentDocuments) {
                // Update state with sent documents info
                const state = stateManager.getState();
                stateManager.setState({
                    ...state,
                    documentsSent: result.sentStatus
                });
                console.log('[SundayClinic] Documents sent status loaded:', result.sentStatus);
            }
        } catch (error) {
            console.warn('[SundayClinic] Could not check sent documents:', error.message);
        }
    }

    /**
     * Initialize send to patient modal
     */
    initializeSendToPatientModal() {
        // Check if modal already exists
        if (document.getElementById('sendToPatientModal')) {
            return;
        }

        // Inject modal HTML into the DOM
        const modalHtml = SendToPatient.renderModal();
        document.body.insertAdjacentHTML('beforeend', modalHtml);

        console.log('[SundayClinic] Send to patient modal initialized');
    }

    /**
     * Show custom revision approval dialog
     */
    showRevisionDialog(data) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.style.cssText = `
                position: fixed; top: 0; left: 0; right: 0; bottom: 0;
                background: rgba(0,0,0,0.7); display: flex;
                align-items: center; justify-content: center; z-index: 10000;
            `;

            const modal = document.createElement('div');
            modal.style.cssText = `
                background: white; padding: 30px; border-radius: 12px;
                box-shadow: 0 20px 60px rgba(0,0,0,0.3); max-width: 500px; width: 90%;
            `;
            modal.innerHTML = `
                <div style="text-align: center; margin-bottom: 20px;">
                    <div style="width: 60px; height: 60px; border-radius: 50%; background: #f59e0b;
                        color: white; display: flex; align-items: center; justify-content: center;
                        font-size: 32px; margin: 0 auto 15px;">⚠</div>
                    <h3 style="color: #1e293b; margin: 0;">Usulan Revisi Billing</h3>
                </div>
                <div style="background: #f8fafc; padding: 15px; border-radius: 8px; margin-bottom: 20px;">
                    <p style="margin: 0 0 10px; color: #64748b;"><strong>Pasien:</strong> ${data.patientName || 'Unknown'}</p>
                    <p style="margin: 0 0 10px; color: #64748b;"><strong>Dari:</strong> ${data.requestedBy || 'Staff'}</p>
                    <p style="margin: 0; color: #1e293b;"><strong>Pesan:</strong></p>
                    <p style="margin: 5px 0 0; color: #334155; font-style: italic;">"${data.message || 'No message'}"</p>
                </div>
                <p style="text-align: center; color: #64748b; margin-bottom: 20px;">Setujui usulan revisi ini?</p>
                <div style="display: flex; gap: 10px; justify-content: center;">
                    <button id="revision-reject" style="padding: 12px 24px; border: 1px solid #e2e8f0;
                        background: white; border-radius: 8px; cursor: pointer; font-size: 14px;">Tolak</button>
                    <button id="revision-approve" style="padding: 12px 24px; border: none;
                        background: #10b981; color: white; border-radius: 8px; cursor: pointer; font-size: 14px;">Setujui</button>
                </div>
            `;

            overlay.appendChild(modal);
            document.body.appendChild(overlay);

            const cleanup = () => {
                if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                resolve();
            };

            modal.querySelector('#revision-approve').addEventListener('click', async () => {
                try {
                    const response = await fetch(`/api/sunday-clinic/billing/revisions/${data.revisionId}/approve`, {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${window.getToken()}`,
                            'Content-Type': 'application/json'
                        }
                    });
                    const result = await response.json();

                    if (result.success) {
                        cleanup();
                        if (window.showSuccess) window.showSuccess('Usulan disetujui. Billing dikembalikan ke draft.');
                        this.reload();
                    } else {
                        if (window.showError) window.showError('Gagal: ' + (result.message || 'Unknown error'));
                    }
                } catch (error) {
                    console.error('Error approving revision:', error);
                    if (window.showError) window.showError('Gagal menyetujui usulan');
                }
            });

            modal.querySelector('#revision-reject').addEventListener('click', cleanup);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(); });
        });
    }
}

// Export singleton instance
const app = new SundayClinicApp();
export default app;

// Make it globally available
window.SundayClinicApp = app;

// Also make save functions globally available for button handlers
window.saveAnamnesa = () => app.saveAnamnesa();
window.savePhysicalExam = () => app.savePhysicalExam();
window.savePemeriksaanObstetri = () => app.savePemeriksaanObstetri();

// Copy TB/BB from last visit
window.copyLastTbBb = async () => {
    if (!await app.requireAccountPermission('physical_exam.edit', 'Akses ditolak untuk mengubah pemeriksaan fisik.')) return;

    const state = stateManager.getState();
    const patientId = state.patientData?.id;
    const currentMrId = state.currentMrId;

    if (!patientId) {
        window.showToast('error', 'Data pasien tidak ditemukan');
        return;
    }

    try {
        const { getIdToken } = await import('../vps-auth-v2.js');
        const token = await getIdToken();

        const response = await fetch(`/api/sunday-clinic/last-anthropometry/${patientId}?exclude=${currentMrId}`, {
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        const result = await response.json();

        if (result.success && result.data) {
            const tbField = document.getElementById('pe-tinggi-badan');
            const bbField = document.getElementById('pe-berat-badan');

            if (tbField && result.data.tinggi_badan) {
                tbField.value = result.data.tinggi_badan;
            }
            if (bbField && result.data.berat_badan) {
                bbField.value = result.data.berat_badan;
                // Trigger BMI calculation
                bbField.dispatchEvent(new Event('input', { bubbles: true }));
            }

            window.showToast('success', `TB/BB disalin dari ${result.data.mr_id} (${result.data.visit_date})`);
        } else {
            window.showToast('warning', result.message || 'Tidak ada data TB/BB dari kunjungan sebelumnya');
        }
    } catch (error) {
        console.error('[SundayClinic] Copy TB/BB failed:', error);
        window.showToast('error', 'Gagal mengambil data TB/BB');
    }
};
window.saveUSGExam = () => app.saveUSGExam();
window.savePlanningObstetri = () => app.savePlanningObstetri();
window.saveDiagnosis = () => app.saveDiagnosis();
window.generateResumeMedis = () => app.generateResumeMedis();
window.saveResumeMedis = () => app.saveResumeMedis();
window.resetResumeMedis = () => app.resetResumeMedis();
window.startExamination = () => app.startExamination();

// Mark examination as completed
window.markExaminationCompleted = async () => {
    try {
        const completion = await app.completeExaminationStatus({ silent: false });

        if (completion.reason === 'no_appointment') {
            window.showToast('error', 'Data janji temu tidak ditemukan');
            return;
        }

        if (completion.reason === 'already_completed') {
            window.showToast('info', 'Pemeriksaan sudah ditandai selesai');
        }
    } catch (error) {
        console.error('Error marking examination completed:', error);
        window.showToast('error', error.message || 'Gagal menandai selesai diperiksa');
    }
};

// PDF Download function
window.downloadResumePDF = async () => {
    if (!await app.requireAccountPermission('medical_records.export', 'Akses ditolak untuk mengekspor resume medis.')) return;

    const state = stateManager.getState();
    const mrId = state.currentMrId || state.recordData?.mrId || state.recordData?.mr_id;

    if (!mrId) {
        window.showToast('error', 'MR ID tidak ditemukan');
        return;
    }

    const btn = document.getElementById('btn-download-pdf');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Generating...';
    }

    try {
        const token = window.getToken();

        // Step 1: Generate PDF
        const genResponse = await fetch('/api/sunday-clinic/resume-medis/pdf', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ mrId })
        });

        const genResult = await genResponse.json();

        if (!genResult.success) {
            window.showToast('error', genResult.message || 'Gagal generate PDF');
            return;
        }

        // Open the private R2 signed URL directly. Fetching it with an
        // Authorization header triggers a cross-origin preflight and fails.
        window.open(genResult.data.downloadUrl, '_blank');

    } catch (error) {
        console.error('Download PDF error:', error);
        window.showToast('error', 'Gagal generate PDF: ' + error.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-file-pdf"></i> PDF';
        }
    }
};

// Open WhatsApp Modal
window.openWhatsAppModal = async () => {
    if (!await app.requireAccountPermission('patient_documents.share', 'Akses ditolak untuk membagikan resume melalui WhatsApp.')) return;
    const modal = document.getElementById('whatsappResumeModal');
    if (modal) {
        // Pre-fill phone from patient data if available
        const state = stateManager.getState();
        const phone = state.patientData?.phone || state.recordData?.phone || '';
        const phoneInput = document.getElementById('whatsapp-resume-phone');
        if (phoneInput && phone) {
            phoneInput.value = phone;
        }
        $(modal).modal('show');
    }
};

// Send Resume via WhatsApp
window.sendResumeWhatsApp = async () => {
    if (!await app.requireAccountPermission('patient_documents.share', 'Akses ditolak untuk membagikan resume melalui WhatsApp.')) return;
    const state = stateManager.getState();
    const mrId = state.currentMrId || state.recordData?.mrId || state.recordData?.mr_id;
    const phone = document.getElementById('whatsapp-resume-phone')?.value?.trim();

    if (!mrId) {
        window.showToast('error', 'MR ID tidak ditemukan');
        return;
    }

    if (!phone) {
        window.showToast('warning', 'Masukkan nomor WhatsApp tujuan');
        return;
    }

    const btn = document.getElementById('btn-confirm-whatsapp');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Mengirim...';
    }

    try {
        const token = window.getToken();
        const response = await fetch('/api/sunday-clinic/resume-medis/send-whatsapp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ mrId, phone })
        });

        const result = await response.json();

        if (result.success) {
            if (result.data.method === 'manual') {
                // Open wa.me link in new tab
                window.open(result.data.waLink, '_blank');
                window.showToast('info', 'Link WhatsApp dibuka. Silakan kirim pesan.');
            } else {
                window.showToast('success', 'Resume medis berhasil dikirim via WhatsApp!');
            }
            $('#whatsappResumeModal').modal('hide');
        } else {
            window.showToast('error', result.message || 'Gagal mengirim WhatsApp');
        }
    } catch (error) {
        console.error('Send WhatsApp error:', error);
        window.showToast('error', 'Gagal mengirim: ' + error.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fab fa-whatsapp mr-1"></i> Kirim';
        }
    }
};
