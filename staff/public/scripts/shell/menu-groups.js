(function installStaffMenuGroups(global) {
    'use strict';

    // One grouping for the sidebar, the compact sidebar and the phone "Lainnya" sheet.
    // `header` is the text of the matching <li class="nav-header"> in index-adminlte.html.
    const GROUPS = Object.freeze([
        { key: 'klinik', label: 'Klinik & Jadwal', header: 'KLINIK & JADWAL', icon: 'fa-calendar-alt' },
        { key: 'pasien', label: 'Pasien', header: 'PASIEN', icon: 'fa-users' },
        { key: 'percakapan', label: 'Percakapan', header: 'PERCAKAPAN', icon: 'fa-comments' },
        { key: 'konten', label: 'Konten Portal', header: 'KONTEN PORTAL', icon: 'fa-book-open' },
        { key: 'obat', label: 'Obat & Tarif', header: 'OBAT & TARIF', icon: 'fa-capsules' },
        { key: 'keuangan', label: 'Keuangan', header: 'KEUANGAN', icon: 'fa-wallet' },
        { key: 'tim', label: 'Tim', header: 'TIM', icon: 'fa-user-friends' },
        { key: 'sistem', label: 'Monitoring & Sistem', header: 'MONITORING & SISTEM', icon: 'fa-chart-line' }
    ].map(group => Object.freeze(group)));

    function groupKeyForHeader(text) {
        const wanted = String(text == null ? '' : text).trim().toLowerCase();
        const group = GROUPS.find(item => item.header.toLowerCase() === wanted);
        return group ? group.key : null;
    }

    const api = { GROUPS, groupKeyForHeader };
    global.staffMenuGroups = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
