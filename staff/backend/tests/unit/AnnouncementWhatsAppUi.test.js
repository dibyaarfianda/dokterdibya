const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const moduleSrc = () => read('public', 'scripts', 'announcement-whatsapp.js');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
function loadModule() {
    const src = moduleSrc().replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    return new Function(`${src}\nreturn { confirmText, countsLabel, formatRupiah };`)();
}

describe('Announcement WhatsApp UI pure functions', () => {
    test('confirmText names recipients, rupiah and days', () => {
        const { confirmText } = loadModule();
        const text = confirmText({ recipients: 840, cost_idr: 546386, days: 6 });
        expect(text).toContain('840 pasien');
        expect(text).toContain('Rp546.386');
        expect(text).toContain('6 hari');
        expect(text).toContain('tidak dapat ditarik');
    });

    test('confirmText keeps "1 hari" for one day', () => {
        const { confirmText } = loadModule();
        expect(confirmText({ recipients: 3, cost_idr: 1000, days: 1 })).toContain('selesai dalam 1 hari');
    });

    test('countsLabel formats counts, stopped and null', () => {
        const { countsLabel } = loadModule();
        expect(countsLabel({ queued: 5, sent: 10, failed: 1, status: 'sending' }))
            .toBe('WhatsApp: 10 terkirim · 5 menunggu · 1 gagal');
        expect(countsLabel({ queued: 0, sent: 2, failed: 0, status: 'stopped' }))
            .toBe('WhatsApp: 2 terkirim · 0 menunggu · 0 gagal · dihentikan');
        expect(countsLabel(null)).toBe('');
    });
});

describe('Announcement WhatsApp UI wiring', () => {
    test('kelola-announcement imports the module and sends send_whatsapp', () => {
        const src = read('public', 'scripts', 'kelola-announcement.js');
        expect(src).toMatch(/from '\.\/announcement-whatsapp\.js'/);
        expect(src).toContain('send_whatsapp');
        expect(src).toContain('/announcements/whatsapp-estimate');
        expect(src).toContain('countsLabel(');
    });

    test('markup lives in the module, not in index-adminlte.html', () => {
        expect(read('public', 'index-adminlte.html')).not.toContain('Kirim juga ke WhatsApp');
        const src = moduleSrc();
        expect(src).toContain('Kirim juga ke WhatsApp');
        expect(src).toContain('Yang dikirim hanya judul pengumuman.');
        expect(src).toContain('Belum ada pasien yang setuju menerima WhatsApp.');
    });

    test('module does not read tokens from localStorage', () => {
        expect(moduleSrc()).not.toContain('localStorage.getItem');
    });
});
