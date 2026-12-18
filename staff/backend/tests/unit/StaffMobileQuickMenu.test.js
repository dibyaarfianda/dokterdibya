const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(items = [], { groups = true, families = null } = {}) {
    const document = { addEventListener() {}, querySelectorAll: () => items, getElementById: () => null };
    const window = { addEventListener() {}, document };
    if (families) window.staffMenuFamilies = families;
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
    expect(menu.catalog({ id: 'staff', navigation: [], permissions: [] }).map(item => item.key)).toEqual(['profile']);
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

const familyApi = (visible, opened = []) => {
    const real = require('../../../public/scripts/shell/menu-families.js');
    return { FAMILIES: real.FAMILIES, familyOf: real.familyOf, familyMode: real.familyMode,
        visibleMemberIds: key => visible[key] || [], open: key => opened.push(key) };
};
const chatItems = () => [nav('nav-tanya-dokter', 'Tanya Dokter', { header: 'PERCAKAPAN' }),
    nav('nav-community-chat', 'Chat Komunitas', { header: 'PERCAKAPAN' }), nav('nav-staff-payroll', 'Gajian', { sidebarGroup: 'keuangan' })];

test('two visible Percakapan members give one Percakapan entry with both navIds', () => {
    const opened = [];
    const menu = load(chatItems(), { families: familyApi({ percakapan: ['nav-tanya-dokter', 'nav-community-chat'] }, opened) });
    const entries = menu.groupedMoreItems([], doctor).flatMap(section => section.items);
    const family = entries.filter(item => item.key === 'family:percakapan');
    expect(family).toHaveLength(1);
    expect(family[0]).toMatchObject({ text: 'Percakapan', iconClass: 'fas fa-comments', icon: 'fa-comments', group: 'percakapan',
        navIds: ['nav-tanya-dokter', 'nav-community-chat'] });
    family[0].run();
    expect(opened).toEqual(['percakapan']);
    expect(entries.map(item => item.navId)).not.toContain('nav-tanya-dokter');
});

test('a quick-menu member still leaves its family entry', () => {
    const menu = load(chatItems(), { families: familyApi({ percakapan: ['nav-tanya-dokter', 'nav-community-chat'] }) });
    const entries = menu.groupedMoreItems(['tanya'], doctor).flatMap(section => section.items);
    const family = entries.find(item => item.key === 'family:percakapan');
    expect(family.navIds).toEqual(['nav-tanya-dokter', 'nav-community-chat']);
    expect(entries.map(item => item.key)).not.toContain('community');
});

test('a single-member family stays a page entry', () => {
    const menu = load(chatItems(), { families: familyApi({ percakapan: ['nav-community-chat'] }) });
    let entries = menu.groupedMoreItems([], doctor).flatMap(section => section.items);
    expect(entries.map(item => item.key)).toContain('community');
    expect(entries.map(item => item.key)).not.toContain('family:percakapan');
    entries = menu.groupedMoreItems(['community'], doctor).flatMap(section => section.items);
    expect(entries.map(item => item.key)).not.toContain('community');
});

test('editor catalog still lists single pages', () => {
    const menu = load(chatItems(), { families: familyApi({ percakapan: ['nav-tanya-dokter', 'nav-community-chat'] }) });
    const keys = menu.catalog(doctor).map(item => item.key);
    expect(keys).toEqual(expect.arrayContaining(['tanya', 'community']));
    expect(keys.some(key => key.startsWith('family:'))).toBe(false);
});

test('a member nested in a family on the phone sidebar gets its header group', () => {
    const header = { classList: { contains: name => name === 'nav-header' }, textContent: 'PERCAKAPAN', previousElementSibling: null };
    const familyLi = { classList: { contains: name => name === 'staff-menu-family' }, previousElementSibling: header };
    const member = nav('nav-community-chat', 'Chat Komunitas');
    member.closest = selector => selector === '.staff-menu-family' ? familyLi : null;
    const menu = load([member]);
    expect(menu.catalog(doctor).find(item => item.navId === 'nav-community-chat').group).toBe('percakapan');
});
