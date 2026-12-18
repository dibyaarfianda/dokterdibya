// Portal lock for the pre-visit anamnesa (spec 5.5). While the server reports a pending form,
// Beranda and the tool-shell pages open /siapkan-kunjungan.html instead. Loaded by a static
// module tag on patient-menu.html and by a dynamic import in patient-tool-shell.js (same ?v=).
// It fails open: any error, timeout, non-200 or missing token leaves the page as it is.
const NEVER_LOCKED = [
    '/siapkan-kunjungan', '/bayar-estimasi', '/riwayat-kunjungan', '/saldo-saya',
    '/kartu-darurat', // an emergency does not wait for a form
    '/patient-intake', '/intake-status',
    '/patient-login', '/patient-demo-login', '/masuk-akun-uji', '/register', '/reset-password'
];
const PENDING_URL = '/api/patient/pre-anamnesa/pending';
const TIMEOUT_MS = 4000;

function pageKey(pathname) {
    return String(pathname || '').toLowerCase().replace(/\/+$/, '').replace(/\.html$/, '');
}

export function shouldLock(pathname, pending) {
    const id = pending && pending.appointment_id;
    if (!/^\d+$/.test(String(id == null ? '' : id))) return null;
    if (NEVER_LOCKED.includes(pageKey(pathname))) return null;
    return '/siapkan-kunjungan.html?booking=' + id;
}

function sessionToken() {
    if (typeof window === 'undefined' || !window.PatientSession) return '';
    if (window.PatientSession.isDemoMode && window.PatientSession.isDemoMode()) return '';
    return window.PatientSession.getToken() || '';
}

export async function runPreAnamnesaLock(options = {}) {
    const loc = options.loc || (typeof window !== 'undefined' ? window.location : null);
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    const token = options.token !== undefined ? options.token : sessionToken();
    if (!loc || !fetchImpl || !token || String(token).indexOf('mock-') === 0) return false;
    if (NEVER_LOCKED.includes(pageKey(loc.pathname))) return false;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs || TIMEOUT_MS) : null;
    try {
        const response = await fetchImpl(PENDING_URL + '?_t=' + Date.now(), {
            headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' },
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        });
        if (!response || response.status !== 200) return false;
        const data = await response.json();
        const target = data && data.success ? shouldLock(loc.pathname, data.pending) : null;
        if (!target) return false;
        loc.replace(target);
        return true;
    } catch (error) {
        return false;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// Beranda only: wait until the shell has loaded the profile, so the identity-form gate
// (patient-intake.html) always goes first. Resolves false when the intake is not done
// (that gate redirects) or the profile never arrives (fail open).
export function intakeGatePassed(win = (typeof window !== 'undefined' ? window : {}), timeoutMs = 10000) {
    const done = (p) => Boolean(p && (p.intake_completed === true || p.intake_completed === 1 || p.intake_completed === '1'));
    return new Promise((resolve) => {
        const started = Date.now();
        (function check() {
            const profile = win.currentProfile;
            if (profile) return resolve(done(profile));
            if (Date.now() - started >= timeoutMs) return resolve(false);
            setTimeout(check, 100);
        })();
    });
}
