const fs = require('fs');
const path = require('path');
const { groupKeyForHeader } = require('../../../public/scripts/shell/menu-groups');
const { FAMILIES, familyOf, visibleMembers, pickTab, familyMode } = require('../../../public/scripts/shell/menu-families');

const shellDir = path.resolve(__dirname, '../../../public/scripts/shell');
const html = fs.readFileSync(path.resolve(__dirname, '../../../public/index-adminlte.html'), 'utf8');
const start = html.indexOf('nav-sidebar');
const sidebar = html.slice(start, html.indexOf('</nav>', start));

// sidebar id -> group key (same parsing as StaffMenuStructure.test.js)
const groupOfId = {};
let currentGroup = null;
const tokenPattern = / *<li class="nav-header">([^<]*)<\/li>|^ {20}<li ([^>]*)>/gm;
let match;
while ((match = tokenPattern.exec(sidebar))) {
    if (match[1] !== undefined) currentGroup = groupKeyForHeader(match[1].replace(/&amp;/g, '&'));
    else {
        const id = /id="([^"]+)"/.exec(match[2]);
        if (id) groupOfId[id[1]] = currentGroup;
    }
}

// Pages injected by JS after login (permission-gated), with the sidebar item each one is anchored to.
const INJECTED = {
    'nav-stock-opname': { script: 'stock-opname-nav.js', anchor: 'management-nav-kelola-obat' },
    'nav-whatsapp-inbox': { script: 'whatsapp-inbox-nav.js', anchor: 'nav-tanya-dokter' }
};

const SPEC_GROUP = {
    'rumah-sakit': 'klinik', jadwal: 'klinik', pasien: 'pasien', percakapan: 'percakapan',
    konten: 'konten', kelahiran: 'konten', obat: 'obat', aktivitas: 'sistem'
};

const allMembers = FAMILIES.flatMap(f => f.members.map(m => ({ family: f, ...m })));

describe('staff menu families table', () => {
    test('the eight families in order, exact members and tab labels', () => {
        expect(FAMILIES.map(f => [f.key, f.label, f.icon])).toEqual([
            ['rumah-sakit', 'Rumah Sakit', 'fa-hospital'],
            ['jadwal', 'Jadwal & Booking', 'fa-calendar-day'],
            ['pasien', 'Pasien', 'fa-users'],
            ['percakapan', 'Percakapan', 'fa-comments'],
            ['konten', 'Konten Portal', 'fa-newspaper'],
            ['kelahiran', 'Kelahiran', 'fa-baby'],
            ['obat', 'Obat', 'fa-capsules'],
            ['aktivitas', 'Aktivitas', 'fa-user-check']
        ]);
        const row = key => FAMILIES.find(f => f.key === key).members.map(m => `${m.id}: ${m.tab}`);
        expect(row('rumah-sakit')).toEqual(['nav-rsia-melinda: RSIA Melinda', 'nav-rsud-gambiran: RSUD Gambiran', 'nav-rs-bhayangkara: RS Bhayangkara']);
        expect(row('jadwal')).toEqual(['nav-jadwal-booking: Jadwal', 'nav-booking-settings: Pengaturan Booking']);
        expect(row('pasien')).toEqual(['nav-kelola-pasien: Kelola Pasien', 'nav-pasien-baru: Pasien Baru', 'nav-perhatian-khusus: Perhatian Khusus']);
        expect(row('percakapan')).toEqual(['nav-tanya-dokter: Tanya Dokter', 'nav-support-chat: Chat Bantuan', 'nav-community-chat: Chat Komunitas', 'nav-patient-inbox: Inbox Pasien', 'nav-whatsapp-inbox: Pesan WhatsApp']);
        expect(row('konten')).toEqual(['nav-artikel-kesehatan: Artikel', 'nav-ruang-cerita: Ruang Cerita', 'nav-birth-class: Kelas Dr. Dibya', 'nav-voting: Voting']);
        expect(row('kelahiran')).toEqual(['nav-birth-congrats: Ucapan Kelahiran', 'nav-birth-testimonials: Testimoni']);
        expect(row('obat')).toEqual(['management-nav-kelola-obat: Daftar Obat', 'management-nav-kelola-supplier: Supplier', 'nav-stock-opname: Stok Opname', 'nav-template-resep: Template Resep']);
        expect(row('aktivitas')).toEqual(['nav-patient-activity: Pasien', 'nav-staff-activity: Staff', 'nav-guest-activity: Demo', 'nav-patient-demo: Portal Pasien Dummy']);
    });

    test('every member id appears in exactly one family, once', () => {
        const ids = allMembers.map(m => m.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    test('every member id is a sidebar id, except the pages injected by JS', () => {
        allMembers.filter(m => !(m.id in INJECTED)).forEach(m => {
            expect(sidebar).toContain(`id="${m.id}"`);
        });
        Object.keys(INJECTED).forEach(id => expect(sidebar).not.toContain(`id="${id}"`));
    });

    test.each(Object.entries(INJECTED))('%s is really injected by its script, after its anchor', (id, info) => {
        const src = fs.readFileSync(path.join(shellDir, info.script), 'utf8');
        expect(src).toContain(`'${id}'`);
        expect(src).toContain(`getElementById('${info.anchor}')`);
        expect(groupOfId[info.anchor]).toBe(SPEC_GROUP[familyOf(id).key]);
    });

    test('no family member is outside its spec group', () => {
        allMembers.filter(m => !(m.id in INJECTED)).forEach(m => {
            expect([m.id, groupOfId[m.id]]).toEqual([m.id, SPEC_GROUP[m.family.key]]);
        });
    });

    test('familyOf', () => {
        expect(familyOf('nav-whatsapp-inbox').key).toBe('percakapan');
        expect(familyOf('nav-stock-opname').key).toBe('obat');
        expect(familyOf('nav-dashboard')).toBeNull();
        expect(familyOf(null)).toBeNull();
    });
});

describe('staff menu families rules', () => {
    const family = FAMILIES.find(f => f.key === 'konten');
    const ids = family.members.map(m => m.id);

    test('visibleMembers keeps table order', () => {
        const visible = new Set([ids[3], ids[0], ids[2]]);
        expect(visibleMembers(family, id => visible.has(id)).map(m => m.id)).toEqual([ids[0], ids[2], ids[3]]);
        expect(visibleMembers(family, () => false)).toEqual([]);
    });

    test('pickTab', () => {
        expect(pickTab(family, [ids[0], ids[2]], ids[2])).toBe(ids[2]);
        expect(pickTab(family, [ids[1], ids[2]], ids[0])).toBe(ids[1]);
        expect(pickTab(family, [ids[1], ids[2]], null)).toBe(ids[1]);
        expect(pickTab(family, [], ids[0])).toBeNull();
        expect(pickTab(family, [], null)).toBeNull();
    });

    test('familyMode', () => {
        expect(familyMode(0)).toBe('hidden');
        expect(familyMode(1)).toBe('single');
        expect(familyMode(3)).toBe('tabs');
        expect(familyMode(2)).toBe('tabs');
    });
});
