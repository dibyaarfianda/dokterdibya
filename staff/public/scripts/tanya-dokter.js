/**
 * Tanya Dokter - Staff Panel JavaScript
 * Handles Q&A management for staff (view all, reply for dokter only)
 */

(function() {
    'use strict';

    function hasAccountPermission(permission) {
        return typeof window.hasAccountPermission !== 'function'
            || window.hasAccountPermission(permission);
    }

    function canUseTanyaPermission(permission) {
        const user = window.currentStaffUser || window.auth?.currentUser;
        const roleHelper = window.staffRoleConstants?.isSuperadminUser;
        const isDokter = typeof roleHelper === 'function'
            ? roleHelper(user)
            : Boolean(user?.is_superadmin || user?.is_doctor_protected);
        const usesAccountPolicy = user?.access_mode === 'account' && !user?.is_doctor_protected;
        return isDokter || (usesAccountPolicy && hasAccountPermission(permission));
    }

    // State
    let allQuestions = [];
    let currentFilter = 'all';
    let currentQuestionId = null;

    // ==================== PAGE FUNCTIONS ====================

    /**
     * Show Tanya Dokter page
     */
    window.showTanyaDokterPage = function() {
        if (typeof hideAllPages === 'function') hideAllPages();
        document.getElementById('tanya-dokter-page').classList.remove('d-none');

        var links = document.querySelectorAll('.nav-sidebar .nav-link');
        links.forEach(function(link) { link.classList.remove('active'); });
        var tanyaNav = document.querySelector('#nav-tanya-dokter .nav-link');
        if (tanyaNav) tanyaNav.classList.add('active');

        if (typeof setPageTitle === 'function') setPageTitle('Tanya Dokter');

        try {
            sessionStorage.setItem('lastStaffNavId', 'nav-tanya-dokter');
        } catch (e) {}

        loadTanyaDokterQuestions();
    };

    /**
     * Load all questions from backend
     */
    window.loadTanyaDokterQuestions = async function() {
        const token = getAuthToken();
        if (!token) return;

        const listContainer = document.getElementById('tanya-questions-list');
        listContainer.innerHTML = `
            <div class="text-center py-4 text-muted">
                <i class="fas fa-spinner fa-spin fa-2x mb-2"></i>
                <p>Memuat pertanyaan...</p>
            </div>
        `;

        try {
            const response = await fetch('/api/patient-questions/staff/all', {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) {
                throw new Error('Failed to load questions');
            }

            const data = await response.json();

            if (data.success) {
                allQuestions = data.questions || [];
                window.dispatchEvent(new CustomEvent('staff:conversation-changed'));
                updateTanyaStats();
                renderTanyaQuestions();
            } else {
                throw new Error(data.message || 'Failed to load questions');
            }
        } catch (error) {
            console.error('Error loading questions:', error);
            listContainer.innerHTML = `
                <div class="alert alert-danger">
                    <i class="fas fa-exclamation-triangle mr-2"></i>
                    Gagal memuat pertanyaan: ${error.message}
                </div>
            `;
        }
    };

    /**
     * Update statistics cards
     */
    function updateTanyaStats() {
        const openCount = allQuestions.filter(q => q.status === 'open').length;
        const answeredCount = allQuestions.filter(q => q.status === 'answered').length;
        const closedCount = allQuestions.filter(q => q.status === 'closed').length;

        document.getElementById('tanya-stat-open').textContent = openCount;
        document.getElementById('tanya-stat-answered').textContent = answeredCount;
        document.getElementById('tanya-stat-closed').textContent = closedCount;
        document.getElementById('tanya-stat-total').textContent = allQuestions.length;

        // Update badge on tab
        const openBadge = document.getElementById('tanya-tab-open-badge');
        if (openBadge) {
            openBadge.textContent = openCount;
            openBadge.style.display = openCount > 0 ? 'inline' : 'none';
        }
    }

    /**
     * Filter questions by status
     */
    window.filterTanyaQuestions = function(filter) {
        currentFilter = filter;

        // Update tab UI
        document.querySelectorAll('#tanya-tabs .nav-link').forEach(link => {
            link.classList.remove('active');
            if (link.dataset.filter === filter) {
                link.classList.add('active');
            }
        });

        renderTanyaQuestions();
    };

    /**
     * Render questions list
     */
    function renderTanyaQuestions() {
        const listContainer = document.getElementById('tanya-questions-list');

        // Filter questions
        let filteredQuestions = allQuestions;
        if (currentFilter !== 'all') {
            filteredQuestions = allQuestions.filter(q => q.status === currentFilter);
        }

        if (filteredQuestions.length === 0) {
            listContainer.innerHTML = `
                <div class="text-center py-5 text-muted">
                    <i class="fas fa-comments fa-3x mb-3" style="color: #ddd;"></i>
                    <p>Tidak ada pertanyaan ${currentFilter !== 'all' ? 'dengan status ini' : ''}</p>
                </div>
            `;
            return;
        }

        const statusColors = {
            'open': 'warning',
            'answered': 'info',
            'closed': 'success'
        };
        const statusLabels = {
            'open': 'Menunggu Jawaban',
            'answered': 'Sudah Dijawab',
            'closed': 'Selesai'
        };

        listContainer.innerHTML = filteredQuestions.map(q => {
            const date = new Date(q.created_at);
            const dateStr = DibyaDateTime.date(date, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            });

            // Show assigned doctor info
            const doctorName = q.doctor_name || 'Belum ditugaskan';
            const doctorSpecialty = q.doctor_specialty_label || '';

            return `
                <div class="card mb-2 tanya-question-card" onclick="openTanyaThreadModal('${q.id}')" style="cursor: pointer; transition: all 0.2s;">
                    <div class="card-body py-3">
                        <div class="d-flex justify-content-between align-items-start mb-2">
                            <div>
                                <span class="badge badge-${statusColors[q.status]}">${statusLabels[q.status]}</span>
                                <small class="text-muted ml-2">${dateStr}</small>
                            </div>
                            <div class="text-right">
                                ${q.reply_count > 0 ? `<span class="badge badge-light mr-1"><i class="fas fa-reply"></i> ${q.reply_count}</span>` : ''}
                                <span class="badge badge-purple" style="background: linear-gradient(135deg, #8b5cf6, #6d28d9); color: white;" title="${doctorSpecialty}">
                                    <i class="fas fa-user-md"></i> ${escapeHtml(doctorName)}
                                </span>
                            </div>
                        </div>
                        <div class="d-flex justify-content-between align-items-center mb-1">
                            <h6 class="mb-0 font-weight-bold text-primary">${escapeHtml(q.patient_name || 'Pasien')}</h6>
                            ${q.patient_id ? `<button type="button" class="btn btn-link btn-sm p-0 tanya-drd-history-btn"
                                    data-patient-id="${escapeAttr(q.patient_id)}" data-patient-name="${escapeAttr(q.patient_name || '')}">
                                <i class="fas fa-notes-medical mr-1"></i>Riwayat DRD
                            </button>` : ''}
                        </div>
                        <p class="mb-0 text-dark" style="line-height: 1.5;">${escapeHtml(truncateText(q.question_text, 200))}</p>
                        ${q.image_url ? '<small class="text-muted"><i class="fas fa-image"></i> Ada lampiran gambar</small>' : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * Open thread modal
     */
    window.openTanyaThreadModal = async function(questionId) {
        currentQuestionId = questionId;
        const token = getAuthToken();

        // Show modal with loading
        $('#tanyaThreadModal').modal('show');
        document.getElementById('tanya-thread-content').innerHTML = `
            <div class="text-center py-4">
                <i class="fas fa-spinner fa-spin fa-2x"></i>
                <p class="mt-2">Memuat...</p>
            </div>
        `;
        document.getElementById('tanya-thread-footer').innerHTML = '';

        try {
            const response = await fetch(`/api/patient-questions/staff/${questionId}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!response.ok) {
                throw new Error('Failed to load thread');
            }

            const data = await response.json();

            if (data.success) {
                renderThreadModal(data.question, data.question.replies || []);
            } else {
                throw new Error(data.message || 'Failed to load thread');
            }
        } catch (error) {
            console.error('Error loading thread:', error);
            document.getElementById('tanya-thread-content').innerHTML = `
                <div class="alert alert-danger">
                    <i class="fas fa-exclamation-triangle mr-2"></i>
                    Gagal memuat thread: ${error.message}
                </div>
            `;
        }
    };

    function summaryDateLabel(text) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
        if (!match) return '-';
        // Date-only value in WIB: build it from local parts, never from a UTC string.
        const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
        return DibyaDateTime.date(date, { day: 'numeric', month: 'short', year: 'numeric' });
    }

    function drdLink(mrId) {
        if (!mrId) return '';
        const url = typeof window.buildSundayClinicAppUrl === 'function'
            ? window.buildSundayClinicAppUrl(mrId, 'identitas')
            : `/staff/public/index-adminlte.html?page=sunday-clinic&mr=${encodeURIComponent(mrId)}&section=identitas`;
        return `<a href="${escapeAttr(url)}" class="tanya-drd-link">${escapeHtml(String(mrId).toUpperCase())}</a>`;
    }

    function summarySource(item, lastVisit) {
        if (!item || !item.mr_id) return '';
        if (lastVisit && item.mr_id === lastVisit.mr_id) return '';
        return `<div class="tanya-summary-source">dari ${drdLink(item.mr_id)}, ${summaryDateLabel(item.date)}</div>`;
    }

    function summaryText(item) {
        if (!item || !item.text) return '<span class="text-muted">-</span>';
        return `<div class="tanya-summary-text">${escapeHtml(item.text)}</div>`;
    }

    function renderPatientSummary(question) {
        const summary = question.patient_summary;
        const patientId = question.patient_id || '';
        const historyButton = patientId ? `
            <button type="button" class="btn btn-sm btn-outline-primary tanya-drd-history-btn"
                    data-patient-id="${escapeAttr(patientId)}" data-patient-name="${escapeAttr(question.patient_name || '')}">
                <i class="fas fa-notes-medical mr-1"></i> Riwayat DRD${summary && summary.visit_count ? ` (${summary.visit_count})` : ''}
            </button>` : '';

        if (!summary) {
            return `<div class="tanya-patient-summary mt-2">
                <div class="text-muted small mb-2">Data rekam medis tidak dapat dimuat.</div>
                ${historyButton}
            </div>`;
        }

        const last = summary.last_visit;
        const ageText = Number.isInteger(summary.age) ? `${summary.age} tahun` : '-';
        const lastVisitText = last
            ? `${summaryDateLabel(last.date)} &middot; ${drdLink(last.mr_id)}`
            : '<span class="text-muted">Belum pernah kontrol</span>';

        return `
            <div class="tanya-patient-summary mt-2">
                <div class="tanya-summary-grid">
                    <div class="tanya-summary-label">Umur</div>
                    <div class="tanya-summary-value">${ageText}</div>
                    <div class="tanya-summary-label">Kontrol terakhir</div>
                    <div class="tanya-summary-value">${lastVisitText}</div>
                    <div class="tanya-summary-label">Diagnosis terakhir</div>
                    <div class="tanya-summary-value">${summaryText(summary.last_diagnosis)}${summarySource(summary.last_diagnosis, last)}</div>
                    <div class="tanya-summary-label">Terapi</div>
                    <div class="tanya-summary-value">${summaryText(summary.last_therapy)}${summarySource(summary.last_therapy, last)}</div>
                    <div class="tanya-summary-label">Planning</div>
                    <div class="tanya-summary-value">${summaryText(summary.last_planning)}${summarySource(summary.last_planning, last)}</div>
                </div>
                <div class="mt-2">${historyButton}</div>
            </div>
        `;
    }

    async function openTanyaDrdHistory(patientId, patientName) {
        try {
            if (typeof window.showPatientMRList !== 'function') {
                await window.ensureStaffFeature?.('patientTools');
            }
            if (typeof window.showPatientMRList !== 'function') {
                throw new Error('Daftar rekam medis belum tersedia');
            }
            const threadModal = $('#tanyaThreadModal');
            if (threadModal.hasClass('show')) {
                // Close the thread first so the record list is not hidden behind it.
                threadModal.one('hidden.bs.modal', () => {
                    window.showPatientMRList(patientId, patientName);
                }).modal('hide');
            } else {
                window.showPatientMRList(patientId, patientName);
            }
        } catch (error) {
            console.error('Error opening DRD history:', error);
            showToast('error', 'Gagal membuka riwayat DRD: ' + error.message);
        }
    }

    if (!document.getElementById('tanya-patient-summary-style')) {
        const style = document.createElement('style');
        style.id = 'tanya-patient-summary-style';
        style.textContent = `
            .tanya-summary-grid { display: grid; grid-template-columns: 140px 1fr; gap: 4px 12px; font-size: 0.9rem; }
            .tanya-summary-label { color: #6c757d; }
            .tanya-summary-value { color: #212529; min-width: 0; }
            .tanya-summary-text { white-space: pre-wrap; word-break: break-word; }
            .tanya-summary-source { font-size: 0.8rem; color: #6c757d; }
            .tanya-drd-link { font-weight: 600; }
            @media (max-width: 575px) {
                .tanya-summary-grid { grid-template-columns: 1fr; gap: 0; }
                .tanya-summary-label { margin-top: 6px; font-size: 0.8rem; }
            }
        `;
        document.head.appendChild(style);
    }

    if (!window.__tanyaDrdHistoryBound) {
        window.__tanyaDrdHistoryBound = true;
        // Capture phase: the list card itself opens the thread on click.
        document.addEventListener('click', (event) => {
            const button = event.target.closest('.tanya-drd-history-btn');
            if (!button) return;
            event.preventDefault();
            event.stopPropagation();
            openTanyaDrdHistory(button.dataset.patientId, button.dataset.patientName);
        }, true);
    }

    /**
     * Render thread modal content
     */
    function renderThreadModal(question, replies) {
        const statusColors = { 'open': 'warning', 'answered': 'info', 'closed': 'success' };
        const statusLabels = { 'open': 'Menunggu Jawaban', 'answered': 'Sudah Dijawab', 'closed': 'Selesai' };

        const date = new Date(question.created_at);
        const dateStr = DibyaDateTime.date(date, {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });

        // Get doctor name from question
        const doctorName = question.doctor_name || 'Dokter';

        // Build replies HTML with actual sender names
        let repliesHtml = replies.map(r => {
            const rDate = new Date(r.created_at);
            const rDateStr = DibyaDateTime.date(rDate, {
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit'
            });
            const isDoctor = r.sender_type === 'doctor';
            const senderName = r.sender_name || (isDoctor ? doctorName : 'Pasien');

            return `
                <div class="d-flex ${isDoctor ? '' : 'flex-row-reverse'} mb-3">
                    <div class="p-3 rounded" style="max-width: 80%; ${isDoctor ? 'background: linear-gradient(135deg, #8b5cf6, #6d28d9); color: white;' : 'background: #f8f9fa;'}">
                        <small class="${isDoctor ? 'text-white-50' : 'text-muted'}">
                            ${isDoctor ? '<i class="fas fa-user-md"></i> ' + escapeHtml(senderName) : '<i class="fas fa-user"></i> Pasien'} - ${rDateStr}
                        </small>
                        <p class="mb-0 mt-1" style="white-space: pre-wrap;">${escapeHtml(r.message)}</p>
                        ${r.image_signed_url ? `<img src="${r.image_signed_url}" class="img-fluid mt-2 rounded" style="max-height: 200px; cursor: pointer;" onclick="window.open('${r.image_signed_url}', '_blank')">` : ''}
                    </div>
                </div>
            `;
        }).join('');

        if (replies.length === 0) {
            repliesHtml = `
                <div class="text-center py-4 text-muted">
                    <i class="fas fa-clock fa-2x mb-2"></i>
                    <p>Belum ada balasan</p>
                </div>
            `;
        }

        // Thread content with assigned doctor info
        const doctorSpecialty = question.doctor_specialty_label || '';
        document.getElementById('tanya-thread-content').innerHTML = `
            <!-- Patient Info -->
            <div class="mb-3 pb-3 border-bottom">
                <div class="d-flex justify-content-between align-items-center">
                    <div>
                        <h5 class="mb-1 font-weight-bold">${escapeHtml(question.patient_name || 'Pasien')}</h5>
                        <small class="text-muted">${dateStr}</small>
                    </div>
                    <span class="badge badge-${statusColors[question.status]}">${statusLabels[question.status]}</span>
                </div>
                ${renderPatientSummary(question)}
            </div>

            <!-- Assigned Doctor Info -->
            <div class="mb-3 p-2 rounded" style="background: linear-gradient(135deg, rgba(139,92,246,0.1), rgba(109,40,217,0.1)); border: 1px solid rgba(139,92,246,0.3);">
                <small class="text-muted">Ditugaskan ke:</small>
                <div class="d-flex align-items-center mt-1">
                    <i class="fas fa-user-md mr-2" style="color: #8b5cf6;"></i>
                    <strong style="color: #8b5cf6;">${escapeHtml(doctorName)}</strong>
                    ${doctorSpecialty ? `<small class="text-muted ml-2">(${escapeHtml(doctorSpecialty)})</small>` : ''}
                </div>
            </div>

            <!-- Original Question -->
            <div class="p-3 rounded mb-4" style="background: #e3f2fd; border-left: 4px solid #2196f3;">
                <p class="mb-0" style="white-space: pre-wrap; line-height: 1.6;">${escapeHtml(question.question_text)}</p>
                ${question.image_signed_url ? `<img src="${question.image_signed_url}" class="img-fluid mt-3 rounded" style="max-height: 300px; cursor: pointer;" onclick="window.open('${question.image_signed_url}', '_blank')">` : ''}
            </div>

            <!-- Replies -->
            <h6 class="text-muted mb-3"><i class="fas fa-comments mr-1"></i> Balasan</h6>
            ${repliesHtml}
        `;

        // Footer actions follow the per-account matrix after account-mode cutover.
        const roleHelper = window.staffRoleConstants?.isSuperadminUser;
        const isDokter = typeof roleHelper === 'function'
            ? roleHelper(window.auth?.currentUser)
            : Boolean(window.auth?.currentUser?.is_superadmin);
        const usesAccountPolicy = window.auth?.currentUser?.access_mode === 'account'
            && !window.auth?.currentUser?.is_doctor_protected;
        const canReply = isDokter || (usesAccountPolicy && hasAccountPermission('patient_questions.write'));
        const canFinalize = isDokter || (usesAccountPolicy && hasAccountPermission('patient_questions.finalize'));

        if (question.status === 'closed') {
            document.getElementById('tanya-thread-footer').innerHTML = `
                <div class="text-muted">
                    <i class="fas fa-check-circle text-success"></i> Percakapan ini sudah ditutup
                </div>
            `;
        } else if (canReply || canFinalize) {
            document.getElementById('tanya-thread-footer').innerHTML = `
                <div class="w-100">
                    ${canReply ? `<div class="form-group mb-2">
                        <textarea id="tanya-reply-text" class="form-control" rows="3" placeholder="Tulis balasan Anda..."></textarea>
                    </div>` : ''}
                    <div class="d-flex justify-content-between">
                        ${canFinalize ? `<button type="button" class="btn btn-outline-secondary" onclick="closeTanyaThread('${question.id}')">
                            <i class="fas fa-check-circle"></i> Tutup Thread
                        </button>` : '<span></span>'}
                        ${canReply ? `<button type="button" class="btn btn-primary" onclick="sendTanyaReply('${question.id}')">
                            <i class="fas fa-paper-plane"></i> Kirim Balasan
                        </button>` : ''}
                    </div>
                </div>
            `;
        } else {
            document.getElementById('tanya-thread-footer').innerHTML = `
                <div class="text-muted">
                    <i class="fas fa-info-circle"></i> Hanya dokter yang dapat membalas pertanyaan
                </div>
            `;
        }
    }

    /**
     * Send reply (dokter only)
     */
    window.sendTanyaReply = async function(questionId) {
        if (!canUseTanyaPermission('patient_questions.write')) return;
        const token = getAuthToken();
        const replyText = document.getElementById('tanya-reply-text').value.trim();

        if (!replyText) {
            alert('Silakan tulis balasan');
            return;
        }

        try {
            const response = await fetch(`/api/patient-questions/staff/${questionId}/reply`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ message: replyText })
            });

            const data = await response.json();

            if (data.success) {
                // Reload thread and questions list
                openTanyaThreadModal(questionId);
                loadTanyaDokterQuestions();
            } else {
                alert(data.message || 'Gagal mengirim balasan');
            }
        } catch (error) {
            console.error('Error sending reply:', error);
            alert('Terjadi kesalahan. Silakan coba lagi.');
        }
    };

    /**
     * Close thread (dokter only)
     */
    window.closeTanyaThread = async function(questionId) {
        if (!canUseTanyaPermission('patient_questions.finalize')) return;
        if (!confirm('Apakah Anda yakin ingin menutup thread ini?')) {
            return;
        }

        const token = getAuthToken();

        try {
            const response = await fetch(`/api/patient-questions/staff/${questionId}/close`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });

            const data = await response.json();

            if (data.success) {
                $('#tanyaThreadModal').modal('hide');
                loadTanyaDokterQuestions();
                showToast('success', 'Thread berhasil ditutup');
            } else {
                alert(data.message || 'Gagal menutup thread');
            }
        } catch (error) {
            console.error('Error closing thread:', error);
            alert('Terjadi kesalahan. Silakan coba lagi.');
        }
    };

    // ==================== HELPER FUNCTIONS ====================

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function escapeAttr(text) {
        return escapeHtml(text == null ? '' : String(text)).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function truncateText(text, maxLength) {
        if (!text) return '';
        if (text.length <= maxLength) return text;
        return text.substring(0, maxLength) + '...';
    }

    function showToast(type, message) {
        // Use existing toast system if available
        if (typeof toastr !== 'undefined') {
            toastr[type](message);
        } else {
            alert(message);
        }
    }

    // Counts are maintained by the shell even before this lazy page is loaded.
})();
