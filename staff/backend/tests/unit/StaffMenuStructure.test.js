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

describe('Kelola Akses locations (MODULE_INFO)', () => {
    // MODULE_INFO is not exported by accessControlCatalog.js, so read the object literal from the source.
    const vm = require('vm');
    const catalogSource = fs.readFileSync(path.resolve(__dirname, '../../config/accessControlCatalog.js'), 'utf8');
    const moduleInfoMatch = /const MODULE_INFO = (\{[\s\S]*?\n\});/.exec(catalogSource);
    const MODULE_INFO = vm.runInNewContext(`(${moduleInfoMatch[1]})`);

    const expected = {
        access: 'Tim → Kelola Akses',
        analytics: 'Keuangan → Analisa Keuangan (grafik pendapatan, kunjungan, obat)',
        announcements: 'Percakapan → Pengumuman',
        appointments: 'Klinik & Jadwal → Jadwal & Booking → Jadwal; riwayat janji di Klinik Privat',
        articles: 'Konten Portal → Artikel',
        billing: 'Klinik Privat → Tagihan; Keuangan → Invoice / Keuangan, Pembayaran di Muka',
        birth_classes: 'Konten Portal → Kelas Dr. Dibya',
        booking: 'Klinik & Jadwal → Jadwal & Booking → Pengaturan Booking',
        checkup_prepay: 'Keuangan → Pembayaran di Muka → Paket',
        community_chat: 'Percakapan → Chat Komunitas, Inbox Pasien',
        cost_estimates: 'Obat & Tarif → Estimasi Biaya',
        dashboard: 'Dashboard',
        docboard: 'Klinik & Jadwal → DocBoard',
        drug_audit: 'Obat & Tarif → Audit Obat',
        stock_opname: 'Obat & Tarif → Obat → Stok Opname',
        finance_analysis: 'Keuangan → Analisa Keuangan',
        greeting_cards: 'Konten Portal → Kelahiran → Ucapan Kelahiran',
        hospital_appointments: 'Klinik & Jadwal → Rumah Sakit (RSIA Melinda, RSUD Gambiran, RS Bhayangkara)',
        integrations: 'Monitoring & Sistem → MEDIFY Sync',
        inventory: 'Obat & Tarif → Obat → Daftar Obat (penyesuaian stok, pesanan); data Analisa Keuangan',
        logs: 'Monitoring & Sistem → Aktivitas → Staff, Demo',
        medical_import: 'Tombol Import di Klinik Privat',
        medical_records: 'Klinik Privat, halaman RS, Pasien → Kelola Pasien',
        medications: 'Obat & Tarif → Obat → Template Resep; Keuangan → Penjualan Obat; Klinik Privat → Resep',
        obat_alkes: 'Obat & Tarif → Obat → Daftar Obat',
        obat_logs: 'Obat & Tarif → Obat → Daftar Obat (riwayat keluar-masuk stok)',
        online_queue: 'Klinik & Jadwal → Antrian Online; antrian di Klinik Privat',
        patient_access: 'Pasien → Daftar Blokir, Perhatian Khusus',
        patient_activity: 'Monitoring & Sistem → Aktivitas → Pasien',
        patient_demo: 'Monitoring & Sistem → Aktivitas → Portal Pasien Dummy',
        patient_feedback: 'Monitoring & Sistem → Troubleshooting (masukan pasien)',
        patient_questions: 'Percakapan → Tanya Dokter',
        patient_stories: 'Konten Portal → Ruang Cerita; Konten Portal → Kelahiran → Testimoni',
        patients: 'Pasien → Kelola Pasien, Pasien Baru',
        polls: 'Konten Portal → Voting',
        practice_schedules: 'Klinik & Jadwal → Jadwal & Booking → Jadwal',
        roles: 'Tim → Kelola Akses (khusus dokter)',
        services: 'Obat & Tarif → Tarif; pilihan tarif di tagihan',
        settings: 'Obat & Tarif → Tarif',
        staff_briefing: 'Tim → Briefing',
        staff_payroll: 'Keuangan → Gajian',
        staff_workdesk: 'Tim → Kantor Saya',
        stock: 'Obat & Tarif → Obat → Daftar Obat (ubah jumlah stok)',
        sunday_clinic: 'Klinik & Jadwal → Klinik Privat',
        suppliers: 'Obat & Tarif → Obat → Supplier',
        support_chat: 'Percakapan → Chat Bantuan',
        system: 'Monitoring & Sistem → Troubleshooting',
        tanya_finance: 'Percakapan → Tanya Dokter (statistik dan langganan)',
        users: 'Tim → Kelola Akses (khusus dokter)',
        usg_exam: 'Klinik Privat dan halaman RS → bagian USG; Klinik & Jadwal → Upload USG',
        whatsapp_inbox: 'Percakapan → Pesan WhatsApp'
    };

    test('no Kelola Akses location names an old menu', () => {
        const oldNames = [/Operasional/, /Komunikasi/, /Beranda →/, /^Sistem →/, /Private/, /Booking Settings/, /Block List/, /Import Fields/, /Pengaturan;/];
        Object.entries(MODULE_INFO).forEach(([name, info]) => {
            oldNames.forEach(pattern => {
                if (pattern.test(info.location)) throw new Error(`${name} still names an old menu: ${info.location}`);
            });
        });
    });

    test('changed modules show their new Group → Family → Tab location', () => {
        Object.entries(expected).forEach(([name, location]) => {
            expect({ name, location: MODULE_INFO[name].location }).toEqual({ name, location });
        });
    });
});
