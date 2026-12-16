const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');

function read(...parts) {
    return fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
}

const html = () => read('staff', 'public', 'index-adminlte.html');
const fragment = () => read('staff', 'public', 'fragments', 'pages', 'content-drug-audit.html');
const moduleSource = () => read('staff', 'public', 'scripts', 'pages', 'drug-audit-page.js');

describe('Audit Obat page shell', () => {
    test('nav item lives inside the doctor-only Private group', () => {
        const source = html();
        const group = source.slice(source.indexOf('id="nav-private"'), source.indexOf('<!-- MONITORING -->'));
        expect(group).toMatch(/<li[^>]*id="nav-drug-audit"/);
        expect(group).toMatch(/<li[^>]*class="[^"]*doctor-role-only[^"]*"[^>]*id="nav-drug-audit"/);
        expect(group).toContain('data-staff-call="showDrugAuditPage"');
    });

    test('container, descriptor, loader and navigation are wired', () => {
        const source = html();
        expect(source).toMatch(/id="content-drug-audit"[^>]+data-page-fragment="\/staff\/public\/fragments\/pages\/content-drug-audit\.html"/);
        const hide = source.slice(source.indexOf('function _scHideAllStaffPages()'), source.indexOf('async function showStaffPointsPage()'));
        expect(hide).toContain("'content-drug-audit'");
        const descriptors = read('staff', 'public', 'scripts', 'shell', 'page-descriptors.js');
        expect(descriptors).toContain("['drug-audit', 'content-drug-audit', 'nav-drug-audit', 'Audit Obat']");
        const loader = read('staff', 'public', 'scripts', 'shell', 'feature-loader.js');
        expect(loader).toContain('drugAudit');
        expect(loader).toContain('../pages/drug-audit-page.js?v=');
        const main = read('staff', 'public', 'scripts', 'main.js');
        expect(main).toContain("'nav-drug-audit'");
        expect(main).toContain("grab('content-drug-audit')");
        expect(main).toContain('window.showDrugAuditPage = showDrugAuditPage');
    });

    test('every onclick handler is exported', () => {
        const mod = moduleSource();
        const names = new Set();
        for (const source of [fragment(), mod]) {
            for (const attr of source.match(/onclick="[^"]*"/g) || []) {
                for (const m of attr.matchAll(/window\.([A-Za-z]+)\(/g)) names.add(m[1]);
            }
        }
        expect(names.size).toBeGreaterThan(0);
        for (const name of names) {
            expect(mod).toContain(`window.${name} =`);
        }
    });

    test('module follows token, date and layout rules', () => {
        const mod = moduleSource();
        expect(mod).toContain('getAuthToken()');
        expect(mod).not.toContain('localStorage.getItem(');
        expect(mod).not.toContain('toISOString');
        expect(mod).not.toContain('Setujui semua');
        expect(mod).not.toContain('approve-all');
        const styles = (fragment().match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
        expect(styles).not.toMatch(/\d+vh\b/);
    });

    test('menu source and navigation permission exist', () => {
        const { MENU_ACTIVITY_SOURCES } = require('../../config/menu-activity-sources');
        const { STAFF_NAVIGATION_MAP } = require('../../config/accessControlRegistry');
        expect(MENU_ACTIVITY_SOURCES['nav-drug-audit']).toBeDefined();
        expect(STAFF_NAVIGATION_MAP['nav-drug-audit']).toBe('drug_audit.view');
    });

    test('deleted obat requests get a fallback label', () => {
        expect(moduleSource()).toContain('Obat terhapus (#');
    });

    test('bulk approve confirms and guards against double runs', () => {
        const mod = moduleSource();
        expect(mod).toContain('penyesuaian terpilih (total');
        expect(mod).toContain('drug-audit-bulk-approve');
        expect(fragment()).toContain('id="drug-audit-bulk-approve"');
        const start = mod.indexOf('async function approveSelectedDrugAuditRequests');
        const end = mod.indexOf('function renderReconRow');
        expect(mod.slice(start, end)).toMatch(/\bfinally\b/);
    });

    describe('opname and stock card tabs', () => {
        const opnameSource = () => read('staff', 'public', 'scripts', 'pages', 'drug-audit-opname.js');
        const WINDOW_FUNCTIONS = ['loadDrugAuditOpname', 'createDrugAuditSpot', 'openDrugAuditFullDialog',
            'openDrugAuditDoctorDialog', 'cancelDrugAuditSession', 'openDrugAuditSession', 'setDrugAuditBaseline',
            'countDrugAuditSession', 'recountDrugAuditRequest', 'loadDrugAuditStockCard'];

        test('fragment has the opname and stock card tabs', () => {
            const source = fragment();
            expect(source).toContain('id="drug-audit-tab-opname"');
            expect(source).toContain('id="drug-audit-tab-stock-card"');
            expect(source).toContain('href="#drug-audit-tab-opname"');
            expect(source).toContain('href="#drug-audit-tab-stock-card"');
        });

        test('every interface function is exported to window by the module and imported by the page', () => {
            const mod = opnameSource();
            const page = moduleSource();
            for (const name of WINDOW_FUNCTIONS) {
                expect(mod).toMatch(new RegExp(`\\b${name}\\b`));
                expect(page).toContain(`window.${name} = ${name};`);
            }
            expect(page).toMatch(/from '\.\/drug-audit-opname\.js/);
        });

        test('every onclick in the opname module and fragment is exported', () => {
            const mod = opnameSource();
            const names = new Set();
            for (const source of [fragment(), mod, moduleSource()]) {
                for (const attr of source.match(/onclick="[^"]*"/g) || []) {
                    for (const m of attr.matchAll(/window\.([A-Za-z]+)\(/g)) names.add(m[1]);
                }
            }
            for (const name of names) {
                expect(moduleSource()).toContain(`window.${name} =`);
            }
        });

        test('drug names and server text are escaped, never raw in a template', () => {
            const mod = opnameSource();
            expect(mod).toContain('escapeHtml');
            expect(mod).not.toMatch(/\$\{\s*(r|row|item|s|session|c|m|req)\.(name|code|note|counted_by_name|created_by_name)\s*\}/);
        });

        test('no vh unit, no toISOString, no localized time options, token helper only', () => {
            const mod = opnameSource();
            expect(mod).not.toMatch(/\d+vh\b/);
            expect(mod).not.toContain('toISOString');
            expect(mod).not.toMatch(/toLocale(Date|Time)?String\([^)]*(hour|minute)/);
            expect(mod).not.toContain('localStorage');
            const styles = (fragment().match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
            expect(styles).not.toMatch(/\d+vh\b/);
        });

        test('stock-changing actions ask for confirmation', () => {
            const mod = opnameSource();
            for (const fn of ['cancelDrugAuditSession', 'setDrugAuditBaseline', 'recountDrugAuditRequest', 'createDrugAuditSpot', 'openDrugAuditFullDialog']) {
                const start = mod.indexOf(`async function ${fn}`) >= 0 ? mod.indexOf(`async function ${fn}`) : mod.indexOf(`function ${fn}`);
                expect(start).toBeGreaterThanOrEqual(0);
            }
            expect(mod).toContain('window.confirm(');
            expect(mod).toContain('Belum ada baseline');
            expect(mod).toContain('Cek acak minggu ini belum dibuat');
            expect(mod).toContain('Tidak terverifikasi (belum ada baseline)');
            expect(mod).toContain('Hasil staf tidak sesuai');
        });

        test('approvals show opname details, recount, bill warning and other pending', () => {
            const all = opnameSource() + moduleSource();
            expect(all).toContain('Opname sesi #');
            expect(all).toContain('Hitung ulang');
            expect(all).toContain('Selisih bisa berasal dari sana.');
            expect(all).toContain('Kemungkinan belum ditagih lunas');
            expect(all).toContain('Ada pengajuan lain untuk obat ini');
        });

        test('reconciliation uses expected stock and a baseline banner only when baseline is null', () => {
            expect(fragment()).toContain('Stok seharusnya');
            const mod = moduleSource();
            expect(opnameSource()).toContain('expected_stock');
            expect(mod).toContain('reconExpectedCell');
            expect(mod).toMatch(/d\.baseline\s*===\s*null/);
        });

        test('the doctor counts through the shared staff count module with the doctor route', () => {
            const mod = opnameSource();
            expect(mod).toContain('startDoctorStockCount');
            expect(mod).toContain('/api/drug-audit/opname');
            expect(read('staff', 'public', 'scripts', 'pages', 'stock-opname-page.js')).toContain('export async function startDoctorStockCount');
        });

        test('one instance of stock-opname-page.js: loaded through the feature loader, never imported here', () => {
            const mod = opnameSource();
            expect(mod).not.toMatch(/import[\s\S]{0,200}?stock-opname-page\.js/);
            expect(mod).not.toContain('stock-opname-page.js');
            expect(mod).toContain("ensureStaffFeature('stockOpname')");
            expect(mod).toContain('window.startDoctorStockCount');
            expect(mod).toContain('window.endDoctorStockCount');
            const page = read('staff', 'public', 'scripts', 'pages', 'stock-opname-page.js');
            expect(page).toContain('window.startDoctorStockCount = startDoctorStockCount;');
            expect(page).toContain('window.endDoctorStockCount = endDoctorStockCount;');
        });

        test('listeners bind once per element, tab is marked stale after decisions, deadline is checked, ctx resets', () => {
            const mod = opnameSource();
            expect(mod).toContain('WeakSet');
            expect(mod).not.toContain('boundPickers');
            expect(mod).toContain('Batas waktu harus setelah sekarang');
            expect(mod).toContain('export function markOpnameStale');
            expect(mod).toContain('endDoctorStockCount');
            expect(moduleSource()).toMatch(/if \(res\.ok\) markOpnameStale\(\)/);
            expect(read('staff', 'public', 'scripts', 'pages', 'stock-opname-page.js')).toContain('export function endDoctorStockCount');
            expect(mod).not.toContain('r.requested_at');
        });

        test('index-adminlte.html has no opname markup (byte budget)', () => {
            expect(html()).not.toContain('drug-audit-tab-opname');
        });
    });
});
