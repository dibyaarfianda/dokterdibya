const fs = require('fs');
const path = require('path');

// Task 8: entry points of the patient pre-anamnesa (spec 5.1, 5.5, 9.5).
jest.mock('node-cron', () => ({ schedule: jest.fn() }));
jest.mock('../../db', () => ({ query: jest.fn().mockResolvedValue([[]]) }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../services/SundayClinicSchemaValidator', () => ({
    validateSundayClinicSchema: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn() }));
jest.mock('../../realtime-sync', () => ({ broadcastToStaff: jest.fn() }));

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const stripModule = (src) => src.replace(/^import .*$/gm, '').replace(/^export /gm, '');

function loadLock() {
    const src = stripModule(read('public/scripts/patient-shell/pre-anamnesa-lock.js'));
    return new Function(`${src}; return { shouldLock, runPreAnamnesaLock, intakeGatePassed };`)();
}

function loadHome(pickHomeBooking = () => null) {
    const src = stripModule(read('public/scripts/patient-shell/home-pre-anamnesa.js'));
    return new Function('pickHomeBooking', `${src}; return { preAnamnesaLine, mountHomePreAnamnesa };`)(pickHomeBooking);
}

describe('shouldLock', () => {
    const { shouldLock } = loadLock();
    test('Beranda with a pending form opens the form', () => {
        expect(shouldLock('/patient-menu.html', { appointment_id: 7 })).toBe('/siapkan-kunjungan.html?booking=7');
    });
    test('a tool page with a pending form opens the form', () => {
        expect(shouldLock('/album-usg.html', { appointment_id: 12 })).toBe('/siapkan-kunjungan.html?booking=12');
    });
    test.each([
        '/siapkan-kunjungan.html', '/bayar-estimasi.html', '/riwayat-kunjungan.html', '/saldo-saya.html',
        '/patient-intake.html', '/patient-login.html', '/masuk-akun-uji.html', '/register.html', '/reset-password.html'
    ])('never locks %s', (page) => {
        expect(shouldLock(page, { appointment_id: 7 })).toBeNull();
    });
    test('nothing pending: no lock', () => {
        expect(shouldLock('/patient-menu.html', null)).toBeNull();
        expect(shouldLock('/patient-menu.html', {})).toBeNull();
        expect(shouldLock('/patient-menu.html', { appointment_id: 'x;1' })).toBeNull();
    });
});

describe('runPreAnamnesaLock fails open', () => {
    const { runPreAnamnesaLock } = loadLock();
    const loc = () => ({ pathname: '/patient-menu.html', replace: jest.fn() });

    test('rejecting fetch: no redirect', async () => {
        const l = loc();
        await runPreAnamnesaLock({ token: 'tok', fetchImpl: jest.fn(async () => { throw new Error('offline'); }), loc: l });
        expect(l.replace).not.toHaveBeenCalled();
    });
    test('server 500: no redirect', async () => {
        const l = loc();
        const fetchImpl = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ success: true, pending: { appointment_id: 7 } }) }));
        await runPreAnamnesaLock({ token: 'tok', fetchImpl, loc: l });
        expect(l.replace).not.toHaveBeenCalled();
    });
    test('no token: no request, no redirect', async () => {
        const l = loc();
        const fetchImpl = jest.fn();
        await runPreAnamnesaLock({ token: '', fetchImpl, loc: l });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(l.replace).not.toHaveBeenCalled();
    });
    test('intake page never even asks', async () => {
        const l = { pathname: '/patient-intake.html', replace: jest.fn() };
        const fetchImpl = jest.fn();
        await runPreAnamnesaLock({ token: 'tok', fetchImpl, loc: l });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
    test('pending form: one no-cache request, then replace', async () => {
        const l = loc();
        const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, pending: { appointment_id: 7 } }) }));
        await expect(runPreAnamnesaLock({ token: 'tok', fetchImpl, loc: l })).resolves.toBe(true);
        expect(fetchImpl.mock.calls[0][0]).toMatch(/^\/api\/patient\/pre-anamnesa\/pending\?_t=\d+$/);
        expect(fetchImpl.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer tok', 'Cache-Control': 'no-cache' });
        expect(fetchImpl.mock.calls[0][1].signal).toBeDefined();
        expect(l.replace).toHaveBeenCalledWith('/siapkan-kunjungan.html?booking=7');
    });
    test('pending null: no redirect', async () => {
        const l = loc();
        const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, pending: null }) }));
        await runPreAnamnesaLock({ token: 'tok', fetchImpl, loc: l });
        expect(l.replace).not.toHaveBeenCalled();
    });
});

describe('intakeGatePassed (Beranda waits for the identity gate)', () => {
    const { intakeGatePassed } = loadLock();
    test('profile with intake done: true', async () => {
        await expect(intakeGatePassed({ currentProfile: { intake_completed: 1 } }, 50)).resolves.toBe(true);
    });
    test('profile without intake: false (the identity gate redirects instead)', async () => {
        await expect(intakeGatePassed({ currentProfile: { intake_completed: 0 } }, 50)).resolves.toBe(false);
    });
    test('profile never loads: false (fail open)', async () => {
        await expect(intakeGatePassed({}, 50)).resolves.toBe(false);
    });
});

describe('preAnamnesaLine', () => {
    const { preAnamnesaLine } = loadHome();
    const base = { available: true, active: true, locked: false, booking: { id: 9 }, status: 'draft', progress: { done: 0, total: 7 } };
    const href = '/siapkan-kunjungan.html?booking=9';
    test('not started', () => {
        expect(preAnamnesaLine(base)).toEqual({ text: 'Siapkan kunjungan', href });
    });
    test('draft with answers', () => {
        expect(preAnamnesaLine({ ...base, progress: { done: 3, total: 7 } })).toEqual({ text: 'Lanjutkan (3 dari 7)', href });
    });
    test('submitted, not locked', () => {
        expect(preAnamnesaLine({ ...base, status: 'submitted', progress: { done: 7, total: 7 } })).toEqual({ text: 'Anamnesa sudah diisi · Ubah', href });
    });
    test.each([
        ['gate off', { available: false }],
        ['booking inactive', { active: false }],
        ['locked by staff', { locked: true }],
        ['locked after submit', { locked: true, status: 'submitted' }]
    ])('nothing when %s', (_name, extra) => {
        expect(preAnamnesaLine({ ...base, ...extra })).toBeNull();
    });
    test('nothing for empty data', () => {
        expect(preAnamnesaLine(null)).toBeNull();
        expect(preAnamnesaLine(undefined)).toBeNull();
    });
});

describe('mountHomePreAnamnesa', () => {
    function fakeDoc() {
        const host = {
            children: [], hidden: true,
            replaceChildren(...c) { this.children = c; },
            appendChild(c) { this.children.push(c); return c; }
        };
        const doc = {
            getElementById: id => (id === 'home-pre-anamnesa' ? host : null),
            createElement: tag => ({ tag, textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } })
        };
        return { host, doc };
    }
    const ok = body => ({ ok: true, status: 200, json: async () => body });

    test('uses the Beranda booking and renders the line as text', async () => {
        const pick = jest.fn(list => list[0]);
        const { mountHomePreAnamnesa } = loadHome(pick);
        const { host, doc } = fakeDoc();
        const fetchImpl = jest.fn(async (url) => (url.startsWith('/api/sunday-appointments/my-bookings')
            ? ok({ success: true, bookings: [{ id: 9, status: 'confirmed', appointment_date: '2099-01-01' }] })
            : ok({ success: true, data: { available: true, active: true, locked: false, booking: { id: 9 }, status: 'submitted', progress: { done: 7, total: 7 } } })));
        const line = await mountHomePreAnamnesa(null, { token: 'tok', fetchImpl, doc });
        expect(pick).toHaveBeenCalled();
        expect(fetchImpl.mock.calls[1][0]).toMatch(/^\/api\/patient\/pre-anamnesa\/9\?_t=\d+$/);
        expect(fetchImpl.mock.calls[1][1].headers['Cache-Control']).toBe('no-cache');
        expect(line.text).toBe('Anamnesa sudah diisi · Ubah');
        expect(host.children).toHaveLength(1);
        expect(host.children[0].textContent).toBe('Anamnesa sudah diisi · Ubah');
        expect(host.children[0].attrs.href).toBe('/siapkan-kunjungan.html?booking=9');
        expect(host.hidden).toBe(false);
    });
    test.each([
        ['gate off', async () => ok({ success: true, data: { available: false } })],
        ['server error', async () => ({ ok: false, status: 500, json: async () => ({}) })],
        ['network error', async () => { throw new Error('offline'); }]
    ])('renders nothing on %s', async (_name, impl) => {
        const { mountHomePreAnamnesa } = loadHome();
        const { host, doc } = fakeDoc();
        host.children = ['old'];
        await expect(mountHomePreAnamnesa(9, { token: 'tok', fetchImpl: jest.fn(impl), doc })).resolves.toBeNull();
        expect(host.children).toHaveLength(0);
        expect(host.hidden).toBe(true);
    });
    test('no token: no request', async () => {
        const { mountHomePreAnamnesa } = loadHome();
        const { doc } = fakeDoc();
        const fetchImpl = jest.fn();
        await mountHomePreAnamnesa(9, { token: '', fetchImpl, doc });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

describe('sendPreAnamnesaReminders', () => {
    const cron = require('node-cron');
    const { initSchedulers, sendPreAnamnesaReminders } = require('../../services/appointmentScheduler');

    test('scheduled 18:05 WIB', () => {
        initSchedulers();
        const call = cron.schedule.mock.calls.find(([expr, fn]) => expr === '5 18 * * *' && fn === sendPreAnamnesaReminders);
        expect(call).toBeDefined();
        expect(call[2]).toEqual({ timezone: 'Asia/Jakarta' });
    });

    test('one failing patient does not stop the loop; only the notified one is marked', async () => {
        const service = {
            reminderTargets: jest.fn(async () => [{ appointment_id: 11, patient_id: 'P1' }, { appointment_id: 12, patient_id: 'P2' }]),
            markReminded: jest.fn(async () => true)
        };
        const notify = jest.fn()
            .mockRejectedValueOnce(new Error('db down'))
            .mockResolvedValueOnce({ success: true, id: 5 });
        await expect(sendPreAnamnesaReminders({ service, notify })).resolves.toEqual({ targets: 2, sent: 1, failed: 1 });
        expect(notify).toHaveBeenCalledTimes(2);
        expect(service.markReminded).toHaveBeenCalledTimes(1);
        expect(service.markReminded).toHaveBeenCalledWith(12);
        expect(notify.mock.calls[1][0]).toEqual({
            patient_id: 'P2',
            type: 'system',
            title: 'Lengkapi anamnesa sebelum kunjungan besok',
            message: '',
            push_body: 'Lengkapi anamnesa sebelum kunjungan besok',
            link: '/siapkan-kunjungan.html?booking=12',
            icon: 'fa fa-clipboard-list',
            popup_on_open: false,
            send_push: true
        });
    });

    test('a notification that reports failure is not marked', async () => {
        const service = { reminderTargets: jest.fn(async () => [{ appointment_id: 11, patient_id: 'P1' }]), markReminded: jest.fn() };
        const notify = jest.fn(async () => ({ success: false, error: 'x' }));
        await sendPreAnamnesaReminders({ service, notify });
        expect(service.markReminded).not.toHaveBeenCalled();
    });

    test('targets lookup failing does not throw', async () => {
        const service = { reminderTargets: jest.fn(async () => { throw new Error('db'); }), markReminded: jest.fn() };
        await expect(sendPreAnamnesaReminders({ service, notify: jest.fn() })).resolves.toEqual({ targets: 0, sent: 0, failed: 0 });
    });
});

describe('page wiring', () => {
    test('"Datang" opens the form at once, "Batal" does not', () => {
        const fs2 = require('fs'); const path2 = require('path');
        const root = path2.resolve(__dirname, '../../../../public');
        const shell = fs2.readFileSync(path2.join(root, 'scripts/patient-menu-shell.js'), 'utf8');
        const body = shell.slice(shell.indexOf('async function submitAttendanceConfirmation'), shell.indexOf('function cancelActiveBooking'));
        const guard = body.indexOf("throw new Error(data.message || 'Konfirmasi gagal')");
        const event = body.indexOf("if (action === 'confirm') window.dispatchEvent(new Event('attendance-confirmed'))");
        expect(guard).toBeGreaterThan(-1);
        expect(event).toBeGreaterThan(guard);
        expect(fs2.readFileSync(path2.join(root, 'patient-menu.html'), 'utf8'))
            .toMatch(/addEventListener\('attendance-confirmed', function \(\) \{ runPreAnamnesaLock\(\); \}\)/);
    });
    const booking = read('public/booking-klinik.html');
    const menu = read('public/patient-menu.html');
    const tool = read('public/scripts/patient-tool-shell.js');

    test('booking success: card with one "Mulai" button to the form, no "Nanti saja"', () => {
        expect(booking).not.toContain('Nanti saja');
        expect(booking).toContain('siapkan-kunjungan.html?booking=');
        expect(booking).toContain('Satu langkah lagi: siapkan kunjungan Anda (±2 menit). Jawaban Anda membantu dokter, sehingga saat datang bisa langsung diperiksa.');
        expect(booking).toContain("/api/patient/pre-anamnesa/");
        expect(booking).toContain('data.appointmentId');
    });

    test('the form opens as a pop up after booking; no automatic redirect to it', () => {
        expect(booking).toContain('if (preAnamnesaHref) openPreAnamnesaPopup(preAnamnesaHref);');
        expect(booking).not.toContain('window.location.href = preAnamnesaHref');
        expect(booking).toContain('&popup=1');
        expect(booking).toMatch(/event\.origin !== window\.location\.origin/);
    });

    test('complaint field: hidden only when the server says the form is available', () => {
        expect(booking).toMatch(/body\.available !== true \|\| currentStep === 4\) return;\s+complaintInForm = true;/);
        expect(booking).toContain("isValid = complaintInForm || (bookingData.chiefComplaint && bookingData.chiefComplaint.length >= 10);");
        expect(booking).toContain('<textarea id="chief-complaint"');
    });

    test('POST /book accepts an empty complaint only for a patient who gets the form', () => {
        const route = read('staff/backend/routes/sunday-appointments.js');
        expect(route).toContain("if (!chief_complaint && (await getPreAnamnesaService().availability(req.user.id)).available) chief_complaint = '-';");
        expect(route).toContain('!slot_number || !chief_complaint');
    });

    test('Beranda: line host inside the booking panel, static module tag', () => {
        expect(menu).toMatch(/<p id="booking-status-desc">-<\/p>\s*<div id="home-pre-anamnesa"><\/div>/);
        expect(menu).toContain("from '/scripts/patient-shell/pre-anamnesa-lock.js?v=");
        expect(menu).toContain("from '/scripts/patient-shell/home-pre-anamnesa.js?v=");
    });

    test('lock module uses the same specifier on Beranda and the tool shell', () => {
        const spec = /\/scripts\/patient-shell\/pre-anamnesa-lock\.js\?v=[\w-]+/;
        const fromMenu = menu.match(spec);
        const fromTool = tool.match(spec);
        expect(fromMenu).not.toBeNull();
        expect(fromTool).not.toBeNull();
        expect(fromTool[0]).toBe(fromMenu[0]);
        expect(tool).toMatch(/import\('\/scripts\/patient-shell\/pre-anamnesa-lock\.js\?v=[\w-]+'\)/);
    });

    test('home module imports pickHomeBooking from the shared module', () => {
        const home = read('public/scripts/patient-shell/home-pre-anamnesa.js');
        expect(home).toMatch(/import \{ pickHomeBooking \} from '\.\/home-booking\.js\?v=[\w-]+';/);
        expect(home).not.toMatch(/innerHTML/);
    });
});
