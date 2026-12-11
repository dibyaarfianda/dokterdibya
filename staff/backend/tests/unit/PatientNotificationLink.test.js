const fs = require('fs');
const path = require('path');

// A tapped notification opens what it is about (public/scripts/patient-shell/notification-link.js).
const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadModule() {
    const src = read('public/scripts/patient-shell/notification-link.js').replace(/^export /gm, '');
    return new Function('window', `${src}; return { notificationDestination, sameSitePath };`)(undefined);
}

const ORIGIN = 'https://sisiwanita.id';
const at = (currentPath) => ({ origin: ORIGIN, currentPath });
const { notificationDestination: dest, sameSitePath } = loadModule();

describe('notificationDestination', () => {
    test.each([
        ['/album-usg.html', '/album-usg.html'],
        ['/hasil-lab.html?doc=5', '/hasil-lab.html?doc=5'],
        ['/riwayat-kunjungan.html?tagihan=DRD1780&tambahan=31', '/riwayat-kunjungan.html?tagihan=DRD1780&tambahan=31'],
        ['/tanya-dokter.html?questionId=12', '/tanya-dokter.html?questionId=12'],
        ['/community-chat.html?room=3', '/community-chat.html?room=3'],
        ['https://sisiwanita.id/antrian.html', '/antrian.html']
    ])('follows its own link %s', (link, expected) => {
        expect(dest({ type: 'system', link }, at('/notifikasi.html'))).toBe(expected);
    });

    test.each([
        ['https://evil.example/x'],
        ['javascript:alert(1)'],
        ['//evil.example/x']
    ])('never leaves the site: %s', (link) => {
        expect(dest({ type: 'system', link }, at('/notifikasi.html'))).toBeNull();
    });

    test('falls back to a page by type when there is no link', () => {
        expect(dest({ type: 'new_usg' }, at('/notifikasi.html'))).toBe('/album-usg.html');
        expect(dest({ type: 'question_reply' }, at('/notifikasi.html'))).toBe('/tanya-dokter.html#history');
        expect(dest({ type: 'booking_confirmed' }, at('/notifikasi.html'))).toBe('/booking-klinik.html');
        expect(dest({ type: 'document', title: 'Hasil Lab baru' }, at('/notifikasi.html'))).toBe('/hasil-lab.html');
        expect(dest({ type: 'document', data: '{"link":"/album-usg.html"}' }, at('/notifikasi.html'))).toBe('/album-usg.html');
    });

    test('a bare /patient-menu.html link is decided by type (old document notifications)', () => {
        expect(dest({ type: 'document', title: 'Dokumen Baru Tersedia', link: '/patient-menu.html' }, at('/notifikasi.html'))).toBe('/dokumen-medis.html');
        expect(dest({ type: 'system', link: '/patient-menu.html' }, at('/notifikasi.html'))).toBeNull();
    });

    test('announcements open Info Terbaru (old #pengumuman links too)', () => {
        expect(dest({ type: 'announcement', link: '/patient-menu.html#pengumuman' }, at('/patient-menu.html'))).toBe('/info-terbaru.html');
        expect(dest({ type: 'announcement', link: '/info-terbaru.html' }, at('/notifikasi.html'))).toBe('/info-terbaru.html');
        expect(dest({ type: 'announcement' }, at('/notifikasi.html'))).toBe('/info-terbaru.html');
        expect(dest({ type: 'announcement' }, at('/info-terbaru.html'))).toBeNull();
    });

    test('stays when there is nowhere to go or the page is already open', () => {
        expect(dest({ type: 'system' }, at('/notifikasi.html'))).toBeNull();
        expect(dest(null, at('/notifikasi.html'))).toBeNull();
        expect(dest({ type: 'system', link: '/album-usg.html' }, at('/album-usg.html'))).toBeNull();
    });

    test('sameSitePath rejects empty and junk', () => {
        expect(sameSitePath('', ORIGIN)).toBeNull();
        expect(sameSitePath('http://[bad', ORIGIN)).toBeNull();
    });
});

test('all three notification lists use the shared rule', () => {
    const controller = read('public/scripts/patient-shell/features/notification-controller.js');
    expect(controller).toMatch(/import \{ notificationDestination \} from '\.\.\/notification-link\.js\?v=([^']+)';/);
    expect(controller).toContain('const href = notificationDestination(item);');

    const toolShell = read('public/scripts/patient-tool-shell.js');
    const version = controller.match(/notification-link\.js\?v=([^']+)'/)[1];
    expect(toolShell).toContain(`import('/scripts/patient-shell/notification-link.js?v=${version}')`);
    expect(toolShell).toContain('linkModule.notificationDestination(notification)');

    const page = read('public/notifikasi.html');
    expect(page).toContain(`from '/scripts/patient-shell/notification-link.js?v=${version}'`);
    expect(page).toContain('onclick="openNotification(this.dataset.notificationId)"');
    expect(page).toContain('const href = notificationDestination(notif);');
});

test('article page bell opens the existing Notifikasi page', () => {
    expect(read('public/artikel-kesehatan.html')).not.toContain('/patient-notifications.html');
});
