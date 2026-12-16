const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');

function read(...parts) {
    return fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
}

const html = () => read('staff', 'public', 'index-adminlte.html');
const fragment = () => read('staff', 'public', 'fragments', 'pages', 'content-stock-opname.html');
const pageSource = () => read('staff', 'public', 'scripts', 'pages', 'stock-opname-page.js');
const navSource = () => read('staff', 'public', 'scripts', 'shell', 'stock-opname-nav.js');

describe('Stok Opname staff page shell', () => {
    test('index-adminlte.html carries no stock opname markup (byte budget)', () => {
        expect(html()).not.toContain('nav-stock-opname');
        expect(html()).not.toContain('content-stock-opname');
    });

    test('fragment never mentions system stock or differences and uses no vh unit', () => {
        const source = fragment();
        expect(source).not.toMatch(/stok sistem/i);
        expect(source).not.toMatch(/selisih/i);
        const styles = (source.match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
        expect(styles).not.toMatch(/\d+vh\b/);
        expect(styles).toContain('#content-stock-opname');
        expect(source).toContain('Isi langsung setelah menghitung tiap obat. Jangan menunda input sampai semua selesai.');
        expect(source).toContain('Kirim hitungan');
    });

    test('page module exports the five functions, uses the token helper and only the staff API', () => {
        const mod = pageSource();
        for (const name of ['initStockOpnamePage', 'openStockOpnameSession', 'saveStockOpnameItem',
            'markStockOpnameNotFound', 'submitStockOpnameSession']) {
            expect(mod).toContain(`window.${name} =`);
        }
        expect(mod).toContain('getAuthToken()');
        expect(mod).not.toContain('localStorage');
        expect(mod).not.toContain('toISOString');
        expect(mod).not.toContain('/api/drug-audit');
        expect(mod).toContain('/api/stock-opname');
        expect(mod).toContain('Kirim hitungan? Setelah dikirim tidak bisa diubah.');
        expect(mod).toContain('Tersimpan');
        expect(mod).toContain('Tidak ada hitungan yang perlu dikerjakan.');
        expect(mod).toContain('window.DibyaDateTime');
    });

    test('page module never reads system quantities from a response', () => {
        const mod = pageSource();
        for (const forbidden of ['system_qty', 'anchor_movement', 'pending_bill', 'draft_sale', 'quantity_delta', '.stock']) {
            expect(mod).not.toContain(forbidden);
        }
    });

    test('every server text is escaped before it goes into markup', () => {
        const mod = pageSource();
        expect(mod).toContain('function escapeHtml');
        for (const field of ['item.name', 'item.code', 'item.unit', 'item.note']) {
            const uses = mod.split('\n').filter(line => line.includes('${') && line.includes(field));
            for (const line of uses) expect(line).toContain('escapeHtml(' + field);
        }
    });

    test('count input accepts only whole numbers up to 1000000', () => {
        const mod = pageSource();
        expect(mod).toContain('inputmode="numeric"');
        expect(mod).toContain('1000000');

    });

    test('nav module injects the item after kelola obat, behind the permission, idempotently', () => {
        const nav = navSource();
        expect(nav).toContain("hasAccountPermission('stock_opname.count')");
        expect(nav).toContain('management-nav-kelola-obat');
        expect(nav).toContain('nav-stock-opname');
        expect(nav).toContain('content-stock-opname');
        expect(nav).toContain("'data-page-fragment', FRAGMENT");
        expect(nav).toContain('/staff/public/fragments/pages/content-stock-opname.html');
        expect(nav).toContain('Stok Opname');
        expect(nav).toContain('getElementById(NAV_ID)');
        expect(nav).toContain('window.showStockOpnamePage =');
        expect(nav).toContain("ensureRegisteredPage") ;
        expect(nav).toContain("ensureStaffFeature('stockOpname')");
        expect(nav).toContain('window.initStockOpnamePage');
        expect(nav).toContain('export function initStockOpnameNav');
    });

    test('nav item survives the compact sidebar rebuilding the nav (attach/detach)', () => {
        const nav = navSource();
        expect(nav).toContain('new MutationObserver(');
        expect(nav).toMatch(/\.observe\([^)]*\{\s*childList: true, subtree: true\s*\}\)/);
        expect(nav).toContain(".main-sidebar .nav-sidebar");
        // debounced re-sync, guarded against the observer's own insert of the item
        expect(nav).toMatch(/setTimeout\(/);
        expect(nav).toMatch(/every\(\(node\) => node === navItem\)/);
        // the same element is put back (keeps its dot and active state)
        const ensure = nav.slice(nav.indexOf('function ensureNavItem'), nav.indexOf('function removeNavItem'));
        expect(ensure).toMatch(/if \(!navItem\)/);
        expect(nav).toMatch(/addEventListener\('page:changed', \(\) => sync\(\)\)/);
        // compact-sidebar.js is not edited for this
        expect(read('staff', 'public', 'scripts', 'shell', 'compact-sidebar.js')).not.toContain('stock-opname');
    });

    test('shell wiring: bootstrap, descriptor, feature loader', () => {
        const bootstrap = read('staff', 'public', 'scripts', 'shell', 'bootstrap.js');
        expect(bootstrap).toContain("import('./stock-opname-nav.js').then(module => module.initStockOpnameNav())");
        const descriptors = read('staff', 'public', 'scripts', 'shell', 'page-descriptors.js');
        expect(descriptors).toContain("['stock-opname', 'content-stock-opname', 'nav-stock-opname', 'Stok Opname']");
        const loader = read('staff', 'public', 'scripts', 'shell', 'feature-loader.js');
        expect(loader).toContain('stockOpname');
        expect(loader).toContain('../pages/stock-opname-page.js?v=');
    });

    test('navigation permission is already registered', () => {
        const { STAFF_NAVIGATION_MAP } = require('../../config/accessControlRegistry');
        expect(STAFF_NAVIGATION_MAP['nav-stock-opname']).toBe('stock_opname.count');
    });

    test('content container is registered in the shell hide mechanism and re-registered after injection', () => {
        const main = read('staff', 'public', 'scripts', 'main.js');
        expect(main).toContain("pages.stockOpname = grab('content-stock-opname');");
        const nav = navSource();
        expect(nav).toContain('window.initPages');
        expect(main).toContain('window.initPages = initPages');
        const ensure = nav.slice(nav.indexOf('function ensureContainer'), nav.indexOf('function ensureNavItem'));
        expect(ensure).toContain('window.initPages?.()');
        expect(nav).toContain("addEventListener('page:changed'");
    });

    test('non-digit input is never stripped or sent; a message is shown and the text is kept', () => {
        const mod = pageSource();
        expect(mod).not.toContain("replace(/\\D/g");
        expect(mod).toContain('Isi dengan bilangan bulat 0 sampai 1.000.000');
        expect(mod).toMatch(/\^\(0\|\[1-9\]\\d\*\)\$/);
    });

    test('recount label comes from is_recount, not from the item count', () => {
        const mod = pageSource();
        expect(mod).toContain('is_recount');
        expect(mod).not.toMatch(/item_count\) === 1/);
    });

    test('"Kirim" waits for every in-flight item save before posting submit', () => {
        const mod = pageSource();
        expect(mod).toContain('pendingSaves');
        const put = mod.slice(mod.indexOf('function putItem('), mod.indexOf('export async function saveStockOpnameItem'));
        expect(put).toMatch(/pendingSaves\.add\(/);
        expect(put).toMatch(/pendingSaves\.delete\(/);
        const submit = mod.slice(mod.indexOf('export async function submitStockOpnameSession'), mod.indexOf('function bind()'));
        const wait = submit.search(/await waitForPendingSaves\(\)/);
        const post = submit.indexOf("method: 'POST'");
        expect(wait).toBeGreaterThan(-1);
        expect(post).toBeGreaterThan(wait);
        const helper = mod.slice(mod.indexOf('async function waitForPendingSaves'));
        expect(helper).toMatch(/while \(pendingSaves\.size > 0\)[\s\S]*Promise\.allSettled/);
    });

    test('"Kirim" is not posted when a save failed, a card shows an error, or a typed value is not saved', () => {
        const mod = pageSource();
        const message = 'Ada hitungan yang belum tersimpan. Periksa obat yang bertanda merah lalu kirim lagi.';
        expect(mod).toContain(message);

        // every save reports success or failure, a network error included
        const send = mod.slice(mod.indexOf('async function sendItem('), mod.indexOf('function putItem('));
        expect(send).toMatch(/try \{[\s\S]*opnameFetch\([\s\S]*\} catch/);
        expect(send).toMatch(/return false;/);
        expect(send).toMatch(/return true;/);
        const helper = mod.slice(mod.indexOf('async function waitForPendingSaves'), mod.indexOf('export async function submitStockOpnameSession'));
        expect(helper).toMatch(/r\.status !== 'fulfilled' \|\| r\.value !== true/);
        expect(helper).toMatch(/return allSaved;/);

        // unsaved = a save error on the card, or typed count/note text that differs from the saved value
        const unsaved = mod.slice(mod.indexOf('function unsavedItemIds('));
        expect(unsaved).toMatch(/rowState\.get\(/);
        expect(unsaved).toMatch(/qtyDrafts\.has\(/);
        expect(unsaved).toMatch(/noteDrafts\.has\(/);

        // the guard sits between the wait and the POST, and it returns before the POST
        const submit = mod.slice(mod.indexOf('export async function submitStockOpnameSession'), mod.indexOf('function bind()'));
        const wait = submit.search(/const allSaved = await waitForPendingSaves\(\)/);
        const check = submit.indexOf('unsavedItemIds()');
        const guard = submit.search(/if \(!allSaved \|\| blocked\.length > 0\) \{[\s\S]*?UNSAVED_MESSAGE[\s\S]*?return;/);
        const post = submit.indexOf("method: 'POST'");
        expect(wait).toBeGreaterThan(-1);
        expect(check).toBeGreaterThan(wait);
        expect(guard).toBeGreaterThan(wait);
        expect(post).toBeGreaterThan(guard);
        // the first such card is shown (red) and scrolled to
        expect(submit).toMatch(/markUnsaved\(blocked\)/);
        expect(mod.slice(mod.indexOf('function markUnsaved('))).toMatch(/scrollIntoView\(/);
        // emptying the box restores the saved count and drops the empty draft
        const save = mod.slice(mod.indexOf('export async function saveStockOpnameItem'), mod.indexOf('export async function markStockOpnameNotFound'));
        expect(save).toMatch(/input\.value = String\(item\.counted_qty\);[\s\S]*qtyDrafts\.delete\(item\.id\)/);
    });

    test('unsaved note text is kept in memory and restored on re-render', () => {
        const mod = pageSource();
        expect(mod).toContain('noteDrafts');
        expect(mod).toMatch(/noteDrafts\.set\(/);
        expect(mod).toMatch(/noteDrafts\.get\(/);
    });
});

describe('stock opname page: title and doctor hint', () => {
    const fs = require('fs');
    const path = require('path');
    const base = path.join(__dirname, '../../../public');
    const fragmentHtml = fs.readFileSync(path.join(base, 'fragments/pages/content-stock-opname.html'), 'utf8');
    const source = fs.readFileSync(path.join(base, 'scripts/pages/stock-opname-page.js'), 'utf8');

    test('the page has a title and a hidden hint that points the doctor to Audit Obat', () => {
        expect(fragmentHtml).toContain('<h2 class="so-title">Stok Opname</h2>');
        expect(fragmentHtml).toMatch(/id="so-doctor-hint" class="so-hint d-none"/);
        expect(fragmentHtml).toContain('id="so-open-audit"');
    });

    test('the hint is shown only to the doctor and opens the Opname tab', () => {
        expect(source).toContain("import { isSuperadminUser } from '../role-constants.js'");
        expect(source).toMatch(/classList\.toggle\('d-none', !isSuperadminUser\(user\)\)/);
        expect(source).toContain("'#drug-audit-tab-opname-link'");
        expect(source).not.toMatch(/role === '/);
    });
});

describe('stock opname page: split by expiry (Rapikan Batch)', () => {
    const fs = require('fs');
    const path = require('path');
    const base = path.join(__dirname, '../../../public');
    const source = () => fs.readFileSync(path.join(base, 'scripts/pages/stock-opname-page.js'), 'utf8').replace(/\r\n/g, '\n');
    const fragmentHtml = () => fs.readFileSync(path.join(base, 'fragments/pages/content-stock-opname.html'), 'utf8');
    const auditFragment = () => fs.readFileSync(path.join(base, 'fragments/pages/content-drug-audit.html'), 'utf8');

    test('the card carries the exact split texts and a month input', () => {
        const mod = source();
        for (const text of ['Rincian per kedaluwarsa', 'Catat per tanggal kedaluwarsa', 'Tidak ada tanggal',
            'Jumlah rincian harus sama dengan jumlah hitungan.', '+ Tambah baris']) {
            expect(mod).toContain(text);
        }
        expect(mod).toContain('type="month"');
        expect(mod).toContain('needs_expiry_split');
        expect(mod).toContain('expiry_split');
        expect(mod).toMatch(/\^\\d\{4\}-\(0\[1-9\]\|1\[0-2\]\)\$/);
    });

    test('the split rows are compared only with the typed count, never with a system number', () => {
        const mod = source();
        const check = mod.slice(mod.indexOf('function splitProblem('), mod.indexOf('function splitPayload('));
        expect(check.length).toBeGreaterThan(0);
        expect(check).toContain('SPLIT_SUM_MESSAGE');
        expect(check).not.toMatch(/system|stock|difference/i);
    });

    test('every count PUT carries expiry_split and a mismatch is never sent', () => {
        const mod = source();
        const save = mod.slice(mod.indexOf('export async function saveStockOpnameItem'), mod.indexOf('export async function markStockOpnameNotFound'));
        const problem = save.indexOf('splitProblem(');
        const put = save.indexOf('putItem(');
        expect(problem).toBeGreaterThan(-1);
        expect(put).toBeGreaterThan(problem);
        expect(save).toMatch(/expiry_split: splitPayload\(/);
        const notFound = mod.slice(mod.indexOf('export async function markStockOpnameNotFound'), mod.indexOf('export async function openStockOpnameSession'));
        expect(notFound).toContain('expiry_split: []');
        expect(notFound).toContain('SPLIT_SUM_MESSAGE');
    });

    test('split drafts survive re-render and block "Kirim" while unsaved', () => {
        const mod = source();
        expect(mod).toContain('splitDrafts');
        expect(mod).toMatch(/splitDrafts\.get\(/);
        expect(mod).toMatch(/splitDrafts\.set\(/);
        const unsaved = mod.slice(mod.indexOf('function unsavedItemIds('), mod.indexOf('function markUnsaved('));
        expect(unsaved).toMatch(/splitKey\(/);
        const open = mod.slice(mod.indexOf('export async function openStockOpnameSession'), mod.indexOf('async function waitForPendingSaves'));
        expect(open).toMatch(/splitDrafts\.clear\(\)/);
    });

    test('split values are escaped in markup', () => {
        const mod = source();
        const rows = mod.slice(mod.indexOf('function splitRowHtml('), mod.indexOf('function splitHtml('));
        for (const field of ['row.qty', 'row.month', 'row.batch']) {
            expect(rows).toContain('escapeHtml(' + field);
        }
    });

    test('styles for the split exist on the staff page and in the doctor count modal, no vh unit', () => {
        expect(fragmentHtml()).toContain('#content-stock-opname .so-split');
        expect(auditFragment()).toContain('#drug-audit-count-modal .so-split');
        for (const f of [fragmentHtml(), auditFragment()]) {
            const styles = (f.match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
            expect(styles).not.toMatch(/\d+vh\b/);
        }
    });
});

describe('stock opname page: shelf photos', () => {
    const fs = require('fs');
    const path = require('path');
    const base = path.join(__dirname, '../../../public');
    const source = () => fs.readFileSync(path.join(base, 'scripts/pages/stock-opname-page.js'), 'utf8').replace(/\r\n/g, '\n');
    const fragmentHtml = () => fs.readFileSync(path.join(base, 'fragments/pages/content-stock-opname.html'), 'utf8');
    const auditFragment = () => fs.readFileSync(path.join(base, 'fragments/pages/content-drug-audit.html'), 'utf8');

    test('the card carries the exact photo texts and a camera input for the three accepted types', () => {
        const mod = source();
        for (const text of ['Foto rak', 'Foto rak wajib sebelum menyimpan hitungan.', 'Coba lagi', 'Mengunggah ',
            'Maksimal 3 foto per obat.', 'Ukuran foto maksimal 15 MB.', 'Foto tidak dapat dibaca. Ambil ulang fotonya.']) {
            expect(mod).toContain(text);
        }
        expect(mod).toContain('accept="image/jpeg,image/png,image/webp"');
        expect(mod).toContain('capture="environment"');
        expect(mod).toMatch(/PHOTO_MAX_PER_ITEM = 3\b/);
        expect(mod).toMatch(/15 \* 1024 \* 1024/);
    });

    test('a photo uploads at once with XMLHttpRequest, field "photo", progress and the token helper', () => {
        const mod = source();
        const upload = mod.slice(mod.indexOf('function sendPhoto('), mod.indexOf('function uploadPhoto('));
        expect(upload.length).toBeGreaterThan(0);
        expect(upload).toContain('new XMLHttpRequest()');
        expect(upload).toMatch(/\.append\('photo', /);
        expect(upload).toMatch(/xhr\.upload\.(onprogress|addEventListener\('progress')/);
        expect(upload).toContain('getAuthToken()');
        expect(upload).toMatch(/ctx\.apiBase \+/);
        expect(upload).toMatch(/\/photos`/);
        // no JSON Content-Type on the multipart request: the browser sets the boundary
        expect(upload).not.toContain('Content-Type');
    });

    test('thumbnails go through protected-media, the file URL comes from the active API base', () => {
        const mod = source();
        expect(mod).toMatch(/import \{[^}]*createImageCache[^}]*\} from '\.\.\/protected-media\.js'/);
        expect(mod).toMatch(/photoThumbs\.imageAttributes\(photoUrl\(/);
        expect(mod).toMatch(/function photoUrl\([^)]*\) \{\s*return ctx\.apiBase \+ `\/photos\/\$\{encodeURIComponent\(/);
        expect(mod).not.toMatch(/src="\$\{/);
        expect(mod).not.toContain('/api/drug-audit');
        expect(mod).not.toContain('r2_key');
        expect(mod).not.toContain('stock-opname-photos');
    });

    test('fetched thumbnails are kept per photo and reused on re-render; freed on session change, remove and leave', () => {
        const mod = source();
        // one module-level cache, never created inside a render function
        expect(mod).toMatch(/^const photoThumbs = createImageCache\(\);$/m);
        const between = (start, end) => mod.slice(mod.indexOf(start), mod.indexOf(end, mod.indexOf(start)));
        expect(between('export async function openStockOpnameSession', 'async function waitForPendingSaves')).toContain('photoThumbs.clear()');
        expect(between('async function removePhoto(', 'function bind()')).toMatch(/photoThumbs\.forget\(photoUrl\(/);
        // leaving the view: back button, a sent session, the doctor's count closed, the page opened again
        expect(between("event.target.closest('#' + ctx.prefix + 'back')", 'return;')).toContain('photoThumbs.clear()');
        expect(between('const done = ctx;', 'showView(\'list\')')).toContain('photoThumbs.clear()');
        expect(between('export function endDoctorStockCount', '\n}\n')).toContain('photoThumbs.clear()');
        expect(between('export function initStockOpnamePage', '\n}\n')).toContain('photoThumbs.clear()');
    });

    test('protected-media: the cache keeps its object URLs; the default images still free theirs after load', () => {
        const pm = fs.readFileSync(path.join(base, 'scripts/protected-media.js'), 'utf8').replace(/\r\n/g, '\n');
        const cache = pm.slice(pm.indexOf('export function createImageCache('), pm.indexOf('async function loadImage('));
        expect(cache.length).toBeGreaterThan(0);
        expect(cache).toContain('isProtected(url)');
        expect(cache).toContain('fetchObjectUrl(url)');
        expect(cache).not.toMatch(/addEventListener\('load'/);
        expect(cache).toMatch(/forget\(url\)/);
        expect(cache).toMatch(/clear\(\)/);
        const loadImage = pm.slice(pm.indexOf('async function loadImage('), pm.indexOf('async function openFile('));
        expect(loadImage).toMatch(/addEventListener\('load', release/);
    });

    test('an upload times out after 120 s and can be retried', () => {
        const mod = source();
        const upload = mod.slice(mod.indexOf('function sendPhoto('), mod.indexOf('function uploadPhoto('));
        expect(upload).toMatch(/xhr\.timeout = 120000;/);
        expect(upload).toMatch(/xhr\.ontimeout = /);
        // status 0 = retryable ("Coba lagi")
        expect(mod).toMatch(/const retry = res\.status === 0 \|\| res\.status >= 500;/);
    });

    test('opening a session forgets the uploads of the previous one; a stale upload result is ignored', () => {
        const mod = source();
        const open = mod.slice(mod.indexOf('export async function openStockOpnameSession'), mod.indexOf('async function waitForPendingSaves'));
        expect(open).toContain('pendingUploads.clear()');
        const upload = mod.slice(mod.indexOf('function uploadPhoto('), mod.indexOf('function retryPhoto('));
        expect(upload).toMatch(/if \(session !== owner\) return;/);
        expect(upload.indexOf('if (session !== owner) return;')).toBeLessThan(upload.indexOf('updateProgress();', upload.indexOf('run.then')));
    });

    test('a "Tidak ditemukan" refused for lack of a photo is saved after the upload succeeds', () => {
        const mod = source();
        const notFound = mod.slice(mod.indexOf('export async function markStockOpnameNotFound'), mod.indexOf('export async function openStockOpnameSession'));
        const refusal = notFound.slice(notFound.indexOf('!hasPhoto('), notFound.indexOf('return;', notFound.indexOf('!hasPhoto(')));
        expect(refusal).toContain('notFoundWaiting.add(');
        const upload = mod.slice(mod.indexOf('function uploadPhoto('), mod.indexOf('function retryPhoto('));
        expect(upload).toMatch(/notFoundWaiting\.has\(item\.id\)[\s\S]*markStockOpnameNotFound\(item\.id\)/);
        const open = mod.slice(mod.indexOf('export async function openStockOpnameSession'), mod.indexOf('async function waitForPendingSaves'));
        expect(open).toContain('notFoundWaiting.clear()');
    });

    test('photo values are escaped in markup', () => {
        const mod = source();
        const html = mod.slice(mod.indexOf('function photosHtml('), mod.indexOf('function renderPhotos('));
        expect(html.length).toBeGreaterThan(0);
        for (const line of html.split('\n').filter((l) => l.includes('${photo.'))) {
            expect(line).toMatch(/escapeHtml\(photo\./);
        }
    });

    test('a count or "Tidak ditemukan" without a photo is not sent and shows the photo text', () => {
        const mod = source();
        const save = mod.slice(mod.indexOf('export async function saveStockOpnameItem'), mod.indexOf('export async function markStockOpnameNotFound'));
        const check = save.indexOf('hasPhoto(');
        expect(check).toBeGreaterThan(-1);
        expect(save.indexOf('putItem(')).toBeGreaterThan(check);
        expect(save).toContain('PHOTO_REQUIRED_MESSAGE');
        const notFound = mod.slice(mod.indexOf('export async function markStockOpnameNotFound'), mod.indexOf('export async function openStockOpnameSession'));
        expect(notFound.indexOf('hasPhoto(')).toBeGreaterThan(-1);
        expect(notFound.indexOf('putItem(')).toBeGreaterThan(notFound.indexOf('hasPhoto('));
        // the typed value stays a draft, so the "Kirim" guard counts it as unsaved
        expect(mod.slice(mod.indexOf('function unsavedItemIds('), mod.indexOf('function markUnsaved('))).toMatch(/qtyDrafts\.has\(/);
    });

    test('an upload in progress blocks "Kirim" before the POST, and the button is disabled meanwhile', () => {
        const mod = source();
        expect(mod).toContain('pendingUploads');
        const submit = mod.slice(mod.indexOf('export async function submitStockOpnameSession'), mod.indexOf('function bind()'));
        const guard = submit.search(/if \(pendingUploads\.size > 0\) \{[\s\S]*?UPLOADING_MESSAGE[\s\S]*?return;/);
        expect(guard).toBeGreaterThan(-1);
        expect(submit.indexOf("method: 'POST'")).toBeGreaterThan(guard);
        const progress = mod.slice(mod.indexOf('function updateProgress('), mod.indexOf('function applyCardState('));
        expect(progress).toMatch(/pendingUploads\.size > 0/);
    });

    test('remove asks first and uses DELETE on the photo; a failed upload can be retried', () => {
        const mod = source();
        const remove = mod.slice(mod.indexOf('async function removePhoto('), mod.indexOf('function bind()'));
        expect(remove).toContain('window.confirm(');
        expect(remove).toContain("method: 'DELETE'");
        expect(mod).toContain('data-so-photo-retry');
        expect(mod).toContain('data-so-photo-remove');
        expect(mod).toContain('data-so-photo-input');
    });

    test('styles for the photos exist on the staff page and in the doctor count modal, no vh unit', () => {
        expect(fragmentHtml()).toContain('#content-stock-opname .so-photos');
        expect(auditFragment()).toContain('#drug-audit-count-modal .so-photos');
        for (const f of [fragmentHtml(), auditFragment()]) {
            const styles = (f.match(/<style[\s\S]*?<\/style>/g) || []).join('\n');
            expect(styles).not.toMatch(/\d+vh\b/);
        }
    });
});
