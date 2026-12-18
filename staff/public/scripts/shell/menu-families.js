(function installStaffMenuFamilies(global) {
    'use strict';

    // Related sidebar pages that show as one menu with a tab bar. Member ids are the
    // existing sidebar <li> ids; `tab` is the label on the tab bar. Table order = tab order.
    // nav-stock-opname and nav-whatsapp-inbox are injected by JS after login (permission-gated).
    const FAMILIES = Object.freeze([
        { key: 'rumah-sakit', label: 'Rumah Sakit', icon: 'fa-hospital', members: [
            { id: 'nav-rsia-melinda', tab: 'RSIA Melinda' },
            { id: 'nav-rsud-gambiran', tab: 'RSUD Gambiran' },
            { id: 'nav-rs-bhayangkara', tab: 'RS Bhayangkara' }
        ] },
        { key: 'jadwal', label: 'Jadwal & Booking', icon: 'fa-calendar-day', members: [
            { id: 'nav-jadwal-booking', tab: 'Jadwal' },
            { id: 'nav-booking-settings', tab: 'Pengaturan Booking' }
        ] },
        { key: 'pasien', label: 'Pasien', icon: 'fa-users', members: [
            { id: 'nav-kelola-pasien', tab: 'Kelola Pasien' },
            { id: 'nav-pasien-baru', tab: 'Pasien Baru' },
            { id: 'nav-perhatian-khusus', tab: 'Perhatian Khusus' }
        ] },
        { key: 'percakapan', label: 'Percakapan', icon: 'fa-comments', members: [
            { id: 'nav-tanya-dokter', tab: 'Tanya Dokter' },
            { id: 'nav-support-chat', tab: 'Chat Bantuan' },
            { id: 'nav-community-chat', tab: 'Chat Komunitas' },
            { id: 'nav-patient-inbox', tab: 'Inbox Pasien' },
            { id: 'nav-whatsapp-inbox', tab: 'Pesan WhatsApp' }
        ] },
        { key: 'konten', label: 'Konten Portal', icon: 'fa-newspaper', members: [
            { id: 'nav-artikel-kesehatan', tab: 'Artikel' },
            { id: 'nav-ruang-cerita', tab: 'Ruang Cerita' },
            { id: 'nav-birth-class', tab: 'Kelas Dr. Dibya' },
            { id: 'nav-voting', tab: 'Voting' }
        ] },
        { key: 'kelahiran', label: 'Kelahiran', icon: 'fa-baby', members: [
            { id: 'nav-birth-congrats', tab: 'Ucapan Kelahiran' },
            { id: 'nav-birth-testimonials', tab: 'Testimoni' }
        ] },
        { key: 'obat', label: 'Obat', icon: 'fa-capsules', members: [
            { id: 'management-nav-kelola-obat', tab: 'Daftar Obat' },
            { id: 'management-nav-kelola-supplier', tab: 'Supplier' },
            { id: 'nav-stock-opname', tab: 'Stok Opname' },
            { id: 'nav-template-resep', tab: 'Template Resep' }
        ] },
        { key: 'aktivitas', label: 'Aktivitas', icon: 'fa-user-check', members: [
            { id: 'nav-patient-activity', tab: 'Pasien' },
            { id: 'nav-staff-activity', tab: 'Staff' },
            { id: 'nav-guest-activity', tab: 'Demo' },
            { id: 'nav-patient-demo', tab: 'Portal Pasien Dummy' }
        ] }
    ].map(family => Object.freeze({
        ...family,
        members: Object.freeze(family.members.map(member => Object.freeze(member)))
    })));

    function familyOf(navId) {
        return FAMILIES.find(family => family.members.some(member => member.id === navId)) || null;
    }

    // Members the viewer may see, in table order.
    function visibleMembers(family, isVisible) {
        return family.members.filter(member => isVisible(member.id));
    }

    // The tab to open: the last one used if still visible, else the first visible, else none.
    function pickTab(family, visibleIds, lastId) {
        if (lastId && visibleIds.includes(lastId)) return lastId;
        const first = family.members.find(member => visibleIds.includes(member.id));
        return first ? first.id : null;
    }

    function familyMode(visibleCount) {
        if (visibleCount <= 0) return 'hidden';
        return visibleCount === 1 ? 'single' : 'tabs';
    }

    const api = { FAMILIES, familyOf, visibleMembers, pickTab, familyMode };
    global.staffMenuFamilies = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
