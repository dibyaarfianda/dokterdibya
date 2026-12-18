// A sale written down after the count (for goods that left the shelf before it) makes an opname
// request subtract twice when approved. The approval card warns and Setuju asks again.
// Real case 18 Dec 2026: Vit B12 counted 179, system 209 at count, a sale of 30 recorded later.
const fs = require('fs');
const path = require('path');
const Requests = require('../../services/StockAdjustmentRequestService');

const service = fs.readFileSync(path.join(__dirname, '../../services/StockAdjustmentRequestService.js'), 'utf8');
const pub = path.join(__dirname, '../../../public/scripts/pages');
const opnameSrc = fs.readFileSync(path.join(pub, 'drug-audit-opname.js'), 'utf8').replace(/\r\n/g, '\n');
const pageSrc = fs.readFileSync(path.join(pub, 'drug-audit-page.js'), 'utf8').replace(/\r\n/g, '\n');

const base = { status: 'pending', age_days: 0, source: 'opname', sale_price: 1000, unit: 'tablet' };

describe('request view: movements after the count', () => {
    test('the query sums movements after the count anchor, out and in apart', () => {
        expect(service).toMatch(/m\.id > COALESCE\(soi\.anchor_movement_id, 0\)/);
        expect(service).toContain('AS out_after_count');
        expect(service).toContain('AS in_after_count');
    });

    test('a late sale that explains the whole difference', () => {
        const view = Requests.toRequestView({ ...base, quantity_delta: -30, counted_qty: 179, current_stock: 179, out_after_count: '30', in_after_count: '0' });
        expect(view).toMatchObject({ out_after_count: 30, in_after_count: 0, stock_if_approved: 149, stock_matches_count: true });
        expect(Requests.toRequestView(view)).toEqual(view);
    });

    test('a late sale that explains part of it', () => {
        const view = Requests.toRequestView({ ...base, quantity_delta: -13, counted_qty: 32, current_stock: 40, out_after_count: 5, in_after_count: 0 });
        expect(view).toMatchObject({ out_after_count: 5, stock_if_approved: 27, stock_matches_count: false });
    });

    test('nothing moved: no numbers that could trigger a warning', () => {
        const view = Requests.toRequestView({ ...base, quantity_delta: -4, counted_qty: 0, current_stock: 4, out_after_count: 0, in_after_count: 0 });
        expect(view).toMatchObject({ out_after_count: 0, in_after_count: 0, stock_matches_count: false, stock_if_approved: 0 });
    });

    test('a manual request has no after-count data', () => {
        const view = Requests.toRequestView({ ...base, source: 'manual', quantity_delta: -2, counted_qty: null, current_stock: 9, out_after_count: null, in_after_count: null });
        expect(view).toMatchObject({ out_after_count: null, in_after_count: null, stock_matches_count: false });
    });
});

describe('approval card: warning text', () => {
    const body = opnameSrc.slice(opnameSrc.indexOf('export function afterCountWarning('), opnameSrc.indexOf('export function renderOpnameRequestInfo('));
    const afterCountWarning = new Function(`${body.replace('export function', 'function')}\nreturn afterCountWarning;`)();
    const row = { source: 'opname', status: 'pending', unit: 'tablet', counted_qty: 179, current_stock: 179, quantity_delta: -30 };

    test('whole difference explained', () => {
        expect(afterCountWarning({ ...row, out_after_count: 30, in_after_count: 0, stock_matches_count: true, stock_if_approved: 149 }))
            .toBe('Setelah hitungan tercatat keluar 30 tablet. Stok sistem sekarang sudah sama dengan hitungan (179). Bila disetujui, stok menjadi 149.');
    });

    test('part of the difference explained, with stock coming in too', () => {
        expect(afterCountWarning({ ...row, counted_qty: 32, current_stock: 43, quantity_delta: -13, out_after_count: 5, in_after_count: 3, stock_matches_count: false, stock_if_approved: 30 }))
            .toBe('Setelah hitungan tercatat keluar 5 tablet, masuk 3 tablet. Bila disetujui, stok menjadi 30 (hitungan 32). Bila mutasi itu terjadi sebelum obat dihitung, selisih sebenarnya lebih kecil.');
    });

    test('no movement, a decided request or a manual one: no text', () => {
        expect(afterCountWarning({ ...row, out_after_count: 0, in_after_count: 0 })).toBe('');
        expect(afterCountWarning({ ...row, status: 'approved', out_after_count: 30 })).toBe('');
        expect(afterCountWarning({ ...row, source: 'manual', out_after_count: null })).toBe('');
    });

    test('the card shows it and both approve paths ask with it', () => {
        expect(opnameSrc).toMatch(/const late = afterCountWarning\(r\);/);
        const single = pageSrc.slice(pageSrc.indexOf('async function approveDrugAuditRequest('), pageSrc.indexOf('async function approveSelectedDrugAuditRequests('));
        expect(single).toContain('afterCountWarning(r)');
        const bulk = pageSrc.slice(pageSrc.indexOf('async function approveSelectedDrugAuditRequests('));
        expect(bulk).toContain('afterCountWarning(');
        expect(bulk).toContain('Perlu dicek dulu');
    });
});
