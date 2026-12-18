const fs = require('fs');
const path = require('path');
const { GROUPS, groupKeyForHeader } = require('../../../public/scripts/shell/menu-groups');

const html = fs.readFileSync(path.resolve(__dirname, '../../../public/index-adminlte.html'), 'utf8');
const start = html.indexOf('nav-sidebar');
const sidebar = html.slice(start, html.indexOf('</nav>', start));

const entries = [];
const tokenPattern = / *<li class="nav-header">([^<]*)<\/li>|^ {20}<li ([^>]*)>/gm;
let match;
while ((match = tokenPattern.exec(sidebar))) {
    if (match[1] !== undefined) {
        entries.push({ header: match[1].replace(/&amp;/g, '&') });
    } else {
        const id = /id="([^"]+)"/.exec(match[2]);
        if (id) entries.push({ id: id[1], attrs: match[2], at: match.index });
    }
}

function idsUnder(key) {
    const ids = [];
    let current = null;
    entries.forEach(entry => {
        if (entry.header !== undefined) current = groupKeyForHeader(entry.header);
        else if (current === key) ids.push(entry.id);
    });
    return ids;
}

function labelOf(id) {
    const block = sidebar.slice(sidebar.indexOf(`id="${id}"`));
    return /<p>([^<]*)<\/p>/.exec(block)[1].trim();
}

describe('staff sidebar structure', () => {
    test('sidebar headers are exactly the 8 groups in order', () => {
        const headers = entries.filter(e => e.header !== undefined).map(e => e.header);
        expect(headers).toEqual(GROUPS.map(g => g.header));
    });

    test('every sidebar item sits under one group, Dashboard first', () => {
        const firstHeader = entries.findIndex(e => e.header !== undefined);
        expect(entries.slice(0, firstHeader).map(e => e.id)).toEqual(['nav-dashboard']);
        const grouped = GROUPS.flatMap(g => idsUnder(g.key));
        expect(grouped.length + 1).toBe(entries.filter(e => e.id).length);
        expect(groupKeyForHeader('  klinik & jadwal ')).toBe('klinik');
        expect(groupKeyForHeader('BERANDA')).toBeNull();
    });

    test('items per group follow the spec', () => {
        expect(idsUnder('klinik')).toEqual(['nav-klinik-private', 'nav-antrian-online', 'nav-docboard', 'nav-rsia-melinda', 'nav-rsud-gambiran', 'nav-rs-bhayangkara', 'nav-jadwal-booking', 'nav-booking-settings', 'nav-bulk-upload-usg']);
        expect(idsUnder('pasien')).toEqual(['nav-kelola-pasien', 'nav-pasien-baru', 'nav-perhatian-khusus', 'management-nav-block-list']);
        expect(idsUnder('percakapan')).toEqual(['nav-tanya-dokter', 'nav-support-chat', 'nav-community-chat', 'nav-patient-inbox', 'nav-pengumuman']);
        expect(idsUnder('konten')).toEqual(['nav-artikel-kesehatan', 'nav-ruang-cerita', 'nav-birth-class', 'nav-voting', 'nav-birth-congrats', 'nav-birth-testimonials']);
        expect(idsUnder('obat')).toEqual(['management-nav-kelola-obat', 'management-nav-kelola-supplier', 'nav-template-resep', 'nav-drug-audit', 'management-nav-kelola-tindakan', 'nav-estimasi-biaya']);
        expect(idsUnder('keuangan')).toEqual(['nav-penjualan-obat', 'nav-prepay', 'nav-invoice-history', 'nav-finance-analysis', 'nav-staff-payroll']);
        expect(idsUnder('tim')).toEqual(['nav-kantor-saya', 'nav-staff-briefing', 'management-nav-kelola-roles']);
        expect(idsUnder('sistem')).toEqual(['nav-patient-activity', 'nav-staff-activity', 'nav-guest-activity', 'nav-patient-demo', 'nav-troubleshooting', 'nav-medify-sync']);
    });

    test('dead and wrapper items are gone', () => {
        ['nav-record-history', 'nav-pengaturan', 'nav-import-fields', 'nav-private'].forEach(id => {
            expect(sidebar).not.toContain(`id="${id}"`);
        });
        expect(sidebar).not.toContain('has-treeview');
    });

    test('Gajian keeps the doctor-only restriction', () => {
        const payroll = entries.find(e => e.id === 'nav-staff-payroll');
        expect(payroll.attrs).toContain('doctor-role-only');
        expect(payroll.attrs).toContain('d-none');
    });

    test('renamed labels', () => {
        expect(labelOf('nav-booking-settings')).toBe('Pengaturan Booking');
        expect(labelOf('management-nav-block-list')).toBe('Daftar Blokir');
    });

    test('menu-groups loads before the sidebar scripts', () => {
        const groups = html.indexOf('scripts/shell/menu-groups.js?v=');
        expect(groups).toBeGreaterThan(-1);
        expect(groups).toBeLessThan(html.indexOf('mobile-quick-menu.js?v='));
        expect(groups).toBeLessThan(html.indexOf('compact-sidebar.js?v='));
    });
});
