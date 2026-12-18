'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

describe('checkup prepay migrations', () => {
    const prepay = read('staff', 'backend', 'migrations', '20261118_checkup_prepay.sql');
    const review = read('staff', 'backend', 'migrations', '20261118_patient_review_accounts.sql');

    test('extend payment_orders idempotently and keep premium orders the default type', () => {
        expect(prepay).toContain('ALTER TABLE payment_orders');
        expect(prepay).toMatch(/ADD COLUMN IF NOT EXISTS order_type VARCHAR\(20\) NOT NULL DEFAULT 'premium'/);
        expect(prepay).toMatch(/ADD COLUMN IF NOT EXISTS gateway_mode ENUM\('sandbox','live'\)/);
        expect(prepay).toMatch(/MODIFY COLUMN plan_id INT UNSIGNED NULL/);
        expect(prepay).toMatch(/ADD INDEX IF NOT EXISTS idx_payment_orders_type/);
    });

    test('the credit ledger credits each order only once and records the gateway mode', () => {
        expect(prepay).toContain('CREATE TABLE IF NOT EXISTS patient_credit_ledger');
        expect(prepay).toMatch(/UNIQUE KEY uq_credit_ledger_source \(source_type, source_id, entry_type\)/);
        expect(prepay).toMatch(/gateway_mode ENUM\('sandbox','live'\)/);
        expect(prepay).toContain('utf8mb4_unicode_ci');
    });

    test('review accounts keep their own hash and never touch patient or user passwords', () => {
        expect(review).toContain('CREATE TABLE IF NOT EXISTS patient_review_accounts');
        expect(review).toMatch(/UNIQUE KEY uq_review_accounts_patient \(patient_id\)/);
        expect(review).toMatch(/expires_at DATETIME NOT NULL/);
        expect(review).not.toMatch(/INSERT INTO (patients|users)|UPDATE (patients|users)/);
        expect(prepay + review).not.toMatch(/premium_plans SET is_active/);
    });
});

describe('tahap 2 migration', () => {
    const migrationPath = path.join(repoRoot, 'staff', 'backend', 'migrations', '20261121_checkup_prepay_tahap2.sql');
    const tahap2 = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8').replace(/\r\n/g, '\n') : '';

    test('adds the refund table, the saldo part of returns and the estimate permission idempotently', () => {
        expect(tahap2).toContain('CREATE TABLE IF NOT EXISTS patient_credit_refunds');
        expect(tahap2).toContain('request_key VARCHAR(80) NOT NULL UNIQUE');
        expect(tahap2).toContain("ENUM('cash','transfer','saldo')");
        expect(tahap2).toMatch(/ADD COLUMN IF NOT EXISTS saldo_amount DECIMAL\(12,2\) NULL/);
        expect(tahap2).toMatch(/ADD INDEX IF NOT EXISTS idx_credit_ledger_live \(patient_id, gateway_mode\)/);
        expect(tahap2).toContain('INSERT IGNORE INTO permissions');
        expect(tahap2).toContain('checkup_prepay.manage_estimate');
        expect(tahap2).toContain('utf8mb4_unicode_ci');
        expect(tahap2).not.toMatch(/INSERT INTO patient_credit_ledger/);
        expect(tahap2).not.toMatch(/sunday_clinic_closing_entries/);
    });
});

describe('tahap 3 package migration', () => {
    const migrationPath = path.join(repoRoot, 'staff', 'backend', 'migrations', '20261122_checkup_prepay_packages.sql');
    const tahap3 = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8').replace(/\r\n/g, '\n') : '';

    test('creates the package, item and refund request tables idempotently without seeding data', () => {
        expect(tahap3).toContain('CREATE TABLE IF NOT EXISTS checkup_prepay_packages');
        expect(tahap3).toContain('CREATE TABLE IF NOT EXISTS checkup_prepay_package_items');
        expect(tahap3).toContain('CREATE TABLE IF NOT EXISTS patient_credit_refund_requests');
        expect(tahap3).toContain('20261121_checkup_prepay_tahap2.sql');
        expect(tahap3).toMatch(/UNIQUE KEY uq_prepay_packages_code \(code\)/);
        expect(tahap3).toMatch(/UNIQUE KEY uq_refund_requests_key \(request_key\)/);
        expect(tahap3).toMatch(/UNIQUE KEY uq_prepay_package_items \(package_id, item_type, ref_id\)/);
        expect(tahap3).toContain('ON DELETE CASCADE');
        expect(tahap3).toContain("ENUM('tindakan','obat')");
        expect(tahap3).toContain("ENUM('pending','done','rejected','cancelled')");
        expect(tahap3).toMatch(/KEY idx_refund_requests_status \(status, created_at\)/);
        expect(tahap3).toMatch(/KEY idx_refund_requests_patient \(patient_id, status\)/);
        expect(tahap3).toContain('utf8mb4_unicode_ci');
        expect(tahap3).not.toMatch(/INSERT/i);
    });
});

describe('withdrawal "Sedang ditransfer" migration', () => {
    const migrationPath = path.join(repoRoot, 'staff', 'backend', 'migrations', '20261122_refund_request_processing.sql');
    const processing = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8').replace(/\r\n/g, '\n') : '';

    test('appends the processing status and adds who/when columns idempotently, without data changes', () => {
        expect(processing).toContain('ALTER TABLE patient_credit_refund_requests');
        // Appended at the end: existing rows keep their ENUM index and the change needs no table copy.
        expect(processing).toContain("MODIFY COLUMN status ENUM('pending','done','rejected','cancelled','processing') NOT NULL DEFAULT 'pending'");
        expect(processing).toMatch(/ADD COLUMN IF NOT EXISTS processing_by VARCHAR\(64\) NULL/);
        expect(processing).toMatch(/ADD COLUMN IF NOT EXISTS processing_at TIMESTAMP NULL DEFAULT NULL/);
        expect(processing).toContain('20261122_checkup_prepay_packages.sql');
        expect(processing).not.toMatch(/INSERT|UPDATE patient_credit_refund_requests SET|DELETE/i);
    });
});

describe('server wiring', () => {
    const server = read('staff', 'backend', 'server.js');

    test('the review login is mounted after the demo guard and before the Google auth routes', () => {
        const reviewMount = server.indexOf("app.use('/api/patients/review-login', createPatientReviewLoginRouter())");
        const authMount = server.indexOf("app.use('/api/patients', patientsAuthRoutes)");
        const demoGuard = server.indexOf('patientDemoGuard');
        expect(reviewMount).toBeGreaterThan(-1);
        expect(reviewMount).toBeLessThan(authMount);
        expect(demoGuard).toBeGreaterThan(-1);
        expect(demoGuard).toBeLessThan(reviewMount);
    });

    test('prepay and public estimate routers are mounted', () => {
        expect(server).toContain("app.use('/api/patient/checkup-prepay', createPatientCheckupPrepayRouter())");
        expect(server).toContain("app.use('/api/public/checkup-estimates', createPublicCheckupEstimatesRouter())");
    });

    test('the default premium service hands paid prepay orders to the credit ledger', () => {
        const service = read('staff', 'backend', 'services', 'PremiumPaymentService.js');
        expect(service).toContain("checkup_prepay: require('./PatientCreditLedger').creditFromPaidOrder");
    });
});

describe('sisiwanita.id home page (Duitku review requirements)', () => {
    const landing = read('public', 'sisiwanita', 'index.html');

    test('shows the three visit estimates early on the page, before Dokumen and outside the sticky features section', () => {
        const section = landing.indexOf('id="checkup-estimates"');
        const menu = landing.indexOf('<div class="menu-container">');
        const docs = landing.indexOf('<div class="doc-section">');
        expect(menu).toBeGreaterThan(-1);
        expect(section).toBeGreaterThan(menu);
        expect(section).toBeLessThan(docs);
        // Sits in front of the sticky "Fitur Portal SW" section, never inside it.
        expect(section).toBeLessThan(landing.indexOf('<div class="proces-section patient-features-section">'));
        // Cards are rendered from the active packages, not hard-coded.
        expect(landing).toContain('data-estimate-groups');
        expect(landing).toContain('data-estimate-fallback');
        for (const code of ['obstetri', 'obstetri_usg4d', 'gyn_repro', 'gyn_special']) {
            expect(landing).not.toContain(`data-estimate-card="${code}"`);
        }
        expect(landing).toContain('QRIS atau Virtual Account');
        expect(landing).toContain('tagihan akhir mengikuti tindakan');
        expect(landing).toContain('dapat dicairkan ke rekening Anda lewat menu Saldo Saya');
        expect(landing).not.toContain('dikembalikan atas permintaan');
    });

    test('the estimates module renders the groups with DOM APIs from the active packages', () => {
        const moduleSource = read('public', 'scripts', 'landing', 'checkup-estimates.js');
        expect(moduleSource).toContain('renderGroups');
        expect(moduleSource).toContain('createElement');
        expect(moduleSource).toContain("'landing:layout-changed'");
        expect(moduleSource).not.toMatch(/innerHTML/);
        expect(moduleSource).toContain('/bayar-estimasi.html?kategori=');
        expect(moduleSource).toContain('encodeURIComponent');
        for (const heading of ['Kehamilan', 'Program Hamil', 'Ginekologi']) {
            expect(moduleSource).toContain(`'${heading}'`);
        }
        expect(moduleSource).toContain('Estimasi segera tersedia. Hubungi klinik untuk informasi biaya.');
    });

    test('the estimate cards are offered by Sisiwanita, not by the doctor personally', () => {
        const start = landing.indexOf('id="checkup-estimates"');
        const section = landing.slice(start, landing.indexOf('<div class="doc-section">'));
        expect(section).toContain('Layanan Sisiwanita');
        expect(section).not.toContain('dr. Dibya');
        expect(section).toContain('data-estimate-groups');
    });

    test('Fitur Portal SW says the portal keeps medical summaries, USG photos and lab results', () => {
        const start = landing.indexOf('<div class="proces-section patient-features-section">');
        const features = landing.slice(start, landing.indexOf('<div class="proces-spacer"></div>', start));
        expect(features).toContain('resume medis, foto USG, dan hasil lab');
        expect(features).toMatch(/<h3 class="proces-title">RESUME, USG &amp; LAB<\/h3>/);
        expect(features).toContain('Resume medis, foto USG, dan hasil laboratorium Anda tersimpan di portal');
    });

    test('lists support email, phone and business address', () => {
        expect(landing).toContain('href="mailto:admin@dokterdibya.com"');
        expect(landing).toContain('href="https://wa.me/62895320726801"');
        expect(landing).toContain('0895-3207-26801');
        expect(landing).toContain('Jl. Balowerti 2 No. 59, Kediri, Jawa Timur');
    });

    test('the login hijacker lets the prepay page through', () => {
        const start = landing.indexOf('function isStandalonePortalHref(href)');
        const fnSource = landing.slice(start, landing.indexOf('function redirectStandalonePortalLink', start));
        const isStandalonePortalHref = vm.runInNewContext(`(${fnSource.trim()})`, { window: { location: { origin: 'https://sisiwanita.id' } } });
        expect(isStandalonePortalHref('/bayar-estimasi.html?kategori=obstetri')).toBe(false);
        expect(isStandalonePortalHref('/patient-menu.html')).toBe(true);
        expect(isStandalonePortalHref('/bayar-estimasi.html-copy.html')).toBe(true);
    });

    test('the estimates module is registered, loaded and precached', () => {
        const loader = read('public', 'scripts', 'landing', 'feature-loader.js');
        const bootstrap = read('public', 'scripts', 'landing', 'bootstrap.js');
        const worker = read('public', 'sw.js');
        const moduleSource = read('public', 'scripts', 'landing', 'checkup-estimates.js');
        expect(loader).toContain("checkupEstimates: () => import('./checkup-estimates.js')");
        expect(bootstrap).toContain("loadLandingFeature('checkupEstimates')");
        expect(worker).toContain("'/scripts/landing/checkup-estimates.js'");
        expect(moduleSource).toContain("'/api/public/checkup-estimates'");
        expect(moduleSource).toContain("credentials: 'omit'");
        expect(moduleSource).not.toMatch(/innerHTML/);
    });

    test('the sticky "Fitur Portal SW" stack re-measures after the estimates above it finish loading', () => {
        // The estimate cards sit above the stack and grow when prices arrive (often after the
        // stack's last timed re-measure at 1.5s). Stale offsets make rows collapse too early.
        const moduleSource = read('public', 'scripts', 'landing', 'checkup-estimates.js');
        expect(moduleSource).toContain("window.dispatchEvent(new CustomEvent('landing:layout-changed'");
        expect(moduleSource.indexOf("new CustomEvent('landing:layout-changed'"))
            .toBeGreaterThan(moduleSource.indexOf('renderGroups(container'));

        const stackStart = landing.indexOf('function rebuildMetrics()');
        const stackSource = landing.slice(stackStart, landing.indexOf('function applyRowState(', stackStart));
        expect(stackSource).toContain("window.addEventListener('landing:layout-changed', scheduleRebuild);");
    });

    test('the estimates stylesheet has no transitions (reduced-motion kill-switch stays untouched)', () => {
        const css = read('public', 'styles', 'landing-checkup-estimates.css');
        expect(css).not.toMatch(/transition|animation/);
    });
});

describe('unavailable package on the payment page', () => {
    test.each([['checkup-prepay.js'], ['patient-premium.js']])('%s shows interbank steps for ATM Bersama, with escaped bank values', file => {
        const source = read('public', 'scripts', file);
        const start = source.indexOf('function instructionsFor(order)');
        const body = source.slice(start, source.indexOf('function renderPayment()'));
        expect(body).toContain('var interbank = order.method_interbank;');
        expect(body).toContain('transfer antarbank (ke bank lain), bank tujuan');
        expect(body).toContain('escapeHtml(interbank.bank)');
        expect(body).toContain('escapeHtml(interbank.code)');
        expect(body).not.toMatch(/\+ interbank\.(bank|code) \+/);
        const render = source.slice(source.indexOf('function renderPayment()'));
        expect(render).toContain("<span class=\"pm-label\">' + escapeHtml(vaTitle) + '</span>'");
    });

    test('checkup-prepay.js shows "Paket tidak tersedia" with a link home and handles PACKAGE_UNAVAILABLE', () => {
        const source = read('public', 'scripts', 'checkup-prepay.js');
        expect(source).toContain('Paket tidak tersedia');
        expect(source).toContain("'PACKAGE_UNAVAILABLE'");
        expect(source).toContain("link.setAttribute('href', '/')");
        expect(source).toContain('heading.textContent = ');
    });

    test('a linked package that is not ready is unavailable and never swaps to another package', () => {
        const source = read('public', 'scripts', 'checkup-prepay.js');
        // (ii) a requested package that exists but is not ready is unavailable
        const start = source.indexOf('function isPackageUnavailable()');
        const body = source.slice(start, source.indexOf('function renderPackageUnavailable'));
        expect(body).toMatch(/var requested = estimateFor\(requestedCategory\);\s*return !requested \|\| !requested\.ready;/);
        // (iii) the first-ready fallback never replaces a requested package
        const catStart = source.indexOf('function renderCategories()');
        const cat = source.slice(catStart, source.indexOf('var cards = shown.map', catStart));
        expect(cat).toContain('if ((!selected || !selected.ready) && !requestedCategory)');
        // (iv) picking another card clears the unavailable flag
        expect(source).toMatch(/action === 'category'\) \{\s*state\.selectedCategory = target\.getAttribute\('data-code'\);\s*state\.packageUnavailable = false;/);
    });
});

describe('home estimates: two cards per group, "Lihat selengkapnya" to the portal group', () => {
    function fakeDocument() {
        function el(tag) {
            return {
                tag, children: [], attrs: {}, dataset: {}, className: '', textContent: '',
                appendChild(child) { this.children.push(child); return child; },
                replaceChildren() { this.children = []; },
                setAttribute(name, value) { this.attrs[name] = String(value); }
            };
        }
        return { createElement: el };
    }

    async function render(estimates) {
        const source = read('public', 'scripts', 'landing', 'checkup-estimates.js')
            .replace(/export function/g, 'function')
            .replace(/export async function/g, 'async function');
        const document = fakeDocument();
        const renderGroups = vm.runInNewContext(`${source}\n;renderGroups`, { document, window: {}, fetch: () => null });
        const container = document.createElement('div');
        const count = renderGroups(container, estimates);
        return { container, count };
    }

    const pkg = (code, category, week) => ({ code, name: code, category, ready: true, amount_idr: 100000, week_min: week, week_max: week + 3, items: [] });

    test('shows the first two cards by week and links the rest to the portal group', async () => {
        const { container } = await render([
            pkg('k3', 'obstetri', 21), pkg('k1', 'obstetri', 4), pkg('k2', 'obstetri', 13),
            pkg('p1', 'gyn_repro', null)
        ]);
        const [hamil, promil] = container.children;
        const grid = hamil.children.find(child => child.className === 'ce-grid');
        expect(grid.children.map(card => card.dataset.estimateCode)).toEqual(['k1', 'k2']);
        const more = hamil.children.find(child => child.className === 'ce-more');
        expect(more.textContent).toBe('Lihat selengkapnya');
        expect(more.attrs.href).toBe('/bayar-estimasi.html?grup=obstetri');
        expect(promil.children.some(child => child.className === 'ce-more')).toBe(false);
    });

    test('the portal lists only the requested group and the login keeps ?grup', () => {
        const source = read('public', 'scripts', 'checkup-prepay.js');
        expect(source).toContain("query.get('grup')");
        expect(source).toMatch(/item\.category === requestedGroup/);
        expect(source).toContain('var cards = shown.map');
    });
});

describe('login return path and review login page', () => {
    function loadSafeNext(search) {
        const source = read('public', 'scripts', 'patient-safe-next.js');
        const window = { location: { origin: 'https://sisiwanita.id', search } };
        vm.runInNewContext(source, { window, URL, URLSearchParams });
        return window.PatientSafeNext;
    }

    test.each([
        ['/bayar-estimasi.html?kategori=obstetri', '/bayar-estimasi.html?kategori=obstetri'],
        ['/bayar-estimasi.html?kategori=obstetri_usg4d', '/bayar-estimasi.html?kategori=obstetri_usg4d'],
        ['/bayar-estimasi.html?order=DPK-11111111-2222-3333-4444-555555555555&x=1', '/bayar-estimasi.html?order=DPK-11111111-2222-3333-4444-555555555555'],
        ['/bayar-estimasi.html?kategori=pkg_12', '/bayar-estimasi.html?kategori=pkg_12'],
        ['/bayar-estimasi.html?grup=obstetri', '/bayar-estimasi.html?grup=obstetri'],
        ['/bayar-estimasi.html?grup=gyn_special', '/bayar-estimasi.html?grup=gyn_special'],
        ['/bayar-estimasi.html?grup=lainnya', '/bayar-estimasi.html'],
        ['/bayar-estimasi.html?kategori=<script>', '/bayar-estimasi.html'],
        ['/bayar-estimasi.html?kategori=A', '/bayar-estimasi.html'],
        ['/bayar-estimasi.html?kategori=../x', '/bayar-estimasi.html'],
        ['//evil.example/bayar-estimasi.html', null],
        ['https://evil.example/bayar-estimasi.html', null],
        ['/\\evil.example', null],
        ['/patient-billing.html', null],
        ['javascript:alert(1)', null]
    ])('next=%s resolves to %s', (next, expected) => {
        const safeNext = loadSafeNext(`?next=${encodeURIComponent(next)}`);
        expect(safeNext.get()).toBe(expected);
    });

    test('login pages honour the safe return path and link the review login', () => {
        const login = read('public', 'patient-login.html');
        expect(login).toContain('/scripts/patient-safe-next.js?v=');
        expect(login).toContain("return window.PatientSafeNext?.get() || '/patient-menu.html';");
        expect(login).toContain('href="/masuk-akun-uji.html" id="review-account-link"');

        const review = read('public', 'masuk-akun-uji.html');
        expect(review).toContain('<meta name="robots" content="noindex,nofollow">');
        expect(review).toContain("fetch('/api/patients/review-login'");
        expect(review).toContain("localStorage.setItem('auth_provider', 'review')");
    });

    test('the prepay page sends logged-out patients to login with their category kept', () => {
        const page = read('public', 'bayar-estimasi.html');
        const script = read('public', 'scripts', 'checkup-prepay.js');
        expect(page).toContain('id="prepay-app"');
        expect(page).toContain('/scripts/checkup-prepay.js?v=');
        expect(script).toContain("'/patient-login.html?next=' + encodeURIComponent(window.location.pathname + window.location.search)");
        expect(script).toContain("'/api/patient/checkup-prepay'");
        expect(script).not.toMatch(/amount_idr:\s*state/);
    });

    test('the booking page offers the package estimate and the pay-now choice only when the server allows it', () => {
        const booking = read('public', 'booking-klinik.html');
        expect(booking).not.toMatch(/findPrepayOption/);
        expect(booking).toContain('loadPrepayOffer(');
        expect(booking).toContain('/api/patient/checkup-prepay/status');
        expect(booking).toContain('/api/patient/checkup-prepay/suggestion');
        expect(booking).toContain('prepay-package-select');
        expect(booking).toContain('availability?.available');
        expect(booking).toContain('bookingData.prepayPackageCode');
        expect(booking).toContain("'booking-prepay-package'");
        for (const copy of [
            'Perkiraan biaya kunjungan',
            'Pilih paket sesuai usia kehamilan',
            'Mau bayar sekarang?',
            'Bayar sekarang',
            'Bayar saat periksa',
            'sudah menutup estimasi',
            'bayar di muka (deposit)',
            'otomatis dipotong',
            'bisa dicairkan'
        ]) {
            expect(booking).toContain(copy);
        }
        expect(booking).toContain('/bayar-estimasi.html?kategori=');
        // QRIS is not active in production yet (Dec 2026); the button must not promise it.
        expect(booking).not.toContain('QRIS / VA');
        expect(booking).toContain("window.location.href = '/patient-menu.html';");
    });

    test('the booking POST body keeps exactly its old keys and carries no package fields', () => {
        const booking = read('public', 'booking-klinik.html');
        const body = booking.match(/body: JSON\.stringify\(\{([\s\S]*?)\}\)\s*\}\);/)[1];
        const keys = [...body.matchAll(/^\s*([a-z_]+):/gm)].map(m => m[1]);
        expect(keys).toEqual([
            'booking_policy_acknowledged',
            'booking_policy_version',
            'appointment_date',
            'session',
            'slot_number',
            'chief_complaint',
            'consultation_category'
        ]);
        expect(body).not.toMatch(/prepay|package/i);
    });
});

describe('free-amount saldo top-up form on the payment page', () => {
    const source = () => read('public', 'scripts', 'checkup-prepay.js');

    test('calls the top-up fee and checkout routes and opens with ?isi=1', () => {
        const script = source();
        expect(script).toContain("'/topup-fees'");
        expect(script).toContain("'/topup-checkout'");
        expect(script).toContain("query.get('isi') === '1'");
        expect(script).toContain('status.topup');
    });

    test('shows the breakdown and the fee note verbatim', () => {
        const script = source();
        expect(script).toContain('Biaya pembayaran tidak dikembalikan bila saldo dicairkan.');
        expect(script).toContain('Saldo yang masuk');
        expect(script).toContain("'Isi saldo '");
        expect(script).toContain("'Biaya '");
        expect(script).toContain('inputmode="numeric"');
    });

    test('sends the amount as a JSON number and shows server messages as-is', () => {
        const script = source();
        expect(script).toMatch(/amount_idr: amount/);
        expect(script).toContain("state.topupError = error.message");
    });

    test('the paid copy uses credit_idr, the bank instructions keep amount_idr', () => {
        const script = source();
        expect(script).toMatch(/bertambah ' \+ escapeHtml\(rupiah\(order\.credit_idr/);
        expect(script).toMatch(/Pastikan nominal ' \+ escapeHtml\(rupiah\(order\.amount_idr\)\)/);
    });

    test('the paid copy for a top-up says "Saldo Anda bertambah", not the package label', () => {
        const script = source();
        expect(script).toMatch(/order\.kind === 'topup' \? 'Anda' : escapeHtml\(order\.saldo_label \|\| order\.category_label\)\) \+ escapeHtml\(sandboxSuffix/);
    });

    test('"Lihat saldo" after a paid top-up opens Saldo Saya instead of the empty top-up form', () => {
        const script = source();
        expect(script).toContain("order.kind === 'topup' ? 'saldo' : 'done'");
        expect(script).toMatch(/action === 'saldo'\) \{\s*window\.location\.href = '\/saldo-saya\.html';/);
    });

    test('patient copy never says dompet or e-money', () => {
        expect(source()).not.toMatch(/dompet|e-money/i);
    });
});

describe('Klinik Privat bill payment mode on the payment page', () => {
    const source = () => read('public', 'scripts', 'checkup-prepay.js');

    test('opens with ?tagihan= (validated) and calls the bill read and checkout routes', () => {
        const script = source();
        expect(script).toContain("query.get('tagihan')");
        expect(script).toContain('/^[A-Za-z0-9-]{3,20}$/');
        expect(script).toContain("'/bill/' + encodeURIComponent(");
        // Both modes share billPath(): main = /bill/<mr>, additional = /bill/<mr>/additional/<id>; checkout appends /checkout.
        expect(script).toMatch(/function billPath\(mrId\) \{\s*return '\/bill\/' \+ encodeURIComponent\(mrId\) \+ \(additionalRequested \? '\/additional\/' \+ additionalRequested : ''\);/);
        expect(script).toMatch(/api\(billPath\(billRequested\) \+ '\/checkout'/);
        // The additional id is digits only, so it cannot inject path segments.
        expect(script).toMatch(/\/\^\[0-9\]\{1,12\}\$\/\.test\(query\.get\('tambahan'\)/);
    });

    test('shows the bill labels and the VA note verbatim', () => {
        const script = source();
        expect(script).toContain('Tagihan Klinik Privat');
        expect(script).toContain('Sisa yang dibayar');
        expect(script).toContain('Dipotong dari saldo');
        expect(script).toContain('VA berlaku 3 jam. Bayar sebelum meninggalkan klinik.');
    });

    test.each([
        'Tagihan ini sudah lunas. Terima kasih.',
        'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.',
        'Saldo Anda cukup untuk tagihan ini. Silakan konfirmasi ke kasir.',
        'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.',
        'Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir.'
    ])('contains the va_reason copy: %s', (copy) => {
        expect(source()).toContain(copy);
    });

    test('the paid screen re-reads the bill and shows the final and waiting copy', () => {
        const script = source();
        expect(script).toContain('Tagihan lunas. Terima kasih.');
        expect(script).toContain("'Kasir sedang menyelesaikan tagihan Anda.'");
        // Heading and note never repeat each other (user decision 2026-12-10).
        expect(script).toContain("(done ? 'Pembayaran berhasil' : 'Pembayaran diterima')");
        expect(script).not.toContain('Pembayaran diterima. Kasir');
        expect(script).toContain('sudah masuk ke saldo Anda. Sisa tagihan ');
        expect(script).toContain('dapat dibayar di kasir.');
        expect(script).toMatch(/BILL_WATCH_MS = 2 \* 60 \* 1000/);
        expect(script).toMatch(/BILL_WATCH_INTERVAL_MS = 5000/);
    });

    test('a VA paid after the bill was already lunas says the money went to saldo (R6c)', () => {
        const script = source();
        expect(script).toContain('Tagihan ini sudah lunas sebelum pembayaran Anda diterima. Pembayaran ');
        expect(script).toContain(' masuk ke saldo Anda dan dapat dicairkan dari menu Saldo Saya.');
        const start = script.indexOf('var BILL_PAID_ROUNDING_MS');
        const end = script.indexOf('function renderBillPaid', start);
        expect(start).toBeGreaterThan(-1);
        const { billPaidBeforeOrder } = new Function(script.slice(start, end) + '\nreturn { billPaidBeforeOrder };')();
        const order = { order_ref: 'DPK-1', paid_at: '2026-12-05T10:05:00+07:00' };
        const paidBill = paidAt => ({ status: 'paid', paid_at: paidAt, paid_order: null });
        expect(billPaidBeforeOrder(paidBill('2026-12-05T10:01:00+07:00'), order)).toBe(true);
        expect(billPaidBeforeOrder(paidBill('2026-12-05T10:05:02+07:00'), order)).toBe(false);
        expect(billPaidBeforeOrder(paidBill('2026-12-05T10:04:59+07:00'), order)).toBe(false);
        // Missing timestamps fall back to the normal "Tagihan lunas" copy.
        expect(billPaidBeforeOrder(paidBill(null), order)).toBe(false);
        expect(billPaidBeforeOrder(paidBill('2026-12-05T10:01:00+07:00'), { order_ref: 'DPK-1' })).toBe(false);
        expect(billPaidBeforeOrder({ status: 'confirmed', paid_at: null }, order)).toBe(false);
        // The order paid_at may come from the bill's paid_order when the polled order lacks it.
        expect(billPaidBeforeOrder({ status: 'paid', paid_at: '2026-12-05T10:01:00+07:00', paid_order: { order_ref: 'DPK-1', paid_at: order.paid_at } },
            { order_ref: 'DPK-1' })).toBe(true);
    });

    test('a bill VA offers no "Ganti metode pembayaran" (one open VA per bill, R5)', () => {
        const script = source();
        expect(script).toContain("(order.kind === 'clinic_bill' ? '' : '<button type=\"button\" class=\"pm-btn secondary\" data-action=\"back\">Ganti metode pembayaran</button>')");
    });

    test('bill mode replaces the package hero copy', () => {
        const script = source();
        expect(script).toContain("'Bayar tagihan.'");
        expect(script).toContain('Bayar sisa tagihan Klinik Privat Anda dengan virtual account bank atau QRIS. Saldo Anda dipotong lebih dulu.');
    });

    test('keeps no-cache fetches and no vh units', () => {
        const script = source();
        expect(script).toContain("'_t=' + Date.now()");
        expect(script).not.toMatch(/\d\s*vh\b/);
    });
});

describe('patient asset version', () => {
    test('no public file still carries the previous asset version', () => {
        const publicDir = path.join(repoRoot, 'public');
        const stale = [];
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (/\.(html|js|css|webmanifest|json)$/.test(entry.name) && fs.readFileSync(full, 'utf8').includes('20261205tagihan1')) stale.push(full);
            }
        };
        walk(publicDir);
        expect(stale).toEqual([]);
    });
});
