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
    test('nav item is a doctor-only item under Obat & Tarif', () => {
        const source = html();
        expect(source).not.toContain('id="nav-private"');
        const group = source.slice(source.indexOf('<li class="nav-header">OBAT &amp; TARIF</li>'), source.indexOf('<li class="nav-header">KEUANGAN</li>'));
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
        expect(MENU_ACTIVITY_SOURCES['nav-drug-audit'])
            .toContainEqual({ table: 'batch_cost_corrections', columns: ['requested_at'] });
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

describe('Audit Obat: Rapikan Batch tab', () => {
    const fs = require('fs');
    const path = require('path');
    const base = path.join(__dirname, '../../../public');
    const fragmentHtml = () => fs.readFileSync(path.join(base, 'fragments/pages/content-drug-audit.html'), 'utf8').replace(/\r\n/g, '\n');
    const opname = () => fs.readFileSync(path.join(base, 'scripts/pages/drug-audit-opname.js'), 'utf8').replace(/\r\n/g, '\n');
    const page = () => fs.readFileSync(path.join(base, 'scripts/pages/drug-audit-page.js'), 'utf8').replace(/\r\n/g, '\n');

    test('the tab comes right after Kartu Stok and has its pane', () => {
        const f = fragmentHtml();
        const card = f.indexOf('href="#drug-audit-tab-stock-card"');
        const repair = f.indexOf('href="#drug-audit-tab-batch-repair"');
        expect(card).toBeGreaterThan(-1);
        expect(repair).toBeGreaterThan(card);
        expect(f).toMatch(/>Rapikan Batch<\/a>/);
        expect(f).toContain('id="drug-audit-tab-batch-repair"');
        expect(f).toContain('id="drug-audit-batch-repair"');
    });

    test('the module uses the doctor batch-repair routes and the exact texts', () => {
        const mod = opname();
        expect(mod).toContain('/batch-repair');
        expect(mod).toContain('`/batch-repair/${encodeURIComponent(id)}/${action}`');
        expect(mod).toContain("decideRepair(id, 'apply',");
        expect(mod).toContain("decideRepair(id, 'ignore',");
        for (const text of ['Batch sekarang', 'Batch usulan', 'Terapkan', 'Abaikan', 'blocked_reason', 'Tidak ada tanggal']) {
            expect(mod).toContain(text);
        }
    });

    test('"Terapkan" asks for confirmation saying stock does not change, and runs once', () => {
        const mod = opname();
        const decide = mod.slice(mod.indexOf('async function decideRepair'), mod.indexOf('async function applyDrugAuditBatchRepair'));
        expect(decide.length).toBeGreaterThan(0);
        // the guard and the confirmation come before the POST; the guard is released in finally
        const guard = decide.indexOf('repairBusy.has(id)');
        const confirm = decide.indexOf('window.confirm(');
        const add = decide.indexOf('repairBusy.add(id)');
        const postAt = decide.indexOf('await post(');
        expect(guard).toBeGreaterThan(-1);
        expect(confirm).toBeGreaterThan(guard);
        expect(add).toBeGreaterThan(confirm);
        expect(postAt).toBeGreaterThan(add);
        expect(decide).toMatch(/finally \{\s*repairBusy\.delete\(id\)/);
        const apply = mod.slice(mod.indexOf('async function applyDrugAuditBatchRepair'), mod.indexOf('async function ignoreDrugAuditBatchRepair'));
        expect(apply).toMatch(/Stok tidak berubah/);
    });

    test('a proposed row says new batch, or the reused batch with its escaped purchase date', () => {
        const mod = opname();
        const block = mod.slice(mod.indexOf('function repairProposedHtml('), mod.indexOf('function repairLabel('));
        expect(block).toContain("'Batch baru'");
        expect(block).toContain('Batch lama, dibeli ${escapeHtml(purchaseText(p.purchase_date))}');
    });

    test('candidate values are escaped', () => {
        const mod = opname();
        const block = mod.slice(mod.indexOf('function repairCardHtml('), mod.indexOf('async function loadDrugAuditBatchRepair'));
        expect(block.length).toBeGreaterThan(0);
        for (const field of ['c.name', 'c.code', 'c.unit', 'c.blocked_reason', 'b.batch_number', 'p.batch_number']) {
            const uses = block.split('\n').filter((line) => line.includes('${') && line.includes(field));
            for (const line of uses) expect(line).toContain('escapeHtml(' + field);
        }
    });

    test('the three handlers are exported to window and the tab loads when shown', () => {
        const p = page();
        for (const name of ['loadDrugAuditBatchRepair', 'applyDrugAuditBatchRepair', 'ignoreDrugAuditBatchRepair']) {
            expect(p).toContain(`window.${name} = ${name};`);
        }
        expect(opname()).toContain("href === '#drug-audit-tab-batch-repair'");
    });
});

describe('Audit Obat: shelf photos in the doctor views', () => {
    const fs = require('fs');
    const path = require('path');
    const base = path.join(__dirname, '../../../public');
    const mod = () => fs.readFileSync(path.join(base, 'scripts/pages/drug-audit-opname.js'), 'utf8').replace(/\r\n/g, '\n');
    const fragmentHtml = () => fs.readFileSync(path.join(base, 'fragments/pages/content-drug-audit.html'), 'utf8');

    const between = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

    test('thumbnails go through protected-media and open the photo through it', () => {
        const source = mod();
        expect(source).toMatch(/import \{[^}]*createImageCache[^}]*linkAttributes[^}]*\} from '\.\.\/protected-media\.js'/);
        const thumbs = between(source, 'function photoThumbsHtml(', '\n}\n');
        expect(thumbs).toMatch(/photoThumbs\.imageAttributes\(photo\.url\)/);
        // fetched thumbnails are kept per page and reused when the lists redraw; freed when the page opens again,
        // never on a tab reload (the approvals list shares them)
        expect(source).toMatch(/^const photoThumbs = createImageCache\(\);$/m);
        expect(between(source, 'export function resetOpnameState(', '\n}\n')).toContain('photoThumbs.clear()');
        expect(between(source, 'async function loadDrugAuditOpname(', '\n}\n')).not.toContain('photoThumbs.clear()');
        expect(thumbs).toMatch(/linkAttributes\(photo\.url\)/);
        expect(thumbs).toMatch(/formatWhen\(photo\.uploaded_at\)/);
        expect(thumbs).toContain('escapeHtml(');
        expect(source).not.toMatch(/(?:src|href)="\$\{/);
    });

    test('approvals, session detail and Rapikan Batch show the photos', () => {
        const source = mod();
        expect(between(source, 'export function renderOpnameRequestInfo(', 'export function renderOpnameRequestActions(')).toContain('photoThumbsHtml(r.photos)');
        expect(between(source, 'function detailRowHtml(', 'function detailHtml(')).toContain('photoThumbsHtml(item.photos)');
        expect(between(source, 'function repairCardHtml(', 'function renderRepairList(')).toContain('photoThumbsHtml(c.photos)');
    });

    test('photo styles exist and use no vh unit', () => {
        const styles = (fragmentHtml().match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
        expect(styles).toContain('.drug-audit-photos');
        expect(styles).not.toMatch(/\d+vh\b/);
    });
});
