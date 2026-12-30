require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const compression = require('compression');
const mysql = require('mysql2/promise');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const logger = require('./utils/logger');
const { createPersistentPerformanceRecorder } = require('./services/PersistentPerformanceRecorder');
const { requestAuditFields, requestAuditUrl } = require('./utils/requestAudit');
const {
    BLOCKED_PATIENT_MESSAGE,
    isPatientIdentityBlocked,
    isPatientRequestIpBlocked,
    rememberBlockedPatientRequestIp
} = require('./utils/patientAccessBlocklist');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { verifyToken, requireSuperadmin } = require('./middleware/auth');
const { requestLogger, performanceLogger } = require('./middleware/requestLogger');
const { metricsMiddleware, getMetrics, resetMetrics } = require('./middleware/metrics');
const { appTiming } = require('./middleware/serverTiming');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const activityLogger = require('./services/activityLogger');
const { validateAllOperationalSchemas } = require('./services/OperationalSchemaValidator');
const createSystemRoutes = require('./routes/system');
const rumRoutes = require('./routes/rum');
const {
    isPatientAllowedRoute,
    isPatientAuthBootstrapRoute
} = require('./security/patientRouteAccess');
const { createAccountModeAccessBoundary } = require('./security/accountModeAccess');
const { enforcePatientAccountSuspension } = require('./security/patientAccountSuspension');
const portalHealth = require('./services/PortalHealth');
const { KINDS, isFromPortal, refererPath } = portalHealth;

const app = express();
const server = http.createServer(app);
let performanceRecorder = null;

const configuredCorsOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

const allowedOrigins = Array.from(new Set([
    ...configuredCorsOrigins,
    'https://dokterdibya.com',
    'https://www.dokterdibya.com',
    'https://sisiwanita.id',
    'https://www.sisiwanita.id',
    'https://simrs.melinda.co.id',  // Chrome extension for SIMRS Melinda export
    'capacitor://localhost',        // Capacitor Android/iOS app
    'http://localhost',             // Capacitor local dev
    'ionic://localhost',            // Ionic apps
    'https://localhost'             // Secure localhost
].filter(Boolean)));

function isCorsOriginAllowed(origin) {
    return !origin || allowedOrigins.includes(origin);
}

function corsOriginDelegate(origin, callback) {
    callback(null, isCorsOriginAllowed(origin));
}

const io = new Server(server, {
    cors: {
        origin: corsOriginDelegate,
        methods: ['GET', 'POST']
    },
    pingTimeout: 60000,
    pingInterval: 25000,
    transports: ['polling'], // POLLING ONLY - mobile ISPs kill WebSocket connections
    allowEIO3: true,
    allowUpgrades: false, // Prevent upgrade to websocket
    maxHttpBufferSize: 1e6, // 1MB ceiling; uploads use HTTP routes, not Socket.IO
    httpCompression: true // Compress polling data
});

const { installSocketAccess, onStaffEvent, socketHasPermission } = require('./security/socketAccess');
const { emitToPermission } = require('./security/realtimePermissions');
// First deploy quarantines anonymous clients; enable strict auth at the planned
// cutover by setting exactly "true" and restarting the backend.
installSocketAccess(io, { allowAnonymous: process.env.SOCKET_AUTH_REQUIRED !== 'true' });

// Make io globally available for routes to emit events
global.io = io;
app.set('io', io);

const PORT = process.env.PORT || 3000;

// Trust proxy (for Nginx reverse proxy)
app.set('trust proxy', 1);

// Security headers
app.use(helmet({
    contentSecurityPolicy: false, // Disable if using inline scripts
    crossOriginEmbedderPolicy: false
}));
app.use(helmet.contentSecurityPolicy({
    reportOnly: true,
    useDefaults: false,
    directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://cdn.jsdelivr.net',
            'https://cdn.socket.io',
            'https://cdn.datatables.net',
            'https://js.xendit.co'
        ],
        styleSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://fonts.googleapis.com',
            'https://cdn.jsdelivr.net',
            'https://cdn.datatables.net'
        ],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdn.jsdelivr.net'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", 'https:', 'wss:'],
        frameSrc: ["'self'", 'https:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        reportUri: ['/api/csp-report']
    }
}));

// Response compression
app.use(compression());
app.use(appTiming);

// Performance metrics tracking
app.use(metricsMiddleware);

// Request logging
// Binary monitor metadata may contain original filenames. Preserve req.url/query
// for routing but remove query data from existing access/performance logs.
app.use((req, res, next) => {
    // /api/whatsapp/webhook: keep hub.verify_token out of the access log.
    if (req.path.startsWith('/api/whatsapp/webhook') || req.path.startsWith('/api/integration/comm/clinic-monitor') || req.path === '/api/integration/comm/hospital-observations' || req.path.startsWith('/api/clinic-monitor/')) {
        req.originalUrl = req.path;
    }
    next();
});
app.use(requestLogger);
app.use(performanceLogger);

app.use(cors({
    origin: corsOriginDelegate,
    credentials: true
}));

const rumPayloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, code: 'RUM_RATE_LIMITED', message: 'Too many telemetry requests' }
});
app.use('/api/rum', rumPayloadLimiter, express.json({
    limit: '32kb',
    type: ['application/json']
}), rumRoutes);

app.use('/api/whatsapp/webhook', require('./routes/whatsapp-webhook').createWhatsAppWebhookRouter());

app.use(express.json({
    limit: '10mb',
    type: ['application/json', 'application/csp-report', 'application/reports+json']
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const LEGACY_PATIENT_NATIVE_APP_MESSAGE = 'Aplikasi mobile dokterDIBYA versi lama sudah dinonaktifkan. Silakan akses Portal Pasien melalui PWA SISIwanita di https://sisiwanita.id';

function buildEmbeddedSundayClinicUrl(req) {
    const params = new URLSearchParams();

    Object.entries(req.query || {}).forEach(([key, value]) => {
        if (Array.isArray(value)) {
            value.forEach(item => params.append(key, String(item)));
            return;
        }

        if (value !== undefined && value !== null) {
            params.set(key, String(value));
        }
    });

    const legacyMatch = String(req.path || '').match(/^\/sunday-clinic\/([^/]+)(?:\/([^/]+))?/);
    const legacyMrId = legacyMatch?.[1] ? decodeURIComponent(legacyMatch[1]) : '';
    const legacySection = legacyMatch?.[2] ? decodeURIComponent(legacyMatch[2]) : '';

    params.set('page', 'sunday-clinic');

    if (!params.get('mr') && legacyMrId) {
        params.set('mr', legacyMrId);
    }

    if (!params.get('section') && (params.get('mr') || params.get('patient'))) {
        params.set('section', legacySection || 'identitas');
    }

    const queryString = params.toString();
    return queryString
        ? `/staff/public/index-adminlte.html?${queryString}`
        : '/staff/public/index-adminlte.html';
}

function isLegacyPatientNativeAppRequest(req) {
    // The staff inbox app shares the chat API, and some Android browsers look like the old app.
    if (req.headers['x-staff-inbox'] === '1') return false;

    const origin = (req.headers.origin || '').toLowerCase();
    const userAgent = req.headers['user-agent'] || '';
    const fullPath = req.originalUrl || req.url || '';

    const isPatientApiPath = fullPath.startsWith('/api/patients')
        || fullPath.startsWith('/api/auth/patient-login')
        || fullPath.startsWith('/api/patient/')
        || fullPath.startsWith('/api/patient-')
        || fullPath.startsWith('/api/registration-codes')
        || fullPath.startsWith('/api/sunday-appointments')
        || fullPath.startsWith('/api/hospital-appointments')
        || fullPath.startsWith('/api/fertility-calendar')
        || fullPath.startsWith('/api/kick-counter')
        || fullPath.startsWith('/api/contraction-timer')
        || fullPath.startsWith('/api/community-chat')
        || fullPath.startsWith('/api/support-chat')
        || fullPath.startsWith('/api/tanya-subscriptions')
        || fullPath.startsWith('/api/usg-photos')
        || fullPath.startsWith('/api/billings/my-billings')
        || fullPath.startsWith('/api/polls');

    if (!isPatientApiPath) return false;

    const isNativeOrigin = origin === 'capacitor://localhost' || origin === 'ionic://localhost';
    const isAndroidWebView = /Android/i.test(userAgent) && (/(;\s*wv\)|\bwv\b)/i.test(userAgent) || /Version\/\d+(?:\.\d+)?/i.test(userAgent));
    const isLocalNativeWebView = /^https?:\/\/localhost(?::\d+)?$/i.test(origin) && isAndroidWebView;

    return isNativeOrigin || isLocalNativeWebView || isAndroidWebView;
}

app.use('/api', (req, res, next) => {
    if (!isLegacyPatientNativeAppRequest(req)) return next();

    logger.warn('Legacy patient native app request blocked', {
        path: requestAuditUrl(req),
        origin: req.headers.origin || 'none',
        userAgent: req.headers['user-agent'] || 'unknown',
        ip: req.ip
    });

    return res.status(410).json({
        success: false,
        code: 'LEGACY_PATIENT_APP_DISABLED',
        message: LEGACY_PATIENT_NATIVE_APP_MESSAGE,
        pwaUrl: 'https://sisiwanita.id'
    });
});

// Smart rate limiting — IP-keyed, endpoint-tiered
const { authLimiter, expensiveLimiter, standardLimiter, coalesce, getCoalesceStats } = require('./middleware/rateLimiter');
app.use('/api/auth/', authLimiter);
app.use('/api/ai/', expensiveLimiter);
app.use('/api/medical-import/', expensiveLimiter);
app.use('/api/usg-bulk-upload/', expensiveLimiter);
app.use('/api/pdf/', expensiveLimiter);
app.use('/api/', standardLimiter);

function normalizeCspReportValue(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
        const parsed = new URL(value, 'https://dokterdibya.com');
        return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
    } catch (_error) {
        return value.split('?')[0].slice(0, 240);
    }
}

app.post('/api/csp-report', (req, res) => {
    const report = req.body?.['csp-report'] || req.body || {};
    logger.warn('CSP report-only violation', {
        effectiveDirective: String(report['effective-directive'] || report.effectiveDirective || 'unknown').slice(0, 80),
        blockedUri: normalizeCspReportValue(report['blocked-uri'] || report.blockedURL),
        documentUri: normalizeCspReportValue(report['document-uri'] || report.documentURL),
        disposition: 'report'
    });
    return res.status(204).end();
});

// Request coalescing for high-traffic GET endpoints
app.use('/api/notifications/count', coalesce);
app.use('/api/dashboard-stats', coalesce);
app.use('/api/patients', coalesce);
app.use('/api/visits/stats', coalesce);

// Database connection pool
const pool = require('./db');

// Import routes
const obatRoutes = require('./routes/obat');
const tindakanRoutes = require('./routes/05-public-tindakan');
const patientsRoutes = require('./routes/patients');
const patientsAuthRoutes = require('./routes/patients-auth');
const tindakanProtectedRoutes = require('./routes/02-tindakan-api');
const visitsRoutes = require('./routes/visits');
const medicalExamsRoutes = require('./routes/medical-exams');
const appointmentsRoutes = require('./routes/appointments');
const appointmentArchiveRoutes = require('./routes/appointment-archive');
const dashboardStatsRoutes = require('./routes/dashboard-stats');

// Real-time routes
const chatRoutes = require('./routes/chat');
const logsRoutes = require('./routes/logs');
const statusRoutes = require('./routes/status');

// Auth routes
const authRoutes = require('./routes/auth');

// API v1 routes
const v1Routes = require('./routes/v1');

// PDF and Notification routes
const pdfRoutes = require('./routes/pdf');
const notificationRoutes = require('./routes/notifications');
// REMOVED: const emailSettingsRoutes = require('./routes/email-settings');

// Analytics routes
const analyticsRoutes = require('./routes/analytics');
const patientIntakeRoutes = require('./routes/patient-intake');
const medicalRecordsRoutes = require('./routes/medical-records');
const patientRecordsRoutes = require('./routes/patient-records');
const billingsRoutes = require('./routes/billings');
const visitInvoicesRoutes = require('./routes/visit-invoices');
const aiRoutes = require('./routes/ai');
const kickCounterRoutes = require('./routes/kick-counter');
const contractionTimerRoutes = require('./routes/contraction-timer');
const pdfQueue = require('./services/pdfQueue');
const { getDbStats } = require('./middleware/dbMonitor');
const communityChatRoutes = require('./routes/community-chat');
const supportChatRoutes = require('./routes/support-chat');
const patientDemoRoutes = require('./routes/patient-demo');
const patientDemoGuard = require('./middleware/patientDemoGuard');

// Pass Socket.io to routes
chatRoutes.setSocketIO(io);
logsRoutes.setSocketIO(io);
statusRoutes.setSocketIO(io);

// Serve static staff assets with cache headers
// Versioned assets get immutable caching. Canonical module URLs must revalidate.
app.get('/staff/public/sunday-clinic.html', (req, res) => {
    res.redirect(307, buildEmbeddedSundayClinicUrl(req));
});

app.get(/^\/sunday-clinic\/[\w-]+(?:\/.*)?$/, (req, res) => {
    res.redirect(307, buildEmbeddedSundayClinicUrl(req));
});

app.use((req, res, next) => {
    const pathname = String(req.path || '');
    if (!/\.(?:js|css)$/.test(pathname)) return next();

    if (typeof req.query?.v === 'string' && req.query.v.trim()) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
    next();
});

app.use(express.static(path.join(__dirname, '../public'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else if (filePath.match(/\.(png|jpg|jpeg|svg|webp|ico|gif|woff2?|ttf|eot)$/)) {
            // Static images/fonts cached for 30 days
            res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
        }
    }
}));

// Serve uploaded files (lab results, etc.)
app.use('/uploads', express.static(path.join(__dirname, '../uploads'), {
    maxAge: '7d'
}));

// Use routes

// Patient demo bootstrap is public only for one-time code exchange. Staff-only
// session creation/status/reset are protected inside the router. The guard is
// mounted before every production patient route so demo writes fail closed.
app.use('/api/patient-demo', patientDemoRoutes);
app.use('/api', patientDemoGuard);

// ==================== PATIENT ACCESS BLOCKER ====================
// Block patients from accessing staff-only API routes
const PATIENT_AUTH_BLOCKLIST_ENABLED = process.env.PATIENT_AUTH_BLOCKLIST_ENABLED === 'true';

app.use('/api', async (req, res, next) => {
    const fullPath = req.originalUrl || req.url;
    const isAuthBootstrapRoute = isPatientAuthBootstrapRoute(req.method, fullPath);
    const isPatientFacingRoute = isAuthBootstrapRoute
        || isPatientAllowedRoute(req.method, fullPath);

    if (PATIENT_AUTH_BLOCKLIST_ENABLED && !isAuthBootstrapRoute && isPatientFacingRoute && await isPatientRequestIpBlocked(req)) {
        logger.warn('Patient API request blocked by IP blocklist', {
            path: fullPath,
            ip: req.ip
        });
        return res.status(403).json({
            success: false,
            message: BLOCKED_PATIENT_MESSAGE
        });
    }

    const authHeader = req.headers['authorization'] || req.headers['Authorization'];

    // No auth header = let route handle it
    if (!authHeader) return next();

    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') return next();

    try {
        const jwt = require('jsonwebtoken');
        const payload = jwt.verify(parts[1], process.env.JWT_SECRET);

        // Check if this is a patient token
        if (payload.user_type === 'patient' || payload.role === 'patient') {
            if (PATIENT_AUTH_BLOCKLIST_ENABLED && isPatientIdentityBlocked(payload)) {
                rememberBlockedPatientRequestIp(req);
                logger.warn('Blocked patient token rejected', requestAuditFields(req, {
                    userId: payload.id,
                    email: payload.email,
                    path: req.originalUrl || req.url,
                    ip: req.ip
                }));
                return res.status(403).json({
                    success: false,
                    message: BLOCKED_PATIENT_MESSAGE
                });
            }

            if (await enforcePatientAccountSuspension(req, res, payload.id)) return;

            // Portal health: count how this patient request ends (no patient data, nothing awaited).
            req.isPatientRequest = true;
            res.on('finish', () => {
                if (res.statusCode >= 500 && res.statusCode !== 503) {
                    portalHealth.record(KINDS.SERVER_ERROR, req.method, fullPath);
                } else if (res.statusCode < 400) {
                    portalHealth.record(KINDS.OK, req.method, fullPath);
                }
            });

            // Check if route is whitelisted for patients
            const isAllowed = isPatientAllowedRoute(req.method, fullPath);

            if (!isAllowed) {
                // Log blocked path for debugging
                console.log('[BLOCKED]', requestAuditUrl(req));
                logger.warn('Patient attempted staff route access', requestAuditFields(req, {
                    userId: payload.id,
                    email: payload.email,
                    path: fullPath,
                    ip: req.ip
                }));
                portalHealth.record(isFromPortal(req) ? KINDS.REFUSED : KINDS.REFUSED_OTHER, req.method, fullPath, refererPath(req));
                return res.status(403).json({
                    success: false,
                    message: 'Akses ditolak. Anda tidak memiliki izin untuk mengakses halaman ini.'
                });
            }
        }
    } catch (err) {
        // Invalid token - let route handle it
    }

    next();
});
// ==================== END PATIENT ACCESS BLOCKER ====================

// Every active non-doctor Staff account fails closed at the shared API boundary.
// Protected doctor accounts retain full access independently of stored rollout mode.
app.use('/api', createAccountModeAccessBoundary());

// API v1 (modern, service-based)
app.use('/api/v1', v1Routes);

// Email + password login for payment-gateway review (test) accounts only; Google stays the patient login
const { createPatientReviewLoginRouter } = require('./routes/patient-review-login');
app.use('/api/patients/review-login', createPatientReviewLoginRouter());

// Patient authentication routes (must be before patientsRoutes to avoid conflicts)
app.use('/api/patients', patientsAuthRoutes);

// Pregnancy episodes (staff only; /api/pregnancies is not shadowed by the patients routers)
app.use('/api/pregnancies', require('./routes/pregnancies'));

// Patient health events: screening, IUD/implant, HPV vaccine (staff only)
app.use('/api/health-events', require('./routes/health-events'));

// NIK of a patient: masked view, KTP check (staff only)
app.use('/api/patient-identities', require('./routes/patient-identities'));

// Legacy routes (keep for backward compatibility)
app.use('/', tindakanRoutes);
app.use('/', obatRoutes);
app.use('/', patientsRoutes);
app.use('/', tindakanProtectedRoutes);
app.use('/public/visits', visitsRoutes);
app.use('/public/medical-exams', medicalExamsRoutes);
app.use('/public/appointments', appointmentsRoutes);

app.use('/api/visits', visitsRoutes);
app.use('/api/medical-exams', medicalExamsRoutes);
app.use('/api/appointments', appointmentsRoutes);

// Sunday appointments routes (patient booking system)
const sundayAppointmentsRoutes = require('./routes/sunday-appointments');
app.use('/api/sunday-appointments', sundayAppointmentsRoutes);

// Hospital appointments routes
const hospitalAppointmentsRoutes = require('./routes/hospital-appointments');
app.use('/api/hospital-appointments', hospitalAppointmentsRoutes);

// Appointment archive routes
app.use('/api/appointment-archive', appointmentArchiveRoutes);

// Dashboard statistics routes
app.use('/api/dashboard-stats', dashboardStatsRoutes);

// Sunday clinic record routes
const sundayClinicRoutes = require('./routes/sunday-clinic');
app.use('/api/sunday-clinic', sundayClinicRoutes);

// Setup Socket.io handlers for Sunday Clinic
if (sundayClinicRoutes.setupSocketHandlers) {
    sundayClinicRoutes.setupSocketHandlers(io);
}

if (communityChatRoutes.setupSocketHandlers) {
    communityChatRoutes.setupSocketHandlers(io);
}

if (supportChatRoutes.setupSocketHandlers) {
    supportChatRoutes.setupSocketHandlers(io);
}

// Lab results routes (upload and AI interpretation)
const labResultsRoutes = require('./routes/lab-results');
app.use('/api/lab-results', labResultsRoutes);
app.use('/api/lab-reports', require('./routes/lab-reports'));

// USG photos routes (upload ultrasound images)
const usgPhotosRoutes = require('./routes/usg-photos');
app.use('/api/usg-photos', usgPhotosRoutes);

// USG bulk upload routes (bulk upload from RSIA Melinda)
const usgBulkUploadRoutes = require('./routes/usg-bulk-upload');
app.use('/api/usg-bulk-upload', usgBulkUploadRoutes);

// Patient documents routes (share documents with patients)
const patientDocumentsRoutes = require('./routes/patient-documents');
app.use('/api/patient-documents', patientDocumentsRoutes);

// R2 storage proxy (for CDN connectivity issues)
const r2ProxyRoutes = require('./routes/r2-proxy');
app.use('/api/r2', r2ProxyRoutes);

// Practice schedules routes
const practiceSchedulesRoutes = require('./routes/practice-schedules');
app.use('/api/practice-schedules', practiceSchedulesRoutes);

// Real-time routes
app.use('/', chatRoutes);
app.use('/', logsRoutes);
app.use('/', statusRoutes);

// Auth routes
app.use('/', authRoutes);

// PDF and Notification routes
app.use('/api/pdf', pdfRoutes);
app.use('/api/notifications', notificationRoutes);
// Staff sidebar "new" red dots (per staff last-seen per menu)
const staffMenuBadgesRoutes = require('./routes/staff-menu-badges');
app.use('/api/staff-menu-badges', staffMenuBadgesRoutes);
// REMOVED: app.use('/api/email-settings', emailSettingsRoutes);

// Analytics routes
app.use('/api/analytics', analyticsRoutes);
app.use('/', patientIntakeRoutes);

// Medical Records routes
app.use('/', medicalRecordsRoutes);
app.use('/', patientRecordsRoutes);

// Medical Import routes (parse text files to fill medical records)
const medicalImportRoutes = require('./routes/medical-import');
app.use('/', medicalImportRoutes);

// Import Field Configuration routes (manage field mappings and keywords)
const importConfigRoutes = require('./routes/import-config');
app.use('/api/import-config', importConfigRoutes);

// Billing routes
app.use('/api/billings', billingsRoutes);

// Patient billing & payment routes
const patientBillingRoutes = require('./routes/patient-billing');
app.use('/api/patient-billing', patientBillingRoutes);

// Published patient pregnancy cost estimate
const patientEstimasiBiayaRoutes = require('./routes/patient-estimasi-biaya');
app.use('/api/patient/estimasi-biaya', patientEstimasiBiayaRoutes);

// Greeting cards routes
const greetingCardsRoutes = require('./routes/greeting-cards');
app.use('/api/greeting-cards', greetingCardsRoutes);

// Announcements routes
const announcementsRoutes = require('./routes/announcements');
app.use('/api/announcements', announcementsRoutes);

// Staff Announcements routes (internal staff only)
const staffAnnouncementsRoutes = require('./routes/staff-announcements');
app.use('/api/staff-announcements', staffAnnouncementsRoutes);

// Visit invoice routes for printing and tracking
app.use('/api/visit-invoices', visitInvoicesRoutes);

// AI routes (Smart Triage, Summary, Chatbot)
app.use('/', aiRoutes);

// Kick Counter routes (fetal movement tracking)
app.use('/api/kick-counter', kickCounterRoutes);

// Contraction Timer routes (labor education and alarm)
app.use('/api/contraction-timer', contractionTimerRoutes);

// Role Management routes
const rolesRoutes = require('./routes/roles');
app.use('/', rolesRoutes);

// Per-account Staff access management and activation
const accessControlRoutes = require('./routes/access-control');
app.use('/api/access-control', accessControlRoutes);
const accountAccessSelfRoutes = require('./routes/account-access-self');
app.use('/api/access', accountAccessSelfRoutes);

// Role Visibility routes (menu visibility per role)
const roleVisibilityRoutes = require('./routes/role-visibility');
app.use('/api/role-visibility', roleVisibilityRoutes);

// Booking Settings routes (admin control for patient booking sessions)
const bookingSettingsRoutes = require('./routes/booking-settings');
app.use('/api/booking-settings', bookingSettingsRoutes);

// Kelas Dr. Dibya routes
const birthClassRoutes = require('./routes/birth-classes');
app.use('/api/birth-classes', birthClassRoutes);

// Patient Notifications routes (for patient portal)
const patientNotificationsRoutes = require('./routes/patient-notifications');
app.use('/api/patient-notifications', patientNotificationsRoutes);

// Poll/Voting routes (staff + patient portal)
const pollsRoutes = require('./routes/polls');
app.use('/api/polls', pollsRoutes);

// Public anonymous polls (sisiwanita.id/polling.html, QR access, no login) + dokter admin
const publicPollsRoutes = require('./routes/public-polls');
app.use('/api/public-polls', publicPollsRoutes);

// Patient Activity routes (aggregated patient activities for admin dashboard)
const patientActivityRoutes = require('./routes/patient-activity');
app.use('/api/patient-activity', patientActivityRoutes);

const guestActivityRoutes = require('./routes/guest-activity');
app.use('/api/guest-activity', guestActivityRoutes);

// Patient Access Blocklist routes (dokter/superadmin only)
const patientAccessBlocklistRoutes = require('./routes/patient-access-blocklist');
app.use('/api/patient-access-blocklist', patientAccessBlocklistRoutes);

// Registration Codes routes (for patient registration control)
const registrationCodesRoutes = require('./routes/registration-codes');
app.use('/api/registration-codes', registrationCodesRoutes);

// Pregnancy cost estimate configuration routes
const estimasiBiayaRoutes = require('./routes/estimasi-biaya');
app.use('/api/estimasi-biaya', estimasiBiayaRoutes);

// Subscriptions routes (Midtrans payment for premium features)
const subscriptionsRoutes = require('./routes/subscriptions');
app.use('/api/subscriptions', subscriptionsRoutes);

// Suppliers routes (for inventory management)
const suppliersRoutes = require('./routes/suppliers');
app.use('/api/suppliers', suppliersRoutes);

// Inventory routes (stock batches, movements, FIFO)
const inventoryRoutes = require('./routes/inventory');
app.use('/api/inventory', inventoryRoutes);
app.use('/api/inventory', require('./routes/inventory-orders'));
app.use('/api/drug-audit', require('./routes/drug-audit'));
app.use('/api/staff-liabilities', require('./routes/staff-liabilities'));
app.use('/api/stock-opname', require('./routes/stock-opname'));
app.use('/api/whatsapp-inbox', require('./routes/whatsapp-inbox').createWhatsAppInboxRouter());
app.use('/api/staff-inbox', require('./routes/staff-inbox').createStaffInboxRouter());
app.use('/api/staff-prepay', require('./routes/staff-prepay'));

// Obat Sales routes (medication sales for hospital patients)
const obatSalesRoutes = require('./routes/obat-sales');
app.use('/api/obat-sales', obatSalesRoutes);

// Health articles routes (public + admin)
const articlesRoutes = require('./routes/articles');
app.use('/api/articles', articlesRoutes);

// Patient stories routes (patient UGC + staff moderation)
const patientStoriesRoutes = require('./routes/patient-stories');
app.use('/api/patient-stories', patientStoriesRoutes);

// Invoice history routes
const invoicesRoutes = require('./routes/invoices');
app.use('/api/invoices', invoicesRoutes);

// Fertility Calendar routes (patient)
const fertilityCalendarRoutes = require('./routes/fertility-calendar');
app.use('/api/fertility-calendar', fertilityCalendarRoutes);

// App routes (mobile app version, etc)
const appRoutes = require('./routes/app');
app.use('/api/app', appRoutes);

// USG Image Reader (AI Vision)
const usgReaderRoutes = require('./routes/usg-reader');
app.use('/api/usg-reader', usgReaderRoutes);

// MEDIFY Batch Import (Puppeteer)
const medifyBatchRoutes = require('./routes/medify-batch');
app.use('/api/medify-batch', medifyBatchRoutes);

// Tanya Dokter - Patient Questions
const patientQuestionsRoutes = require('./routes/patient-questions');
app.use('/api/patient-questions', patientQuestionsRoutes);

// Patient Feedback (masukan untuk pengembang portal)
const patientFeedbackRoutes = require('./routes/patient-feedback');
app.use('/api/patient-feedback', patientFeedbackRoutes);

// Patient My Corner / Workdesk
const patientWorkdeskRoutes = require('./routes/patient-workdesk');
app.use('/api/patient-workdesk', patientWorkdeskRoutes);

// Support Chat — bot + staff escalation
app.use('/api/support-chat', supportChatRoutes);

// Staff Points (aggregated support-chat ratings + duty per month)
const staffPointsRoutes = require('./routes/staff-points');
app.use('/api/staff-points', staffPointsRoutes);

// Staff Briefing (Briefing Poli Minggu — daily checklist + duty logs)
const staffBriefingRoutes = require('./routes/staff-briefing');
app.use('/api/staff-briefing', staffBriefingRoutes);

// Staff Payroll (Gajian - 4-practice attendance payroll)
const staffPayrollRoutes = require('./routes/staff-payroll');
app.use('/api/staff-payroll', staffPayrollRoutes);

// Staff Workdesk (Kantor Saya) routes
const staffWorkdeskRoutes = require('./routes/staff-workdesk');
app.use('/api/staff-workdesk', staffWorkdeskRoutes);

app.use('/api/community-chat', communityChatRoutes);

// Tanya Dokter - Subscriptions & Payments
const tanyaSubscriptionsRoutes = require('./routes/tanya-subscriptions');
app.use('/api/tanya-subscriptions', tanyaSubscriptionsRoutes);
// Same router under /api/tanya-payments (patient session required; it has no payment confirmation route)
app.use('/api/tanya-payments', tanyaSubscriptionsRoutes);

// Xendit Payment Webhook (for billing online payments)
const xenditWebhookRoutes = require('./routes/xendit-webhook');
app.use('/api/webhooks/xendit', xenditWebhookRoutes);

// Duitku Payment Callback (premium packages + checkup prepayments: QRIS + virtual account, signature verified)
const { createDuitkuWebhookRouter } = require('./routes/duitku-webhook');
app.use('/api/webhooks/duitku', createDuitkuWebhookRouter());

// Patient premium packages (checkout, status, order polling)
const { createPatientPremiumRouter } = require('./routes/patient-premium');
app.use('/api/patient/premium', createPatientPremiumRouter());

// Optional prepayment of the estimated cost of a Klinik Privat visit (Duitku); becomes patient saldo
const { createPatientCheckupPrepayRouter } = require('./routes/patient-checkup-prepay');
app.use('/api/patient/checkup-prepay', createPatientCheckupPrepayRouter());
const { createPatientVisitsRouter } = require('./routes/patient-visits');
app.use('/api/patient/visits', createPatientVisitsRouter());
const { createPatientPregnancyReportRouter } = require('./routes/patient-pregnancy-report');
app.use('/api/patient/pregnancy-report', createPatientPregnancyReportRouter());
const { createPatientPregnancyTrackerRouter } = require('./routes/patient-pregnancy-tracker');
app.use('/api/patient/pregnancy-tracker', createPatientPregnancyTrackerRouter());
// Kartu Darurat: the patient's own medical summary, and the 6-hour link a midwife or doctor on duty opens
const { createPatientEmergencyCardRouter } = require('./routes/patient-emergency-card');
app.use('/api/patient/emergency-card', createPatientEmergencyCardRouter());
const { createPublicEmergencyCardRouter } = require('./routes/public-emergency-card');
app.use('/api/emergency-card', createPublicEmergencyCardRouter());
const { createPatientGynCardsRouter } = require('./routes/patient-gyn-cards');
app.use('/api/patient/gyn-cards', createPatientGynCardsRouter());
const { createPatientHealthEventsRouter } = require('./routes/patient-health-events');
app.use('/api/patient/health-events', createPatientHealthEventsRouter());
const { createPatientPreAnamnesaRouter } = require('./routes/patient-pre-anamnesa');
app.use('/api/patient/pre-anamnesa', createPatientPreAnamnesaRouter());
const { createPatientWhatsAppConsentRouter } = require('./routes/patient-whatsapp-consent');
app.use('/api/patient/whatsapp-consent', createPatientWhatsAppConsentRouter());
const { createPatientIdentityRouter } = require('./routes/patient-identity');
app.use('/api/patient/identity', createPatientIdentityRouter());
const { createNikCheckWorkerRouter } = require('./routes/nik-check-worker');
app.use('/api/nik-check', createNikCheckWorkerRouter());
const { createPatientBookingCategoryRouter } = require('./routes/patient-booking-category');
app.use('/api/patient/booking-category', createPatientBookingCategoryRouter());
// Buat Gambar: AI pictures, stage 1 (test accounts only, off by default)
const { createPatientImagesRouter } = require('./routes/patient-images');
app.use('/api/patient/images', createPatientImagesRouter());

// Public visit estimates for the sisiwanita.id home page (no login)
const { createPublicCheckupEstimatesRouter } = require('./routes/public-checkup-estimates');
app.use('/api/public/checkup-estimates', createPublicCheckupEstimatesRouter());

// Doctors endpoint (for Q&A doctor selection)
const doctorsRoutes = require('./routes/doctors');
app.use('/api/doctors', doctorsRoutes);

// Tanya Stats endpoint (revenue reporting for Q&A)
const tanyaStatsRoutes = require('./routes/tanya-stats');
app.use('/api/tanya-stats', tanyaStatsRoutes);

// App Version endpoint (for mobile app updates)
const appVersionRoutes = require('./routes/app-version');
app.use('/api/app-version', appVersionRoutes);

// COMM Integration endpoints (API key authenticated)
const commIntegrationRoutes = require('./routes/comm-integration');
app.use('/api/integration/comm', commIntegrationRoutes);
// Telegram uses its own secret header, never the COMM API key or patient auth.
app.use('/api/clinic-monitor/telegram/webhook', require('./routes/clinic-monitor').createWebhookRouter());

const operationDataIntegrationRoutes = require('./routes/operation-data-integration');
app.use('/api/integration/operation-data', operationDataIntegrationRoutes);

// DocBoard routes (Doctor Scheduler PWA)
const docboardRoutes = require('./routes/docboard');
app.use('/api/docboard', docboardRoutes);

// Private Asisten DAF proposal API. All clinical changes require owner confirmation.
app.use('/api/assistant-daf', require('./routes/assistant-daf'));

// Serve DocBoard PWA static files (production build)
const docboardDistPath = path.join(__dirname, '../../docboard/dist');
app.use('/docboard', express.static(docboardDistPath, {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else if (filePath.match(/\.[a-f0-9]+\.(js|css)$/)) {
            // Vite hashed assets - cache for 1 year
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }
}));

// DocBoard SPA fallback - serve index.html for all /docboard/* routes
app.get('/docboard/*', (req, res) => {
    res.sendFile(path.join(docboardDistPath, 'index.html'));
});

const assistantDafStaticPath = path.join(__dirname, '../../assistant-daf/public');
app.use('/assistant-daf', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
});
app.get('/assistant-daf/docboard-session.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, '../../public/scripts/docboard-session.js'));
});
app.use('/assistant-daf', express.static(assistantDafStaticPath, {
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
        res.setHeader('Referrer-Policy', 'no-referrer');
    }
}));
app.get('/assistant-daf/*', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(assistantDafStaticPath, 'index.html'));
});

// API Documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
    customSiteTitle: 'Dibya Klinik API Documentation',
    customCss: '.swagger-ui .topbar { display: none }',
    swaggerOptions: {
        persistAuthorization: true
    }
}));

app.use(createSystemRoutes({
    pool,
    getMetrics,
    resetMetrics,
    getRumSummary: rumRoutes.getRumSummary,
    getCacheStats: rumRoutes.getCacheStats,
    getCostSummary: rumRoutes.getCostSummary,
    getDbStats,
    getCoalesceStats,
    getPdfQueueStats: () => pdfQueue.getStats(),
    getEnrichmentStats: () => patientsRoutes.getEnrichmentStats ? patientsRoutes.getEnrichmentStats() : {},
    getSocketStats: collectSocketStats,
    verifyToken,
    requireSuperadmin
}));

// GitHub Actions receives only a fixed, numeric performance summary. Its OIDC
// identity is never converted into a staff JWT or admitted to clinical routes.
const { createCiPerformanceRouter } = require('./routes/ci-performance');
const { createGithubActionsVerifier } = require('./services/githubActionsOidc');
app.use('/api/ci', createCiPerformanceRouter({
    verifier: createGithubActionsVerifier(),
    getMetrics,
    getRumSummary: rumRoutes.getRumSummary
}));

// Async PDF queue routes
const pdfQueueRoutes = require('./routes/pdf-queue');
app.use('/api/pdf/queue', pdfQueueRoutes);

// SLO dashboard
const sloRoutes = require('./routes/slo');
app.use('/api/slo', sloRoutes);

// Portal health: a patient request that no route matched (the page calls an address that does not exist).
app.use((req, res, next) => {
    if (req.isPatientRequest) portalHealth.record(KINDS.NOT_FOUND, req.method, req.originalUrl || req.url);
    next();
});

// 404 handler - must be after all routes
app.use(notFoundHandler);

// Global error handler - must be last
app.use(errorHandler);

// Global state for current selected patient
let currentSelectedPatient = null;

// Initialize real-time sync with Socket.IO
const realtimeSync = require('./realtime-sync');
realtimeSync.init(io);
logger.info('Real-time sync initialized with Socket.IO');

// Initialize appointment schedulers
const appointmentScheduler = require('./services/appointmentScheduler');
appointmentScheduler.initSchedulers();
logger.info('Appointment schedulers initialized');

const operationDoctorJourneyScheduler = require('./services/OperationDoctorJourneyScheduler');
operationDoctorJourneyScheduler.initScheduler();

// Premium payments: catch missed Duitku callbacks and close unpaid invoices
require('./services/PremiumPaymentScheduler').initScheduler();

// Stok Opname: weekly spot session, opening of due sessions, missed sessions
require('./services/StockOpnameScheduler').initScheduler();

// Patient portal health: flush recorded request outcomes every minute, alerts, daily summary
require('./services/PortalHealthScheduler').initScheduler();

// Inbox Pasien app: daily reminder to phones that are about to be signed out
require('./services/StaffInboxReminderScheduler').initScheduler();

const usgBulkUploadBotScheduler = require('./services/UsgBulkUploadBotScheduler');
usgBulkUploadBotScheduler.initScheduler();

// Track socket emission volume for cost observability
// The adapter sees both namespace and room broadcasts without reading payloads.
const socketAdapter = io.of('/').adapter;
const _origBroadcast = socketAdapter.broadcast.bind(socketAdapter);
let _socketEmitCount = 0;
socketAdapter.broadcast = function (...args) {
    _socketEmitCount++;
    return _origBroadcast(...args);
};

const USER_DISCONNECT_GRACE_MS = Number.parseInt(process.env.SOCKET_DISCONNECT_GRACE_MS || '30000', 10);
const userSocketIds = new Map();
const userProfiles = new Map();
const userDisconnectTimers = new Map();

function collectSocketStats() {
    const sockets = Array.from(io.of('/').sockets.values());
    let pollingConnections = 0;
    let websocketConnections = 0;
    for (const socket of sockets) {
        const transport = socket.conn && socket.conn.transport && socket.conn.transport.name;
        if (transport === 'polling') pollingConnections++;
        if (transport === 'websocket') websocketConnections++;
    }
    let registeredUserSockets = 0;
    for (const socketIds of userSocketIds.values()) registeredUserSockets += socketIds.size;

    return {
        socketEventsEmitted: _socketEmitCount,
        activeSocketConnections: sockets.length,
        activeEngineClients: Number(io.engine && io.engine.clientsCount) || 0,
        pollingConnections,
        websocketConnections,
        registeredUserSockets,
        pendingDisconnectUsers: userDisconnectTimers.size
    };
}

// Never put base64 profile photos into Socket.IO presence payloads. A single
// photo can be hundreds of KB and is broadcast to every polling client, which
// causes Safari/iOS long-poll requests to stall. Keep small URLs/data only and
// let the existing photo endpoint serve large stored images on demand.
function normalizeRealtimePhoto(userId, photo) {
    if (typeof photo !== 'string' || !photo) return null;
    if (photo.startsWith('data:') || photo.length > 1000) {
        return `/api/users/${encodeURIComponent(String(userId || ''))}/photo`;
    }
    return photo;
}

function getOnlineUsersList() {
    const list = [];
    for (const [userId, profile] of userProfiles) {
        const socketIds = userSocketIds.get(userId);
        if ((socketIds && socketIds.size > 0) || userDisconnectTimers.has(userId)) {
            list.push(profile);
        }
    }
    return list;
}

// Debounced users:list broadcast — coalesces rapid connect/disconnect events
let _usersListTimer = null;
function broadcastUsersList() {
    if (_usersListTimer) return; // already scheduled
    _usersListTimer = setTimeout(() => {
        _usersListTimer = null;
        io.to('staff').emit('users:list', getOnlineUsersList());
    }, 500);
}

// Socket.io connection handling
io.on('connection', (socket) => {
    const clientIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
    const transport = socket.conn.transport.name;
    logger.info(`Client connected: ${socket.id} from ${clientIp} via ${transport}`);

    // User registration
    onStaffEvent(socket, 'user:register', (data) => {
        if (!data || !data.userId || !data.name) {
            logger.warn('Invalid user:register data received');
            return;
        }

        const userKey = String(data.userId);
        const existingDisconnectTimer = userDisconnectTimers.get(userKey);
        const wasPendingDisconnect = Boolean(existingDisconnectTimer);
        if (existingDisconnectTimer) {
            clearTimeout(existingDisconnectTimer);
            userDisconnectTimers.delete(userKey);
        }

        let socketIds = userSocketIds.get(userKey);
        const wasOffline = !wasPendingDisconnect && (!socketIds || socketIds.size === 0);
        if (!socketIds) {
            socketIds = new Set();
            userSocketIds.set(userKey, socketIds);
        }
        socketIds.add(socket.id);

        socket.userId = data.userId;
        socket.userKey = userKey;
        socket.userName = data.name;
        socket.userRole = data.role;
        socket.userActivity = 'Baru bergabung';
        socket.userPhoto = normalizeRealtimePhoto(data.userId, data.photo);
        socket.activityTimestamp = new Date().toISOString();

        const userProfile = {
            userId: data.userId,
            name: data.name,
            role: data.role,
            photo: socket.userPhoto,
            activity: 'Baru bergabung',
            timestamp: socket.activityTimestamp
        };
        userProfiles.set(userKey, userProfile);

        // Broadcast to others that a new user connected
        if (wasOffline) {
            socket.to('staff').emit('user:connected', userProfile);
        }
        
        // Debounced broadcast of online users list
        broadcastUsersList();
        
        // Send current selected patient to newly connected user (if any)
        if (currentSelectedPatient && socketHasPermission(socket, 'patients.view')) {
            socket.emit('patient:selected', currentSelectedPatient);
        }
    });
    
    // Activity update — throttled to max 1 broadcast per 2 seconds per socket
    onStaffEvent(socket, 'activity:update', (data) => {
        socket.userActivity = data.activity;
        socket.activityTimestamp = data.timestamp;
        const userKey = String(data.userId || socket.userId || '');
        if (userKey && userProfiles.has(userKey)) {
            userProfiles.set(userKey, {
                ...userProfiles.get(userKey),
                activity: data.activity,
                timestamp: data.timestamp
            });
        }

        const now = Date.now();
        if (!socket._lastActivityBroadcast || now - socket._lastActivityBroadcast > 2000) {
            socket._lastActivityBroadcast = now;
            socket.to('staff').emit('user:activity', {
                userId: data.userId,
                activity: data.activity,
                timestamp: data.timestamp
            });
        }
    });
    
    // Patient selection broadcast
    onStaffEvent(socket, 'patient:select', async (data) => {
        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.VIEW_PATIENT,
            'Memilih pasien',
            io
        );

        // Store current selected patient globally
        currentSelectedPatient = data;

        // Broadcast to all other clients
        emitToPermission(socket, 'patients.view', 'patient:selected', data);
    }, { permission: 'patients.view' });
    
    // Anamnesa update broadcast
    onStaffEvent(socket, 'anamnesa:update', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.UPDATE_MR,
            'Update anamnesa',
            io
        );

        emitToPermission(socket, 'anamnesa.view', 'anamnesa:updated', data);
    }, { permission: 'anamnesa.edit' });

    // Physical exam update broadcast
    onStaffEvent(socket, 'physical:update', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.UPDATE_MR,
            'Update pemeriksaan fisik',
            io
        );

        emitToPermission(socket, 'physical_exam.view', 'physical:updated', data);
    }, { permission: 'physical_exam.edit' });

    // USG exam update broadcast
    onStaffEvent(socket, 'usg:update', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.UPDATE_MR,
            'Update USG',
            io
        );

        emitToPermission(socket, 'usg_exam.view', 'usg:updated', data);
    }, { permission: 'usg_exam.edit' });

    // Lab exam update broadcast
    onStaffEvent(socket, 'lab:update', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.UPDATE_MR,
            'Update pemeriksaan penunjang',
            io
        );

        emitToPermission(socket, 'lab_exam.view', 'lab:updated', data);
    }, { permission: 'lab_exam.edit' });
    
    // Billing update broadcast
    onStaffEvent(socket, 'billing:update', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.UPDATE_INVOICE,
            'Update billing',
            io
        );

        emitToPermission(socket, 'billing.view', 'billing:updated', data);
    }, { permission: 'billing.create' });

    // Visit completion broadcast
    onStaffEvent(socket, 'visit:complete', async (data) => {

        // Log activity to database
        await activityLogger.log(
            data.userId,
            data.userName,
            activityLogger.ACTIONS.FINALIZE_VISIT,
            'Menyelesaikan kunjungan',
            io
        );

        emitToPermission(socket, 'visits.view', 'visit:completed', data);
    }, { permission: 'medical_records.finalize' });
    
    // Announcements are emitted only after persistence by the HTTP route.
    
    // Get online users list
    onStaffEvent(socket, 'users:get-list', () => {
        socket.emit('users:list', getOnlineUsersList());
    });
    
    socket.on('disconnect', (reason) => {
        logger.info(`Client disconnected: ${socket.id} reason: ${reason}`);

        if (socket.userId) {
            const userKey = socket.userKey || String(socket.userId);
            const socketIds = userSocketIds.get(userKey);
            if (socketIds) {
                socketIds.delete(socket.id);
                if (socketIds.size > 0) {
                    broadcastUsersList();
                    return;
                }
            }

            if (userDisconnectTimers.has(userKey)) {
                clearTimeout(userDisconnectTimers.get(userKey));
            }

            const userId = socket.userId;
            const userName = socket.userName;
            const disconnectTimer = setTimeout(() => {
                const currentSocketIds = userSocketIds.get(userKey);
                if (currentSocketIds && currentSocketIds.size > 0) {
                    return;
                }

                userSocketIds.delete(userKey);
                userProfiles.delete(userKey);
                userDisconnectTimers.delete(userKey);
                io.to('staff').emit('user:disconnected', {
                    userId,
                    name: userName
                });
                broadcastUsersList();
            }, USER_DISCONNECT_GRACE_MS);
            userDisconnectTimers.set(userKey, disconnectTimer);
        }
    });
});

// Start server
server.listen(PORT, process.env.BIND_HOST || '127.0.0.1', () => {
    require('./services/clinicMonitorRuntime').startWorker();
    require('./services/sundayClinicMedifySyncQueue').startWorker();
    logger.info(`Backend server running on port ${PORT}`);
    logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    logger.info('Socket.io real-time enabled');

    performanceRecorder = createPersistentPerformanceRecorder({
        getDbStats,
        getSocketStats: collectSocketStats
    });
    performanceRecorder.start();

    // Signal PM2 that the process is ready (for zero-downtime reload)
    if (typeof process.send === 'function') {
        process.send('ready');
    }

    // Validate additive migrations only after HTTP readiness. Missing schema is
    // reported explicitly without extending the production restart window.
    setImmediate(() => {
        validateAllOperationalSchemas()
            .then(() => logger.info('Operational schema validation succeeded'))
            .catch(error => logger.error('Operational schema validation failed', {
                error: error.message
            }));
    });
});

// Graceful shutdown — handles both SIGTERM (PM2 reload) and SIGINT (Ctrl+C)
function gracefulShutdown(signal) {
    require('./services/clinicMonitorRuntime').stopWorker();
    require('./services/sundayClinicMedifySyncQueue').stopWorker();
    logger.info(`${signal} received, closing server...`);
    const recorderStopped = performanceRecorder
        ? performanceRecorder.stop()
        : Promise.resolve();
    server.close(async () => {
        logger.info('HTTP server closed');
        try {
            await recorderStopped;
            await pool.end();
            logger.info('Database connections closed');
        } catch (err) {
            logger.error('Error closing database pool:', err);
        }
        process.exit(0);
    });

    // Let the longest 300s proxied request finish before forcing a stalled drain.
    // PM2's kill_timeout must remain longer than this application deadline.
    setTimeout(() => {
        logger.warn('Forced exit after 315s shutdown deadline');
        process.exit(1);
    }, 315000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', (err) => {
    // MySQL2 pool connection errors are recoverable - don't crash
    if (err.message && err.message.includes("Cannot read properties of undefined (reading 'once')")) {
        logger.warn('MySQL2 pool connection error caught - pool will auto-recover');
        return;
    }
    logger.error('Uncaught Exception:', err);
    process.exit(1);
});

process.on('unhandledRejection', (err) => {
    logger.error('Unhandled Rejection:', err);
    process.exit(1);
});
