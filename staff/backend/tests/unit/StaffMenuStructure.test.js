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

    test('every setTitleAndActive nav id exists in the sidebar or is a known non-sidebar page', () => {
        const main = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/main.js'), 'utf8');
        const used = new Set();
        const callPattern = /setTitleAndActive\(\s*'[^']*'\s*,\s*'([^']+)'/g;
        let call;
        while ((call = callPattern.exec(main))) used.add(call[1]);
        const sidebarIds = new Set(entries.filter(e => e.id).map(e => e.id));
        // Ids passed to setTitleAndActive that have no sidebar item.
        const NON_SIDEBAR = {
            'nav-patient': 'old page, opened from other screens',
            'nav-record-history': 'removed sidebar item, page opened from elsewhere',
            'nav-anamnesa': 'record section opened from Kelola Pasien / Private Clinic',
            'nav-physical': 'record section opened from Kelola Pasien / Private Clinic',
            'nav-usg': 'record section opened from Kelola Pasien / Private Clinic',
            'nav-lab': 'record section opened from Kelola Pasien / Private Clinic',
            'nav-laboratorium': 'laboratorium page opened from elsewhere',
            'nav-pengaturan': 'removed wrapper item',
            'nav-import-fields': 'removed dead item',
            'nav-profile-settings': 'profile settings opened from the navbar user menu',
            'nav-cashier': 'billing detail page opened from Klinik Privat',
            'nav-admin': 'Stok Opname is injected after login by stock-opname-nav.js',
            'nav-obat': 'old Obat & Alkes billing page, opened from elsewhere',
            'nav-tindakan': 'old Tarif billing page, opened from elsewhere',
            'nav-logs': 'old log page, no sidebar item',
            'nav-appointments': 'old appointment page, no sidebar item',
            'nav-analytics': 'old analytics page, no sidebar item',
            'nav-finance': 'old finance page, no sidebar item',
            'management-nav-kelola-pasien': 'CONCERN (Task 8): sidebar item is nav-kelola-pasien',
            'management-nav-kelola-appointment': 'old page, no sidebar item',
            'management-nav-email-settings': 'email settings opened from elsewhere'
        };
        const unknown = [...used].filter(id => !sidebarIds.has(id) && !(id in NON_SIDEBAR));
        expect(unknown).toEqual([]);
        expect(NON_SIDEBAR).not.toHaveProperty('nav-jadwal');
    });

    test('finance-analysis hospital override marks its own sidebar item', async () => {
        const vm = require('vm');
        const src = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/pages/finance-analysis-page.js'), 'utf8');
        const begin = src.indexOf('window.showHospitalAppointmentsPage = async function(location) {');
        expect(begin).toBeGreaterThan(-1);
        const end = src.indexOf('\n    };', begin);
        const calls = [];
        const window = { hideAllPages() {}, setTitleAndActive: (...a) => calls.push(a) };
        const context = { window, console: { log() {} }, document: { getElementById: () => null } };
        vm.runInNewContext('let currentHospitalLocation = "";\n' + src.slice(begin, end + 7), context);
        await window.showHospitalAppointmentsPage('rsia_melinda');
        await window.showHospitalAppointmentsPage('rsud_gambiran');
        expect(calls[0]).toEqual(['RSIA Melinda - Janji Temu', 'nav-rsia-melinda', 'hospital-appointments']);
        expect(calls[1]).toEqual(['GAMBIRAN - Janji Temu', 'nav-rsud-gambiran', 'hospital-appointments']);
    });

    test('menu-groups loads before the sidebar scripts', () => {
        const groups = html.indexOf('scripts/shell/menu-groups.js?v=');
        expect(groups).toBeGreaterThan(-1);
        expect(groups).toBeLessThan(html.indexOf('mobile-quick-menu.js?v='));
        expect(groups).toBeLessThan(html.indexOf('compact-sidebar.js?v='));
    });
});
