const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(items = [], { groups = true } = {}) {
    const document = { addEventListener() {}, querySelectorAll: () => items, getElementById: () => null };
    const window = { addEventListener() {}, document };
    const groupsFile = path.resolve(__dirname, '../../../public/scripts/shell/menu-groups.js');
    if (groups && fs.existsSync(groupsFile)) vm.runInNewContext(fs.readFileSync(groupsFile, 'utf8'), { window, document });
    const file = path.resolve(__dirname, '../../../public/scripts/shell/mobile-quick-menu.js');
    if (fs.existsSync(file)) vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document });
    return window.staffMobileQuickMenu;
}

test('quick menus expose a selectable catalog and editor independently of the fixed More button', () => {
    const menu = load();
    expect(menu).toBeDefined();
    expect(typeof menu.openEditor).toBe('function');
    expect(typeof menu.render).toBe('function');
});

function nav(id, text, { group = false, hidden = false, sidebarGroup = null, header = null } = {}) {
    const label = { childNodes: [{ nodeType: 3, textContent: text }] };
    const link = { querySelector: selector => selector === 'p' ? label : { classList: ['fas', 'fa-tachometer-alt'] }, getAttribute: () => null };
    return { id, style: { display: hidden ? 'none' : '' }, classList: { contains: () => group }, querySelector: () => link,
        closest: selector => selector === '.staff-compact-group' && sidebarGroup ? { dataset: { group: sidebarGroup } } : null,
        previousElementSibling: header ? { classList: { contains: name => name === 'nav-header' }, textContent: header } : null };
}

test('catalog excludes structural tree groups and retains original mobile labels and icons', () => {
    const menu = load([nav('nav-tree', 'Tree', { group: true }), nav('nav-dashboard', 'Dashboard'),
        nav('nav-kelola-pasien', 'Kelola Pasien'), nav('nav-hidden', 'Tersembunyi', { hidden: true })]);
    const items = menu.catalog({ id: 'doctor', is_doctor_protected: true });
    expect(items.map(item => item.key)).toEqual(['dashboard', 'pasien', 'laboratorium', 'profile']);
    expect(items[0].iconClass).toBe('fas fa-home');
    expect(items[1].text).toBe('Pasien');
});

test('catalog preserves Lab without a sidebar node and follows granted account permissions', () => {
    const menu = load([nav('nav-community-chat', 'Chat Komunitas'), nav('nav-tanya-dokter', 'Tanya Dokter')]);
    expect(menu.catalog({ id: 'staff', navigation: ['nav-community-chat'], permissions: ['lab_exam.view'] }).map(item => item.key))
        .toEqual(['community', 'laboratorium', 'profile']);
    expect(menu.catalog({ id: 'staff', navigation: [], permissions: [] }).map(item => item.key)).toEqual(['laboratorium', 'profile']);
});

test('selection caps at five and rejects duplicates, More, and unknown entries', () => {
    const menu = load();
    expect(menu).toBeDefined();
    const available = ['dashboard', 'klinik', 'docboard', 'pasien', 'tanya', 'community'].map(key => ({ key }));
    expect(menu.normalize(['community', 'more', 'community', 'missing', 'tanya', 'pasien', 'docboard', 'klinik', 'dashboard'], available))
        .toEqual(['community', 'tanya', 'pasien', 'docboard', 'klinik']);
    expect(menu.normalize([], available)).toEqual([]);
});

test('saved selection never restores revoked menu access', () => {
    const menu = load();
    expect(menu).toBeDefined();
    expect(menu.normalize(['community', 'tanya'], [{ key: 'tanya' }])).toEqual(['tanya']);
});

test('quick menu preferences are isolated by verified account', () => {
    const menu = load();
    expect(menu).toBeDefined();
    expect(menu.storageKey({ id: 'a' })).not.toBe(menu.storageKey({ id: 'b' }));
});

const doctor = { id: 'doctor', is_doctor_protected: true };
const items = () => [nav('nav-pengumuman', 'Pengumuman', { sidebarGroup: 'percakapan' }),
    nav('nav-staff-payroll', 'Gajian', { sidebarGroup: 'keuangan' }),
    nav('nav-kelola-pasien', 'Kelola Pasien', { sidebarGroup: 'pasien' })];

test('groupedMoreItems follows the group order and skips quick-menu items', () => {
    const menu = load(items());
    const sections = menu.groupedMoreItems(['pasien'], doctor);
    expect(sections.map(section => section.key)).toEqual(['percakapan', 'keuangan', null]);
    expect(sections.flatMap(section => section.items.map(item => item.key))).not.toContain('pasien');
    expect(sections[0].label).toBe('Percakapan');
    expect(sections[2].label).toBe('');
    expect(sections[2].items.map(item => item.key)).toEqual(['laboratorium', 'profile']);
});

test('group comes from the preceding sidebar header when the item is not in a compact group', () => {
    const menu = load([nav('nav-pengumuman', 'Pengumuman', { header: 'PERCAKAPAN' })]);
    expect(menu.catalog(doctor).find(item => item.navId === 'nav-pengumuman').group).toBe('percakapan');
    expect(menu.catalog(doctor).find(item => item.key === 'profile').group).toBeNull();
});

test('without staffMenuGroups the sheet falls back to one flat section', () => {
    const menu = load(items(), { groups: false });
    const sections = menu.groupedMoreItems(['pasien'], doctor);
    expect(sections).toHaveLength(1);
    expect(sections[0].key).toBeNull();
    expect(sections[0].items.map(item => item.key)).toEqual(['nav-pengumuman', 'nav-staff-payroll', 'laboratorium', 'profile']);
});
