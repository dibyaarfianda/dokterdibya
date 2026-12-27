const fs = require('fs');
const path = require('path');

const publicDir = path.join(__dirname, '../../../public');
const css = fs.readFileSync(path.join(publicDir, 'styles/mobile-responsive.css'), 'utf8');
const script = fs.readFileSync(path.join(publicDir, 'scripts/staff-payroll.js'), 'utf8');
const fragment = fs.readFileSync(path.join(publicDir, 'fragments/pages/content-staff-payroll.html'), 'utf8');

const NAME_HEAD = 'body.mobile-app-mode #staff-payroll-table thead tr:first-child th:first-child';
const NAME_CELL = 'body.mobile-app-mode #staff-payroll-table tbody tr[data-staff-id] > td:first-child';

describe('Gajian in the PWA: the name column stays while the table scrolls sideways', () => {
    test('header and staff cells are sticky at the left edge with a solid background', () => {
        const start = css.indexOf(`${NAME_HEAD},`);
        expect(start).toBeGreaterThan(-1);
        const rule = css.slice(start, css.indexOf('}', start));
        expect(rule).toContain(NAME_CELL);
        expect(rule).toMatch(/position: sticky/);
        expect(rule).toMatch(/left: 0/);
        expect(rule).toMatch(/background-color: #[0-9a-f]{3,6}/i);
        expect(rule).toMatch(/white-space: normal !important/);
        expect(rule).toMatch(/max-width: \d+px/);
    });

    test('the name is still the first column of the table', () => {
        const table = fragment.slice(fragment.indexOf('id="staff-payroll-table"'));
        expect(table.slice(table.indexOf('<th'), table.indexOf('</th>'))).toMatch(/Nama$/);
        expect(script).toMatch(/<tr data-staff-id="[\s\S]{0,160}'<td><div class="font-weight-bold">' \+ escapeHtml\(item\.staff_name\)/);
    });
});
