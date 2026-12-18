async function bootstrapStaffShell() {
    const [
        authClient,
        credentialGuard,
        roleConstants,
        _pageRegistryModule,
        _pollingCoordinatorModule,
        featureLoader,
        pageDescriptorsModule,
        accountAccessModule
    ] = await Promise.all([
        import('../vps-auth-v2.js'),
        import('./credentials.js'),
        import('../role-constants.js'),
        import('./page-registry.js'),
        import('./polling-coordinator.js'),
        import('./feature-loader.js'),
        import('./page-descriptors.js'),
        import('./account-access.js')
    ]);

    const { auth, getIdToken, initAuth: initAuthLib, fetchAccountAccess } = authClient;
    const { verifyStaffCredentials, renderStaffShellError } = credentialGuard;
    const { ensureFeature } = featureLoader;
    const { createPageDescriptors } = pageDescriptorsModule;

    const pageRegistry = new window.PageRegistry();
    const pollingCoordinator = new window.PollingCoordinator();
    pageRegistry.registerAll(createPageDescriptors());

    window.staffPageRegistry = pageRegistry;
    window.staffPollingCoordinator = pollingCoordinator;
    window.ensureStaffFeature = ensureFeature;
    window.staffRoleConstants = roleConstants;
    window.staffAccountAccess = accountAccessModule;
    accountAccessModule.installAccountAccessListener(auth);

    function installLazyFeatureShim(globalName, featureName, pageKey = null) {
        const originalHandler = typeof window[globalName] === 'function' ? window[globalName] : null;
        const shim = async (...args) => {
            if (pageKey) await pageRegistry.ensureLoaded(pageKey);
            await ensureFeature(featureName);
            const loadedHandler = window[globalName];
            if (typeof loadedHandler === 'function' && loadedHandler !== shim) return loadedHandler(...args);
            if (originalHandler) return originalHandler(...args);
        };
        window[globalName] = shim;
    }

    installLazyFeatureShim('showTanyaDokterPage', 'tanyaDokter', 'tanya-dokter');
    installLazyFeatureShim('loadDashboardNewPatients', 'dashboardNewPatients');
    installLazyFeatureShim('showStaffActivityPage', 'staffActivity', 'staff-activity');
    installLazyFeatureShim('loadStaffActivityLogs', 'staffActivity', 'staff-activity');
    installLazyFeatureShim('loadStaffActivityFilters', 'staffActivity', 'staff-activity');
    installLazyFeatureShim('showTemplateResepPage', 'templateResep', 'template-resep');
    installLazyFeatureShim('showEstimasiBiayaPage', 'estimasiBiaya', 'estimasi-biaya');
    installLazyFeatureShim('updateEstimasiBiaya', 'estimasiBiaya', 'estimasi-biaya');
    installLazyFeatureShim('saveEstimasiBiayaPortalConfig', 'estimasiBiaya', 'estimasi-biaya');
    installLazyFeatureShim('reloadEstimasiBiayaConfig', 'estimasiBiaya', 'estimasi-biaya');
    installLazyFeatureShim('showTroubleshootingPage', 'troubleshooting', 'troubleshooting');
    installLazyFeatureShim('loadTroubleshootingReports', 'troubleshooting', 'troubleshooting');
    installLazyFeatureShim('viewPatientDetail', 'patientSearchDetail');
    [
        'showManagePatientsPage',
        'showPatientActivityPage',
        'showGuestActivityPage',
        'showActivityLogPage',
        'showKelolaSupplierPage',
        'showKelolaObatPage',
        'showPengaturanPage',
        'showRegistrasiPasienPage',
        'openImportModal',
        'openBulkImportModal',
        'openPurchaseModal',
        'submitPurchaseStock',
        'showPatientMRList',
        'openPatientMergeModal',
        'openBulkPatientDeleteModal',
        'togglePatientBulkSelection',
        'toggleAllManagePatientsForBulkDelete',
        'syncWebPatients',
        // Perhatian Khusus page: opened without visiting Kelola Pasien first
        'loadHplRiskPatients'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'patientTools'));
    [
        'showProfileCompletionModal',
        'toggleCompletionPassword',
        'openGenerateCodeModal',
        'initHeaderRegistrationCode',
        'loadDashboardCurrentCode'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'registrationCodes'));
    [
        'showNotificationsPage',
        'showAllNotifications',
        'markAllNotificationsRead',
        'markAllNotificationsReadPage'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'notifications'));
    [
        'showBirthCongratsPage',
        'loadBirthCongratsList',
        'showAddBirthCongratsModal',
        'saveBirthCongrats',
        'editBirthCongrats',
        'deleteBirthCongrats',
        'selectBirthCongratsColor'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'birthContent', 'birth-congrats'));
    [
        'showBirthTestimonialsPage',
        'loadBirthTestimonialsList'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'birthContent', 'birth-testimonials'));
    [
        'showInvoiceHistoryPage',
        'loadInvoiceHistory',
        'sortInvoiceTable'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'invoiceHistory', 'invoice-history'));
    [
        'showPrepayPage',
        'prepayShowTab',
        'prepayLoadOrders',
        'prepayLoadBalances',
        'prepayOpenLedger',
        'prepayShowPatient',
        'prepayOpenRefund',
        'prepayCloseRefund',
        'prepaySubmitRefund',
        'prepayLoadPackages',
        'prepayEditPackage',
        'prepayClosePackageEditor',
        'prepayAddPackageItem',
        'prepayRemovePackageItem',
        'prepaySavePackage',
        'prepayTogglePackage',
        'prepayCopyPackage',
        'prepayDeletePackage',
        'prepayLoadRefundRequests',
        'prepayStartRefundRequest',
        'prepayCompleteRefundRequest',
        'prepayRejectRefundRequest'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'prepay', 'prepay'));
    [
        'showArtikelKesehatanPage',
        'loadArticlesAdmin',
        'showAddArticleModal',
        'editArticle',
        'saveArticle',
        'togglePublishArticle',
        'deleteArticle'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'contentModeration', 'artikel-kesehatan'));
    [
        'showRuangCeritaPage',
        'loadPatientStoriesAdmin',
        'previewPatientStory',
        'moderatePatientStory'
    ].forEach(globalName => installLazyFeatureShim(globalName, 'contentModeration', 'ruang-cerita'));

    window.auth = auth;
    window.getIdToken = getIdToken;
    window.renderStaffShellError = renderStaffShellError;

    // Run auth verification in parallel with core module loading. Paint the
    // verified identity as soon as the server responds instead of waiting for
    // the large application modules to finish downloading and evaluating.
    const authInitPromise = initAuthLib();
    const coreModulesPromise = Promise.all([
        import('../toast.js'),
        import('../main.js'),
        import('../auth.js'),
        import('../session-manager.js')
    ]);

    const serverVerifiedUser = await authInitPromise;
    const user = await verifyStaffCredentials({ auth, serverVerifiedUser });
    const effectiveAccess = await fetchAccountAccess();
    accountAccessModule.applyAccountAccess(user, effectiveAccess);
    const serverVerifiedToken = await getIdToken();
    window.getShellVerifiedStaffUser = async () => {
        const currentToken = await getIdToken();
        return currentToken === serverVerifiedToken ? user : null;
    };

    function resolveSafeDisplayName(staffUser) {
        const candidate = String(staffUser?.name || '').trim();
        if (candidate && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
            return candidate;
        }

        const fallbackId = String(staffUser?.id || '').trim();
        return fallbackId || 'User';
    }

    // IMMEDIATE navbar update
    const navName = document.getElementById('navbar-user-name');
    const navRole = document.getElementById('navbar-user-role');
    const newName = resolveSafeDisplayName(user);
    const newRole = user.role_display_name || user.role || 'Staff';
    if (navName) navName.textContent = newName;
    if (navRole) navRole.textContent = newRole;

    const [
        _,
        mainModule,
        authModule,
        sessionModule
    ] = await coreModulesPromise;

    const { initMain } = mainModule;
    const { initAuth } = authModule;
    const { initSessionManager, restoreSessionOnLoad } = sessionModule;

    // Set RUM context
    window.__userRole = user.role || 'unknown';
    window.__currentPage = null;

    // User is verified, initialize app.
    initializeApp(user);

    function initializeApp(user) {
        const runIdle = window.requestIdleCallback || function(callback, options) {
            return setTimeout(callback, options?.timeout || 1);
        };

        // Initialize core UI (pages, clock, navigation)
        try {
            initMain();
        } catch (error) {
            console.error('[ERROR] Error initializing main:', error);
        }

        // Initialize feature areas
        try {
            initAuth(user);
            window.dispatchEvent(new CustomEvent('staff:auth-ready', { detail: { user } }));
        } catch (error) {
            console.error('[ERROR] Error initializing auth UI:', error);
        }

        // Direct navbar update
        if (user) {
            const navName = document.getElementById('navbar-user-name');
            const navRole = document.getElementById('navbar-user-role');
            if (navName) navName.textContent = resolveSafeDisplayName(user);
            if (navRole) navRole.textContent = user.role_display_name || user.role || 'Staff';
        }

        // Non-critical boot tasks run during idle so first paint can happen sooner.
        const scheduleDeferredStartup = (task, timeout = 2000) => {
            runIdle(() => {
                Promise.resolve()
                    .then(task)
                    .catch(error => console.warn('[WARN] Deferred startup task unavailable:', error));
            }, { timeout });
        };

        scheduleDeferredStartup(
            () => import('./menu-new-badges.js').then(module => module.initMenuNewBadges()),
            1500
        );
        // Bayar di muka: toast when a prepay order is paid (event reaches billing.view staff only).
        scheduleDeferredStartup(
            () => import('./prepay-paid-toast.js').then(module => module.initPrepayPaidToast()),
            2000
        );
        // Sidebar item + page container "Stok Opname" (staff blind counting; injected by the module).
        scheduleDeferredStartup(
            () => import('./stock-opname-nav.js').then(module => module.initStockOpnameNav()),
            1500
        );
        // Sidebar item + page "Pesan WhatsApp" (patient messages to the clinic number, read only).
        scheduleDeferredStartup(
            () => import('./whatsapp-inbox-nav.js').then(module => module.initWhatsAppInboxNav()),
            1500
        );
        // Dashboard card "Pengumuman Staff" (markup injected by the module, not in index-adminlte.html).
        scheduleDeferredStartup(
            () => import('./staff-announcements-card.js').then(module => module.initStaffAnnouncementsCard()),
            1500
        );
        // Dashboard card "Tanggungan Saya": the staff member's own open stock-shortage liabilities.
        scheduleDeferredStartup(
            () => import('./staff-liability-card.js').then(module => module.initStaffLiabilityCard()),
            2000
        );
        // Warning when a Tanya Dokter question did not reach the doctor's WhatsApp (doctor/finance manager).
        scheduleDeferredStartup(
            () => import('./tanya-forward-alert.js').then(module => module.initTanyaForwardAlert()),
            3000
        );
        // Warning when the cost estimate published to the patient portal is no longer complete.
        scheduleDeferredStartup(
            () => import('./cost-estimate-alert.js').then(module => module.initCostEstimateAlert()),
            2500
        );
        runIdle(() => {
            try {
                initSessionManager();
            } catch (error) {
                console.error('[ERROR] Error initializing session manager:', error);
            }

            try {
                ensureFeature('registrationCodes')
                    .then(() => window.initHeaderRegistrationCode?.())
                    .catch(error => console.warn('[WARN] Header registration code unavailable:', error));
            } catch (error) {
                console.error('[ERROR] Error loading header registration code:', error);
            }
        }, { timeout: 1500 });

            // Real-time sync initialized in main.js via onAuthStateChanged.

        // Restore session if exists.
        runIdle(() => {
            try {
                restoreSessionOnLoad().then(session => {
                    if (session && session.patient) {
                        console.log('[OK] Session restored for patient:', session.patient.name);
                    }
                }).catch(error => {
                    console.warn('[WARN] Session restore failed (non-critical):', error);
                });
            } catch (error) {
                console.error('[WARN] Session restoration setup failed:', error);
            }
        }, { timeout: 2200 });

        console.log('[OK] AdminLTE app initialized successfully');
    }
}

function renderBootstrapFailure(error) {
    console.error('[STAFF SHELL] Bootstrap failed:', error);

    if (error?.shellErrorRendered) {
        return;
    }

    const renderer = window.renderStaffShellError;
    if (typeof renderer === 'function') {
        renderer({
            title: 'Staff panel gagal dimuat',
            message: 'Aplikasi staff berhenti saat proses awal. Silakan perbarui aplikasi atau login ulang.',
            details: error?.message || ''
        });
        return;
    }

    const host = document.getElementById('main-app') || document.body;
    if (!host) return;

    host.innerHTML = `
        <div style="min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: #f4f6f9;">
            <div style="max-width: 520px; width: 100%; background: #fff; border-radius: 14px; box-shadow: 0 4px 16px rgba(0,0,0,0.12); padding: 28px; text-align: center;">
                <h3 style="margin: 0 0 12px; color: #343a40;">Staff panel gagal dimuat</h3>
                <p style="margin: 0 0 18px; color: #495057;">Aplikasi staff berhenti saat proses awal. Silakan perbarui aplikasi atau login ulang.</p>
                <button type="button" onclick="window.location.reload()" style="padding: 10px 16px; border: 0; border-radius: 8px; background: #0d6efd; color: #fff;">Perbarui aplikasi</button>
                <button type="button" onclick="window.location.replace('/staff/public/login.html')" style="padding: 10px 16px; border: 1px solid #6c757d; border-radius: 8px; background: #fff; color: #343a40; margin-left: 8px;">Login ulang</button>
            </div>
        </div>
    `;
}

bootstrapStaffShell().catch(renderBootstrapFailure);
