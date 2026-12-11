const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe('patient portal header notification bell', () => {
    test('home header puts the bell between the saldo chip and the gear, with the unread count', () => {
        const page = read('public', 'patient-menu.html');
        const saldo = page.indexOf('id="home-saldo-chip"');
        const bell = page.indexOf('id="home-bell-btn"');
        const gear = page.indexOf('id="home-notif-btn"');
        expect(saldo).toBeGreaterThan(-1);
        expect(bell).toBeGreaterThan(saldo);
        expect(gear).toBeGreaterThan(bell);
        expect(page).toMatch(/id="home-bell-btn"[^>]*data-shell-action="open-settings-notifications"/);
        const bellMarkup = page.slice(bell, gear);
        expect(bellMarkup).toContain('fa-bell');
        expect(bellMarkup).toContain('id="notif-badge"');
        expect(page.slice(gear, page.indexOf('id="user-avatar"'))).not.toContain('notif-badge');
    });

    test('gear settings no longer list Notifikasi on home or other portal pages', () => {
        const home = read('public', 'scripts', 'patient-menu-shell.js');
        const tool = read('public', 'scripts', 'patient-tool-shell.js');
        expect(home).not.toContain('Lihat update pasien dan pengumuman klinik');
        expect(tool).not.toContain('Lihat update pasien dan pengumuman klinik');
    });

    test('other portal pages get a bell before the gear and the count moves onto it', () => {
        const tool = read('public', 'scripts', 'patient-tool-shell.js');
        expect(tool).toContain("bell.id = 'home-bell-btn';");
        expect(tool).toContain('notifButton.parentNode.insertBefore(bell, notifButton);');
        expect(tool).toContain("bell.setAttribute('data-shell-action', 'open-notifications');");
        expect(tool).toContain('bell.appendChild(badge);');
    });
});
